'use strict';
// Request validation with the same messages the Python API (Pydantic) returns,
// e.g. "name: String should have at least 1 character".
const { invalid } = require('./errors');

class Fail extends Error {}
// Custom checks throw this; it is reported as "field: Value error, <message>".
class ValueError extends Error {}

const MISSING = Symbol('missing');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function field(type, opts) {
  return { type, ...opts };
}
const str = (o = {}) => field('str', o);
const int = (o = {}) => field('int', o);
const float = (o = {}) => field('float', o);
const bool = (o = {}) => field('bool', o);
const decimal = (o = {}) => field('decimal', o); // result is the text Python's str(Decimal) gives
const date = (o = {}) => field('date', o); // result is "YYYY-MM-DD"
const datetime = (o = {}) => field('datetime', o); // result is ISO text with an offset (naive = UTC)
const email = (o = {}) => field('email', o);
const dict = (o = {}) => field('dict', o);
const any = (o = {}) => field('any', o);
const list = (of, o = {}) => field('list', { of, ...o });
const literal = (values, o = {}) => field('literal', { values, ...o });
const object = (fields, o = {}) => field('object', { fields, ...o });
// Optional[...] = None
const opt = (spec) => ({ ...spec, optional: true, default: null });
// A field with a default value (may be left out, but not set to null).
const def = (spec, value) => ({ ...spec, default: value });

function coerce(spec, value, loc, errors) {
  const label = loc.length ? loc.join('.') : 'value';
  const bad = (msg) => { errors.push(`${label}: ${msg}`); throw new Fail(); };

  switch (spec.type) {
    case 'str':
    case 'email': {
      if (typeof value !== 'string') bad('Input should be a valid string');
      if (spec.type === 'email') {
        const m = /^[^\s@<>()[\]\\,;:"]+@([^\s@.]+\.)+[^\s@.]{2,}$/.exec(value.trim());
        if (!m) bad('value is not a valid email address: The email address is not valid.');
        const at = value.trim().lastIndexOf('@');
        return value.trim().slice(0, at + 1) + value.trim().slice(at + 1).toLowerCase();
      }
      if (spec.minLength !== undefined && [...value].length < spec.minLength) {
        bad(`String should have at least ${plural(spec.minLength, 'character')}`);
      }
      if (spec.maxLength !== undefined && [...value].length > spec.maxLength) {
        bad(`String should have at most ${plural(spec.maxLength, 'character')}`);
      }
      if (spec.pattern && !new RegExp(spec.pattern).test(value)) bad(`String should match pattern '${spec.pattern}'`);
      return value;
    }
    case 'int':
    case 'float': {
      const isInt = spec.type === 'int';
      const noun = isInt ? 'integer' : 'number';
      let n = value;
      if (typeof value === 'string') {
        const t = value.trim();
        const ok = isInt ? /^[+-]?\d+(\.0*)?$/.test(t) : t !== '' && Number.isFinite(Number(t));
        if (!ok) bad(`Input should be a valid ${noun}, unable to parse string as ${isInt ? 'an' : 'a'} ${noun}`);
        n = Number(t);
      } else if (typeof value === 'boolean') {
        n = value ? 1 : 0;
      } else if (typeof value !== 'number') {
        bad(`Input should be a valid ${noun}`);
      }
      if (isInt && !Number.isInteger(n)) bad('Input should be a valid integer, got a number with a fractional part');
      if (spec.ge !== undefined && n < spec.ge) bad(`Input should be greater than or equal to ${spec.ge}`);
      if (spec.gt !== undefined && n <= spec.gt) bad(`Input should be greater than ${spec.gt}`);
      if (spec.le !== undefined && n > spec.le) bad(`Input should be less than or equal to ${spec.le}`);
      if (spec.lt !== undefined && n >= spec.lt) bad(`Input should be less than ${spec.lt}`);
      return n;
    }
    case 'bool': {
      if (typeof value === 'boolean') return value;
      const t = String(value).toLowerCase();
      if (['1', 'true', 'yes', 'on', 't', 'y'].includes(t)) return true;
      if (['0', 'false', 'no', 'off', 'f', 'n'].includes(t)) return false;
      return bad(typeof value === 'string' || typeof value === 'number'
        ? 'Input should be a valid boolean, unable to interpret input'
        : 'Input should be a valid boolean');
    }
    case 'decimal': {
      if (typeof value !== 'number' && typeof value !== 'string') {
        bad('Decimal input should be an integer, float, string or Decimal object');
      }
      const text = String(value).trim();
      if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text)) bad('Input should be a valid decimal');
      if (spec.ge !== undefined && Number(text) < spec.ge) bad(`Input should be greater than or equal to ${spec.ge}`);
      if (spec.gt !== undefined && Number(text) <= spec.gt) bad(`Input should be greater than ${spec.gt}`);
      if (spec.le !== undefined && Number(text) > spec.le) bad(`Input should be less than or equal to ${spec.le}`);
      return text.replace(/^\+/, '').replace(/^(-?)0+(?=\d)/, '$1').replace(/^(-?)\./, '$10.').replace(/\.(?=$|[eE])/, '');
    }
    case 'datetime':
    case 'date': {
      const moment = spec.type === 'datetime';
      if (moment && typeof value === 'number') {
        return new Date(value * (Math.abs(value) > 2e10 ? 1 : 1000)).toISOString().replace('.000Z', 'Z').replace('Z', '+00:00');
      }
      if (typeof value !== 'string') bad(`Input should be a valid ${moment ? 'datetime' : 'date'}`);
      const fail = (why) => bad(`Input should be a valid ${moment ? 'datetime or date' : 'date or datetime'}, ${why}`);
      if (value.length < 10) fail('input is too short');
      if (!/^\d{4}/.test(value)) fail('invalid character in year');
      if (value[4] !== '-' || value[7] !== '-') fail('invalid date separator, expected `-`');
      if (!/^\d\d$/.test(value.slice(5, 7))) fail('invalid character in month');
      if (!/^\d\d$/.test(value.slice(8, 10))) fail('invalid character in day');
      const [y, m, d] = value.slice(0, 10).split('-').map(Number);
      if (m < 1 || m > 12) fail('month value is outside expected range of 1-12');
      if (d < 1 || d > new Date(Date.UTC(2000 + (y % 400), m, 0)).getUTCDate()) fail('day value is outside expected range');
      const rest = value.slice(10);
      if (moment) {
        if (!rest) return `${value}T00:00:00+00:00`;
        const m = /^[Tt _]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?([Zz]|[+-]\d\d:?\d\d)?$/.exec(rest);
        if (!m) fail('unexpected extra characters at the end of the input');
        return m[4] ? value : `${value}+00:00`;
      }
      if (rest && !/^[T ]00:00(:00(\.0+)?)?(Z|\+00:00)?$/.test(rest)) {
        if (/^[T ]\d\d:\d\d/.test(rest)) bad('Datetimes provided to dates should have zero time - e.g. be exact dates');
        fail('unexpected extra characters at the end of the input');
      }
      return value.slice(0, 10);
    }
    case 'literal': {
      if (!spec.values.includes(value)) {
        const names = spec.values.map((x) => `'${x}'`);
        bad(`Input should be ${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`);
      }
      return value;
    }
    case 'dict':
      if (!isObject(value)) bad('Input should be a valid dictionary');
      return value;
    case 'list': {
      if (!Array.isArray(value)) bad('Input should be a valid list');
      if (spec.minLength !== undefined && value.length < spec.minLength) {
        bad(`List should have at least ${plural(spec.minLength, 'item')} after validation, not ${value.length}`);
      }
      if (spec.maxLength !== undefined && value.length > spec.maxLength) {
        bad(`List should have at most ${plural(spec.maxLength, 'item')} after validation, not ${value.length}`);
      }
      let failed = false;
      const out = value.map((item, i) => {
        try { return apply(spec.of, item, [...loc, i], errors); } catch (e) {
          if (!(e instanceof Fail)) throw e;
          failed = true;
          return undefined;
        }
      });
      if (failed) throw new Fail();
      return out;
    }
    case 'object':
      if (!isObject(value)) bad('Input should be a valid dictionary or object to extract fields from');
      return fields(spec.fields, value, loc, errors, spec.after);
    default:
      return value;
  }
}

function apply(spec, value, loc, errors) {
  const label = loc.length ? loc.join('.') : 'value';
  if (value === MISSING) {
    if ('default' in spec) return typeof spec.default === 'object' && spec.default !== null
      ? JSON.parse(JSON.stringify(spec.default)) : spec.default;
    errors.push(`${label}: Field required`);
    throw new Fail();
  }
  if (value === null && spec.optional) return null;
  const out = coerce(spec, value, loc, errors);
  if (!spec.check) return out;
  try {
    return spec.check(out);
  } catch (e) {
    if (!(e instanceof ValueError)) throw e;
    errors.push(`${label}: Value error, ${e.message}`);
    throw new Fail();
  }
}

function fields(specs, value, loc, errors, after) {
  const out = {};
  let failed = false;
  for (const [name, spec] of Object.entries(specs)) {
    const given = Object.prototype.hasOwnProperty.call(value, name) ? value[name] : MISSING;
    try { out[name] = apply(spec, given, [...loc, name], errors); } catch (e) {
      if (!(e instanceof Fail)) throw e;
      failed = true;
    }
  }
  if (failed) throw new Fail();
  if (after) {
    try { after(out); } catch (e) {
      if (!(e instanceof ValueError)) throw e;
      errors.push(`${loc.length ? loc.join('.') : 'value'}: Value error, ${e.message}`);
      throw new Fail();
    }
  }
  return out;
}

function run(fn) {
  const errors = [];
  try {
    return fn(errors);
  } catch (e) {
    if (e instanceof Fail) throw invalid(errors.join('; ') || 'Invalid request');
    throw e;
  }
}

// body(req, { name: str(), qty: int({ gt: 0 }) }, after?) -> cleaned object
function body(req, specs, after) {
  const raw = req.body;
  if (raw === undefined) throw invalid('value: Field required');
  return run((errors) => {
    if (!isObject(raw)) {
      errors.push('value: Input should be a valid dictionary or object to extract fields from');
      throw new Fail();
    }
    return fields(specs, raw, [], errors, after);
  });
}

// A body that is just "any JSON object" (FastAPI `body: dict`).
function rawDict(req) {
  if (req.body === undefined) throw invalid('value: Field required');
  if (!isObject(req.body)) throw invalid('value: Input should be a valid dictionary');
  return req.body;
}

// query(req, { page: def(int({ ge: 1 }), 1), search: opt(str()) })
function query(req, specs) {
  const raw = {};
  for (const [k, v] of Object.entries(req.query)) raw[k] = Array.isArray(v) ? v[v.length - 1] : v;
  return run((errors) => fields(specs, raw, [], errors));
}

// Drop null values (Pydantic's model_dump(exclude_none=True)).
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));

module.exports = { str, int, float, bool, decimal, date, datetime, email, dict, any, list, literal, object, opt, def, body, rawDict, query, compact, ValueError };
