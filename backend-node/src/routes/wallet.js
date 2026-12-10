'use strict';
// Port of backend/app/wallet/router.py
const crypto = require('crypto');
const db = require('../db');
const v = require('../validate');
const { invalid } = require('../errors');
const { wallet, walletOut, formatKes, moveMoney } = require('../shop/accounts');

const topUp = (amount) => {
  if (amount < 10000) throw new v.ValueError('Minimum top-up is KES 100');
  if (amount > 10000000) throw new v.ValueError('Maximum top-up is KES 100,000');
  return amount;
};

module.exports = (r) => {
  r.get('/wallet/balance', 'any', async (req) => walletOut(await wallet(db, req.user.id)));

  // Simulated: no payment is collected (as in Python).
  r.post('/wallet/topup', 'any', async (req) => {
    const { amount_kes: amount } = v.body(req, { amount_kes: v.int({ check: topUp }) });
    return db.tx(async (t) => {
      const w = await wallet(t, req.user.id);
      await moveMoney(t, w, amount, {
        type: 'top_up',
        reference: `TOPUP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        description: `Wallet top-up of ${formatKes(amount)}`,
      });
      return walletOut(w);
    });
  });

  r.get('/wallet/transactions', 'any', async (req) => {
    const q = v.query(req, { page: v.def(v.int({ ge: 1 }), 1), limit: v.def(v.int({ ge: 1, le: 50 }), 20) });
    const [w] = await db.find('wallets', 'WHERE user_id = $1', [req.user.id]);
    if (!w) return { items: [], total: 0 };
    const { n } = await db.one('SELECT count(*) AS n FROM wallet_transactions WHERE wallet_id = $1', [w.id]);
    const rows = await db.find('wallet_transactions',
      `WHERE wallet_id = $1 ORDER BY created_at DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, [w.id]);
    return {
      items: rows.map((x) => ({
        id: x.id, type: x.type, amount_kes: x.amount_kes, balance_after_kes: x.balance_after_kes,
        description: x.description, reference: x.reference, order_id: x.order_id,
      })),
      total: n,
    };
  });

  // The amount taken is always the order's own total, not the one sent.
  r.post('/wallet/pay', 'any', async (req) => {
    const body = v.body(req, { order_id: v.str(), amount_kes: v.int({ ge: 1 }) });
    return db.tx(async (t) => {
      const order = await t.get('orders', body.order_id);
      if (!order) throw invalid('Order not found');
      if (order.user_id !== req.user.id) throw invalid("This order doesn't belong to you");
      const w = await wallet(t, req.user.id);
      if (w.balance_kes < order.total_kes) {
        throw invalid(`Insufficient balance. You have ${formatKes(w.balance_kes)}, need ${formatKes(order.total_kes)}`);
      }
      await moveMoney(t, w, -order.total_kes, { order_id: order.id, type: 'payment', description: 'Payment for order' });
      return walletOut(w);
    });
  });
};
