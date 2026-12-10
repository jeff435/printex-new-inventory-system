'use strict';
// How Python rounds and prints numbers and dates, where the two languages differ.

// round(x, n): nearest, with exact halves going to the even digit.
function pyRound(x, places = 2) {
  const exact = Math.abs(x).toFixed(40);
  const dot = exact.indexOf('.');
  const rest = exact.slice(dot + 1 + places);
  if (!/^50*$/.test(rest)) return Number(x.toFixed(places));
  const kept = BigInt(exact.slice(0, dot) + exact.slice(dot + 1, dot + 1 + places));
  const even = kept % 2n === 0n ? kept : kept + 1n;
  return Math.sign(x) * (Number(even) / 10 ** places);
}

// f"{x:,.{places}f}"
function grouped(x, places = 2) {
  const [whole, frac] = pyRound(Number(x), places).toFixed(places).split('.');
  return whole.replace(/\B(?=(\d{3})+$)/g, ',') + (frac ? `.${frac}` : '');
}

// str(float): a whole number keeps its ".0".
const floatStr = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

// Integer cents (a number, or the text a database sum gives) as "123.45".
function centsText(cents) {
  const n = BigInt(String(cents ?? 0).split('.')[0] || '0');
  const abs = (n < 0n ? -n : n).toString().padStart(3, '0');
  return `${n < 0n ? '-' : ''}${abs.slice(0, -2)}.${abs.slice(-2)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const two = (n) => String(n).padStart(2, '0');

// East Africa Time has no daylight saving: a Date moved 3 hours on, read with
// the getUTC* methods, shows Nairobi wall-clock time.
const NAIROBI_MS = 3 * 3600000;
const nairobi = (ms = Date.now()) => new Date(ms + NAIROBI_MS);

// "03 Dec 2026" from a Date (UTC fields) or from ISO text.
function dayMonthYear(value) {
  const d = typeof value === 'string' ? new Date(`${value.slice(0, 10)}T00:00:00Z`) : value;
  return `${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
const clock = (d) => `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;

// A stored UTC time written in Nairobi time, keeping the microseconds.
function toNairobi(stamp) {
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d+)?/.exec(stamp);
  const local = new Date(Date.parse(`${m[1]}Z`) + NAIROBI_MS).toISOString().slice(0, 19);
  return `${local}${m[2] || ''}+03:00`;
}

// The way Pydantic writes back a date-time it was given in a query string.
function echoDatetime(text) {
  if (text === undefined || text === null) return null;
  const m = /^(\d{4}-\d\d-\d\d)(?:[Tt _](\d\d:\d\d)(?::(\d\d)(?:\.(\d+))?)?([Zz]|[+-]\d\d:?\d\d)?)?$/.exec(text);
  if (!m) return text;
  const [, date, time = '00:00', seconds = '00', fraction, zone] = m;
  const micro = fraction && Number(fraction) ? `.${fraction.slice(0, 6).padEnd(6, '0')}` : '';
  let tz = '';
  if (zone) {
    tz = /^([Zz]|[+-]00:?00)$/.test(zone) ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(-2)}`;
  }
  return `${date}T${time}:${seconds}${micro}${tz}`;
}

module.exports = {
  pyRound, grouped, floatStr, centsText, MONTHS, MONTHS_LONG, WEEKDAYS, two, NAIROBI_MS, nairobi, dayMonthYear, clock,
  toNairobi, echoDatetime,
};
