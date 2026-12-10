'use strict';
// Port of backend/app/admin_ai/mock_engine.py: the assistant that always works.
// No AI model: it reads what was typed, works out the intent and runs the same
// tools, then writes the result as plain text. Anything that is not a command is
// treated as a part search.
const py = require('../lib/py');
const store = require('./store');
const tools = require('./tools');
const actions = require('./actions');
const payroll = require('./payrollAssistant');
const { cleanPartQuery } = require('./images');

const HELP_TEXT = 'Ask me in plain words, for example:\n'
  + '• "do we have rubber sucker 35?" / "M2.184.1111" / "solenoid valve" — find a part, with live stock\n'
  + '• "price of control valve" — price (directors & admins)\n'
  + '• "what\'s running low?" / "out of stock" — parts that need re-ordering\n'
  + '• "stats" — stock and proforma overview\n'
  + '• "invoices" — recent proforma invoices\n'
  + '• "issues" — scan for data problems\n'
  + '• "add product <name>, price <number>" — create a part (SKU is automatic)\n'
  + '• "add 20 units to <part>" / "remove 5 <part>" / "set <part> to 40" — change stock\n'
  + '• "set price of <part> to 1500" — change a selling price (directors & admins)\n'
  + '• "create category <name>" / "categories" — add or list categories\n'
  + '• "create invoice for <customer>: 2 x <part>, 5 x <part>" — raise a proforma invoice\n'
  + '• "mark PI-000012 as sent" — change an invoice\'s status\n'
  + '• "re-order list" / "analytics" — what to buy next and how stock is moving\n'
  + '• "remember that …" — I\'ll keep that preference\n'
  + '\nOffline mode needs no AI key — it reads your system\'s real data directly. '
  + 'For open-ended web or supplier research, switch the model picker to Gemini, Groq or xAI once configured.';

const STATUS_LABEL = { in_stock: 'in stock', low_stock: 'LOW', out_of_stock: 'OUT OF STOCK' };
const kes = (value) => `KSh ${py.grouped(value, 2)}`;
const strip = (text, chars) => {
  let a = 0;
  let b = text.length;
  while (a < b && chars.includes(text[a])) a += 1;
  while (b > a && chars.includes(text[b - 1])) b -= 1;
  return text.slice(a, b);
};
const signed = (n) => (n < 0 ? String(n) : `+${n}`);

function line(p) {
  const number = p.part_number ? ` · ${p.part_number}` : '';
  const stock = `${p.quantity_on_hand} on hand (${STATUS_LABEL[p.stock_status] || p.stock_status})`;
  let price = '';
  if (p.price_kes !== undefined && p.price_kes !== null) price = ` · ${p.price_kes ? kes(p.price_kes) : 'not priced yet'}`;
  return `  • ${p.name}${number} — ${stock}${price}`;
}

function formatSearch(data, query) {
  const { results } = data;
  if (!results.length) {
    return `I couldn't find anything for "${query}" in the catalogue. Try a shorter name `
      + '("sucker", "valve"), a part number, or part of one.';
  }
  let head = `Found ${data.total_matches} match(es) for "${query}"`;
  if (!data.matched_every_word) head += ' (closest matches — no part contained every word)';
  const lines = [`${head}:`, ...results.map(line)];
  if (data.total_matches > results.length) {
    lines.push(`  …and ${data.total_matches - results.length} more — narrow it down with a size or part number.`);
  }
  const [top] = results;
  if (top.functionality || top.what_it_does) {
    lines.push(`\nWhat the first one does: ${top.what_it_does || ''}${top.functionality ? ` ${top.functionality}` : ''}`);
  } else if (top.description) {
    lines.push(`\nAbout the first one: ${top.description}`);
  }
  if (data.similar_parts?.length) lines.push('\nSimilar parts:', ...data.similar_parts.map(line));
  lines.push(`\nOpen it in the catalogue: ${top.open_in_app}`);
  return lines.join('\n');
}

const SEARCH_PREFIX = new RegExp('^(?:please\\s+)?(?:can you\\s+)?(?:do we (?:have|stock)|have we got|is there|are there|got any|'
  + "how many|what(?:'s| is| are)? (?:the )?(?:price|cost|stock)(?: of| for)?|price (?:of|for)|stock (?:of|for)|"
  + 'find|search(?: for)?|look ?up|lookup|show(?: me)?|check|tell me about|do you have)\\s+', 'i');

// ── Photos ───────────────────────────────────────────────────────────────────
const imageKey = (userId) => `admin_ai_imgs:${userId || 'anon'}`;

function formatImages(data, label) {
  const found = data.candidates || [];
  if (!found.length) return data.note || `I couldn't find photos for ${label}.`;
  const lines = [`Photos found for ${label}:`];
  found.forEach((x, n) => {
    lines.push(`\n${n + 1}. ${x.title || 'Photo'} — ${x.source} · ${x.license}`);
    lines.push(`![photo ${n + 1}](${x.thumbnail})`);
    if (x.page) lines.push(`Source: ${x.page}`);
  });
  lines.push(`\nTo attach one, say "use photo 2 for ${label}". Only keep photos you have the right to use.`);
  if (data.note) lines.push(data.note);
  return lines.join('\n');
}

const matchList = (matches) => matches.map((m) => `• ${m.name} (${m.sku}${m.part_number ? ` · ${m.part_number}` : ''})`);

function formatSet(res) {
  if (res.error) {
    const extra = res.matches ? `\n${matchList(res.matches).join('\n')}` : '';
    return `Couldn't attach that: ${res.error}${extra}`;
  }
  return `Done — ${res.part} (${res.part_number || res.sku}) now uses that photo as its main picture.\n`
    + `![new photo](${res.image})\nOpen it: ${res.open}`;
}

// find photo / use photo N / use image URL: a reply, or null.
async function imageCommands(raw, userId) {
  const key = imageKey(userId);
  let m = /\b(?:set|use|attach|add|put)\s+(?:this\s+)?(?:image|photo|picture|pic)\s+(https?:\/\/\S+)\s+(?:for|to|on)\s+(.+)/i.exec(raw);
  if (m) return formatSet(await tools.setPartImage({ part: strip(m[2], " .?!\"'"), image_url: m[1] }));

  m = /\b(?:set|use|attach|add|put|choose|pick)\s+(?:image|photo|picture|pic|option|number|no\.?|#)?\s*#?(\d{1,2})\b(?:\s+(?:for|to|on)\s+(.+))?/i.exec(raw);
  if (m && /photo|image|picture|pic|option|number|#|\bno\b/i.test(raw)) {
    const state = await store.get(key) || {};
    const found = state.candidates || [];
    const n = Number(m[1]);
    const part = strip(m[2] || state.part || '', " .?!\"'");
    if (!found.length) return 'I don\'t have a photo list yet — ask me to "find photo of <part>" first.';
    if (n < 1 || n > found.length) return `Pick a number between 1 and ${found.length}.`;
    if (!part) return `Which part is it for? Say "use photo ${n} for <part name or number>".`;
    const choice = found[n - 1];
    return formatSet(await tools.setPartImage({ part, image_url: choice.url, source_page: choice.page || '' }));
  }

  m = /\b(?:find|search|get|look\s*for|show|fetch)\s+(?:me\s+)?(?:an?\s+|the\s+|some\s+)?(?:image|photo|picture|pic)s?\s*(?:of|for)?\s+(.+)/i.exec(raw);
  if (m) {
    const ref = strip(m[1], " .?!\"'");
    const [prod] = await actions.resolvePart(ref);
    const data = await tools.findPartImages({ query: prod ? cleanPartQuery(prod.name, prod.part_number) : ref });
    const label = prod ? prod.part_number || prod.sku : ref;
    await store.set(key, { candidates: data.candidates || [], part: label }, 3600);
    return formatImages(data, label);
  }
  return null;
}

// ── Actions ──────────────────────────────────────────────────────────────────
// In "strict" mode (the instant path used before the AI model) a command is only
// carried out when it is completely unambiguous; anything unclear is deferred.
class Defer extends Error {}
const PRONOUN_REF = /^(?:the\s+)?(?:first|second|third|last|previous|same|that|this|it|them|those|these|one)(?:\s+(?:one|part|item))?$/i;

function cleanRef(text, strict) {
  const ref = strip(text || '', " .?!,;:\"'");
  if (strict && (!ref || PRONOUN_REF.test(ref))) throw new Defer();
  return ref;
}

const pyStr = (value) => {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  return String(value);
};
const MONEY_CHANGES = ['price_kes', 'buying_price_usd'];

function formatAction(res, strict) {
  if (strict && res.error) throw new Defer();
  if (res.error) {
    let extra = '';
    if (res.matches) {
      extra = `\n${res.matches.map((m) => `  • ${m.name} — ${m.sku}${m.part_number ? ` · ${m.part_number}` : ''}`).join('\n')}`
        + '\nTell me which one (the SKU is the surest).';
    }
    return `${res.error}${extra}`;
  }
  if (res.message) return res.message;
  if ('before' in res && 'after' in res) {
    const word = { out_of_stock: 'OUT OF STOCK', low_stock: 'LOW', in_stock: 'in stock' }[res.stock_status] || '';
    return `Done — ${res.part} (${res.part_number || res.sku}): ${res.before} → ${res.after} on hand `
      + `(${signed(res.change)})${word ? ` · ${word}` : ''}.`;
  }
  if ('changed' in res) {
    const lines = [`Updated ${res.part} (${res.sku}):`];
    for (const [k, { from, to }] of Object.entries(res.changed)) {
      const show = MONEY_CHANGES.includes(k) ? py.floatStr : pyStr;
      lines.push(`  • ${k.replace(/_/g, ' ')}: ${show(from)} → ${show(to)}`);
    }
    return lines.join('\n');
  }
  if ('pi_number' in res && 'lines' in res) {
    return [
      `Created ${res.pi_number} for ${res.customer} — total ${kes(res.total_kes)} incl. VAT ${kes(res.vat_kes)}.`,
      ...res.lines.map((l) => `  • ${l.quantity} × ${l.part}`),
      ...(res.warnings || []).map((w) => `⚠ ${w}`),
      res.stock_note,
    ].join('\n');
  }
  if ('pi_number' in res) return `${res.pi_number}: ${res.from} → ${res.to}. ${res.note || ''}`.trim();
  if ('category' in res) return `Created category ${pyStr(res.letter)} — ${res.category}.`;
  if (res.created) {
    const opening = res.opening_stock !== undefined && res.opening_stock !== null ? ` Opening stock: ${res.opening_stock}.` : '';
    return `Added "${res.name}" (SKU ${res.sku})${res.price_kes ? ` at ${kes(res.price_kes)}` : ''}.${opening}`
      + (res.note ? ` ${res.note}` : '');
  }
  return 'Done.';
}

// Stock / price / category / invoice commands: a reply, or null.
async function actionCommands(raw, msg, userId, strict) {
  if (!userId) return null;
  const done = (result) => formatAction(result, strict);
  const ref = (text) => cleanRef(text, strict);
  const user_id = userId; // eslint-disable-line camelcase
  let m;

  // categories
  m = /^(?:please\s+)?(?:add|create|make|new)\s+(?:a\s+)?(?:new\s+)?categor(?:y|ies)\s*[:\-]?\s*(.+)$/i.exec(raw);
  if (m) return done(await actions.createCategory({ user_id, name: ref(m[1]) }));
  if (/^(?:show |list |what are (?:the |our )?)?(?:my |our |all )?categories[?!. ]*$/.test(msg)) {
    const data = await actions.listCategories();
    return `Categories:\n${data.categories.map((c) => `  ${c.letter} — ${c.name} (${c.parts} parts)`).join('\n')}`;
  }

  // new part
  m = /^(?:please\s+)?(?:add|create)\s+(?:a\s+)?(?:new\s+)?(?:product|part)\s+(.+)$/i.exec(raw);
  if (m) {
    const rest = m[1];
    const price = /(?:,|\s)\s*price\s*(?:of|is|:)?\s*(?:ksh|kes)?\s*([\d,]+(?:\.\d+)?)/i.exec(rest);
    const sku = /(?:,|\s)\s*sku\s*[:=]?\s*([A-Za-z0-9\-_]+)/i.exec(rest);
    const category = /(?:,|\s)\s*(?:in\s+)?category\s*[:=]?\s*([^,]+)/i.exec(rest);
    const [name] = rest.split(/\s*,|\s+price\b|\s+sku\b|\s+category\b|\s+in category\b/i);
    return done(await actions.addProduct({
      name: ref(name), sku: sku ? sku[1] : null, price_kes: price ? Number(price[1].replace(/,/g, '')) : 0,
      user_id, category: category ? ref(category[1]) : null,
    }));
  }

  // invoice status
  m = /\b(?:mark|set|change|make)\s+(?:proforma\s+|invoice\s+)?(?:pi[-\s]?)?(\d{1,6})\s+(?:as\s+|to\s+)?(draft|sent|accepted|paid|expired|void)\b/i.exec(raw);
  if (!m) {
    m = /\b(void|cancel)\s+(?:proforma\s+|invoice\s+)?(?:pi[-\s]?)?(\d{1,6})\b/i.exec(raw);
    if (m) return done(await actions.setInvoiceStatus({ user_id, pi_number: m[2], status: 'void' }));
  } else {
    return done(await actions.setInvoiceStatus({ user_id, pi_number: m[1], status: m[2] }));
  }

  // raise an invoice:  create invoice for ACME: 2 x part, 3 x part
  m = /^(?:please\s+)?(?:create|raise|make|generate|prepare|draft)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:proforma\s+)?(?:invoice|pi)\s+for\s+(.+?)\s*(?::|\bwith\b|\bof\b|\bfor the following\b|-)\s*(.+)$/i.exec(raw);
  if (m) {
    const customer = ref(m[1]);
    const items = [];
    for (const chunk of m[2].split(/\s*(?:,|;|\band\b|\n)\s*/)) {
      const one = /^\s*(\d+(?:\.\d+)?)\s*(?:x|×|units?|pcs|pieces)?\s*(?:of\s+)?(.+?)\s*$/i.exec(chunk);
      if (one && ref(one[2])) items.push({ part: ref(one[2]), quantity: Number(one[1]) });
    }
    if (!items.length) {
      return 'Tell me the parts and quantities, e.g. "create invoice for Acme Ltd: 2 x rubber sucker, 5 x solenoid valve".';
    }
    const discount = /(\d+(?:\.\d+)?)\s*%\s*discount/i.exec(raw);
    return done(await actions.createProformaInvoice({
      user_id, customer_name: customer, items, discount_pct: discount ? Number(discount[1]) : 0,
    }));
  }

  // price
  m = /\b(?:set|change|update|make)\s+(?:the\s+)?(buying\s+|usd\s+|cost\s+)?price\s+(?:of|for)\s+(.+?)\s+(?:to|at|=)\s*(?:ksh|kes|usd|\$)?\s*([\d,]+(?:\.\d+)?)\s*(usd|dollars?|\$)?\s*$/i.exec(raw);
  if (m) {
    const value = Number(m[3].replace(/,/g, ''));
    const field = m[1] || m[4] ? 'buying_price_usd' : 'price_kes';
    return done(await actions.updatePart({ user_id, part: ref(m[2]), [field]: value }));
  }

  // stock: set an exact count
  m = /\b(?:set|make|change|update)\s+(?:the\s+)?(?:stock|count|quantity|qty)?\s*(?:of\s+)?(.+?)\s+(?:stock\s+)?(?:to|=)\s*(\d+)\s*(?:units?|pcs|pieces)?\s*$/i.exec(raw);
  if (m && !/price|category|name/i.test(m[1])) {
    return done(await actions.adjustStock({ user_id, part: ref(m[1]), set_to: Number(m[2]) }));
  }
  m = /\b(?:we (?:counted|have)|stock of|count of)\s+(.+?)\s+(?:is|=|as)\s*(\d+)\b/i.exec(raw);
  if (m) return done(await actions.adjustStock({ user_id, part: ref(m[1]), set_to: Number(m[2]) }));

  // stock: add / receive
  m = /^(?:please\s+)?(?:add|put|receive[d]?|restock|got|stock up)\s+(\d+)\s*(?:units?|pcs|pieces|of)?\s*(?:of\s+|to\s+|for\s+|on\s+)?(.+)$/i.exec(raw);
  if (m) {
    const received = /^(?:please\s+)?(?:receive|restock|got|stock up)/i.test(raw);
    return done(await actions.adjustStock({
      user_id, part: ref(m[2].replace(/\s+(?:to|in|into)\s+stock$/i, '')), change: Number(m[1]),
      reason: received ? 'received' : 'correction',
    }));
  }
  // stock: remove
  m = /^(?:please\s+)?(?:remove|deduct|take out|take|subtract|minus|sold|used?)\s+(\d+)\s*(?:units?|pcs|pieces|of)?\s*(?:of\s+|from\s+)?(.+)$/i.exec(raw);
  if (m) {
    return done(await actions.adjustStock({
      user_id, part: ref(m[2].replace(/\s+from\s+stock$/i, '')), change: -Number(m[1]),
    }));
  }

  // history
  m = /\b(?:history|movements?)\s+(?:of|for)\s+(.+)$/i.exec(raw);
  if (m) {
    const data = await actions.getPartHistory({ part: ref(m[1]) });
    if (data.error) return done(data);
    if (!data.movements.length) return `No stock movements recorded for ${data.part} yet.`;
    return `Recent movements for ${data.part}:\n${data.movements.map((x) => (
      `  • ${x.when.slice(0, 16).replace('T', ' ')} · ${signed(x.change)} → ${x.after} · ${x.reason}${x.note ? ` · ${x.note}` : ''}`
    )).join('\n')}`;
  }

  // analytics / re-order list
  if (/re-?order list|what (?:should|do) (?:i|we) (?:re-?order|buy|order)|analytics|insights|fast(?:est)? movers?|best sellers?/.test(msg)
      && (!strict || msg.split(/\s+/).filter(Boolean).length <= 7)) {
    const d = await tools.inventoryInsights({ user_id });
    const k = d.kpis;
    const lines = [
      `Stock health: ${k.health_pct}% of ${k.parts} parts are in stock — ${k.low_stock} low, ${k.out_of_stock} out.`,
      `Last 4 weeks: ${py.grouped(k.moved_out_4w, 0)} units moved out, ${py.grouped(k.received_4w, 0)} received.`,
    ];
    if (d.movers.length) {
      lines.push('Fastest movers:');
      lines.push(...d.movers.slice(0, 5).map((x) => `  • ${x.name} — ${x.out_4w} out in 4 weeks, ${x.on_hand} left`));
    }
    if (d.radar.length) {
      lines.push('Re-order first:');
      lines.push(...d.radar.slice(0, 8).map((r) => `  • ${r.name} — ${r.on_hand} on hand (reorder at ${r.reorder_point})`
        + `${r.cover_days !== null ? `, ${r.cover_days} days of cover` : ''} → suggest ${r.suggested_qty}`));
    }
    return lines.join('\n');
  }
  return null;
}

async function runMock(message, userId = null, strict = false) {
  const raw = message.trim();
  const msg = raw.toLowerCase();

  if (['help', 'what can you do', 'capabilities'].some((w) => msg.includes(w))) return HELP_TEXT;
  if (/^(hi|hello|hey|hola|sasa|habari|morning|good morning|good afternoon|good evening)[!. ]*$/.test(msg)) {
    return 'Hi! I\'m in offline mode, so I answer from your live system data. Try "do we have rubber sucker?" '
      + 'or "what\'s running low?" — type "help" for more.';
  }
  if (['thank', 'thanks', 'cheers'].some((w) => msg.includes(w))) return "You're welcome!";

  const remember = /remember (?:that\s+)?(.+)/i.exec(raw);
  if (remember && userId) {
    const content = remember[1].trim();
    await tools.saveMemory({ user_id: userId, content });
    return `Got it, I'll remember: "${content}". It's saved, and a real AI model will use it in future conversations.`;
  }

  const actionReply = await actionCommands(raw, msg, userId, strict);
  if (actionReply !== null) return actionReply;
  const imageReply = await imageCommands(raw, userId);
  if (imageReply !== null) return imageReply;

  if (/out of stock|ran out|run out|sold out|zero stock/.test(msg)) {
    const data = await tools.listLowStock({ user_id: userId, kind: 'out' });
    if (!data.total) return 'Nothing is out of stock right now.';
    return `${data.total} part(s) are out of stock:\n${data.parts.map(line).join('\n')}`;
  }
  if (/low stock|running low|reorder|re-order|restock|running out|need(?:s)? (?:ordering|re-?stocking)/.test(msg)) {
    const data = await tools.listLowStock({ user_id: userId, kind: 'both', limit: 10 });
    if (!data.total) return 'Everything is comfortably stocked.';
    const shown = data.parts.length;
    const extra = data.total > shown
      ? `\n  …and ${data.total - shown} more. See them all on the Inventory page (filter: Low stock / Out of stock), `
        + 'or ask "what should I re-order first?" for the priority list.'
      : '';
    return `${data.total} part(s) are low or out of stock (lowest first):\n${data.parts.map(line).join('\n')}${extra}`;
  }

  if (/\b(stats?|statistics|dashboard|overview|summary|how are we doing)\b/.test(msg)) {
    const d = await tools.dashboardStats({ user_id: userId });
    const lines = [
      `Parts in the catalogue: ${d.parts_in_catalogue}`,
      `  • In stock: ${d.in_stock_parts}   • Low: ${d.low_stock_parts}   • Out: ${d.out_of_stock_parts}`,
      `Units on hand: ${py.grouped(d.total_units_on_hand, 0)}`,
    ];
    if ('total_stock_value_kes' in d) {
      lines.push(`Stock value (selling price): ${kes(d.total_stock_value_kes)}`);
      if (d.parts_without_a_selling_price) lines.push(`Parts with no selling price yet: ${d.parts_without_a_selling_price}`);
    }
    const invoices = Object.entries(d.proforma_invoices_by_status).map(([k, v]) => `${k} ${v}`).join(', ');
    lines.push(`Proforma invoices (${d.scope_of_proformas}): ${invoices || 'none yet'}`);
    return lines.join('\n');
  }

  if (/invoice|proforma|quote|quotation/.test(msg)) {
    const rows = (await tools.invoicesSummary({ user_id: userId })).recent_proforma_invoices;
    if (!rows.length) return 'No proforma invoices found yet.';
    return ['Recent proforma invoices:', ...rows.slice(0, 6).map((pi) => (
      `  • ${pi.pi_number} — ${pi.customer} — ${pi.status}${'total_kes' in pi ? ` — ${kes(pi.total_kes)}` : ''}`
    ))].join('\n');
  }

  if (msg.includes('payment')) {
    const data = await tools.paymentsSummary({ user_id: userId });
    if (data.error) return data.error;
    if (!data.breakdown.length) return `No payments recorded in the last ${data.days} days.`;
    return [`Payments in the last ${data.days} days:`, ...data.breakdown.map((r) => (
      `  • ${r.method} / ${r.status}: ${r.count} — ${kes(r.total_kes)}`
    ))].join('\n');
  }

  if (/\b(errors?|issues?|problems?|broken|data quality)\b/.test(msg)) {
    return (await tools.detectDataErrors()).issues.map((i) => `• ${i}`).join('\n');
  }
  if (msg.includes('alibaba')) {
    return "Alibaba search needs API credentials configured first (ALIBABA_APP_KEY/SECRET) — offline mode only reads your own system's data.";
  }
  if (msg.includes('google') || msg.includes('web search')) {
    return "Web search needs Google API credentials configured first (GOOGLE_SEARCH_API_KEY/CX) — offline mode only reads your own system's data.";
  }

  // everything else is a part search
  const query = strip(raw.replace(SEARCH_PREFIX, ''), " ?!.\"'");
  const inStock = /\bin stock\b|\bavailable\b/.test(msg);
  const data = await tools.searchProducts({ query: query || raw, user_id: userId, in_stock_only: inStock });
  if (data.results.length) return formatSearch(data, query || raw);
  return `I couldn't match "${raw}" to a part or a command. Try a part name or number `
    + '("sucker", "M2.184.1111"), or type "help" to see what I can do.';
}

const FAST_READS = [
  /^(?:(?:show|list|give me|what(?:'s| is| are)?|which)\s+)?(?:(?:all|the|my|our|me)\s+)*(?:parts?\s+|items?\s+)?(?:(?:that\s+)?(?:are\s+)?running\s+low|low(?:\s+(?:on\s+)?stock)?(?:\s+parts?)?|(?:that\s+)?need(?:s|ing)?\s+(?:re-?ordering|re-?stocking))$/,
  /^(?:(?:show|list|give me|what(?:'s| is| are)?|which)\s+)?(?:(?:all|the|my|our|me)\s+)*(?:parts?\s+|items?\s+)?(?:(?:that\s+)?(?:are\s+)?out\s+of\s+stock|sold\s+out)$/,
  /^(?:show\s+(?:me\s+)?(?:the\s+)?|give me\s+(?:the\s+)?)?(?:stats?|statistics|dashboard|overview|summary)(?:\s+please)?$/,
  /^(?:show\s+(?:me\s+)?|list\s+)?(?:the\s+)?(?:recent\s+|latest\s+)?(?:proforma\s+)?invoices$/,
];

const CREATE_PAYROLL = new RegExp('^(?:please |can you |could you )?(?:create|make|prepare|generate|produce|start|do)(?: me)?(?: a| the)?(?: new)?'
  + ' payroll(?: (?:for|of))?(?: the month of)?(?<month>[a-z0-9 \\-]*?)(?: please)?[.?!]?$');

// "Create the payroll for December" works even when no AI model is reachable.
async function payrollCommand(msg, userId) {
  const found = CREATE_PAYROLL.exec(msg.split(/\s+/).filter(Boolean).join(' '));
  if (!found) return null;
  try {
    payroll.parseMonth(found.groups.month);
  } catch (e) {
    if (e instanceof payroll.MonthError) return null;
    throw e;
  }
  const result = await payroll.createPayroll({ user_id: userId, month: found.groups.month });
  if (result.error) return String(result.error);
  const missing = result.no_day_rate_yet;
  return `Done. The ${result.month} payroll is saved as a draft with ${result.people} people. `
    + `Open it on the Payroll page (${result.open_in_app}), fill in days and leave, check the preview, then finalise.`
    + (missing.length ? ` No day rate or wage yet for ${missing.length} of them.` : '');
}

// The instant path: clear commands run straight against the database. Returns
// null when the request is open-ended, ambiguous or fails.
async function fastReply(message, userId) {
  const raw = (message || '').trim();
  if (!userId || !raw || [...raw].length > 400) return null;
  const msg = raw.toLowerCase();
  try {
    let reply = await payrollCommand(msg, userId);
    if (reply === null) reply = await actionCommands(raw, msg, userId, true);
    if (reply !== null) return reply;
    const plain = msg.replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(Boolean);
    if (plain.length <= 9 && FAST_READS.some((p) => p.test(plain.join(' ')))) return await runMock(raw, userId, true);
    return null;
  } catch (e) {
    if (e instanceof Defer) return null;
    throw e;
  }
}

module.exports = { runMock, fastReply, HELP_TEXT };
