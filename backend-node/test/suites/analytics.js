'use strict';
// The analytics pages and their downloads.
const file = require('../lib/documents');

const A = '/api/v1/analytics';
const SHEETS = ['■', 'n']; // the demand legend squares are shapes in Node, a dingbat "n" in Python
const MINUS = ['−', '–']; // printed as an en dash in Node

module.exports = async ({ step, sql }) => {
  const admin = 'super_admin';
  const director = 'director';
  const secretary = 'secretary';
  const both = (query) => ['printex_py', 'printex_node'].map((d) => sql(d, query))[0];

  // Python stamps these with the moment of each request.
  const STAMPS = ['generated_at'];
  const get = (as, path, opts) => step(as, 'GET', `${A}${path}`, opts);
  const everyone = async (path, opts) => {
    for (const as of [admin, secretary]) await get(as, path, opts);
    await get('anon', path);
  };

  // ── The same extra history on both copies ────────────────────────────────
  const parts = both('SELECT id FROM products WHERE price_kes > 0 ORDER BY sku LIMIT 6').split('\n');
  const branch = both('SELECT id FROM branches WHERE is_active ORDER BY name LIMIT 1');
  const moves = [
    [parts[0], -3, 'SALE', 2], [parts[0], 2, 'RETURN', 5], [parts[1], -4, 'DAMAGE', 9], [parts[1], 25, 'GOODS_RECEIVED', 12],
    [parts[2], -7, 'SALE', 16], [parts[2], -2, 'SALE', 23], [parts[3], 6, 'STOCK_TAKE', 30], [parts[4], -5, 'STOCK_TAKE', 45],
    [parts[5], 40, 'GOODS_RECEIVED', 80], [parts[3], -9, 'SALE', 200],
  ];
  moves.forEach(([product, delta, reason, days], i) => both(`INSERT INTO stock_movements
    (id, product_id, branch_id, quantity_delta, quantity_after, reason, note, created_at, updated_at)
    VALUES ('00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}', '${product}', '${branch}', ${delta}, 10,
      '${reason}', 'parity ${i}', date_trunc('day', now()) - interval '${days} days' + interval '09:30:15.5',
      date_trunc('day', now()))`));
  // Some invoices paid, converted, accepted and expired, and one service line.
  const invoices = both('SELECT id FROM proforma_invoices ORDER BY pi_number LIMIT 16').split('\n');
  invoices.forEach((id, i) => both(`UPDATE proforma_invoices SET status = '${['PAID', 'PAID', 'CONVERTED', 'ACCEPTED', 'EXPIRED', 'SENT', 'PAID', 'DRAFT'][i % 8]}' WHERE id = '${id}'`));
  both(`UPDATE proforma_invoice_items SET kind = 'SERVICE' WHERE id IN
    (SELECT id FROM proforma_invoice_items ORDER BY id LIMIT 7)`);
  both(`UPDATE inventory_items SET quantity_on_hand = 500, stock_status = 'IN_STOCK'
    WHERE product_id = '${parts[0]}' AND branch_id = '${branch}'`);
  both(`INSERT INTO expenses (id, category, description, amount, incurred_at, created_at, updated_at)
    VALUES ('00000000-0000-4000-8000-000000000100', 'OTHER', 'parity rent', 15250.75, now() - interval '3 days', now(), now())`);

  // ── Exchange rate ────────────────────────────────────────────────────────
  await get(director, '/exchange-rate', { ignore: ['updated_at'] });
  await get(secretary, '/exchange-rate');
  await get('anon', '/exchange-rate');
  for (const body of [{}, { rate: 0 }, { rate: -1 }, { rate: 10000.01 }, { rate: 'abc' }, { rate: null }]) {
    await step(director, 'PUT', `${A}/exchange-rate`, { body, name: JSON.stringify(body) });
  }
  await step(secretary, 'PUT', `${A}/exchange-rate`, { body: { rate: 129 } });
  await step(director, 'PUT', `${A}/exchange-rate`, { body: { rate: '129.456' }, name: 'rounded' });
  await get(director, '/exchange-rate', { ignore: ['updated_at'], name: 'after' });

  // ── Dashboard and summary ────────────────────────────────────────────────
  for (const as of [admin, director, secretary]) await get(as, '/dashboard', { ignore: STAMPS });
  await get(admin, '/dashboard?months=1', { ignore: STAMPS });
  await get(admin, '/dashboard?months=24', { ignore: STAMPS });
  await get(admin, '/dashboard?months=0');
  await get(admin, '/dashboard?months=25');
  await get('anon', '/dashboard');

  const day = (back) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
  const RANGES = [
    '', `?start=${day(31)}`, `?start=${day(31)}T00:00:00.000Z&end=${day(10)}T23:59:59.999Z`,
    `?start=${day(60)}T10:20:30%2B03:00`, `?end=${day(8)}T12:00`, `?start=${day(5000)}&end=${day(4000)}`,
  ];
  for (const range of RANGES) await get(director, `/summary${range}`);
  await get(director, '/summary?start=yesterday');
  await get(director, '/summary?start=');
  await get(secretary, '/summary');
  await get(director, '/summary/pdf', file('summary-pdf', { ignore: MINUS }));
  await get(director, `/summary/pdf?start=${day(31)}&end=${day(1)}`, file('summary-period-pdf', { ignore: MINUS }));
  await get(director, '/export/excel', file('analytics-xlsx'));
  await get(director, `/export/excel?start=${day(15)}`, file('analytics-period-xlsx'));
  await get(secretary, '/export/excel');

  // ── Ledger, top parts, goods received, stock value ───────────────────────
  await get(director, '/stock-movements');
  await get(director, `/stock-movements?product_id=${parts[0]}&branch_id=${branch}&reason=sale`);
  await get(director, `/stock-movements?start=${day(20)}&limit=5`);
  await get(director, '/stock-movements?limit=1001');
  await get(director, '/stock-movements?reason=nonsense');
  await get(secretary, '/stock-movements');
  await get(director, '/top-parts');
  await get(director, `/top-parts?limit=3&start=${day(40)}`);
  await get(director, '/top-parts?limit=101');
  await get(director, '/goods-received');
  await get(director, `/goods-received?start=${day(40)}&limit=2`);
  await get(director, '/goods-received/export/excel', file('goods-received-xlsx'));
  await get(director, '/goods-received/pdf', file('goods-received-pdf'));
  await get(director, `/goods-received/export/excel?start=${day(0)}&end=${day(0)}`, file('goods-received-empty-xlsx'));
  await get(director, `/goods-received/pdf?start=${day(5000)}&end=${day(4000)}`, file('goods-received-empty-pdf'));
  await get(secretary, '/goods-received/pdf');
  await get(director, '/stock-value');
  await get(director, '/stock-value/export/excel', file('stock-value-xlsx'));
  await get(director, '/stock-value/pdf', file('stock-value-pdf'));
  await get(secretary, '/stock-value');

  // ── Customer purchases and demand ────────────────────────────────────────
  await get(director, '/customer-purchases');
  await get(director, `/customer-purchases?start=${day(60)}&limit=3`);
  await get(director, '/customer-purchases/export/excel', file('customer-purchases-xlsx'));
  await get(director, '/customer-purchases/pdf', file('customer-purchases-pdf'));
  await get(director, `/customer-purchases/pdf?end=${day(5000)}`, file('customer-purchases-empty-pdf'));
  await get(secretary, '/customer-purchases');
  await get(director, '/demand');
  await get(director, '/demand?paid_only=true&top=5');
  await get(director, `/demand?start=${day(90)}&end=${day(1)}&top=50`);
  await get(director, `/demand?start=${day(0)}&end=${day(0)}`, { name: 'nothing' });
  await get(director, '/demand?top=4');
  await get(director, '/demand?paid_only=maybe');
  await get(secretary, '/demand');
  await get(director, '/demand/excel', file('demand-xlsx'));
  await get(director, '/demand/pdf', file('demand-pdf', { ignore: SHEETS }));
  await get(director, `/demand/excel?paid_only=true&start=${day(200)}`, file('demand-paid-xlsx'));
  await get(director, `/demand/pdf?paid_only=true&start=${day(200)}`, file('demand-paid-pdf', { ignore: SHEETS }));
  await get(secretary, '/demand/pdf');

  // ── Inventory panel, stock lists and charts ──────────────────────────────
  await everyone('/inventory-insights', { ignore: STAMPS });
  await get(admin, `/inventory-insights?branch_id=${branch}`, { ignore: STAMPS });
  for (const field of ['price', 'cost', 'part_number']) {
    await get(admin, `/missing-details/pdf?field=${field}`, file(`missing-${field}-pdf`));
    await get(secretary, `/missing-details/pdf?field=${field}`, file(`missing-${field}-secretary-pdf`));
  }
  await get(admin, '/missing-details/pdf?field=price&in_stock=true&search=a', file('missing-filtered-pdf'));
  await get(admin, '/missing-details/pdf?field=price&search=zzzzzz', file('missing-none-pdf'));
  await get(admin, '/missing-details/pdf');
  await get(admin, '/missing-details/pdf?field=name');
  await get('anon', '/missing-details/pdf?field=price');

  await everyone('/stock-status', { ignore: STAMPS });
  await get(admin, `/stock-status?branch_id=${branch}`, { ignore: STAMPS });
  for (const as of [admin, secretary]) {
    await get(as, '/stock-status/pdf', file(`stock-status-${as}-pdf`));
    await get(as, '/stock-status/export/excel', file(`stock-status-${as}-xlsx`));
  }
  for (const status of ['all', 'attention', 'low', 'out', 'in', 'junk']) {
    await get(admin, `/stock-report?status=${status}`, { ignore: STAMPS });
  }
  await get(secretary, '/stock-report', { ignore: STAMPS });
  await get(admin, `/stock-report?branch_id=${branch}`, { ignore: STAMPS });
  for (const as of [admin, secretary]) {
    await get(as, '/stock-report/excel', file(`stock-report-${as}-xlsx`));
    await get(as, '/stock-report/pdf?status=attention', file(`stock-report-${as}-pdf`));
  }
  await get(admin, '/stock-report/pdf?status=out', file('stock-report-out-pdf'));
  await get(admin, '/stock-report/excel?status=in', file('stock-report-in-xlsx'));

  for (const range of ['24h', '1m', '2m', '3m', '6m', '1y', 'ytd', 'junk']) {
    await get(admin, `/movement-trend?range=${range}`);
  }
  await get(secretary, `/movement-trend?branch_id=${branch}`);
  await everyone('/recent-activity');
  await get(admin, `/recent-activity?limit=30&branch_id=${branch}`);
  await get(admin, '/recent-activity?limit=31');
};
