'use strict';
// Proforma invoices: create, edit, status and stock, access and every download.
const file = require('../lib/documents');

const P = '/api/v1/proforma-invoices';

module.exports = async ({ step, set, sql, stats }) => {
  const admin = 'super_admin';
  const secretary = 'secretary';
  const both = (query) => {
    const [py, node] = ['printex_py', 'printex_node'].map((d) => sql(d, query));
    if (py !== node) {
      stats.failed += 1;
      console.log(`DIFF database\n     ${query}\n     py:   ${py.slice(0, 600)}\n     node: ${node.slice(0, 600)}`);
    } else stats.passed += 1;
    return py;
  };
  const one = (query) => sql('printex_py', query);
  const NEW_IDS = ['items.*.id'];

  // The data already there.
  await step('anon', 'GET', P);
  await step(admin, 'GET', P);
  await step(secretary, 'GET', P);
  await step(admin, 'GET', `${P}?status=sent`);
  await step(admin, 'GET', `${P}?status=paid`);
  await step(admin, 'GET', `${P}?status=converted`);
  await step(admin, 'GET', `${P}/register/excel`, file('register-xlsx'));
  await step(admin, 'GET', `${P}/register/pdf`, file('register-pdf'));
  await step(admin, 'GET', `${P}/register/pdf?status=expired`, file('register-empty-pdf'));
  await step(admin, 'GET', `${P}/register/excel?status=draft`, file('register-draft-xlsx'));
  await step(admin, 'GET', `${P}/register/excel?status=nope`, file('register-bad'));

  const pick = (query) => one(query).split('\n')[0];
  const mixed = pick(`select proforma_invoice_id from proforma_invoice_items group by 1
    having count(distinct kind) = 2 order by count(*) desc, 1 limit 1`);
  const longest = pick('select proforma_invoice_id from proforma_invoice_items group by 1 order by count(*) desc, 1 limit 1');
  for (const [name, id] of [['mixed', mixed], ['longest', longest]]) {
    if (!id) continue;
    set(name, id, id);
    await step(admin, 'GET', `${P}/{${name}}`);
    await step(admin, 'GET', `${P}/{${name}}/pdf`, file(`${name}-pdf`));
    await step(admin, 'GET', `${P}/{${name}}/export/excel`, file(`${name}-xlsx`));
  }
  await step(admin, 'GET', `${P}/00000000-0000-0000-0000-000000000000`);

  // Validation.
  const bad = (body, name) => step(admin, 'POST', P, { body, name });
  const line = { description: 'Thing', quantity: 1, unit_price_kes: 100 };
  await bad({}, 'nothing');
  await bad({ customer_name: 'A', items: [] }, 'no lines');
  await bad({ customer_name: 'A', items: [{}] }, 'empty line');
  await bad({ customer_name: 'A', items: [{ ...line, quantity: 0 }] }, 'zero quantity');
  await bad({ customer_name: 'A', items: [{ ...line, quantity: 'two' }] }, 'word quantity');
  await bad({ customer_name: 'A', items: [{ ...line, quantity: null }] }, 'null quantity');
  await bad({ customer_name: 'A', items: [{ ...line, unit_price_kes: -1 }] }, 'negative price');
  await bad({ customer_name: 'A', items: [{ ...line, unit_price_kes: 10.5 }] }, 'fraction price');
  await bad({ customer_name: 'A', items: [{ ...line, kind: 'LABOUR' }] }, 'bad kind');
  await bad({ customer_name: 'A', items: [line], discount_pct: 101 }, 'discount');
  await bad({ customer_name: 'A', items: [line], invoice_date: '01/02/2026' }, 'date form');
  await bad({ customer_name: 'A', items: [line], invoice_date: '2026-13-01' }, 'month 13');
  await bad({ customer_name: 'A', items: 'x' }, 'lines not a list');

  // Someone else's invoice is closed to a secretary.
  await step(admin, 'POST', P, { body: { customer_name: 'ZZ Admin only', items: [line] }, save: { notmine: 'id' }, ignore: NEW_IDS });
  await step(secretary, 'GET', `${P}/{notmine}`);
  await step(secretary, 'GET', `${P}/{notmine}/pdf`);
  await step(secretary, 'GET', `${P}/{notmine}/export/excel`);
  await step(secretary, 'PATCH', `${P}/{notmine}`, { body: { notes: 'x' } });
  await step(secretary, 'PATCH', `${P}/{notmine}/status`, { body: { status: 'sent' } });

  // A part with stock to sell.
  const branch = one('select id from branches where is_active limit 1');
  const product = pick(`select i.product_id from inventory_items i join products p on p.id = i.product_id
    where i.branch_id = '${branch}' and i.quantity_on_hand >= 5 and p.part_number is not null order by p.sku limit 1`);
  const other = pick(`select i.product_id from inventory_items i
    where i.branch_id = '${branch}' and i.quantity_on_hand >= 1 and i.product_id <> '${product}' order by 1 limit 1`);
  set('product', product, product);
  set('other', other, other);
  const stock = () => both(`select product_id, quantity_on_hand, stock_status from inventory_items
    where product_id in ('${product}', '${other}') order by product_id, branch_id`);

  const lines = [
    { product_id: '{product}', description: 'Catalogue part <A> & "B"', quantity: 2, unit_price_kes: 125050 },
    { product_id: '{other}', description: 'More than is on the shelf', quantity: '9999.5', unit_price_kes: 3 },
    { description: 'Repair of feeder (hrs)', kind: 'service', quantity: 1.25, unit_price_kes: 33333, part_number: '  ' },
    { description: 'A free-text part with a very long description that has to wrap onto a second line of its column in the printed copy', quantity: 3, unit_price_kes: 0, part_number: 'XY-9' },
  ];
  await step(secretary, 'POST', P, {
    body: {
      customer_name: 'ZZ Parity <Press> & Co', customer_phone: '0700 000 000', customer_email: 'zz@example.com',
      customer_address: 'Industrial Area', notes: 'Deliver on Friday.\nCall first.', valid_until: '2026-12-31',
      invoice_date: '2026-11-15', discount_pct: 7.5, items: lines,
    },
    save: { pi: 'id' }, ignore: NEW_IDS,
  });
  await step(secretary, 'GET', `${P}/{pi}`, { ignore: NEW_IDS });
  await step(secretary, 'GET', P, { ignore: ['*.items.*.id'], name: 'own only' });
  await step(secretary, 'GET', `${P}/{pi}/pdf`, file('draft-pdf'));
  await step(secretary, 'GET', `${P}/{pi}/export/excel`, file('draft-xlsx'));

  await step(secretary, 'PATCH', `${P}/{pi}`, { body: {}, ignore: NEW_IDS, name: 'nothing' });
  await step(secretary, 'PATCH', `${P}/{pi}`, { body: { discount_pct: '12.50', notes: 'Changed' }, ignore: NEW_IDS });
  await step(secretary, 'PATCH', `${P}/{pi}`, { body: { items: [] }, name: 'no lines' });
  await step(secretary, 'PATCH', `${P}/{pi}`, { body: { items: lines.slice(0, 3), branch_id: branch }, ignore: NEW_IDS });
  await step(secretary, 'GET', `${P}/{pi}`, { ignore: NEW_IDS, name: 'after edits' });

  const status = (body, name) => step(secretary, 'PATCH', `${P}/{pi}/status`, { body, name, ignore: [...NEW_IDS, 'paid_by_name'] });
  stock();
  await status({ status: 'paid' }, 'paid while a draft');
  await status({ status: 'gone' }, 'bad status');
  await status({ status: 'paid', payment_method: 'barter' }, 'bad method');
  await status({ status: 'sent' }, 'sent');
  await step(secretary, 'PATCH', `${P}/{pi}`, { body: { notes: 'x' }, name: 'edit after sent' });
  await step(secretary, 'DELETE', `${P}/{pi}`, { name: 'delete after sent' });
  await status({ status: 'paid', paid_on: '2026-11-20', payment_method: ' mpesa ', payment_reference: ' QXY123 ' }, 'paid');
  stock();
  await status({ status: 'paid' }, 'paid twice');
  await step(secretary, 'GET', `${P}/{pi}`, { ignore: NEW_IDS, name: 'when paid' });
  await step(secretary, 'GET', `${P}/{pi}/pdf`, file('paid-pdf'));
  await step(secretary, 'GET', `${P}/{pi}/export/excel`, file('paid-xlsx'));
  await status({ status: 'sent' }, 'unpaid again');
  stock();
  await status({ status: 'accepted' }, 'accepted');
  await status({ status: 'paid', payment_method: '' }, 'paid today');
  await status({ status: 'void' }, 'void after paid');
  stock();
  await step(secretary, 'GET', `${P}/{pi}`, { ignore: NEW_IDS, name: 'when void' });
  both(`select m.reason, m.quantity_delta, m.quantity_after, m.reference, m.note, m.product_id from stock_movements m
    where m.reference like 'PI-%' order by m.created_at, m.product_id, m.quantity_delta`);

  await step(admin, 'POST', P, { body: { customer_name: 'ZZ Throwaway', items: [line] }, save: { gone: 'id' }, ignore: NEW_IDS });
  await step(secretary, 'DELETE', `${P}/{gone}`, { name: 'not theirs' });
  await step(admin, 'DELETE', `${P}/{gone}`);
  await step(admin, 'GET', `${P}/{gone}`);
  both(`select pi_number, customer_name, status, subtotal_kes, discount_pct, discount_kes, tax_kes, total_kes,
    paid_on, payment_method, payment_reference, notes, invoice_date, valid_until from proforma_invoices order by pi_number`);
  both(`select p.pi_number, i.description, i.part_number, i.kind, i.quantity, i.unit_price_kes, i.line_total_kes
    from proforma_invoice_items i join proforma_invoices p on p.id = i.proforma_invoice_id
    where p.customer_name like 'ZZ%' order by p.pi_number, i.description`);
};
