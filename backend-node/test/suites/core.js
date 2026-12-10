'use strict';
// Sign-in, users, branches, categories, brands, products and inventory.
const A = '/api/v1';

module.exports = async ({ step, users, sql }) => {
  const admin = 'super_admin';
  const secretary = 'secretary';
  await step('anon', 'GET', '/health');
  await step('anon', 'GET', `${A}/health`);
  await step('anon', 'GET', '/');
  await step('anon', 'GET', `${A}/nothing-here`);

  // ── Access control and validation ────────────────────────────────────────
  await step('anon', 'GET', `${A}/auth/me`);
  await step('anon', 'GET', `${A}/auth/me`, { headers: { Authorization: 'Bearer nonsense' }, name: 'bad token' });
  for (const who of [admin, 'director', secretary]) if (users[who]) await step(who, 'GET', `${A}/auth/me`);
  await step(secretary, 'GET', `${A}/auth/users`);
  await step('anon', 'POST', `${A}/auth/register`, { body: { full_name: 'X', phone: '0711', password: 'abcdefgh' } });
  await step('anon', 'POST', `${A}/auth/google`, { body: { id_token: 'x' } });
  await step('anon', 'POST', `${A}/auth/login`, { body: { identifier: '0700000000', password: 'wrong-password' } });
  await step('anon', 'POST', `${A}/auth/login`, { body: {} });
  await step('anon', 'POST', `${A}/auth/login`, { body: { identifier: 5, password: null } });
  await step('anon', 'POST', `${A}/auth/refresh`, { body: { refresh_token: 'nope' } });
  await step('anon', 'POST', `${A}/auth/forgot-password`, { body: { identifier: '0700 000 000' } });
  await step('anon', 'POST', `${A}/auth/reset-password`, { body: { identifier: 'x', code: '000000', new_password: 'short' } });
  await step('anon', 'POST', `${A}/auth/verify-otp`, { body: { code: '1' } });

  // ── Staff accounts: create, sign in, edit, delete ────────────────────────
  await step(admin, 'POST', `${A}/auth/staff/secretaries`, { body: { full_name: 'ZZ Parity Person', password: 'secret-123' } });
  await step(admin, 'POST', `${A}/auth/staff/secretaries`, { body: { full_name: 'ZZ', phone: '12345', password: 'x' } });
  await step(admin, 'POST', `${A}/auth/staff/secretaries`, {
    body: { full_name: 'ZZ Parity Person', phone: '0799 111 222', email: 'ZZ.parity@Example.COM', password: 'secret-123' },
    save: { zz: 'id' },
  });
  await step(admin, 'POST', `${A}/auth/staff/secretaries`, { body: { full_name: 'Again', phone: '0799111222', password: 'secret-123' } });
  await step('anon', 'POST', `${A}/auth/login`, {
    body: { identifier: '0799111222', password: 'secret-123' }, save: { token_zz: 'access_token', zzrefresh: 'refresh_token' },
  });
  await step('anon', 'POST', `${A}/auth/login`, { body: { identifier: 'zz.parity@example.com', password: 'secret-123' } });
  await step('zz', 'GET', `${A}/auth/me`);
  await step('anon', 'POST', `${A}/auth/refresh`, { body: { refresh_token: '{zzrefresh}' } });
  await step('anon', 'POST', `${A}/auth/refresh`, { body: { refresh_token: '{zzrefresh}' }, name: 'used twice' });
  await step('zz', 'PATCH', `${A}/auth/me`, { body: { full_name: 'ZZ Renamed', role: 'super_admin' } });
  await step('zz', 'PATCH', `${A}/auth/me/contact`, { body: { phone: '0799 333 444' } });
  await step('zz', 'POST', `${A}/auth/me/change-password`, { body: { current_password: 'nope-nope', new_password: 'another-123' } });
  await step('zz', 'POST', `${A}/auth/me/change-password`, { body: { current_password: 'secret-123', new_password: 'another-123' } });
  await step('zz', 'POST', `${A}/auth/addresses`, {
    body: { full_name: 'ZZ', phone: '0711', street: 'S', area: 'A', is_default: true, latitude: -1.28 }, save: { addr: 'id' },
  });
  await step('zz', 'GET', `${A}/auth/addresses`);
  await step('zz', 'DELETE', `${A}/auth/addresses/{addr}`);
  await step('zz', 'GET', `${A}/auth/users`, { name: 'secretary refused' });
  await step(admin, 'GET', `${A}/auth/users?search=zz&limit=5`);
  await step(admin, 'GET', `${A}/auth/users?page=0&limit=900`);
  await step(admin, 'GET', `${A}/auth/users?role=secretary`);
  await step(admin, 'GET', `${A}/auth/staff/directors`);
  await step(admin, 'GET', `${A}/auth/staff/secretaries`);
  await step(admin, 'PATCH', `${A}/auth/users/{zz}/profile`, { body: { full_name: '  ', phone: '' } });
  await step(admin, 'PATCH', `${A}/auth/users/{zz}/profile`, { body: { full_name: ' ZZ Edited ', phone: '0799555666' } });
  await step(admin, 'PATCH', `${A}/auth/users/{zz}/status`, { body: { status: 'gone' } });
  await step(admin, 'PATCH', `${A}/auth/users/{zz}/status`, { body: { status: 'Suspended' } });
  await step('zz', 'PATCH', `${A}/auth/me`, { body: {}, name: 'suspended' });
  await step(admin, 'PATCH', `${A}/auth/users/{zz}`, { body: { role: 'driver' } });
  await step(admin, 'PATCH', `${A}/auth/users/{zz}`, { body: { role: 'nope' } });
  await step(admin, 'PATCH', `${A}/auth/users/{zz}`, { body: { role: 'director' } });
  await step(admin, 'POST', `${A}/auth/users/{zz}/reset-password`, { body: { new_password: 'reset-pass-1' } });
  await step(admin, 'DELETE', `${A}/auth/users/${users[admin].id}`, { name: 'self' });
  await step(admin, 'DELETE', `${A}/auth/users/{zz}`);
  await step(admin, 'DELETE', `${A}/auth/users/{zz}`, { name: 'already gone' });

  // ── Branches ─────────────────────────────────────────────────────────────
  await step('anon', 'GET', `${A}/branches`);
  await step(admin, 'POST', `${A}/branches`, { body: { name: 'ZZ' } });
  await step(admin, 'POST', `${A}/branches`, {
    body: { name: 'ZZ Depot', slug: 'zz-depot', address: 'Road 1', area: 'Industrial Area', delivery_radius_km: 4.5 },
    save: { depot: 'id' },
  });
  await step(admin, 'PATCH', `${A}/branches/{depot}`, { body: { name: 'ZZ Depot 2', is_active: false, slug: 'ignored' } });
  await step(admin, 'PATCH', `${A}/branches/{depot}`, { body: { name: '' } });
  await step(secretary, 'POST', `${A}/branches`, { body: {} });

  // ── Categories and brands ────────────────────────────────────────────────
  await step('anon', 'GET', `${A}/categories`);
  await step('anon', 'GET', `${A}/brands`);
  await step(secretary, 'POST', `${A}/categories`, { body: { name: '' } });
  await step(secretary, 'POST', `${A}/categories`, { body: { name: "ZZ Printer's Parts — 1,000 ×2 (Category Q)" }, save: { cat: 'id' } });
  await step(secretary, 'POST', `${A}/categories`, { body: { name: "ZZ Printer's Parts — 1,000 ×2 (Category Q)" }, name: 'duplicate' });
  await step(secretary, 'PATCH', `${A}/categories/{cat}`, { body: { description: 'About', name: 'ZZ Renamed (category b)' } });
  await step(secretary, 'POST', `${A}/categories/{cat}/move?direction=up`);
  await step(secretary, 'POST', `${A}/categories/{cat}/move?direction=down`);
  await step(secretary, 'POST', `${A}/categories/{cat}/move?direction=left`);
  await step('anon', 'GET', `${A}/categories`, { name: 'after changes' });
  await step(secretary, 'POST', `${A}/brands`, { body: { name: 'ZZ Brand Ünit' }, save: { brand: 'id' } });
  await step(secretary, 'POST', `${A}/brands`, { body: { name: 'ZZ Brand Ünit' }, name: 'duplicate' });

  // ── Products ─────────────────────────────────────────────────────────────
  for (const q of ['', '?limit=5&page=3', '?search=valve&limit=50', '?min_price=100000&max_price=900000&limit=10',
    '?limit=900', '?is_online_exclusive=false&limit=3']) {
    await step('anon', 'GET', `${A}/products${q}`);
    await step(secretary, 'GET', `${A}/products${q}`);
  }
  for (const q of ['?stock_status=in_stock&limit=40', '?stock_status=low_stock&limit=40', '?stock_status=out_of_stock&limit=40',
    '?status=inactive', '?status=active&limit=500']) {
    await step(admin, 'GET', `${A}/products${q}`);
  }
  await step(admin, 'POST', `${A}/products`, { body: { name: '', price_kes: -1 } });
  await step(admin, 'POST', `${A}/products`, { body: { name: 'ZZ Gripper', price_kes: 'abc', unit_value: 0, suppliers: [{}] } });
  const supplier = sql('printex_py', 'select id from suppliers order by name limit 1');
  await step(admin, 'POST', `${A}/products`, {
    body: {
      name: 'ZZ Gripper Pad', price_kes: 125000, buying_price_usd: 900, category_id: '{cat}', brand_id: '{brand}',
      part_number: 'ZZ.100/2', unit: 'pcs', unit_value: 2.5, tags: ['a'], images: ['/media/x.png'],
      suppliers: supplier ? [{ supplier_id: supplier, price_usd: 850 }] : [],
    },
    save: { prod: 'id', slug: 'slug' },
  });
  await step(admin, 'POST', `${A}/products`, { body: { name: 'ZZ Gripper Pad', price_kes: 700, status: 'Inactive' }, save: { prod2: 'id' } });
  await step(admin, 'POST', `${A}/products`, { body: { name: 'ZZ Third', price_kes: 1, sku: 'ZZ-1' }, save: { prod3: 'id' } });
  await step(admin, 'POST', `${A}/products`, { body: { name: 'ZZ Fourth', price_kes: 1, sku: 'ZZ-1' }, name: 'duplicate sku' });
  await step(admin, 'POST', `${A}/products`, { body: { name: 'ZZ Bad', price_kes: 1, status: 'sold' } });
  await step('anon', 'GET', `${A}/products/{slug}`);
  await step(secretary, 'GET', `${A}/products/{prod}`);
  await step('anon', 'GET', `${A}/products/{prod2}`, { name: 'inactive by id' });
  await step('anon', 'GET', `${A}/products/does-not-exist`);
  await step(admin, 'PATCH', `${A}/products/{prod2}`, { body: { price_kes: 5000, name: 'ZZ Priced', status: 'active' } });
  await step(admin, 'PATCH', `${A}/products/{prod}`, { body: { suppliers: [], description: 'Text', tags: [] } });
  await step(admin, 'PATCH', `${A}/products/{prod}`, { body: { name: '' } });
  await step(admin, 'DELETE', `${A}/products/{prod3}`);
  await step(admin, 'GET', `${A}/products?search=ZZ&limit=20`);

  // ── Inventory ────────────────────────────────────────────────────────────
  const branch = sql('printex_py', 'select branch_id from inventory_items group by branch_id order by count(*) desc limit 1');
  for (const who of [admin, secretary]) {
    await step(who, 'GET', `${A}/inventory?limit=200`);
    await step(who, 'GET', `${A}/inventory?limit=25&page=2&register_column=a`);
    await step(who, 'GET', `${A}/inventory?stock_status=low_stock&limit=100`);
    await step(who, 'GET', `${A}/inventory?search=valve&branch_id=${branch}`);
    await step(who, 'GET', `${A}/inventory/letters`);
    await step(who, 'GET', `${A}/inventory/letters?stock_status=out_of_stock&search=a`);
  }
  await step(admin, 'GET', `${A}/inventory?register_column=other&limit=200`);
  await step(admin, 'GET', `${A}/inventory?register_column=AB`);
  const byId = async (py, node) => {
    const clean = (list) => JSON.stringify(list.map((x) => `${x.product_id}:${x.quantity_on_hand}:${x.stock_status}`).sort());
    return py.status === 200 && node.status === 200 && clean(py.data) === clean(node.data) ? [] : ['branch stock differs'];
  };
  await step(admin, 'GET', `${A}/inventory/${branch}?low_stock_only=true`, { compare: byId, name: 'unordered list' });
  await step(admin, 'POST', `${A}/inventory/restock/{prod}/${branch}?quantity=0`);
  await step(admin, 'POST', `${A}/inventory/adjust/{prod}/${branch}?delta=-1`, { name: 'nothing on hand' });
  await step(admin, 'POST', `${A}/inventory/restock/{prod}/${branch}?quantity=12&note=first`, { save: { item: 'id' } });
  await step(admin, 'POST', `${A}/inventory/restock/{prod}/${branch}?quantity=3`);
  await step(secretary, 'POST', `${A}/inventory/adjust/{prod}/${branch}?delta=-4`);
  await step(secretary, 'POST', `${A}/inventory/adjust/{prod}/${branch}?delta=-400`);
  await step(secretary, 'POST', `${A}/inventory/adjust/{prod}/${branch}?delta=0`);
  await step(secretary, 'POST', `${A}/inventory/set/{prod}/${branch}?quantity=2`);
  await step(secretary, 'POST', `${A}/inventory/set/{prod}/${branch}?quantity=2`, { name: 'same again' });
  await step(secretary, 'POST', `${A}/inventory/set/{prod2}/${branch}?quantity=7`, { save: { item2: 'id' } });
  await step(admin, 'PATCH', `${A}/inventory/{item}`, { body: { reorder_point: 1, bin_location: 'S1' } });
  await step(admin, 'PATCH', `${A}/inventory/{item}`, { body: { quantity_on_hand: -1 } });
  await step(admin, 'GET', `${A}/products?search=ZZ&limit=20`, { name: 'after stock changes' });

  // Known differences: the Python API fails on these two, the Node API must not.
  const fixed = async (py, node) => (node.status < 300 ? [] : [`node should succeed, got ${node.status}`]);
  const crashes = async (py, node) => (py.status === 500 && node.status < 300 ? [] : [`expected py=500 and node ok, got ${py.status}/${node.status}`]);
  await step(admin, 'POST', `${A}/products`, { body: { name: 'ZZ Unpriced', price_kes: 0 }, compare: crashes, name: 'price 0' });
  await step(secretary, 'POST', `${A}/categories`, { body: { name: 'ZZ Child', parent_id: '{cat}' }, compare: fixed, name: 'sub-category' });
  await step('anon', 'GET', `${A}/categories`, { compare: crashes, name: 'list with a sub-category' });

  // The ledger both sides wrote must match.
  const ledger = `select p.name, m.quantity_delta, m.quantity_after, m.reason, coalesce(m.note,''), u.full_name
    from stock_movements m join products p on p.id = m.product_id left join users u on u.id = m.user_id
    where p.name like 'ZZ%' order by m.created_at, m.quantity_after`;
  const [a, b] = [sql('printex_py', ledger), sql('printex_node', ledger)];
  console.log(a === b ? `  stock ledger identical (${a.split('\n').length} rows)` : `DIFF stock ledger\n${a}\n--\n${b}`);
};
