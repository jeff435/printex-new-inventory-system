'use strict';
// Exact decimals as [BigInt mantissa, scale], for money worked out the way
// Python's Decimal does it, so no cent is lost to binary rounding.

function dec(value) {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(value).trim());
  if (!m || !(m[2] || m[3])) throw new Error(`Not a number: ${value}`);
  const [, sign, whole, frac = '', exp = '0'] = m;
  let mantissa = BigInt(whole + frac) * (sign === '-' ? -1n : 1n);
  let scale = frac.length - Number(exp);
  if (scale < 0) { mantissa *= 10n ** BigInt(-scale); scale = 0; }
  return [mantissa, scale];
}
const mul = ([a, s], [b, t]) => [a * b, s + t];
const rescale = ([a, s], scale) => a * 10n ** BigInt(scale - s);
const add = (x, y) => { const s = Math.max(x[1], y[1]); return [rescale(x, s) + rescale(y, s), s]; };
const sub = (x, y) => add(x, [-y[0], y[1]]);
const less = (x, y) => sub(x, y)[0] < 0n;
const min = (x, y) => (less(y, x) ? y : x);
// Whole number, halves away from zero (ROUND_HALF_UP).
function toCents([a, s]) {
  const unit = 10n ** BigInt(s);
  const abs = a < 0n ? -a : a;
  const q = abs / unit + (2n * (abs % unit) >= unit ? 1n : 0n);
  return Number(a < 0n ? -q : q);
}

// The text Python's str(Decimal) gives: "250", "250.50".
function text([a, s]) {
  const digits = (a < 0n ? -a : a).toString().padStart(s + 1, '0');
  const body = s ? `${digits.slice(0, -s)}.${digits.slice(-s)}` : digits;
  return a < 0n ? `-${body}` : body;
}

module.exports = { dec, mul, add, sub, less, min, toCents, text };
