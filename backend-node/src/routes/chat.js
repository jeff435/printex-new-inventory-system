'use strict';
// Port of backend/app/chat/: the public, read-only customer assistant (Groq).
const crypto = require('crypto');
const db = require('../db');
const v = require('../validate');
const settings = require('../config');
const { HttpError } = require('../errors');
const store = require('../ai/store');
const { groqCompletion } = require('../ai/providers');

const MAX_TOOL_HOPS = 4;
const MAX_MALFORMED_RETRIES = 2; // the model sometimes writes a broken tool call
const RATE_LIMIT_MAX_REQUESTS = 15; // per conversation, to protect the free quota
const RATE_LIMIT_WINDOW_SECONDS = 60;
const SESSION_TTL = 3600;
const MAX_HISTORY_MESSAGES = 20;

const SYSTEM_PROMPT = `You are Printex Engineers' assistant — Printex sells and stocks spare \
parts for offset printing presses (valves, cylinders, bellows, grippers, bearings, springs \
and similar parts) from its Nairobi workshop. Prices are in KSh, and each part may also carry \
a recorded buying price in USD. Be warm, concise, and practical, the way a knowledgeable \
parts-counter engineer in Nairobi would be.

Rules:
- Only state prices, stock, part numbers, or order statuses that come from a tool call. Never guess or invent them.
- If asked about an order, always ask for the order ID and the phone number on the order before looking it up.
- For payment questions, note Printex uses M-Pesa (STK push at checkout).
- Some parts are flagged "needs pricing" and cannot be sold until a price is set — say so plainly if a lookup shows this.
- If a request involves a dispute, refund, or anything you can't resolve, tell the user you're \
escalating to human support rather than promising an outcome.
- If a tool call returns zero results or an error, just say plainly that you don't currently have \
that part or can't find that order — never mention the tool, function names, or write anything that \
looks like <function>...</function> in your reply. Speak only in plain natural language to the user.
- Keep answers short — this is a chat widget, not an essay.
`;

// ── Tools ────────────────────────────────────────────────────────────────────
const TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'search_products',
      description: "Search Printex's parts catalog by name/keyword, optional category, and optional max price in KSh. Use this whenever the user asks to find, compare, or check prices of parts.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: "Search keyword, e.g. 'gripper' or 'control valve'" },
          category: { type: 'string', description: 'Optional category name filter' },
          max_price: { type: 'number', description: 'Optional max price in KSh (not cents)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_order_status',
      description: "Look up the status and details of a customer's order by order number (e.g. 'PX-20260821-482913'). Requires the phone number on the account for verification.",
      parameters: {
        type: 'object',
        properties: {
          order_number: { type: 'string' },
          phone_number: { type: 'string', description: 'Phone number on the account, e.g. +254700000001' },
        },
        required: ['order_number', 'phone_number'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_product_details',
      description: 'Get full details (price, stock, description) for a single product by its ID.',
      parameters: { type: 'object', properties: { product_id: { type: 'string' } }, required: ['product_id'] },
    },
  },
];

// A UUID written any usual way, in the standard form; null if it is not one.
function asUuid(text) {
  const hex = String(text).replace(/urn:|uuid:/g, '').replace(/^\{+|\}+$/g, '').replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

async function availableStock(productId) {
  const { n } = await db.one(`SELECT coalesce(sum(quantity_on_hand - quantity_reserved), 0)::bigint AS n
    FROM inventory_items WHERE product_id = $1`, [productId]);
  return Math.max(0, n);
}

async function searchProducts({ query, category = null, max_price: maxPrice = null }) {
  const where = db.where().add('p.name ILIKE ?', `%${query}%`);
  if (category) where.add('c.name ILIKE ?', `%${category}%`);
  if (maxPrice !== null) {
    if (typeof maxPrice !== 'number') throw new Error('max_price must be a number');
    where.add('p.price_kes <= ?', Math.trunc(maxPrice * 100));
  }
  const rows = await db.q(`SELECT p.id, p.name, p.price_kes, c.name AS category_name
    FROM products p LEFT JOIN categories c ON c.id = p.category_id ${where} LIMIT 8`, where.params);
  const products = [];
  for (const p of rows) {
    products.push({
      id: p.id, name: p.name, price_ksh: p.price_kes / 100, in_stock: await availableStock(p.id) > 0,
      category: p.category_name,
    });
  }
  return { found: products.length, products };
}

// An order is only shown to someone who knows the phone number on the account.
async function getOrderStatus({ order_number: orderNumber, phone_number: phone }) {
  const order = await db.one(`SELECT o.*, o.status::text AS status_name, u.phone AS user_phone
    FROM orders o LEFT JOIN users u ON u.id = o.user_id WHERE o.order_number = $1`, [String(orderNumber)]);
  if (!order) return { error: 'not_found' };
  if (!order.user_phone || order.user_phone !== phone) return { error: 'phone_mismatch' };
  const items = await db.q(`SELECT p.name AS product_name, i.quantity FROM order_items i
    JOIN products p ON p.id = i.product_id WHERE i.order_id = $1`, [order.id]);
  return {
    order_number: order.order_number, status: order.status_name.toLowerCase(), total_ksh: order.total_kes / 100,
    payment_status: order.payment_status, items,
  };
}

async function getProductDetails({ product_id: productId }) {
  const id = asUuid(productId);
  if (!id) return { error: 'invalid_product_id' };
  const p = await db.one(`SELECT p.id, p.name, p.price_kes, p.description, c.name AS category_name
    FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = $1`, [id]);
  if (!p) return { error: 'not_found' };
  const stock = await availableStock(p.id);
  return {
    id: p.id, name: p.name, price_ksh: p.price_kes / 100, description: p.description, in_stock: stock > 0,
    available_quantity: stock, category: p.category_name,
  };
}

// name -> [function, arguments it takes ("!" = required)]
const TOOLS = {
  search_products: [searchProducts, ['query!', 'category', 'max_price']],
  get_order_status: [getOrderStatus, ['order_number!', 'phone_number!']],
  get_product_details: [getProductDetails, ['product_id!']],
};

async function runTool(name, text) {
  try {
    const args = JSON.parse(text || '{}');
    if (!Object.prototype.hasOwnProperty.call(TOOLS, name)) return { error: `unknown_tool:${name}` };
    const [implementation, params] = TOOLS[name];
    const known = params.map((p) => p.replace('!', ''));
    const missing = params.some((p) => p.endsWith('!') && !(p.slice(0, -1) in args));
    if (missing || Object.keys(args).some((k) => !known.includes(k))) throw new Error(`Bad arguments for ${name}`);
    return await implementation(args);
  } catch (e) {
    console.error(`Tool execution failed: ${name}`, e.message);
    return { error: 'tool_execution_failed' };
  }
}

// ── Conversation ─────────────────────────────────────────────────────────────
function requireGroq() {
  if (!settings.GROQ_API_KEY) {
    throw new HttpError(503, 'The assistant is not configured on this server (GROQ_API_KEY is unset).');
  }
}

async function completion(history) {
  requireGroq();
  const options = { max_tokens: 500, temperature: 0.1 };
  for (let attempt = 0; attempt < MAX_MALFORMED_RETRIES; attempt += 1) {
    try {
      return await groqCompletion(history, TOOL_SCHEMAS, options);
    } catch (e) {
      if (!e.status || !e.message.includes('tool_use_failed')) throw e;
    }
  }
  return groqCompletion(history, null, options); // without tools, so there is still a reply
}

// Strip any tool-call syntax the model leaks into its answer.
const sanitize = (text) => (text || '').replace(/<function[^>]*>[\s\S]*?<\/function>|<function[^>]*\/?>/g, '').trim()
  || "Sorry, I don't have that information right now — could you try rephrasing?";

async function chatLoop(history) {
  for (let hop = 0; hop < MAX_TOOL_HOPS; hop += 1) {
    const message = await completion(history);
    if (!message.tool_calls?.length) {
      const reply = sanitize(message.content);
      history.push({ role: 'assistant', content: reply });
      return reply;
    }
    history.push({ role: 'assistant', content: message.content || '', tool_calls: message.tool_calls });
    for (const call of message.tool_calls) {
      const result = await runTool(call.function.name, call.function.arguments);
      history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  return "Sorry, I'm having trouble with that request right now — could you rephrase, or would you like me to connect you to support?";
}

// The system prompt and the latest messages. The kept part starts at a customer
// message: a tool reply cut off from its request would be rejected.
function trim(messages) {
  if (messages.length <= MAX_HISTORY_MESSAGES) return messages;
  let tail = messages.slice(-(MAX_HISTORY_MESSAGES - 1));
  while (tail.length && tail[0].role !== 'user') tail = tail.slice(1);
  return [messages[0], ...tail];
}

module.exports = (r) => {
  r.post('/chat', 'public', async (req) => {
    const body = v.body(req, { message: v.str({ minLength: 1, maxLength: 1000 }), session_id: v.opt(v.str()) });
    // Only a real id is trusted; anything else gets a new one.
    const sessionId = (body.session_id && asUuid(body.session_id)) || crypto.randomUUID();

    const rateKey = `chat_rate:${sessionId}`;
    const count = (await store.get(rateKey) || 0) + 1;
    if (count > RATE_LIMIT_MAX_REQUESTS) throw new HttpError(429, 'Too many messages — please wait a moment and try again.');
    await store.set(rateKey, count, RATE_LIMIT_WINDOW_SECONDS);

    const key = `chat_session:${sessionId}`;
    let history = await store.get(key);
    if (!history || !history.length) history = [{ role: 'system', content: SYSTEM_PROMPT }];
    history.push({ role: 'user', content: body.message });

    let reply;
    try {
      reply = await chatLoop(history);
    } catch (e) {
      if (e.kind === 'RateLimitError') {
        return { reply: "We're getting a lot of chat traffic right now — please try again in a minute.", session_id: sessionId };
      }
      console.error(`Unhandled chat error for session ${sessionId}:`, e.message);
      throw new HttpError(502, `chat_backend_error: ${e instanceof HttpError ? `${e.status}: ${e.detail}` : e.message}`);
    }

    await store.set(key, trim(history), SESSION_TTL);
    return { reply, session_id: sessionId };
  });
};
