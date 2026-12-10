'use strict';
// The online shop: orders, payments, loyalty, wallet, favourites, ratings, deliveries.
const jwt = require('jsonwebtoken');

const A = '/api/v1';
const NONE = '00000000-0000-0000-0000-000000000000';
const DRIVER = '00000000-0000-4000-8000-00000000d001';
const CUSTOMER = '00000000-0000-4000-8000-00000000c001';

module.exports = async ({ step, set, vars, sql, stats }) => {
  const admin = 'super_admin';
  const director = 'director';
  const secretary = 'secretary';
  const both = (query) => ['printex_py', 'printex_node'].map((d) => sql(d, query))[0];
  const same = (query) => {
    const [py, node] = ['printex_py', 'printex_node'].map((d) => sql(d, query));
    if (py !== node) {
      stats.failed += 1;
      console.log(`DIFF database\n     ${query}\n     py:   ${py.slice(0, 700)}\n     node: ${node.slice(0, 700)}`);
    } else stats.passed += 1;
  };
  // Run a statement on each copy with that copy's own ids filled in.
  const each = (query) => ['py', 'node'].forEach((side) => sql(`printex_${side}`,
    query.replace(/\{(\w+)\}/g, (m, k) => (k in vars[side] ? vars[side][k] : m))));

  // Python saves these changes, then fails to build the answer (500). Node answers.
  // The saved rows are compared afterwards.
  const PY_FAILS = {
    compare: async (py, node) => (py.status === 500 && node.status === 200
      ? [] : [`expected py 500 and node 200, got py=${py.status} node=${node.status}`]),
  };

  // ── Setting up ───────────────────────────────────────────────────────────
  both('UPDATE users SET phone = NULL'); // so that no text message is ever sent
  both(`INSERT INTO users (id, full_name, role, status, is_phone_verified, is_email_verified) VALUES
    ('${DRIVER}', 'Parity Driver', 'DRIVER', 'ACTIVE', false, false),
    ('${CUSTOMER}', 'Parity Customer', 'CUSTOMER', 'ACTIVE', false, false)`);
  const sign = (sub, role) => jwt.sign({ sub, role, type: 'access' }, process.env.JWT_SECRET
    || require('../../src/config').JWT_SECRET, { expiresIn: 3600 });
  set('token_driver', sign(DRIVER, 'driver'), sign(DRIVER, 'driver'));
  set('token_customer', sign(CUSTOMER, 'customer'), sign(CUSTOMER, 'customer'));
  const driver = 'driver';
  const customer = 'customer';
  const users = {};
  for (const role of ['DIRECTOR', 'SECRETARY']) users[role] = both(`SELECT id FROM users WHERE role::text ILIKE '${role}' LIMIT 1`);

  const branch = both('SELECT id FROM branches WHERE is_active ORDER BY name LIMIT 1');
  set('branch', branch, branch);
  const parts = both(`SELECT p.id FROM products p JOIN inventory_items i ON i.product_id = p.id AND i.branch_id = '${branch}'
    WHERE p.price_kes > 0 ORDER BY p.sku LIMIT 3`).split('\n');
  parts.forEach((id, n) => set(`part${n}`, id, id));
  both(`UPDATE inventory_items SET quantity_on_hand = 20, quantity_reserved = 0, reorder_point = 10, stock_status = 'IN_STOCK'
    WHERE branch_id = '${branch}' AND product_id IN ('${parts.join("','")}')`);
  const address = (n, user) => {
    const id = `00000000-0000-4000-8000-00000000a00${n}`;
    both(`INSERT INTO addresses (id, user_id, label, full_name, phone, street, area, city, is_default)
      VALUES ('${id}', '${user}', 'Home', 'Ann <A> & Co', '0700', 'Road 1', 'CBD', 'Nairobi', true)`);
    return id;
  };
  const staffAddress = address(1, users.SECRETARY);
  const customerAddress = address(2, CUSTOMER);
  const stock = () => same(`SELECT product_id, quantity_on_hand, quantity_reserved, stock_status FROM inventory_items
    WHERE branch_id = '${branch}' AND product_id IN ('${parts.join("','")}') ORDER BY product_id`);

  const get = (as, path, opts) => step(as, 'GET', `${A}${path}`, opts);
  const post = (as, path, body, opts) => step(as, 'POST', `${A}${path}`, { body, ...opts });

  // ── Favourites ───────────────────────────────────────────────────────────
  await get('anon', '/favorites');
  await get(secretary, '/favorites');
  await get(secretary, '/favorites/ids');
  await post(secretary, `/favorites/${NONE}`);
  await post(secretary, '/favorites/{part0}');
  await post(secretary, '/favorites/{part0}', undefined, { name: 'twice' });
  each(`UPDATE favorites SET created_at = now() - interval '1 day'`);
  await post(secretary, '/favorites/{part1}');
  await get(secretary, '/favorites');
  await get(secretary, '/favorites/ids', { name: 'after' });
  await step(secretary, 'DELETE', `${A}/favorites/{part0}`);
  await step(secretary, 'DELETE', `${A}/favorites/{part0}`, { name: 'again' });
  await get(secretary, '/favorites', { name: 'one left' });

  // ── Ratings ──────────────────────────────────────────────────────────────
  const rate = (as, part, body, opts) => step(as, 'PUT', `${A}/ratings/${part}`, { body, ...opts });
  await get('anon', '/ratings/{part0}');
  await get('anon', `/ratings/${NONE}`);
  await get('anon', '/ratings/mine');
  for (const body of [{}, { stars: 0 }, { stars: 6 }, { stars: 'x' }, { stars: 2.5 }]) {
    await rate(secretary, '{part0}', body, { name: JSON.stringify(body) });
  }
  await rate(secretary, NONE, { stars: 3 });
  await rate(secretary, '{part0}', { stars: 5 });
  await rate(director, '{part0}', { stars: 4 });
  await rate(admin, '{part0}', { stars: 4 });
  await rate(admin, '{part0}', { stars: 4 }, { name: 'unchanged' });
  await rate(secretary, '{part0}', { stars: 1 }, { name: 'changed' });
  await get(secretary, '/ratings/{part0}');
  await get('anon', '/ratings/{part0}', { name: 'anon after' });
  await get(secretary, '/ratings/mine');
  await get(secretary, '/products/{part0}', { ignore: ['updated_at'] });
  await step(secretary, 'DELETE', `${A}/ratings/{part0}`);
  await step(director, 'DELETE', `${A}/ratings/{part0}`);
  await step(admin, 'DELETE', `${A}/ratings/{part0}`, { name: 'last' });
  await step(admin, 'DELETE', `${A}/ratings/{part0}`, { name: 'none left' });
  await step(admin, 'DELETE', `${A}/ratings/${NONE}`);
  same(`SELECT rating_avg, rating_count FROM products WHERE id = '${parts[0]}'`);

  // ── Loyalty ──────────────────────────────────────────────────────────────
  await get('anon', '/loyalty/account');
  await get(director, '/loyalty/transactions', { name: 'before an account' });
  each(`DELETE FROM loyalty_transactions; DELETE FROM loyalty_accounts`);
  await get(secretary, '/loyalty/transactions', { name: 'no account' });
  await get(secretary, '/loyalty/redeem-preview?points=50');
  await get(secretary, '/loyalty/account', { ignore: ['id'] });
  for (const query of ['', '?points=0', '?points=x']) await get(secretary, `/loyalty/redeem-preview${query}`);
  await get(secretary, '/loyalty/redeem-preview?points=100', { name: 'too few held' });
  both('UPDATE loyalty_accounts SET points_balance = 1234, lifetime_points = 6000, tier = \'GOLD\'');
  await get(secretary, '/loyalty/redeem-preview?points=1000');
  await get(secretary, '/loyalty/account', { ignore: ['id'], name: 'gold' });
  both('UPDATE loyalty_accounts SET lifetime_points = 20000');
  await get(secretary, '/loyalty/account', { ignore: ['id'], name: 'top tier' });
  both('UPDATE loyalty_accounts SET lifetime_points = 999');
  await get(secretary, '/loyalty/account', { ignore: ['id'], name: 'almost silver' });
  await get(secretary, '/loyalty/transactions?limit=51');

  // ── Wallet ───────────────────────────────────────────────────────────────
  each('DELETE FROM wallet_transactions; DELETE FROM wallets');
  await get('anon', '/wallet/balance');
  await get(secretary, '/wallet/transactions', { name: 'no wallet' });
  await get(secretary, '/wallet/balance', { ignore: ['id'] });
  for (const body of [{}, { amount_kes: 9999 }, { amount_kes: 10000001 }, { amount_kes: 'x' }, { amount_kes: 1.5 }]) {
    await post(secretary, '/wallet/topup', body, { name: JSON.stringify(body) });
  }
  await post(secretary, '/wallet/topup', { amount_kes: 123456 }, { ignore: ['id'] });

  // ── Orders ───────────────────────────────────────────────────────────────
  const item = (n, quantity) => ({ product_id: `{part${n}}`, quantity });
  const order = (extra) => ({
    branch_id: '{branch}', address_id: staffAddress, payment_method: 'cash_on_delivery',
    items: [item(0, 12), item(1, 2)], ...extra,
  });
  const VOLATILE = ['id', 'order_number', 'items.*.id', 'user_id'];
  const LIST = ['*.id', '*.order_number', '*.items.*.id', '*.delivery.id', '*.delivery.order_id', '*.delivery.delivery_otp'];
  const create = async (as, name, number, extra) => {
    await post(as, '/orders', order(extra), { save: { [name]: 'id', [`${name}_item`]: 'items.0.id' }, ignore: VOLATILE, name });
    each(`UPDATE orders SET order_number = '${number}' WHERE id = '{${name}}'`);
  };

  await get(secretary, '/orders', { name: 'none' });
  await post('anon', '/orders', order());
  await post(secretary, '/orders', {});
  await post(secretary, '/orders', order({ items: [] }), { name: 'no lines' });
  await post(secretary, '/orders', order({ items: [item(0, 0)] }), { name: 'zero' });
  await post(secretary, '/orders', order({ payment_method: 'cash', delivery_type: 'drone' }), { name: 'bad choices' });
  await post(secretary, '/orders', order({ loyalty_points_to_use: -1 }), { name: 'negative points' });
  await post(secretary, '/orders', order({ items: [item(0, 21)] }), { name: 'too many' });
  await post(secretary, '/orders', order({ items: [{ product_id: NONE, quantity: 1 }] }), { name: 'no such part' });
  await create(secretary, 'first', 'PX-T-1', { loyalty_points_to_use: 200, special_instructions: 'Ring <twice> & wait', promo_code: 'X' });
  stock();
  await create(secretary, 'second', 'PX-T-2', {
    delivery_type: 'pickup', payment_method: 'wallet', items: [item(2, 3)], delivery_slot_date: '2026-12-20',
  });
  await create(customer, 'theirs', 'PX-T-3', { address_id: customerAddress, items: [item(2, 1)], payment_method: 'mpesa' });
  stock();
  same(`SELECT order_number, user_id, order_type, status, delivery_type, subtotal_kes, delivery_fee_kes, discount_pct, discount_kes,
    vat_rate, vat_kes, loyalty_points_used, loyalty_discount_kes, total_kes, payment_method, payment_status, promo_code,
    special_instructions, delivery_slot_date FROM orders ORDER BY order_number`);

  both(`UPDATE orders SET created_at = '2026-11-01 10:00:00+00' WHERE order_number = 'PX-T-1'`);
  const ignoreOne = { ignore: ['id', 'order_number', 'items.*.id'] };
  await get(secretary, '/orders', { ignore: LIST });
  await get(secretary, '/orders?status=pending_payment&limit=1&page=2', { ignore: LIST });
  await get(secretary, '/orders?status=CANCELLED', { ignore: LIST });
  await get(secretary, '/orders?status=nonsense');
  await get(secretary, '/orders?limit=0');
  await get(secretary, '/orders/admin/queue');
  await get(director, '/orders/admin/queue', { ignore: LIST });
  await get(director, '/orders/admin/queue?branch_id={branch}&status=pending_payment', { ignore: LIST });
  await get(director, `/orders/admin/queue?branch_id=${NONE}`);
  await get(secretary, '/orders/{first}', ignoreOne);
  await get(director, '/orders/{first}', { ...ignoreOne, name: 'director' });
  await get(customer, '/orders/{first}', { name: 'not theirs' });
  await get(secretary, `/orders/${NONE}`);

  await post(secretary, '/orders/{first}/substitution', { order_item_id: '{first_item}', approved: true }, PY_FAILS);
  await post(secretary, '/orders/{first}/substitution', { order_item_id: NONE, approved: false }, { ...PY_FAILS, name: 'unknown line' });
  await get(secretary, '/orders/{first}', { ...ignoreOne, name: 'after substitution' });
  await post(customer, '/orders/{first}/substitution', { order_item_id: '{first_item}', approved: true }, { name: 'not theirs' });
  await post(secretary, '/orders/{first}/substitution', {}, { name: 'empty' });

  // ── Paying ───────────────────────────────────────────────────────────────
  await post(secretary, '/wallet/pay', {});
  await post(secretary, '/wallet/pay', { order_id: '{second}', amount_kes: 0 }, { name: 'zero' });
  await post(secretary, '/wallet/pay', { order_id: NONE, amount_kes: 1 }, { name: 'no order' });
  await post(customer, '/wallet/pay', { order_id: '{second}', amount_kes: 1 }, { name: 'not theirs' });
  await post(customer, '/wallet/pay', { order_id: '{theirs}', amount_kes: 1 }, { name: 'empty wallet' });
  await post(secretary, '/wallet/pay', { order_id: '{second}', amount_kes: 1 }, { ignore: ['id'], name: 'paid' });
  await post(secretary, '/wallet/pay', { order_id: '{first}', amount_kes: 1 }, { name: 'not enough' });
  await get(secretary, '/wallet/balance', { ignore: ['id'], name: 'after' });
  same('SELECT type, amount_kes, balance_after_kes, description, left(reference, 6) FROM wallet_transactions ORDER BY created_at');
  await get(secretary, '/wallet/transactions', { ignore: ['items.*.id', 'items.*.reference', 'items.*.order_id'] });
  await get(secretary, '/wallet/transactions?page=2&limit=1', { ignore: ['items.*.id', 'items.*.reference', 'items.*.order_id'] });

  await post(secretary, '/payments/mpesa/stk-push', undefined, { name: 'nothing' });
  await post(secretary, `/payments/mpesa/stk-push?order_id=${NONE}&phone=0700`);
  await post(customer, '/payments/mpesa/stk-push?order_id={first}&phone=0700', undefined, { name: 'not theirs' });
  await post(secretary, `/payments/card/initiate?order_id=${NONE}&redirect_url=https://x.test`);
  await get(secretary, '/payments/mpesa/status/ws_none');
  await get('anon', '/payments/mpesa/status/ws_none');

  const pay = (n, name, method, ref) => each(`INSERT INTO payments (id, order_id, method, status, amount_kes, currency, provider_ref, checkout_request_id)
    SELECT '00000000-0000-4000-8000-00000000b00${n}', id, '${method}', 'PENDING', total_kes, 'KES', '${ref}',
    ${method === 'MPESA' ? `'${ref}'` : 'NULL'} FROM orders WHERE id = '{${name}}'`);
  pay(1, 'theirs', 'MPESA', 'ws_1');
  pay(2, 'first', 'MPESA', 'ws_2');
  pay(3, 'first', 'CARD', 'PRTX-1');
  const callback = (id, code, extra) => ({ Body: { stkCallback: { CheckoutRequestID: id, ResultCode: code, ...extra } } });
  const hook = (body, name, extra) => post('anon', '/payments/mpesa/callback', body, { name, ...extra });
  await step('anon', 'POST', `${A}/payments/mpesa/callback`, { raw: 'not json', name: 'not json' });
  await hook(callback('ws_unknown', 0), 'unknown');
  await hook(callback('ws_2', 1032), 'cancelled by customer');
  await get(secretary, '/payments/mpesa/status/ws_2', { name: 'failed' });
  await hook(callback('ws_1', 0, { CallbackMetadata: { Item: [{ Name: 'Amount', Value: 1 }, { Name: 'MpesaReceiptNumber', Value: 'QAB12' }] } }), 'success');
  await get(customer, '/payments/mpesa/status/ws_1', { name: 'paid' });
  await post(customer, '/payments/mpesa/stk-push?order_id={theirs}&phone=0700', undefined, { name: 'already paid' });

  const card = (body, hash, name) => step('anon', 'POST', `${A}/payments/card/webhook`, { body, name, headers: hash ? { 'verif-hash': hash } : {} });
  const charge = (tx_ref, status) => ({ event: 'charge.completed', data: { tx_ref, status, id: 777 } });
  await card(charge('PRTX-1', 'successful'), null, 'unsigned');
  await card(charge('PRTX-1', 'successful'), 'wrong', 'badly signed');
  await card({ event: 'other' }, 'parity-hook', 'other event');
  await card(charge('PRTX-none', 'successful'), 'parity-hook', 'unknown reference');
  await card(charge('PRTX-1', 'failed'), 'parity-hook', 'failed charge');
  await card(charge('PRTX-1', 'successful'), 'parity-hook', 'good charge');
  same(`SELECT method, status, amount_kes, provider_ref, provider_receipt, provider_response FROM payments ORDER BY id`);
  same(`SELECT order_number, status, payment_status, confirmed_at IS NOT NULL FROM orders ORDER BY order_number`);

  // ── Cancelling and moving orders on ──────────────────────────────────────
  await post(customer, '/orders/{first}/cancel', undefined, { name: 'not theirs' });
  await post(secretary, `/orders/${NONE}/cancel`);
  await post(secretary, '/orders/{second}/cancel', undefined, ignoreOne);
  await post(secretary, '/orders/{second}/cancel', undefined, { name: 'twice' });
  stock();
  const move = (as, name, body, opts) => step(as, 'PATCH', `${A}/orders/{${name}}/status`, { body, ...ignoreOne, ...opts });
  await move(secretary, 'first', { status: 'confirmed' }, { name: 'secretary may not' });
  await move(director, 'first', { status: 'lost' }, { name: 'bad status' });
  await step(director, 'PATCH', `${A}/orders/${NONE}/status`, { body: { status: 'picking' } });
  await move(director, 'first', { status: 'confirmed' }, { name: 'confirmed' });
  await move(director, 'first', { status: 'picking' }, { name: 'picking' });
  await move(director, 'first', { status: 'dispatched' }, { name: 'dispatched' });
  await get(secretary, '/orders/{first}', { ...ignoreOne, name: 'dispatched' });
  await post(secretary, '/orders/{first}/cancel', undefined, { name: 'too late' });

  // ── Deliveries ───────────────────────────────────────────────────────────
  const DELIVERY = ['id', 'order_id', 'delivery_otp'];
  const assign = (as, name, body, opts) => post(as, `/deliveries/assign/{${name}}`, body, { ignore: DELIVERY, ...opts });
  const progress = (as, name, body, opts) => step(as, 'PATCH', `${A}/deliveries/status/{${name}}`, { body, ignore: DELIVERY, ...opts });
  await get(secretary, '/deliveries/track/{first}', { name: 'unassigned' });
  await progress(director, 'first', { status: 'picked_up' }, { name: 'no delivery' });
  await assign(secretary, 'first', { driver_id: DRIVER }, { name: 'secretary may not' });
  await assign(director, 'first', {}, { name: 'empty' });
  await post(director, `/deliveries/assign/${NONE}`, { driver_id: DRIVER });
  await assign(director, 'first', { driver_id: DRIVER, estimated_arrival: '3pm' }, { name: 'assigned' });
  await assign(director, 'first', { driver_id: DRIVER }, { name: 'again' });
  await assign(director, 'theirs', { driver_id: DRIVER }, { name: 'second drop' });
  each(`UPDATE deliveries SET delivery_otp = '123456'`);
  await get(driver, '/deliveries/my-deliveries', { ignore: ['*.id', '*.order_id'], sortBy: 'order.order_number' });
  await get(admin, '/deliveries/my-deliveries');
  await get(director, '/deliveries/my-deliveries');
  await progress(secretary, 'first', { status: 'picked_up' }, { name: 'secretary may not' });
  await progress(driver, 'first', { status: 'flying' }, { name: 'bad status' });
  await progress(driver, 'first', { status: 'picked_up', driver_notes: 'Gate B' }, { name: 'picked up' });
  await get(secretary, '/deliveries/track/{first}', { ignore: ['delivery.id', 'delivery.order_id'], name: 'code hidden' });
  await progress(driver, 'first', { status: 'en_route', estimated_arrival: '4pm' }, { name: 'en route' });
  await get(secretary, '/deliveries/track/{first}', { ignore: ['delivery.id', 'delivery.order_id'], name: 'code shown' });
  await get(customer, '/deliveries/track/{first}', { name: 'not theirs' });
  const verify = (as, name, otp, opts) => post(as, `/deliveries/verify-otp/{${name}}`, { otp }, { ignore: DELIVERY, ...opts });
  await verify(customer, 'first', '123456', { name: 'not theirs' });
  await verify(secretary, 'second', '123456', { name: 'no delivery' });
  await verify(secretary, 'first', '000000', { name: 'wrong code' });
  await verify(secretary, 'first', '123456', { name: 'right code' });
  await verify(secretary, 'first', '123456', { name: 'twice' });
  await progress(director, 'theirs', { status: 'failed', failure_reason: 'Shut' }, { name: 'failed' });
  await get(driver, '/deliveries/my-deliveries', { name: 'none left' });
  await get(secretary, '/orders/{first}', { ...ignoreOne, ignore: [...ignoreOne.ignore, 'delivery.id', 'delivery.order_id'], name: 'delivered' });
  same(`SELECT o.order_number, d.driver_id, d.status, d.estimated_arrival, d.picked_up_at IS NOT NULL, d.delivered_at IS NOT NULL,
    d.otp_verified, d.driver_notes, d.failure_reason, o.status FROM deliveries d JOIN orders o ON o.id = d.order_id ORDER BY 1`);

  // ── Delivered: points awarded, stock leaves the shelf ────────────────────
  await move(director, 'first', { status: 'delivered' }, { name: 'delivered', ...PY_FAILS });
  stock();
  await get(secretary, '/loyalty/account', { ignore: ['id'], name: 'earned' });
  await get(secretary, '/loyalty/transactions', { ignore: ['items.*.id', 'items.*.order_id'], name: 'earned' });
  await create(secretary, 'third', 'PX-T-4', { items: [item(1, 1)] });
  await move(director, 'third', { status: 'cancelled', note: 'Out of ink' }, { name: 'cancelled by staff', ...PY_FAILS });
  await get(secretary, '/orders/{third}', { ...ignoreOne, name: 'after cancelling' });
  stock();
  same(`SELECT order_number, status, cancellation_reason, cancelled_at IS NOT NULL, delivered_at IS NOT NULL FROM orders ORDER BY 1`);
  same('SELECT points_balance, lifetime_points, tier FROM loyalty_accounts ORDER BY points_balance');
};
