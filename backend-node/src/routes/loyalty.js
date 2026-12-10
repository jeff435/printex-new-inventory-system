'use strict';
// Port of backend/app/loyalty/router.py
const db = require('../db');
const v = require('../validate');
const { grouped } = require('../lib/py');
const { MIN_REDEEM_POINTS, discountFor, accountOut, loyaltyAccount } = require('../shop/accounts');

module.exports = (r) => {
  r.get('/loyalty/account', 'any', async (req) => accountOut(await loyaltyAccount(db, req.user.id)));

  r.get('/loyalty/transactions', 'any', async (req) => {
    const q = v.query(req, { page: v.def(v.int({ ge: 1 }), 1), limit: v.def(v.int({ ge: 1, le: 50 }), 20) });
    const [account] = await db.find('loyalty_accounts', 'WHERE user_id = $1', [req.user.id]);
    if (!account) return { items: [], total: 0 };
    const { n } = await db.one('SELECT count(*) AS n FROM loyalty_transactions WHERE loyalty_account_id = $1', [account.id]);
    const rows = await db.find('loyalty_transactions',
      `WHERE loyalty_account_id = $1 ORDER BY created_at DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, [account.id]);
    return {
      items: rows.map((x) => ({
        id: x.id, type: x.type, points: x.points, balance_after: x.balance_after,
        description: x.description, order_id: x.order_id,
      })),
      total: n,
    };
  });

  // What a number of points would take off an order.
  r.get('/loyalty/redeem-preview', 'any', async (req) => {
    const { points } = v.query(req, { points: v.int({ ge: 1 }) });
    const account = await loyaltyAccount(db, req.user.id);
    const refuse = (message) => ({
      points_to_use: points, kes_discount: 0, points_remaining: account.points_balance, valid: false, message,
    });
    if (points < MIN_REDEEM_POINTS) return refuse(`Minimum redemption is ${MIN_REDEEM_POINTS} points`);
    if (account.points_balance < points) return refuse(`You only have ${account.points_balance} points available`);
    const discount = discountFor(points);
    return {
      points_to_use: points,
      kes_discount: discount,
      points_remaining: account.points_balance - points,
      valid: true,
      message: `Redeeming ${points} points saves you KES ${grouped(discount / 100, 2)}`,
    };
  });
};
