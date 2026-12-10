'use strict';
// Port of backend/app/ratings/router.py
const db = require('../db');
const v = require('../validate');
const { notFound } = require('../errors');
const { pyRound } = require('../lib/py');

const summary = (product, mine) => ({
  product_id: product.id,
  rating_avg: product.rating_avg === null ? null : Number(product.rating_avg),
  rating_count: product.rating_count || 0,
  my_stars: mine,
});

// Change one rating and rewrite the product's stored average in the same
// transaction. The product row is locked so two ratings cannot overwrite each other.
function change(productId, write) {
  return db.tx(async (t) => {
    const [product] = await t.find('products', 'WHERE id = $1 FOR UPDATE', [productId]);
    if (!product) throw notFound('Product');
    await write(t);
    const { avg, n } = await t.one('SELECT avg(stars) AS avg, count(id) AS n FROM product_ratings WHERE product_id = $1', [productId]);
    await t.update('products', product, { rating_avg: avg === null ? null : pyRound(Number(avg), 2), rating_count: n });
    return product;
  });
}

module.exports = (r) => {
  r.get('/ratings/mine', 'any', async (req) => (
    await db.q('SELECT product_id, stars FROM product_ratings WHERE user_id = $1', [req.user.id]))
    .map((x) => ({ product_id: x.product_id, stars: x.stars })));

  // Anyone can read the average; my_stars is null when signed out.
  r.get('/ratings/:productId', 'optional', async (req) => {
    const product = await db.get('products', req.params.productId);
    if (!product) throw notFound('Product');
    let mine = null;
    if (req.user) {
      const row = await db.one('SELECT stars FROM product_ratings WHERE user_id = $1 AND product_id = $2', [req.user.id, product.id]);
      mine = row ? row.stars : null;
    }
    return summary(product, mine);
  });

  r.put('/ratings/:productId', 'any', async (req) => {
    const { stars } = v.body(req, { stars: v.int({ ge: 1, le: 5 }) });
    const product = await change(req.params.productId, (t) => t.q(
      `INSERT INTO product_ratings (id, user_id, product_id, stars) VALUES (gen_random_uuid(), $1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET stars = excluded.stars,
         updated_at = CASE WHEN product_ratings.stars = excluded.stars THEN product_ratings.updated_at ELSE now() END`,
      [req.user.id, req.params.productId, stars],
    ));
    return summary(product, stars);
  });

  r.delete('/ratings/:productId', 'any', async (req) => {
    const product = await change(req.params.productId, (t) => t.q(
      'DELETE FROM product_ratings WHERE user_id = $1 AND product_id = $2', [req.user.id, req.params.productId],
    ));
    return summary(product, null);
  });
};
