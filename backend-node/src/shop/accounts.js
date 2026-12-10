'use strict';
// Port of backend/app/loyalty/service.py and backend/app/wallet/service.py.
// Money is KES cents. Each function takes the database or a transaction.
const { grouped } = require('../lib/py');

const CENTS_PER_POINT_EARN = 1000; // spend KES 10, earn 1 point
const CENTS_PER_POINT_REDEEM = 50; // 1 point is worth KES 0.50
const MIN_REDEEM_POINTS = 100;
const TIERS = [['bronze', 0], ['silver', 1000], ['gold', 5000], ['platinum', 15000]];

const tierIndex = (lifetime) => TIERS.reduce((best, [, from], i) => (lifetime >= from ? i : best), 0);
const tierOf = (lifetime) => TIERS[tierIndex(lifetime)][0];
const discountFor = (points) => points * CENTS_PER_POINT_REDEEM;

function accountOut(a) {
  const next = TIERS[tierIndex(a.lifetime_points) + 1];
  return {
    id: a.id,
    points_balance: a.points_balance,
    lifetime_points: a.lifetime_points,
    tier: a.tier,
    tier_progress: {
      current: tierOf(a.lifetime_points),
      next: next ? next[0] : null,
      points_to_next: next ? Math.max(0, next[1] - a.lifetime_points) : 0,
    },
    kes_value: discountFor(a.points_balance),
  };
}

// The user's row in `table`, made on first use and locked while in a transaction.
async function ownRow(t, table, userId) {
  await t.q(`INSERT INTO ${table} (id, user_id${table === 'wallets' ? ', balance_kes' : ', points_balance, lifetime_points, tier'})
    VALUES (gen_random_uuid(), $1${table === 'wallets' ? ', 0' : ", 0, 0, 'BRONZE'"}) ON CONFLICT (user_id) DO NOTHING`, [userId]);
  const [row] = await t.find(table, 'WHERE user_id = $1 FOR UPDATE', [userId]);
  return row;
}
const loyaltyAccount = (t, userId) => ownRow(t, 'loyalty_accounts', userId);
const wallet = (t, userId) => ownRow(t, 'wallets', userId);

// Points for a delivered order.
async function earnPoints(t, userId, orderId, totalCents) {
  const points = Math.floor(totalCents / CENTS_PER_POINT_EARN);
  if (points <= 0) return;
  const account = await loyaltyAccount(t, userId);
  const lifetime = account.lifetime_points + points;
  await t.update('loyalty_accounts', account, {
    points_balance: account.points_balance + points, lifetime_points: lifetime, tier: tierOf(lifetime),
  });
  await t.insert('loyalty_transactions', {
    loyalty_account_id: account.id, order_id: orderId, type: 'earn', points,
    balance_after: account.points_balance, description: 'Points earned from order',
  });
}

const formatKes = (cents) => `KES ${grouped(cents / 100, 2)}`;
const walletOut = (w) => ({ id: w.id, balance_kes: w.balance_kes, balance_display: formatKes(w.balance_kes) });

// Add to (or, with a negative amount, take from) a locked wallet and log it.
async function moveMoney(t, w, amount, entry) {
  await t.update('wallets', w, { balance_kes: w.balance_kes + amount });
  await t.insert('wallet_transactions', { wallet_id: w.id, amount_kes: amount, balance_after_kes: w.balance_kes, ...entry });
}

module.exports = {
  MIN_REDEEM_POINTS, discountFor, accountOut, loyaltyAccount, earnPoints, wallet, walletOut, formatKes, moveMoney,
};
