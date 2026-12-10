'use strict';
// Suppliers, purchase orders, goods received and expenses.
const file = require('../lib/documents');

const A = '/api/v1';
const S = `${A}/suppliers`;
const P = `${A}/purchases`;
const NONE = '00000000-0000-0000-0000-000000000000';

module.exports = async ({ step, set, sql, stats }) => {
  const admin = 'super_admin';
  const secretary = 'secretary';
  const both = (query) => {
    const [py, node] = ['printex_py', 'printex_node'].map((d) => sql(d, query));
    if (py !== node) {
      stats.failed += 1;
      console.log(`DIFF database\n     ${query}\n     py:   ${py.slice(0, 600)}\n     node: ${node.slice(0, 600)}`);
    } else stats.passed += 1;
  };
  const one = (query) => sql('printex_py', query);
  // Rows made during the run have a different id on each copy.
  const ids = (name, query, n) => {
    const [py, node] = ['printex_py', 'printex_node'].map((d) => sql(d, query).split('\n'));
    for (let i = 0; i < n; i += 1) set(`${name}${i}`, py[i], node[i]);
  };
  const NEW = ['items.*.id'];

  // ── Empty to start with ──────────────────────────────────────────────────
  await step('anon', 'GET', S);
  await step(secretary, 'GET', S);
  await step(secretary, 'GET', P);
  await step(secretary, 'GET', `${S}/analytics/spend-summary`);
  await step(secretary, 'GET', `${S}/tagged-parts/all`);
  await step(admin, 'GET', `${A}/expenses`);
  await step(admin, 'GET', `${P}/goods-received/pdf?days=0`, file('goods-empty-or-all-pdf'));
  await step(admin, 'GET', `${P}/goods-received?days=-1`);

  // ── Suppliers ────────────────────────────────────────────────────────────
  await step(secretary, 'POST', S, { body: {} });
  await step(secretary, 'POST', S, { body: { name: '' } });
  await step(secretary, 'POST', S, {
    body: { name: 'ZZ Parity Supplies', contact_person: 'Ann <A> & Co', phone: '0700', email: 'x@y.co', address: 'Road', notes: 'n' },
    save: { sup: 'id' },
  });
  await step(secretary, 'POST', S, { body: { name: 'AA Unused Supplier' }, save: { unused: 'id' } });
  await step(secretary, 'PATCH', `${S}/{sup}`, { body: { phone: '0711', notes: null } });
  await step(secretary, 'PATCH', `${S}/{sup}`, { body: { name: '' } });
  await step(secretary, 'PATCH', `${S}/${NONE}`, { body: {} });
  await step(secretary, 'GET', S);
  await step(secretary, 'DELETE', `${S}/{unused}`, { name: 'secretary may not' });
  await step(admin, 'DELETE', `${S}/{unused}`);
  await step(admin, 'DELETE', `${S}/{unused}`, { name: 'gone' });

  // ── Tagged parts ─────────────────────────────────────────────────────────
  const picked = one(`select p.id, p.part_number, p.sku from products p
    where p.part_number is not null and (select count(*) from products q where lower(q.part_number) = lower(p.part_number)) = 1
    order by p.sku limit 3`).split('\n').map((x) => x.split('|'));
  const [a, b, c] = picked;
  picked.forEach((x, i) => set(`part${i}`, x[0], x[0]));
  await step(secretary, 'POST', `${S}/{sup}/tag-parts`, { body: { codes: [`${a[1].toLowerCase()}; ${a[2]}\nnope-123`, 'NOPE-123'], product_ids: [b[0]] } });
  await step(secretary, 'POST', `${S}/{sup}/tag-parts`, { body: { codes: [a[1], c[2]] } });
  await step(secretary, 'POST', `${S}/{sup}/tag-parts`, { body: { codes: null } });
  await step(secretary, 'POST', `${S}/${NONE}/tag-parts`, { body: {} });
  await step(secretary, 'GET', `${S}/{sup}/tagged-parts`);
  await step(secretary, 'GET', `${S}/tagged-parts/all`);
  sql('printex_py', `update product_suppliers set price_usd = 1234567 where product_id = '${b[0]}'`);
  sql('printex_node', `update product_suppliers set price_usd = 1234567 where product_id = '${b[0]}'`);
  await step(secretary, 'GET', `${S}/{sup}/tagged-parts/pdf`, file('tagged-pdf'));
  await step(secretary, 'GET', `${S}/{sup}/tagged-parts/export/excel`, file('tagged-xlsx'));
  await step(secretary, 'DELETE', `${S}/{sup}/tagged-parts/${c[0]}`);
  await step(secretary, 'GET', `${S}/{sup}/tagged-parts`, { name: 'after untag' });

  // ── Purchase orders ──────────────────────────────────────────────────────
  const branch = one('select id from branches where is_active limit 1');
  set('branch', branch, branch);
  const line = (n, quantity, cost) => ({ product_id: `{part${n}}`, quantity, unit_cost: cost });
  const order = (items, extra) => ({ supplier_id: '{sup}', branch_id: '{branch}', items, ...extra });
  await step(secretary, 'POST', P, { body: {} });
  await step(secretary, 'POST', P, { body: order([]) });
  await step(secretary, 'POST', P, { body: order([line(0, 0, -1)]) });
  await step(secretary, 'POST', P, {
    body: order([line(0, 4, 1250.5), line(1, 2, '99.99'), line(2, 10, 7)], { notes: 'Send <soon> & "safely"' }),
    save: { po: 'id', number: 'purchase_number' }, ignore: [...NEW, 'purchase_number'],
  });
  // The order numbers are random, so give both copies the same one.
  const same = (from, to) => ['printex_py', 'printex_node'].forEach((d) => sql(d, `update purchases set purchase_number = '${to}' where purchase_number = (
    select purchase_number from purchases where ${from} limit 1)`));
  same("notes like 'Send%'", 'PO-TEST0001');
  const lines = (name, number) => ids(name, `select i.id from purchase_items i join purchases p on p.id = i.purchase_id
    join products q on q.id = i.product_id where p.purchase_number = '${number}' order by q.sku`, 3);
  lines('item', 'PO-TEST0001');
  await step(secretary, 'GET', `${P}/{po}`, { ignore: NEW });
  await step(secretary, 'GET', `${P}/{po}/pdf`, file('order-pdf'));
  await step(secretary, 'GET', `${P}/{po}/export/excel`, file('order-xlsx'));
  await step(secretary, 'GET', `${P}/${NONE}`);
  await step(secretary, 'GET', `${P}?status=DRAFT`, { ignore: ['*.items.*.id'] });
  await step(secretary, 'POST', `${P}/{po}/receive`, { body: { item_ids: [] }, name: 'nothing ticked' });
  await step(secretary, 'POST', `${P}/{po}/receive`, { body: { item_ids: ['{item0}', '{item1}'] }, ignore: [...NEW, 'received_at'] });
  same("notes like 'Balance of%'", 'PO-TEST0002');
  ['printex_py', 'printex_node'].forEach((d) => sql(d, "update purchases set notes = 'Balance of PO-TEST0001 — not delivered yet' where purchase_number = 'PO-TEST0002'"));
  await step(secretary, 'POST', `${P}/{po}/receive`, { name: 'again' });
  await step(secretary, 'POST', `${P}/{po}/cancel`, { name: 'cancel received' });
  const balance = () => ids('balance', "select id from purchases where purchase_number = 'PO-TEST0002'", 1);
  balance();
  await step(secretary, 'GET', `${P}/{balance0}`, { ignore: NEW });
  await step(secretary, 'POST', `${P}/{balance0}/receive`, { ignore: [...NEW, 'received_at'], name: 'the rest' });
  await step(admin, 'POST', P, { body: order([line(0, 1, 5)]), save: { po2: 'id' }, ignore: [...NEW, 'purchase_number'] });
  await step(admin, 'POST', `${P}/{po2}/cancel`, { ignore: [...NEW, 'purchase_number'] });
  await step(admin, 'POST', `${P}/{po2}/receive`, { name: 'cancelled' });
  await step(admin, 'DELETE', `${S}/{sup}`, { name: 'has history' });

  // ── Goods received ───────────────────────────────────────────────────────
  const direct = (body, name) => step(secretary, 'POST', `${P}/goods-received`, { body, name });
  await direct({ product_id: '{part2}', branch_id: '{branch}', quantity: 3, supplier_id: '{sup}', note: 'Walk-in <box> & bag' }, 'with supplier');
  await direct({ product_id: '{part2}', branch_id: '{branch}', quantity: 1 }, 'plain');
  await direct({ product_id: NONE, branch_id: '{branch}', quantity: 1 }, 'no such part');
  await direct({ product_id: '{part2}', branch_id: '{branch}', quantity: 0 }, 'zero');
  both(`select m.product_id, m.quantity_delta, m.quantity_after, m.reason, m.reference, m.note
    from stock_movements m where m.reason = 'GOODS_RECEIVED' order by m.created_at, m.product_id`);
  both(`select product_id, quantity_on_hand, stock_status from inventory_items
    where product_id in ('${a[0]}', '${b[0]}', '${c[0]}') order by 1, branch_id`);

  const fresh = ['*.id', '*.received_at'];
  await step(secretary, 'GET', `${P}/goods-received`, { ignore: fresh });
  await step(secretary, 'GET', `${P}/goods-received?days=0&branch_id={branch}`, { ignore: fresh });
  await step(secretary, 'GET', `${P}/goods-received/pdf?days=1`, file('goods-pdf', { ignore: ['n'] }));
  await step(secretary, 'GET', `${P}/goods-received/excel`, file('goods-xlsx'));
  ['printex_py', 'printex_node'].forEach((d) => sql(d, "update purchases set received_at = '2026-11-02 10:00:00+00' where status = 'received'"));
  const list = ['*.items.*.id', '*.id', '*.purchase_number'];
  await step(secretary, 'GET', P, { ignore: list });
  await step(secretary, 'GET', `${P}?supplier_id={sup}&status=received`, { ignore: list });

  // ── What was actually bought ─────────────────────────────────────────────
  await step(secretary, 'GET', `${S}/{sup}/purchase-history`);
  await step(secretary, 'GET', `${S}/{sup}/purchase-history/pdf`, file('history-pdf'));
  await step(secretary, 'GET', `${S}/{sup}/purchase-history/export/excel`, file('history-xlsx'));
  await step(secretary, 'GET', `${S}/analytics/spend-summary`);

  // ── Expenses ─────────────────────────────────────────────────────────────
  const spend = (body, name) => step(secretary, 'POST', `${A}/expenses`, { body, name, ignore: ['id'] });
  await spend({}, 'nothing');
  await spend({ description: '', amount: 0 }, 'empty');
  await spend({ description: 'Fuel', amount: 'lots' }, 'word amount');
  await spend({ description: 'Fuel', amount: 1500.5, category: 'transport', branch_id: '{branch}', incurred_at: '2026-11-03T08:30:00Z' }, 'full');
  await spend({ description: 'Tea', amount: '20' }, 'least');
  await spend({ description: 'Rent', amount: 100, category: 'rent', incurred_at: '2026-11-03' }, 'date only');
  await spend({ description: 'Naive', amount: 1.005, category: 'other', incurred_at: '2026-11-03T10:15:00' }, 'naive time and half cent');
  await step(admin, 'GET', `${A}/expenses`, { ignore: ['*.id'] });
  await step(admin, 'GET', `${A}/expenses?branch_id={branch}`, { ignore: ['*.id'] });
};
