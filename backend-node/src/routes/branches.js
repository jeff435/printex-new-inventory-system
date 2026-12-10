'use strict';
// Port of backend/app/branches/router.py
const db = require('../db');
const v = require('../validate');
const { notFound, invalid } = require('../errors');

const branchOut = (b) => ({
  id: b.id, name: b.name, slug: b.slug, address: b.address, area: b.area, city: b.city, phone: b.phone,
  email: b.email,
  delivery_radius_km: Number(b.delivery_radius_km) || 10.0,
  is_active: b.is_active,
  manager_id: b.manager_id,
});
const pick = (o, ...drop) => Object.fromEntries(Object.entries(o).filter(([k]) => !drop.includes(k)));

module.exports = (r) => {
  r.get('/branches', 'public', async () => (await db.find('branches', 'ORDER BY name', [])).map(branchOut));

  r.post('/branches', 'director', async (req) => {
    const body = v.rawDict(req);
    for (const field of ['name', 'slug', 'address', 'area']) if (!body[field]) throw invalid(`${field}: is required`);
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
    const branch = await db.insert('branches', {
      name: body.name, slug: body.slug, address: body.address, area: body.area,
      city: has('city') ? body.city : 'Nairobi', phone: body.phone, email: body.email,
      delivery_radius_km: has('delivery_radius_km') ? body.delivery_radius_km : 10.0,
      is_active: has('is_active') ? body.is_active : true,
    });
    return pick(branchOut(branch), 'manager_id');
  }, { status: 201 });

  r.patch('/branches/:branchId', 'director', async (req) => {
    const body = v.rawDict(req);
    const branch = await db.get('branches', req.params.branchId);
    if (!branch) throw notFound('Branch');
    const changes = {};
    for (const [key, val] of Object.entries(body)) {
      if (!['name', 'address', 'area', 'city', 'phone', 'email', 'delivery_radius_km', 'is_active', 'manager_id'].includes(key)) continue;
      if (['name', 'address', 'area'].includes(key) && !val) throw invalid(`${key}: cannot be blank`);
      changes[key] = val;
    }
    return pick(branchOut(await db.update('branches', branch, changes)), 'email', 'manager_id');
  });
};
