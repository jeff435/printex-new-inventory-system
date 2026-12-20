'use strict';
// Port of backend/app/admin_ai/router.py: the staff assistant. It signs in like
// every other page and can both read business data and make changes. The public
// customer chat is a separate, read-only route (chat.js).
const crypto = require('crypto');
const multer = require('multer');
const v = require('../validate');
const { HttpError, invalid } = require('../errors');
const py = require('../lib/py');
const store = require('../ai/store');
const providers = require('../ai/providers');
const tools = require('../ai/tools');
const { runMock, fastReply } = require('../ai/mockEngine');
const { addProduct } = require('../ai/actions');
const { pdfText } = require('../ai/pdfText');
const attachments = require('../ai/attachments');

const MAX_TOOL_HOPS = 8;
const SESSION_TTL = 3600;
const MAX_HISTORY = 36; // messages kept per conversation (the system prompt always stays)
const MAX_TOOL_RESULT_CHARS = 9000;
const MAX_PDF_BYTES = 15 * 1024 * 1024;
const MODEL_PROVIDERS = ['groq', 'xai', 'gemini', 'ollama'];

const sessionKey = (id) => `admin_ai_session:${id}`;

const SYSTEM_PROMPT_BASE = "You are the Printex assistant for Printex Engineers, a printing-press spare-parts business in Nairobi. "
  + 'You work for the staff who sign in (super admin, directors, secretaries) and you DO things for them, '
  + 'not just answer questions. Money is Kenya shillings (KSh); parts are bought in US dollars.\n\n'
  + 'WHAT YOU CAN DO (always by calling a tool): look up parts, stock, prices and photos; add or remove stock or set an '
  + "exact count (adjust_stock); edit a part's name, number, price, category, reorder level or hide it (update_part); add a "
  + 'part (add_product); list parts exactly by category / status (list_parts); list and add categories; raise a proforma invoice (create_proforma_invoice) and change its status '
  + "(set_invoice_status); show a part's stock history; give stock analytics and a re-order list (get_inventory_insights, "
  + 'list_low_stock); scan for data problems; remember standing preferences (save_memory).\n\n'
  + 'HOW TO WORK:\n'
  + '1. When the user asks you to do something and you have what you need, DO IT NOW with the tool — do not ask permission '
  + "for a clear instruction, and never say you 'cannot' do something that a tool above covers.\n"
  + '2. If a part is ambiguous (the tool returns several matches), show the short list and ask which one. If the user '
  + "says 'the first one' or 'that one', use the SKU from your earlier results. Prefer SKUs when you have them.\n"
  + '3. If a needed detail is missing (customer name, quantity, how many), ask for just that one thing. Never invent a '
  + 'price, SKU, quantity, customer or number.\n'
  + '4. Only say an action was done if the tool result has done: true. Then state exactly what changed (part, '
  + 'before -> after, or the invoice number and total). If the tool returns an error, say plainly what went wrong and '
  + 'what would fix it.\n'
  + '5. Facts about stock, prices, invoices and counts must come from tool results in this conversation, never from '
  + "memory. For anything about whether we stock a part, call search_products first. Counting questions ('how many "
  + "parts…') must use the totals the tool returns.\n"
  + '6. Secretaries never see or set prices; if a tool says prices are restricted, just say that politely.\n'
  + '7. For general knowledge (what a part does, alternatives, suppliers) answer from your own expertise; live web '
  + "search is not connected, so say 'from general knowledge' when it matters.\n"
  + '8. Photos: find_part_images, let the user choose, then set_part_image.\n'
  + "9. Payroll: you can produce it. create_payroll makes a month's draft, set_payroll_person fills in a person (days, "
  + 'Sundays, overtime hours, extra hours, fare days, leave days, advance, loan), get_payroll shows it, finalise_payroll locks it. '
  + 'After creating or changing one, say it is on the Payroll page under Saved payrolls. After filling a person in, '
  + 'read back every figure you saved and the take-home pay, so the user can check them.\n\n'
  + 'STYLE: short and direct, like a capable colleague. Plain text only — no markdown symbols such as ** or #. Use \'•\' '
  + 'for lists, and write money as KSh 1,500 and dollars as $13. Put the answer first. After an action, add one short '
  + 'line on what to do next only if it is genuinely useful.';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function systemPrompt(memories, name, role) {
  let prompt = SYSTEM_PROMPT_BASE;
  if (name) {
    const now = py.nairobi();
    prompt += `\n\nYou are talking to ${name} (${(role || 'staff').replace(/_/g, ' ')}). Today is `
      + `${WEEKDAYS[now.getUTCDay()]} ${py.two(now.getUTCDate())} ${py.MONTHS_LONG[now.getUTCMonth()]} `
      + `${now.getUTCFullYear()}, ${py.clock(now)} (Nairobi).`;
  }
  if (!memories.length) return prompt;
  // This is how the assistant "learns": it is reminded every new conversation.
  return `${prompt}\n\nThings this specific user has told you to remember:\n${memories.map((m) => `- ${m}`).join('\n')}`;
}

// The system prompt and the latest messages, never starting in the middle of a
// tool call (a tool reply without its request is rejected by every provider).
function trimHistory(history) {
  if (history.length <= MAX_HISTORY + 1) return history;
  let tail = history.slice(1).slice(-MAX_HISTORY);
  while (tail.length && tail[0].role !== 'user') tail = tail.slice(1);
  return [history[0], ...tail];
}

async function chatLoop(history, provider, userId) {
  for (let hop = 0; hop < MAX_TOOL_HOPS; hop += 1) {
    const message = await providers.createCompletion(provider, history, tools.SCHEMAS);
    const calls = message.tool_calls;
    if (!calls || !calls.length) {
      const reply = message.content || "I don't have anything to add on that.";
      history.push({ role: 'assistant', content: reply });
      return reply;
    }
    history.push({
      role: 'assistant', content: message.content ?? null,
      // Keep every field the model sent (Gemini needs its signature back).
      tool_calls: calls.map((tc) => ({ ...tc, type: 'function' })),
    });
    for (const tc of calls) {
      let args;
      try {
        args = JSON.parse(tc.function.arguments || '{}');
      } catch {
        args = {};
      }
      let text = JSON.stringify(await tools.runTool(tc.function.name, args, userId));
      if (text.length > MAX_TOOL_RESULT_CHARS) {
        text = `${text.slice(0, MAX_TOOL_RESULT_CHARS)} …(truncated — ask a narrower question for the rest)`;
      }
      history.push({ role: 'tool', tool_call_id: tc.id, content: text });
    }
  }
  const fallback = "I wasn't able to finish that in the allotted steps — try breaking the request into smaller parts.";
  history.push({ role: 'assistant', content: fallback });
  return fallback;
}

const UNAVAILABLE = {
  gemini: ['Gemini', 'GEMINI_API_KEY'], groq: ['Groq', 'GROQ_API_KEY'], xai: ['xAI Grok', 'XAI_API_KEY'],
  ollama: ['The local model', null],
};

const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PDF_BYTES, files: 1 } }).single('file');
const readUpload = (req, res) => new Promise((resolve, reject) => {
  receive(req, res, (err) => {
    if (!err) resolve(req.file);
    else if (err.code === 'LIMIT_FILE_SIZE') reject(invalid('file: That PDF is larger than 15 MB'));
    else reject(invalid('file: Field required'));
  });
});

const receiveMany = multer({ storage: multer.memoryStorage(), limits: { fileSize: attachments.MAX_FILE_BYTES, files: attachments.MAX_FILES } }).array('files', attachments.MAX_FILES);
const readUploads = (req, res) => new Promise((resolve, reject) => {
  receiveMany(req, res, (err) => {
    if (!err) resolve(req.files || []);
    else if (err.code === 'LIMIT_FILE_SIZE') reject(new HttpError(413, 'One of those files is larger than 10 MB.'));
    else if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') reject(new HttpError(400, `Attach up to ${attachments.MAX_FILES} things at a time.`));
    else reject(invalid('files: Field required'));
  });
});

// One turn of the chat. `content` is what the model gets (text, or text plus photos / audio),
// `stored` the short text kept in the conversation, `parsed` null for a plain message.
async function converse(user, text, sessionIdIn, providerIn, content, stored, parsed) {
  {
    const { id: userId, full_name: userName, role } = user;
    let provider = [...MODEL_PROVIDERS, 'mock'].includes(providerIn) ? providerIn : 'gemini';
    const sessionId = sessionIdIn || crypto.randomUUID();
    const body = { message: text };

    let note = '';
    if (parsed) {
      // Photos and voice need a model that can see or hear; documents need any real model.
      const senses = attachments.needsVisionOrHearing(parsed);
      const good = parsed.audio.length ? ['gemini'] : parsed.images.length ? ['gemini', 'xai'] : ['gemini', 'groq', 'xai', 'ollama'];
      if (!good.includes(provider) || !providers.providerAvailable(provider)) {
        const fallback = good.find((p) => providers.providerAvailable(p));
        if (!fallback) {
          throw new HttpError(400, senses
            ? 'Reading photos and voice notes needs Gemini. Add GEMINI_API_KEY on the server first.'
            : 'Reading a file needs a real AI model. Set up Gemini, Groq or xAI first.');
        }
        note = `(I used ${providers.PROVIDERS[fallback]} for this, because it can read what you sent.)\n\n`;
        provider = fallback;
      }
    }

    // A model with no key would only fail: answer from the system's data instead.
    if (provider !== 'mock' && !providers.providerAvailable(provider)) {
      const [label, key] = UNAVAILABLE[provider];
      note = `(${label} isn't set up on this server`
        + (key ? ` — add ${key} in the backend's environment settings (Render → Environment) and redeploy` : '')
        + ", so I answered from your system's data.)\n\n";
      provider = 'mock';
    }

    let history = await store.get(sessionKey(sessionId));
    if (!history || !history.length) {
      let memories = [];
      try {
        memories = await tools.getMemories(userId);
      } catch (e) {
        console.error(`Couldn't load AI memories for user ${userId} — continuing without them:`, e.message);
      }
      history = [{ role: 'system', content: systemPrompt(memories, userName, role) }];
    }
    const turn = { role: 'user', content };
    history.push(turn);

    // Clear commands are answered instantly from the database (never with something attached).
    let fast = null;
    if (provider !== 'mock' && !parsed) {
      try {
        fast = await fastReply(body.message, userId);
      } catch (e) {
        console.error(`fast path failed for user ${userId}:`, e);
      }
    }

    let reply;
    try {
      if (fast !== null) {
        reply = fast;
        history.push({ role: 'assistant', content: reply });
      } else if (provider === 'mock') {
        reply = await runMock(body.message, userId);
        history.push({ role: 'assistant', content: reply });
      } else {
        reply = await chatLoop(history, provider, userId);
      }
    } catch (e) {
      if (e instanceof HttpError) throw e;
      // The model failed: answer from live data rather than show a raw error.
      console.error(`Admin AI error for session ${sessionId} (user ${userId}):`, e);
      // The offline assistant can't read a photo or a voice note, so say what went wrong.
      if (parsed) throw new HttpError(502, `The AI model couldn't read that — ${providers.describeModelError(e)}. Please try again.`);
      try {
        reply = `(The AI model couldn't answer — ${providers.describeModelError(e)}. I answered from your system's data instead.)\n\n`
          + await runMock(body.message, userId);
        history.push({ role: 'assistant', content: reply });
        provider = 'mock';
      } catch (again) {
        console.error(again);
        throw new HttpError(502, `admin_ai_error: ${e.detail || e.message}`);
      }
    }

    // Keep a short note of what was attached, never the photo or the sound itself.
    turn.content = stored;
    await store.set(sessionKey(sessionId), trimHistory(history), SESSION_TTL);
    return { reply: note + reply, session_id: sessionId, provider };
  }
}

module.exports = (r) => {
  r.get('/admin-ai/providers', 'staff', async () => providers.providerStatus());

  r.post('/admin-ai', 'staff', async (req) => {
    const body = v.body(req, { message: v.str(), session_id: v.opt(v.str()), provider: v.def(v.str(), 'groq') });
    return converse(req.user, body.message, body.session_id, body.provider, body.message, body.message, null);
  });

  // Chat with photos, a voice note or files attached (see ai/attachments.js).
  r.post('/admin-ai/attach', 'staff', async (req, res) => {
    const files = await readUploads(req, res);
    const fields = v.body({ body: req.body || {} }, {
      message: v.def(v.str(), ''), session_id: v.opt(v.str()), provider: v.def(v.str(), 'gemini'),
    });
    const parsed = await attachments.read(files);
    const [content, stored] = attachments.build(fields.message, parsed);
    return converse(req.user, fields.message, fields.session_id, fields.provider, content, stored, parsed);
  });

  // Upload a supplier's PDF invoice and get back the parts on it. Preview only
  // unless auto_create=true.
  r.post('/admin-ai/extract-invoice', 'staff', async (req, res) => {
    const file = await readUpload(req, res);
    if (!file) throw invalid('file: Field required');
    const { provider, auto_create: autoCreate } = v.body({ body: req.body || {} }, {
      provider: v.def(v.str(), 'groq'), auto_create: v.def(v.bool(), false),
    });
    if (!file.originalname.toLowerCase().endsWith('.pdf')) {
      throw new HttpError(400, 'Only PDF invoices are supported right now — image OCR needs a vision-capable model '
        + "and isn't wired up yet. Export or scan the invoice to PDF first.");
    }
    let text;
    try {
      text = await pdfText(file.buffer);
    } catch (e) {
      throw new HttpError(400, `Couldn't read that PDF: ${e.message}`);
    }
    if (!text.trim()) throw new HttpError(422, 'No readable text found in that PDF — it may be a scanned image with no text layer.');

    const prompt = 'Extract every distinct part/product line from this invoice text. '
      + 'Respond with ONLY a JSON array, no other text, of objects shaped like: '
      + '{"name": str, "part_number": str or null, "sku": str, "price_kes": number, "quantity": number}. '
      + "Make up a short SKU from the name if none is given (e.g. 'HYD-VALVE-001'). "
      + "If a price genuinely isn't stated for a line, use 0 for price_kes.\n\n"
      + `INVOICE TEXT:\n${[...text].slice(0, 6000).join('')}`;
    if (!MODEL_PROVIDERS.includes(provider)) {
      throw new HttpError(400, 'Reading an invoice and pulling out part names/prices needs a real AI model — '
        + "offline mode can't do this. Switch to Gemini, Groq, xAI Grok, or a local model in the assistant's model picker first.");
    }
    const message = await providers.createCompletion(provider, [{ role: 'user', content: prompt }]);
    const answer = message.content || '[]';
    let parts;
    try {
      const start = answer.indexOf('[');
      const end = answer.lastIndexOf(']') + 1;
      if (start < 0 || !end) throw new Error('no list');
      parts = JSON.parse(answer.slice(start, end));
    } catch {
      throw new HttpError(502, "The AI's response couldn't be parsed as a part list — try again.");
    }

    if (!autoCreate) return { preview: parts, created: false, count: parts.length };

    const created = [];
    const errors = [];
    for (const p of parts) {
      const has = (key) => p && Object.prototype.hasOwnProperty.call(p, key);
      try {
        const result = await addProduct({
          name: has('name') ? p.name : 'Unnamed part',
          sku: p.sku || `AI-${crypto.randomBytes(4).toString('hex')}`,
          price_kes: has('price_kes') ? p.price_kes : 0,
          part_number: p.part_number ?? null,
          user_id: req.user.id,
        });
        ('error' in result ? errors : created).push(result);
      } catch (e) {
        errors.push({ name: p?.name ?? null, error: e.detail || e.message });
      }
    }
    return { created_products: created, errors, created: true, count: created.length };
  });
};
