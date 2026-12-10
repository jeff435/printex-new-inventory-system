'use strict';
// Shillings per US dollar, for display only (analytics/exchange_rate.py). Stored
// prices are never changed by it. The table comes from migration 023.
const db = require('../db');
const { dec, mul, toCents, text } = require('../lib/decimal');

const KEY = 'usd_to_kes_rate';
const DEFAULT_RATE = '130.20';

// { text: "130.20", positive, updated_at }
const wrap = (value, updatedAt) => ({ text: value, positive: dec(value)[0] !== 0n, updated_at: updatedAt });

async function getRate() {
  const row = await db.one('SELECT value, updated_at FROM app_settings WHERE key = $1', [KEY]);
  return row ? wrap(row.value, row.updated_at) : wrap(DEFAULT_RATE, null);
}

// Rounded to 2 places, halves up.
async function setRate(value) {
  const cents = toCents(mul(dec(value), dec('100')));
  const rounded = text([BigInt(cents), 2]);
  await db.q(`INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [KEY, rounded]);
  return rounded;
}

// A dollar amount in shillings, as a number.
const toKes = (usd, rate) => toCents(mul(mul(dec(usd || 0), dec(rate.text)), dec('100'))) / 100;

module.exports = { getRate, setRate, toKes };
