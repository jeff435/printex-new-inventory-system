'use strict';
// The staff assistant, the public chat and their tools. The "AI model" is the
// stand-in in test/lib/fakeModel.js. Photo search is never run: it would send
// queries to outside services.
const crypto = require('crypto');
const PDFDocument = require('pdfkit');
const fakeModel = require('../lib/fakeModel');

const A = '/api/v1';

module.exports = async ({ step, set, vars, sql, stats }) => {
  const model = await fakeModel.start(8199);
  try {
    await run({ step, set, vars, sql, stats, model });
  } finally {
    model.close();
  }
};

async function run({ step, set, vars, sql, stats, model }) {
  const admin = 'super_admin';
  const director = 'director';
  const secretary = 'secretary';
  const databases = ['printex_py', 'printex_node'];
  const both = (query) => databases.map((d) => sql(d, query))[0];
  const check = (name, py, node) => {
    if (py === node) { stats.passed += 1; return; }
    stats.failed += 1;
    let at = 0;
    while (at < py.length && py[at] === node[at]) at += 1;
    console.log(`DIFF ${name}\n     py:   …${py.slice(Math.max(0, at - 150), at + 350)}\n     node: …${node.slice(Math.max(0, at - 150), at + 350)}`);
  };
  const same = (query) => check(`database: ${query}`, ...databases.map((d) => sql(d, query)));

  // New rows get their own ids and times on each copy; hide those only.
  const existing = new Set(both(`SELECT id FROM products UNION SELECT id FROM categories UNION SELECT id FROM users
    UNION SELECT id FROM branches UNION SELECT id FROM proforma_invoices`).split('\n'));
  const today = new Date().toISOString().slice(0, 10);
  const mask = (text) => text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => (existing.has(u) ? u : '<id>'))
    .replace(new RegExp(`${today}[T ]\\d\\d:\\d\\d(:\\d\\d(\\.\\d+)?)?(\\+00:00|Z)?`, 'g'), '<now>')
    .replace(/, \d\d:\d\d \(Nairobi\)/g, ', <time> (Nairobi)')
    .replace(/AI-[0-9a-f]{8}/g, 'AI-<hex>')
    // Grouped by status with no order, so the order differs between the two copies.
    .replace(/(Proforma invoices \([^)]*\): )([a-z]+ \d+(?:, [a-z]+ \d+)*)/g, (m, head, list) => head + list.split(', ').sort().join(', '));
  const sorted = (x) => (Array.isArray(x) ? x.map(sorted) : x && typeof x === 'object'
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted(x[k])])) : x);
  // A tool result written as JSON, however it was spaced.
  const canonical = (text) => {
    const m = /^(RESULT )?([[{][\s\S]*)$/.exec(text);
    if (!m) return text;
    try {
      return `${m[1] || ''}${JSON.stringify(sorted(JSON.parse(m[2])))}`;
    } catch {
      return text.includes('(truncated') ? `${m[1] || ''}<truncated result>` : text;
    }
  };
  const readable = (data) => mask(JSON.stringify(sorted(data), (k, v) => (typeof v === 'string' ? canonical(v) : v)));
  const compare = (name, pick = (d) => d) => async (py, node) => {
    if (py.status !== node.status) {
      return [`status py=${py.status} node=${node.status}`, `py: ${JSON.stringify(py.data).slice(0, 400)}`,
        `node: ${JSON.stringify(node.data).slice(0, 400)}`];
    }
    const [a, b] = [py, node].map((r) => readable(pick(r.data)));
    if (a === b) return [];
    let at = 0;
    while (at < a.length && a[at] === b[at]) at += 1;
    return [`py:   …${a.slice(Math.max(0, at - 150), at + 300)}`, `node: …${b.slice(Math.max(0, at - 150), at + 300)}`];
  };

  // ── Parts to work on ─────────────────────────────────────────────────────
  const branch = both('SELECT id FROM branches WHERE is_active ORDER BY name LIMIT 1');
  const picked = both(`SELECT p.id, p.sku, p.name FROM products p JOIN inventory_items i ON i.product_id = p.id AND i.branch_id = '${branch}'
    WHERE p.price_kes > 0 AND p.category_id IS NOT NULL AND length(p.name) > 8 ORDER BY p.sku LIMIT 3`)
    .split('\n').map((x) => { const [id, sku, ...name] = x.split('|'); return { id, sku, name: name.join('|') }; });
  const [one, two] = picked;
  both(`UPDATE inventory_items SET quantity_on_hand = 20, quantity_reserved = 0, reorder_point = 10, stock_status = 'IN_STOCK'
    WHERE product_id IN ('${one.id}', '${two.id}')`);
  both('UPDATE users SET phone = NULL');

  const sessions = new Map();
  const session = (key) => {
    if (!sessions.has(key)) sessions.set(key, crypto.randomUUID());
    return sessions.get(key);
  };
  const say = (as, message, provider = 'mock', opts = {}) => step(as, 'POST', `${A}/admin-ai`, {
    body: { message, provider, session_id: session(opts.session || `${as}-${provider}`) },
    name: opts.name || message.slice(0, 90), compare: compare(message),
  });
  // What each backend sent to the model last, apart from the tool list.
  const sent = (name) => {
    const [py, node] = ['py', 'node'].map((side) => {
      const body = model.log[side][model.log[side].length - 1];
      if (!body) return 'nothing sent';
      const { tools, ...rest } = body;
      return readable({ ...rest, tools: (tools || []).map((t) => t.function.name) });
    });
    check(`sent to the model: ${name}`, py, node);
  };

  await step('anon', 'GET', `${A}/admin-ai/providers`);
  await step(secretary, 'GET', `${A}/admin-ai/providers`);
  await step('anon', 'GET', '/health/ai', { name: 'no gemini key' });
  await step('anon', 'POST', `${A}/admin-ai`, { body: { message: 'hi' } });
  for (const body of [{}, { message: 5 }, { message: 'hi', provider: null }]) {
    await step(director, 'POST', `${A}/admin-ai`, { body, name: JSON.stringify(body) });
  }

  // ── Offline assistant: reading ───────────────────────────────────────────
  for (const as of [director, secretary]) {
    for (const message of ['hi', 'help', 'thanks', 'stats', 'invoices', 'issues', 'payments', 'categories',
      'what is running low?', 'out of stock', one.sku, `do we have ${one.name}?`, 'rubber sucker', 'valve',
      `price of ${two.name}`, 'solenoid valve in stock', 'zzzz qqqq', 'M2 184 1111', 'the', 'alibaba', 'google it',
      're-order list', `history of ${one.sku}`, 'use photo 2 for something']) {
      await say(as, message);
    }
  }
  await say(director, 'stats', 'nonsense', { name: 'unknown provider falls back' });
  await say(director, 'stats', 'xai', { name: 'unavailable xai' });
  await say(director, 'stats', 'gemini', { name: 'unavailable gemini' });
  await say(director, 'stats', 'ollama', { name: 'unavailable ollama' });

  // ── Offline assistant: doing ─────────────────────────────────────────────
  await say(director, 'create category Parity Things');
  await say(director, 'add category Parity Things');
  await say(director, 'categories', 'mock', { name: 'with the new one' });
  await say(director, 'add product Parity Widget, price 1500, category Parity Things');
  await say(director, 'add product Parity Gadget, price 99.5, sku PARITY-GADGET');
  await say(director, 'add product Parity Gizmo, price 10, category Nowhere');
  await say(secretary, `add 3 units of ${one.sku}`);
  await say(secretary, `receive 4 ${one.sku}`);
  await say(director, `remove 5 ${one.sku}`);
  await say(director, `remove 500 ${one.sku}`);
  await say(director, `set ${one.sku} to 40`);
  await say(director, `set ${one.sku} to 40`, 'mock', { name: 'unchanged' });
  await say(secretary, `we counted ${two.sku} is 12`);
  await say(director, `add 2000000 ${two.sku}`);
  await say(director, 'add 2 sucker', 'mock', { name: 'ambiguous' });
  await say(director, 'add 2 no such part anywhere');
  await say(director, `history of ${one.sku}`, 'mock', { name: 'after changes' });
  await say(secretary, `set price of ${one.sku} to 1750`);
  await say(director, `set price of ${one.sku} to 1750.5`);
  await say(director, `set buying price of ${one.sku} to 13`);
  await say(director, `set price of ${one.sku} to 20 usd`);
  await say(director, `create invoice for Parity Ltd: 2 x ${one.sku}, 1.5 x ${two.sku} and 30 x ${two.sku} 5% discount`);
  await say(director, 'create invoice for Parity Ltd with some things');
  await say(director, 'create invoice for Parity Ltd: 2 x sucker', 'mock', { name: 'ambiguous line' });
  await say(secretary, `raise invoice for Counter Sale: 1 x ${one.sku}`);
  const pi = (offset) => both(`SELECT pi_number FROM proforma_invoices ORDER BY pi_number DESC OFFSET ${offset} LIMIT 1`);
  const [mine, theirs] = [pi(1), pi(0)];
  await say(director, `mark ${mine} as paid`);
  await say(director, `mark ${mine} as sent`);
  await say(director, `mark ${mine} as paid`, 'mock', { name: 'paid after sent' });
  await say(director, `void ${mine}`);
  await say(secretary, `mark ${mine} as sent`, 'mock', { name: "someone else's" });
  await say(secretary, `mark ${theirs} as sent`);
  await say(director, 'mark PI-999999 as sent');
  await say(secretary, 'invoices', 'mock', { name: 'own only' });
  await say(director, 'stats', 'mock', { name: 'after' });
  await say(director, 'remember that I prefer Nairobi Hydraulics for seals');
  for (const url of ['http://127.0.0.1/x.jpg', 'http://localhost/x.jpg', 'http://169.254.169.254/x.jpg', 'http://10.0.0.5/x.jpg']) {
    await say(director, `set image ${url} for ${one.sku}`);
  }
  same(`SELECT quantity_on_hand, quantity_reserved, stock_status FROM inventory_items WHERE product_id IN ('${one.id}', '${two.id}') ORDER BY product_id, branch_id`);
  same(`SELECT product_id, quantity_delta, quantity_after, reason, note, user_id FROM stock_movements
    WHERE product_id IN ('${one.id}', '${two.id}') ORDER BY created_at`);
  same(`SELECT price_kes, buying_price_usd, needs_pricing FROM products WHERE id = '${one.id}'`);
  same(`SELECT sku, name, slug, part_number, price_kes, status, needs_pricing FROM products WHERE name LIKE 'Parity%' ORDER BY name`);
  same(`SELECT name, slug, sort_order FROM categories WHERE name LIKE 'Parity%'`);
  same(`SELECT pi_number, customer_name, status, subtotal_kes, discount_pct, tax_kes, total_kes, created_by_id
    FROM proforma_invoices ORDER BY pi_number`);
  same('SELECT user_id, content FROM admin_ai_memories ORDER BY created_at');

  // ── With a model ─────────────────────────────────────────────────────────
  // Python cannot save a part without a price (the database refuses it), so
  // the Node answer is the only successful one.
  const quick = (as, message, name) => say(as, message, 'groq', { name: name || message.slice(0, 90) });
  await quick(director, 'what should we do about the old stock?', 'open question');
  sent('open question, with the memory');
  await quick(director, `add 2 ${one.sku}`, 'instant command');
  await quick(director, 'add 2 to the first one', 'pronoun goes to the model');
  await quick(director, 'what is running low', 'instant read');
  await quick(director, 'show me the stats', 'instant stats');
  await quick(director, 'add 2 sucker', 'ambiguous goes to the model');
  sent('history so far');
  await quick(director, 'create the payroll for january', 'instant payroll');
  await quick(secretary, 'create the payroll for march', 'secretary cannot');
  await quick(director, 'make payroll for someday', 'not a month');

  let counter = 0;
  const tool = async (as, name, args, label) => {
    counter += 1;
    await say(as, `#tool ${name} ${typeof args === 'string' ? args : JSON.stringify(args)}`, 'groq',
      { session: `tool${counter}`, name: label || `${name} ${JSON.stringify(args).slice(0, 70)}` });
    sent(`${name} ${JSON.stringify(args).slice(0, 80)}`);
  };
  for (const as of [director, secretary]) {
    await tool(as, 'get_dashboard_stats', {});
    await tool(as, 'get_invoices_summary', { limit: 3 });
    await tool(as, 'get_payments_summary', {});
    await tool(as, 'search_products', { query: 'rubber sucker', limit: 3 });
    await tool(as, 'list_low_stock', { kind: 'out', limit: 3 });
    await tool(as, 'list_parts', { status: 'low', limit: 3 });
    await tool(as, 'get_part_history', { part: one.sku, limit: 3 });
    await tool(as, 'list_categories', {});
  }
  await tool(director, 'search_products', { query: one.sku, in_stock_only: true });
  await tool(director, 'search_products', { query: 'the' });
  await tool(director, 'search_products', { query: 'sucker zzzz', limit: 2 });
  await tool(director, 'detect_data_errors', {});
  await tool(director, 'search_alibaba', { query: 'seal' });
  await tool(director, 'search_google', { query: 'seal' });
  await tool(director, 'get_inventory_insights', {});
  await tool(director, 'list_parts', { category: 'A', limit: 2 });
  await tool(director, 'list_parts', { category: 'parity things' });
  await tool(director, 'list_parts', { category: 'no such' });
  await tool(director, 'list_parts', { query: 'parity', status: 'out_of_stock' });
  await tool(director, 'save_memory', { content: 'Round prices to the nearest 50' });
  await tool(director, 'update_part', { part: one.sku, name: `${one.name} (checked)`, reorder_point: 4 });
  // Python bug: changing a part's category crashes (it reads the old category
  // lazily). Node changes it; the same change is then made on the Python copy.
  await step(director, 'POST', `${A}/admin-ai`, {
    body: {
      provider: 'groq', session_id: session('category'),
      message: `#tool update_part ${JSON.stringify({ part: one.sku, category: 'Parity Things', description: 'Moved', short_description: 'Short' })}`,
    },
    name: 'update_part category (Python crashes)',
    compare: async (py, node) => (py.data.reply?.includes('greenlet_spawn') && node.data.reply?.includes('"done":true')
      ? [] : [`py: ${py.data.reply?.slice(0, 200)}`, `node: ${node.data.reply?.slice(0, 200)}`]),
  });
  sql('printex_py', `UPDATE products SET category_id = (SELECT id FROM categories WHERE name = 'Parity Things'),
    description = 'Moved', short_description = 'Short' WHERE id = '${one.id}'`);
  await tool(director, 'update_part', { part: one.sku, price_kes: 2000, buying_price_usd: 12.5, active: false });
  await tool(director, 'update_part', { part: one.sku, price_kes: -1 });
  await tool(director, 'update_part', { part: one.sku, category: 'No Such Category' });
  await tool(director, 'update_part', { part: one.sku });
  await tool(secretary, 'update_part', { part: one.sku, price_kes: 1 });
  await tool(secretary, 'update_part', { part: one.sku, active: true });
  await tool(director, 'adjust_stock', { part: two.sku, change: -1, note: 'Parity note' });
  await tool(director, 'adjust_stock', { part: two.sku, set_to: -4 });
  await tool(director, 'adjust_stock', { part: two.sku });
  await tool(director, 'adjust_stock', { part: two.sku, change: 5, reason: 'received' });
  await tool(director, 'add_product', { name: 'Parity Tool Part', price_kes: 10, part_number: 'PAR-1', initial_stock: 6, category: 'Parity Things' });
  await tool(director, 'add_product', { name: 'Parity Duplicate', price_kes: 10, part_number: 'par.1' });
  await tool(director, 'add_product', { name: '  ' });
  await tool(director, 'create_category', { name: 'Parity More (Category Z)' });
  await tool(director, 'create_proforma_invoice', { customer_name: 'Tool Customer', items: [{ part: one.sku, quantity: 2, unit_price_kes: 300 }], discount_pct: 10, notes: 'n' });
  await tool(director, 'create_proforma_invoice', { customer_name: '', items: [] });
  await tool(director, 'create_proforma_invoice', { customer_name: 'X', items: [{ part: one.sku, quantity: 0 }] });
  await tool(director, 'set_invoice_status', { pi_number: '1', status: 'sent' });
  await tool(director, 'set_part_image', { part: 'no such part anywhere', image_url: 'http://127.0.0.1/a.png' });
  await tool(director, 'set_part_image', { part: one.sku, image_url: 'file:///etc/passwd' });
  await tool(director, 'list_payrolls', {});
  await tool(director, 'get_payroll', { month: 'january' });
  await tool(director, 'get_payroll', { month: 'februar' });
  await tool(director, 'get_payroll', { month: 'nonsense' });
  await tool(director, 'create_payroll', { month: 'february' });
  await tool(director, 'create_payroll', { month: 'february' }, 'create_payroll twice');
  const person = both('SELECT name FROM payroll_employees ORDER BY sort_order LIMIT 1');
  await tool(director, 'set_payroll_person', { person, month: 'february', day_rate: 800, days_worked: 22, sundays: 1, overtime_hours: 6, overtime_rate: 200, extra_hours: 4, leave_days: 2, advance: 500 });
  await tool(director, 'set_payroll_person', { person: 'nobody at all', month: 'february', days_worked: 1 });
  await tool(director, 'set_payroll_person', { person, month: 'february' });
  await tool(director, 'set_payroll_person', { person, month: 'february', monthly_wage: 30000 });
  await tool(secretary, 'set_payroll_person', { person, month: 'february', days_worked: 1 });
  await tool(secretary, 'get_payroll', {});
  await tool(director, 'finalise_payroll', { month: 'february' });
  await tool(director, 'finalise_payroll', { month: 'february' }, 'finalise twice');
  await tool(director, 'set_payroll_person', { person, month: 'february', days_worked: 3 });
  await tool(director, 'no_such_tool', {});
  await tool(director, 'search_products', '{not json');

  same(`SELECT quantity_on_hand, reorder_point, stock_status FROM inventory_items WHERE product_id IN ('${one.id}', '${two.id}') ORDER BY product_id, branch_id`);
  same(`SELECT name, price_kes, buying_price_usd, status, description, short_description FROM products WHERE id = '${one.id}'`);
  same(`SELECT sku, name, part_number, price_kes, status FROM products WHERE name LIKE 'Parity%' ORDER BY name`);
  same(`SELECT period, status, finalised_by FROM payroll_runs ORDER BY period`);
  same(`SELECT period, employee_id, days_worked, sundays, ot_hours, ot_rate, et_hours, leave_days, advance, daily_rate, wages FROM payroll_entries ORDER BY period, employee_id`);
  same('SELECT content FROM admin_ai_memories ORDER BY created_at');

  // Failures from the model, and the loop limit.
  await quick(director, '#empty');
  await quick(director, '#loop', 'too many tool calls');
  for (const code of [400, 401, 429, 500]) {
    await say(director, `#status ${code}`, 'groq', { session: `fail${code}`, name: `model answers ${code}` });
  }
  await say(director, 'stats please, model', 'groq', { session: 'fail500', name: 'next turn after a failure' });
  sent('turn after a failure');
  // A long conversation is trimmed the same way.
  for (let n = 0; n < 20; n += 1) await say(director, `question ${n}`, 'groq', { session: 'long', name: `long ${n}` });
  sent('long conversation');
  const noSession = (d) => { const { session_id: id, ...rest } = d; return { ...rest, has_session: /^[0-9a-f-]{36}$/.test(id || '') }; };
  await step(director, 'POST', `${A}/admin-ai`, { body: { message: 'hi', provider: 'mock' }, name: 'new session', compare: compare('new session', noSession) });

  // ── Reading an invoice ───────────────────────────────────────────────────
  const pdf = await new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4' });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.fontSize(14).text('Supplier Invoice 77', 50, 50);
    doc.fontSize(11).text('Rubber sucker 35mm', 50, 100).text('2', 300, 100).text('150.00', 400, 100);
    doc.text('Control valve', 50, 120).text('1', 300, 120).text('2,400.50', 400, 120);
    doc.end();
  });
  const blank = await new Promise((resolve) => {
    const doc = new PDFDocument();
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.end();
  });
  // Python's PDF library is not installed (it is missing from requirements.txt),
  // so it answers 500 to every real PDF. The Node answers are checked here.
  const upload = (as, name, content, fields, label, expect) => step(as, 'POST', `${A}/admin-ai/extract-invoice`, {
    form: () => {
      const form = new FormData();
      if (content) form.append('file', new Blob([content], { type: 'application/pdf' }), name);
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      return form;
    },
    name: label,
    compare: expect ? async (py, node) => (py.status === 500 && node.status === expect[0] && expect[1](node.data)
      ? [] : [`expected py 500 and node ${expect[0]}, got py=${py.status} node=${node.status} ${JSON.stringify(node.data).slice(0, 300)}`])
      : compare(label),
  });
  const says = (text) => (d) => String(d.detail).startsWith(text);
  await upload('anon', 'a.pdf', pdf, {}, 'signed out');
  await upload(director, 'a.png', pdf, {}, 'not a pdf name');
  await upload(director, 'a.pdf', blank, {}, 'no text', [422, says('No readable text')]);
  await upload(director, 'a.pdf', 'not a pdf at all', {}, 'broken file', [400, says("Couldn't read that PDF:")]);
  await upload(director, 'a.pdf', pdf, { provider: 'mock' }, 'offline', [400, says('Reading an invoice')]);
  await upload(director, 'a.pdf', pdf, { provider: 'nonsense' }, 'unknown provider', [400, says('Reading an invoice')]);
  await upload(director, 'a.pdf', pdf, { provider: 'xai' }, 'unavailable xai', [503, says("xAI Grok isn't configured")]);
  await upload(secretary, 'A.PDF', pdf, {}, 'preview',
    [200, (d) => d.created === false && d.count === 2 && d.preview[0].name === fakeModel.INVOICE_PARTS[0].name]);
  const prompt = model.log.node[model.log.node.length - 1].messages[0].content;
  check('invoice text sent to the model, a row per line',
    'Supplier Invoice 77\nRubber sucker 35mm 2 150.00\nControl valve 1 2,400.50', prompt.split('INVOICE TEXT:\n')[1]);
  await upload(director, 'a.pdf', pdf, { auto_create: 'true' }, 'create the parts', [200, (d) => d.count === 2 && !d.errors.length]);
  check('parts created from the invoice', 'PARITY-INV-1|15000\nPARITY-INV-2|240050',
    sql('printex_node', "SELECT sku, price_kes FROM products WHERE sku LIKE 'PARITY-INV%' ORDER BY sku"));
  await upload(director, 'a.pdf', pdf, { auto_create: 'true' }, 'create them again', [200, (d) => d.count === 0 && d.errors.length === 2]);
  sql('printex_node', "DELETE FROM products WHERE sku LIKE 'PARITY-INV%'");

  // ── Public chat ──────────────────────────────────────────────────────────
  const chat = (message, key = 'a', label) => step('anon', 'POST', `${A}/chat`, {
    body: { message, session_id: session(`chat-${key}`) }, name: label || message.slice(0, 80), compare: compare(message),
  });
  for (const body of [{}, { message: '' }, { message: 'x'.repeat(1001) }, { message: 3 }]) {
    await step('anon', 'POST', `${A}/chat`, { body, name: JSON.stringify(body).slice(0, 40) });
  }
  await step('anon', 'POST', `${A}/chat`, { body: { message: 'hello', session_id: 'not-an-id' }, name: 'bad session id', compare: compare('bad id', noSession) });
  await chat('hello there');
  sent('chat greeting');
  const asks = [
    ['search_products', { query: 'sucker' }], ['search_products', { query: 'sucker', max_price: 500 }],
    ['search_products', { query: 'valve', category: 'valve' }], ['search_products', { query: 'zzzz' }],
    ['get_product_details', { product_id: one.id }], ['get_product_details', { product_id: one.id.toUpperCase().replace(/-/g, '') }],
    ['get_product_details', { product_id: 'nope' }], ['get_product_details', { product_id: '00000000-0000-0000-0000-000000000000' }],
    ['get_order_status', { order_number: 'PX-1', phone_number: '+254700000000' }], ['get_order_status', { order_number: 'PX-1' }],
    ['no_such_tool', {}], ['search_products', { nope: 1 }],
  ];
  for (let n = 0; n < asks.length; n += 1) {
    await chat(`#tool ${asks[n][0]} ${JSON.stringify(asks[n][1])}`, `t${n}`);
    sent(`chat ${asks[n][0]} ${JSON.stringify(asks[n][1])}`);
  }
  await chat('#empty', 'b');
  await chat('#loop', 'c', 'chat tool limit');
  await chat('#bad', 'd', 'broken tool call retried without tools');
  await chat('#status 429', 'e', 'quota used up');
  const failed = (d) => ({ detail: String(d.detail).split(':')[0] });
  await step('anon', 'POST', `${A}/chat`, { body: { message: '#status 500', session_id: session('chat-f') }, name: 'model down', compare: compare('model down', failed) });
  for (let n = 0; n < 17; n += 1) await chat(`message ${n}`, 'rate', `rate ${n}`);
  // Python can start the kept history in the middle of an exchange; Node always
  // starts it at a customer message.
  const [py, node] = ['py', 'node'].map((side) => {
    const [system, ...rest] = model.log[side][model.log[side].length - 1].messages;
    return readable([system, ...rest.slice(rest.findIndex((m) => m.role === 'user'))]);
  });
  check('sent to the model: long chat', py, node);
}
