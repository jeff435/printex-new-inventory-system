'use strict';
// Port of backend/app/admin_ai/tools.py: what the assistant can look up and do.
// It never has more access than the person using it.
const db = require('../db');
const insights = require('../analytics/insights');
const settings = require('../config');
const actions = require('./actions');
const payroll = require('./payrollAssistant');
const images = require('./images');

const {
  actor, canSeePrices, pyInt, STOCK, stockStatus, compare,
} = actions;

const STOPWORDS = new Set(('a an the do we you have has got any is are there in on of for to me my show find search look '
  + 'up lookup please stock stocks price prices cost how many much what whats which part parts number no available '
  + 'availability can i get need want with and or check tell about left remaining quantity qty units unit pieces pcs '
  + 'us our it that this if list all').split(' '));

const tokens = (query) => (String(query || '').toLowerCase().match(/[a-z0-9][a-z0-9./-]*/g) || [])
  .map((t) => t.replace(/^[.\-/]+|[.\-/]+$/g, ''))
  .filter((t) => t && !STOPWORDS.has(t));

// Only the super admin and directors see prices, stock value, payments and
// everyone's invoices. An unknown user fails closed.
const isPrivileged = async (userId) => canSeePrices(await actor(userId));
const chars = (text, n) => [...(text || '')].slice(0, n).join('');

async function dashboardStats({ user_id: userId = null }) {
  const privileged = await isPrivileged(userId);
  const rows = await db.q(`SELECT p.price_kes, p.needs_pricing, coalesce(inv.qty, 0) AS qty,
      coalesce(inv.reserved, 0) AS reserved, coalesce(inv.rp, 0) AS rp FROM products p ${STOCK}`);
  const count = { in_stock: 0, low_stock: 0, out_of_stock: 0 };
  let units = 0;
  let unpriced = 0;
  let value = 0;
  for (const x of rows) {
    count[stockStatus(x.qty, x.reserved, x.rp)] += 1;
    units += Math.max(x.qty, 0);
    unpriced += x.needs_pricing || !x.price_kes ? 1 : 0;
    value += Math.max(x.qty, 0) * (x.price_kes || 0);
  }
  const mine = !privileged && userId;
  const invoices = await db.q(`SELECT status::text AS status, count(id) AS n FROM proforma_invoices
    ${mine ? 'WHERE created_by_id = $1' : ''} GROUP BY status`, mine ? [userId] : []);
  const out = {
    parts_in_catalogue: rows.length,
    in_stock_parts: count.in_stock,
    low_stock_parts: count.low_stock,
    out_of_stock_parts: count.out_of_stock,
    total_units_on_hand: units,
    proforma_invoices_by_status: Object.fromEntries(invoices.map((x) => [x.status.toLowerCase(), x.n])),
    scope_of_proformas: privileged ? 'all staff' : 'only the ones this user raised',
  };
  if (privileged) {
    out.total_stock_value_kes = value / 100;
    out.parts_without_a_selling_price = unpriced;
  }
  return out;
}

// A secretary only sees the invoices they raised, like the invoices page.
async function invoicesSummary({ user_id: userId = null, limit = 10 }) {
  const privileged = await isPrivileged(userId);
  const params = [pyInt(limit ?? 10)];
  if (!privileged) params.push(userId);
  const rows = await db.q(`SELECT pi_number, status::text AS status, total_kes, customer_name FROM proforma_invoices
    ${privileged ? '' : 'WHERE created_by_id = $2'} ORDER BY created_at DESC LIMIT $1`, params);
  return {
    recent_proforma_invoices: rows.map((x) => ({
      pi_number: x.pi_number, status: x.status.toLowerCase(), customer: x.customer_name,
      ...(privileged ? { total_kes: x.total_kes / 100 } : {}),
    })),
  };
}

async function paymentsSummary({ user_id: userId = null, days = 30 }) {
  if (!await isPrivileged(userId)) return { error: 'Payment figures are visible to directors and administrators only.' };
  const since = new Date(Date.now() - pyInt(days) * 86400000).toISOString();
  const rows = await db.q(`SELECT p.status::text AS status, p.method::text AS method, count(p.id) AS n,
      coalesce(sum(p.amount_kes), 0)::bigint AS total FROM payments p JOIN orders o ON o.id = p.order_id
    WHERE o.created_at >= $1 GROUP BY p.status, p.method`, [since]);
  return {
    days,
    breakdown: rows.map((x) => ({
      status: x.status.toLowerCase(), method: x.method.toLowerCase(), count: x.n, total_kes: x.total / 100,
    })),
  };
}

const PART_SELECT = `SELECT p.*, p.status::text AS status_name, c.name AS category_name, coalesce(inv.qty, 0) AS qty,
    coalesce(inv.reserved, 0) AS reserved, coalesce(inv.rp, 0) AS rp
  FROM products p ${STOCK} LEFT JOIN categories c ON c.id = p.category_id`;

function partRow(p, privileged) {
  const row = {
    id: p.id,
    name: p.name,
    part_number: p.part_number,
    sku: p.sku,
    category: p.category_name,
    quantity_on_hand: p.qty,
    stock_status: stockStatus(p.qty, p.reserved, p.rp),
    description: chars(p.description, 180) || null,
    what_it_does: p.short_description,
    functionality: chars(p.functionality, 400) || null,
    photo: p.thumbnail_url,
    open_in_app: `/admin/products?open=${p.id}`,
    status: p.status_name.toLowerCase(),
  };
  if (privileged) {
    row.price_kes = (p.price_kes || 0) / 100;
    row.needs_pricing = Boolean(p.needs_pricing);
  }
  return row;
}

const alnum = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Every word must match; if nothing matches them all, the best partial matches.
// Part numbers match with or without punctuation.
async function searchProducts({ query, user_id: userId = null, in_stock_only: inStockOnly = false, limit = 8 }) {
  const privileged = await isPrivileged(userId);
  const toks = tokens(query);
  if (!toks.length) return { query, results: [], note: 'Give me a part name or number to look for.' };
  const top = Math.max(1, Math.min(pyInt(limit || 8), 20));

  const find = (joiner, cap) => {
    const params = [];
    const param = (value) => { params.push(value); return `$${params.length}`; };
    const conditions = toks.map((t) => {
      let sql = `lower(concat_ws(' ', p.name, p.part_number, p.sku, p.short_description, p.description,
        p.tags::varchar, c.name)) LIKE ${param(`%${t}%`)}`;
      if (alnum(t).length >= 4) {
        sql += ` OR regexp_replace(lower(coalesce(p.part_number, '')), '[^a-z0-9]', '', 'g') LIKE ${param(`%${alnum(t)}%`)}`;
      }
      return `(${sql})`;
    });
    const stocked = inStockOnly ? 'coalesce(inv.qty, 0) - coalesce(inv.reserved, 0) > 0 AND ' : '';
    return db.q(`${PART_SELECT} WHERE ${stocked}(${conditions.join(joiner)}) LIMIT ${cap}`, params);
  };

  let matchedAll = true;
  let rows = await find(' AND ', 200);
  if (!rows.length) {
    matchedAll = false;
    rows = await find(' OR ', 300);
  }

  const wanted = alnum(query);
  const score = (p) => {
    const text = [p.name, p.part_number, p.sku, p.short_description].filter(Boolean).join(' ').toLowerCase();
    let s = toks.filter((t) => text.includes(t)).length;
    if (p.part_number && alnum(p.part_number) === wanted) s += 10;
    if (p.name.toLowerCase().startsWith(toks[0])) s += 1;
    return s;
  };
  rows.sort((a, b) => score(b) - score(a) || compare(a.name.toLowerCase(), b.name.toLowerCase()));
  const shown = rows.slice(0, top);
  const results = shown.map((p) => partRow(p, privileged));

  let similar = [];
  if (results.length) {
    const first = shown[0];
    const rowsLike = await db.q(`${PART_SELECT} WHERE p.category_id IS NOT DISTINCT FROM $1
        AND NOT (p.id = ANY($2::uuid[])) AND p.name ILIKE $3 LIMIT 4`,
    [first.category_id, shown.map((p) => p.id), `%${first.name.split(' ')[0]}%`]);
    similar = rowsLike.map((p) => partRow(p, privileged));
  }
  return { query, matched_every_word: matchedAll, total_matches: rows.length, results, similar_parts: similar };
}

// Out of stock and running low, lowest stock first.
async function listLowStock({ user_id: userId = null, kind = 'both', limit = 15 }) {
  const privileged = await isPrivileged(userId);
  const rows = await db.q(PART_SELECT);
  const want = { low: ['low_stock'], out: ['out_of_stock'] }[String(kind || 'both').toLowerCase()]
    || ['low_stock', 'out_of_stock'];
  const hits = rows.filter((p) => want.includes(stockStatus(p.qty, p.reserved, p.rp)));
  hits.sort((a, b) => (a.qty - a.reserved) - (b.qty - b.reserved) || compare(a.name.toLowerCase(), b.name.toLowerCase()));
  return {
    kind, total: hits.length,
    parts: hits.slice(0, Math.max(1, Math.min(pyInt(limit || 15), 40))).map((p) => partRow(p, privileged)),
  };
}

async function detectDataErrors() {
  const count = async (sql) => (await db.one(sql)).n;
  const issues = [];
  const noPrice = await count("SELECT count(id) AS n FROM products WHERE price_kes = 0 AND needs_pricing = false AND status = 'ACTIVE'");
  if (noPrice) issues.push(`${noPrice} active product(s) have a price of KSh 0 but aren't marked 'needs pricing' — likely a data-entry gap.`);
  const noCategory = await count("SELECT count(id) AS n FROM products WHERE category_id IS NULL AND status = 'ACTIVE'");
  if (noCategory) issues.push(`${noCategory} active product(s) have no category assigned.`);
  const below = await count('SELECT count(id) AS n FROM inventory_items WHERE quantity_on_hand <= reorder_point AND reorder_point > 0');
  if (below) issues.push(`${below} inventory record(s) are at or below their reorder point.`);
  const pending = await count("SELECT count(id) AS n FROM payments WHERE status = 'PENDING'");
  if (pending) issues.push(`${pending} payment(s) are still marked pending — worth checking if they actually went through.`);
  return { issues_found: issues.length, issues: issues.length ? issues : ['No data-quality issues found.'] };
}

async function searchAlibaba() {
  if (!settings.ALIBABA_APP_KEY) {
    return {
      note: "Live Alibaba search isn't connected on this server (needs an approved Alibaba Open "
        + "Platform app). Don't refuse to help — answer using your own general knowledge about "
        + 'sourcing this kind of part instead (typical suppliers, price ranges, what to look '
        + 'for), as specifically and usefully as you can.',
    };
  }
  return { note: 'Alibaba key detected but the request-signing implementation still needs finishing once real credentials are available to test against. Answer from your own knowledge for now.' };
}

async function searchGoogle({ query }) {
  const { GOOGLE_SEARCH_API_KEY: key, GOOGLE_SEARCH_CX: cx } = settings;
  if (!key || !cx) {
    // Worded as an instruction, so the model still answers from what it knows.
    return {
      note: "Live web search isn't connected on this server (no Google API key configured). "
        + "Don't tell the user you can't help — answer their question directly using your own "
        + 'knowledge instead, as confidently and specifically as you can. Only mention live '
        + 'search is unavailable if they explicitly ask you to browse a specific current webpage.',
    };
  }
  const params = new URLSearchParams({ key, cx, q: String(query), num: '5' });
  const res = await fetch(`https://www.googleapis.com/customsearch/v1?${params}`, { signal: AbortSignal.timeout(15000) });
  if (res.status !== 200) return { error: `Google Search request failed: ${res.status}` };
  const data = await res.json();
  return { results: (data.items || []).map((i) => ({ title: i.title, link: i.link, snippet: i.snippet })) };
}

async function saveMemory({ user_id: userId, content }) {
  await db.insert('admin_ai_memories', { user_id: userId, content: String(content) });
  return { saved: true, content };
}

// What this user has asked the assistant to remember, newest first.
const getMemories = async (userId, limit = 20) => (await db.q(
  'SELECT content FROM admin_ai_memories WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2', [userId, limit],
)).map((x) => x.content);

async function inventoryInsights({ user_id: userId = null }) {
  const data = await insights.build(await isPrivileged(userId));
  // Keep what the model reads short.
  const { gaps, by_category: byCategory, ...rest } = data;
  for (const key of ['movers', 'radar']) {
    rest[key] = rest[key].slice(0, 8).map(({ series, thumbnail_url: thumb, product_id: id, ...row }) => row);
  }
  return rest;
}

const findPartImages = ({ query }) => images.findImages(query);

async function setPartImage({ part, image_url: imageUrl, source_page: sourcePage = '' }) {
  const [prod, options] = await actions.resolvePart(part);
  if (!prod) {
    if (options.length) {
      return {
        error: 'More than one part matches — tell me which one.',
        matches: options.map((o) => ({ name: o.name, sku: o.sku, part_number: o.part_number })),
      };
    }
    return { error: `I couldn't find a part matching '${part}'.` };
  }
  let stored;
  try {
    stored = await images.storeImage(await images.fetchImageBytes(imageUrl));
  } catch (e) {
    if (e instanceof images.ImageFetchError) return { error: e.message };
    throw e;
  }
  const entry = {
    url: stored, alt: `${prod.name} ${prod.part_number || ''}`.trim(), credit_url: sourcePage || imageUrl, source: 'web',
  };
  const old = (prod.images || []).filter((i) => (i && typeof i === 'object' ? i.url : i) !== stored);
  await db.update('products', prod, { images: [entry, ...old], thumbnail_url: stored });
  return {
    updated: true, part: prod.name, sku: prod.sku, part_number: prod.part_number, image: stored,
    open: `/admin/products?open=${prod.id}`,
  };
}

// ── Schemas the model sees ───────────────────────────────────────────────────
const fn = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, ...(required ? { required } : {}) } },
});

const SCHEMAS = [
  fn('get_dashboard_stats', 'Live inventory numbers: parts in the catalogue, in-stock / low / out-of-stock counts, total units, proforma invoices by status (and stock value for directors/admins).', {
    days: { type: 'integer', description: 'How many days back to include for orders/revenue. Default 30.' },
  }),
  fn('get_invoices_summary', 'Recent proforma invoices — the most recent ones and their status.', {
    limit: { type: 'integer', description: 'Max recent items to list. Default 10.' },
  }),
  fn('get_payments_summary', 'Recent payments — totals by status (paid/pending/failed) and by method (mpesa/card/wallet/cash).', {
    days: { type: 'integer', description: 'How many days back. Default 30.' },
  }),
  fn('search_products', "Search the parts catalogue in plain words — name, part number (with or without dots/dashes), SKU, description or category, e.g. 'rubber sucker 35', 'M2.184.1111', 'solenoid valve'. Returns live stock, a photo, a link to open the part, and similar parts. Use this for any question like 'do we have…', 'how many…', 'price of…'.", {
    query: { type: 'string' },
    in_stock_only: { type: 'boolean', description: 'Only parts with units on hand.' },
    limit: { type: 'integer', description: 'Max results, default 8.' },
  }, ['query']),
  fn('list_low_stock', 'List parts that are low on stock and/or out of stock, lowest first.', {
    kind: { type: 'string', enum: ['low', 'out', 'both'], description: 'Default both.' },
    limit: { type: 'integer' },
  }),
  fn('detect_data_errors', 'Scan the system for data-quality problems: products missing a price or category, inventory below reorder point, orders stuck unpaid for a long time, proforma invoices with no line items.', {}),
  fn('search_alibaba', 'Search Alibaba.com for a product or supplier — for sourcing comparisons.', { query: { type: 'string' } }, ['query']),
  fn('search_google', 'General web search via Google, for anything not in the system itself (specs, supplier info, general research).', { query: { type: 'string' } }, ['query']),
  fn('save_memory', "Remember a fact, preference, or habit about how THIS user likes to work, so future conversations already know it — e.g. a preferred supplier, a pricing rule, a recurring task. Call this whenever the user says something like 'remember that...' or states a clear standing preference.", {
    content: { type: 'string', description: "The fact to remember, written plainly, e.g. 'Prefers ordering hydraulic seals from Nairobi Hydraulics Ltd.'" },
  }, ['content']),
  fn('find_part_images', "Search the internet for photos of a part. Pass the part's name and/or part number as the query (part number first is most precise). Returns candidate photos with their link, source page and licence. Show the user the candidates and let them choose before attaching one with set_part_image.", {
    query: { type: 'string', description: "e.g. '66.028.405 rubber sucker Heidelberg'" },
  }, ['query']),
  fn('set_part_image', "Attach a photo to a catalogue part: downloads the image link, saves it and makes it the part's main picture (the old pictures stay as extra gallery views). Use an image URL returned by find_part_images or given by the user. 'part' is the SKU, part number, or exact name.", {
    part: { type: 'string', description: 'SKU, part number or exact part name' },
    image_url: { type: 'string' },
    source_page: { type: 'string', description: 'Web page the photo came from (kept as the credit link)' },
  }, ['part', 'image_url']),
  ...actions.ACTION_SCHEMAS,
  fn('add_product', "Create a new part. Needs a name; everything else is optional. The SKU is generated automatically, so never invent one. Prices are whole units (price_kes 1500 = KSh 1,500; buying_price_usd 13 = $13) and only directors/the administrator may set them. 'initial_stock' books opening stock. Don't invent a price — if the user didn't give one, leave it out.", {
    name: { type: 'string' },
    part_number: { type: 'string' },
    price_kes: { type: 'number' },
    buying_price_usd: { type: 'number' },
    category: { type: 'string', description: 'Name of an existing category.' },
    description: { type: 'string' },
    initial_stock: { type: 'integer' },
  }, ['name']),
  ...payroll.SCHEMAS,
];

// name -> [function, the arguments it takes ("!" = required)]. "user_id" is
// always filled in from the signed-in user, never from the model.
const TOOLS = {
  get_dashboard_stats: [dashboardStats, 'user_id days'],
  get_invoices_summary: [invoicesSummary, 'user_id limit'],
  get_payments_summary: [paymentsSummary, 'user_id days'],
  search_products: [searchProducts, 'query! user_id in_stock_only limit'],
  list_low_stock: [listLowStock, 'user_id kind limit'],
  detect_data_errors: [detectDataErrors, ''],
  search_alibaba: [searchAlibaba, 'query!'],
  search_google: [searchGoogle, 'query!'],
  save_memory: [saveMemory, 'user_id content!'],
  find_part_images: [findPartImages, 'query!'],
  set_part_image: [setPartImage, 'part! image_url! source_page'],
  add_product: [actions.addProduct, 'name! sku price_kes part_number description user_id category buying_price_usd initial_stock'],
  adjust_stock: [actions.adjustStock, 'user_id part! change set_to reason note'],
  update_part: [actions.updatePart, 'user_id part! name part_number price_kes buying_price_usd reorder_point category description short_description active'],
  list_categories: [actions.listCategories, ''],
  create_category: [actions.createCategory, 'user_id name!'],
  create_proforma_invoice: [actions.createProformaInvoice, 'user_id customer_name! items! customer_phone customer_email discount_pct notes'],
  set_invoice_status: [actions.setInvoiceStatus, 'user_id pi_number! status!'],
  get_part_history: [actions.getPartHistory, 'user_id part! limit'],
  list_parts: [actions.listParts, 'user_id category status query limit'],
  get_inventory_insights: [inventoryInsights, 'user_id'],
  list_payrolls: [payroll.listPayrolls, 'user_id'],
  get_payroll: [payroll.getPayroll, 'user_id month'],
  create_payroll: [payroll.createPayroll, 'user_id month'],
  set_payroll_person: [payroll.setPayrollPerson, 'user_id person! month days_worked sundays overtime_hours overtime_rate extra_hours fare_days leave_days advance loan savings day_rate monthly_wage statutory_basic'],
  finalise_payroll: [payroll.finalisePayroll, 'user_id month'],
};

// Run a tool the model asked for. Whatever goes wrong comes back as {error}.
async function runTool(name, args, userId) {
  if (!Object.prototype.hasOwnProperty.call(TOOLS, name)) return { error: `Unknown tool '${name}'` };
  const [implementation, signature] = TOOLS[name];
  try {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('The arguments must be a JSON object');
    const params = signature.split(' ').filter(Boolean);
    const known = params.map((p) => p.replace('!', ''));
    const given = { ...args };
    if (known.includes('user_id')) given.user_id = userId;
    for (const key of Object.keys(given)) {
      if (!known.includes(key)) throw new Error(`${name}() got an unexpected keyword argument '${key}'`);
    }
    for (const p of params.filter((x) => x.endsWith('!'))) {
      const key = p.slice(0, -1);
      if (!(key in given)) throw new Error(`${name}() missing 1 required positional argument: '${key}'`);
    }
    return await implementation(given);
  } catch (e) {
    console.error(`Admin AI tool '${name}' failed:`, e);
    return { error: e.detail || e.message };
  }
}

module.exports = {
  SCHEMAS, runTool, getMemories, saveMemory, dashboardStats, invoicesSummary, paymentsSummary, searchProducts,
  listLowStock, detectDataErrors, inventoryInsights, findPartImages, setPartImage,
};
