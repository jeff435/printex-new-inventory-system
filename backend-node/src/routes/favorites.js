'use strict';
// Port of backend/app/favorites/router.py
const db = require('../db');
const { notFound } = require('../errors');

module.exports = (r) => {
  r.get('/favorites', 'any', async (req) => {
    const rows = await db.q(`SELECT p.* FROM products p JOIN favorites f ON f.product_id = p.id
      WHERE f.user_id = $1 ORDER BY f.created_at DESC`, [req.user.id]);
    return rows.map((p) => ({
      id: p.id, sku: p.sku, name: p.name, slug: p.slug, price_kes: p.price_kes,
      compare_price_kes: p.compare_price_kes, thumbnail_url: p.thumbnail_url, unit: p.unit,
      unit_value: p.unit_value === null ? null : Number(p.unit_value), status: p.status.toLowerCase(),
    }));
  });

  r.get('/favorites/ids', 'any', async (req) => (
    await db.q('SELECT product_id FROM favorites WHERE user_id = $1', [req.user.id])).map((x) => x.product_id));

  r.post('/favorites/:productId', 'any', async (req) => {
    const product = await db.get('products', req.params.productId);
    if (!product) throw notFound('Product');
    await db.q(`INSERT INTO favorites (id, user_id, product_id) VALUES (gen_random_uuid(), $1, $2)
      ON CONFLICT (user_id, product_id) DO NOTHING`, [req.user.id, product.id]);
    return { success: true, favorited: true };
  }, { status: 201 });

  r.delete('/favorites/:productId', 'any', async (req) => {
    await db.q('DELETE FROM favorites WHERE user_id = $1 AND product_id = $2', [req.user.id, req.params.productId]);
    return { success: true, favorited: false };
  });
};
