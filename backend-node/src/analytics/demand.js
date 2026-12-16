'use strict';
// "Who is buying what, and what sells most", worked out from the proforma lines
// (backend/app/analytics/demand.py).
const py = require('../lib/py');

// First match wins, so the more specific rules sit above the general ones.
const FAMILY_RULES = [
  ['Pneumatic & control valves', ['valve', 'pneumatic cylinder']],
  ['Carbon vanes & blades', ['carbon vane', 'carbon blade']],
  ['Wash-up blades & cloth', ['wash-up', 'wash up', 'washup']],
  ['Grippers & gripper tips', ['gripper']],
  ['Springs', ['spring']],
  ['Suckers & nozzles', ['sucker', 'nozzle']],
  ['Sheet separators', ['separator']],
  ['Blankets & blanket tools', ['blanket']],
  ['Belts & suction tapes', ['belt', 'suction tape', 'tapes']],
  ['Filters & filter mats', ['filter']],
  ['Compressors, oil & grease', ['compressor', 'grease', 'oil']],
  ['Motors', ['motor']],
  ['Sensors, switches & electronics', ['sensor', 'limit switch', 'emergency button', 'encoder', 'circuit board', 'switch']],
  ['Screws & fixings', ['screw', 'bolt']],
  ['Gears, shafts & drive parts', ['gear', 'shaft', 'pulley', 'spindle', 'journal', 'bushing', 'flange', 'cam follower', 'torsional', 'bellows', 'pin']],
  ['Protective films & foils', ['protective film', 'protective foil', 'foil', 'film']],
  ['Water trough backing', ['trough backing', 'backing']],
  ['Delivery fans & wheels', ['fan', 'wheel']],
  ['Knives, cutting & polar parts', ['cutting stick', 'knife', 'polar', 'shear key', 'disc for']],
  ['Super blue nets', ['super blue']],
  ['Pumps & diaphragms', ['pump', 'diaphram', 'diaphragm']],
  ['Complete assemblies', ['assembly']],
  ['Stops, rules & guides', ['stop', 'pull rule', 'gauge paper', 'impression jacket', 'jacket']],
];

const MACHINE = /\b(sm|cd|xl|pm|gto)\s?-?(\d{2,3})\b/i;
const NOISE = /\([^)]*\)|\b(original|new|used|second-hand|spare|parts?|consumables?|cpl|complete|assembly|sets?|pairs?|box|bag|rolls?|reference|only|made in \w+|germany)\b|[:,]/gi;
const NUMBERS = /\b\d[\d.,/x×*-]*\s?(mm|cm|m|kg|gm|g|litre|l|hz|vac|va|w|min|pa|a)?\b/gi;
const UNNAMED = /^\(?\s*(client|customer)?\s*(not stated|unknown|n\/?a|none)\s*\)?$/i;

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// str.title(): the first letter of every run of letters.
const title = (s) => String(s).replace(/\p{L}+/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

// "CD74 carbon vanes 245x145x4mm" -> "carbon vanes" (no machine, size or filler).
const cleanName = (description) => (description || '').toLowerCase()
  .replace(NOISE, ' ')
  .replace(new RegExp(MACHINE.source, 'gi'), ' ')
  .replace(NUMBERS, ' ')
  .replace(/\b(d\.s|n\.d\.s)\b/g, ' ')
  .replace(/[^a-z- ]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

function familyOf(description) {
  const s = (description || '').toLowerCase();
  const rule = FAMILY_RULES.find(([, keys]) => keys.some((k) => s.includes(k)));
  if (rule) return rule[0];
  const name = cleanName(description);
  return name ? title(name) : 'Other';
}

function machineOf(description) {
  const m = MACHINE.exec(description || '');
  if (m) return `${m[1].toUpperCase()}${m[2]}`;
  const low = (description || '').toLowerCase();
  if (low.includes('stahl')) return 'Stahl folder';
  return low.includes('polar') ? 'Polar cutter' : null;
}

const customerKey = (name) => (name || '').trim().replace(/\s+/g, ' ').toUpperCase();
const kes = (cents) => py.pyRound(Number(cents || 0), 0) / 100;
const round2 = (x) => py.pyRound(x, 2);
const sumOf = (list, key) => list.reduce((n, x) => n + x[key], 0);
const companies = (n) => `compan${n === 1 ? 'y' : 'ies'}`;
const get = (map, key, make) => { if (!map.has(key)) map.set(key, make()); return map.get(key); };
const bump = (map, key, by) => map.set(key, (map.get(key) || 0) + by);
// Counter.most_common(n): biggest first, ties in the order first seen.
const mostCommon = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n);

const itemKey = (desc, number) => number || `DESC:${cleanName(desc)}|${(desc || '').toLowerCase().trim().replace(/\s+/g, ' ')}`;
const serviceKey = (desc) => cleanName(desc) || (desc || '').trim().toLowerCase() || 'service';
const laterDay = (a, b) => (!a || (b && b > a) ? b || a : a);

// One company's lines -> what it buys most / least, and the services it has had.
// lines: { kind, description, part_number, quantity, line_total_kes }. Parts rank by units (value breaks a tie).
function summariseLines(lines) {
  const parts = new Map();
  const services = new Map();
  for (const l of lines) {
    const qty = Number(l.quantity || 0);
    const total = Math.trunc(Number(l.line_total_kes || 0));
    if ((l.kind || 'PART').toUpperCase() === 'SERVICE') {
      const s = get(services, serviceKey(l.description), () => ({ label: (l.description || '').trim() || 'Service', hours: 0, value: 0 }));
      s.hours += qty;
      s.value += total;
      continue;
    }
    const number = (l.part_number || '').trim().toUpperCase();
    const p = get(parts, itemKey(l.description, number), () => ({
      label: (l.description || '').trim() || number || 'Part', part_number: number || null, units: 0, value: 0,
    }));
    p.units += qty;
    p.value += total;
  }
  const ranked = [...parts.values()].sort((a, b) => b.units - a.units || b.value - a.value || compare(a.label, b.label));
  const shape = (p) => ({ label: p.label, part_number: p.part_number, units: round2(p.units), value: kes(p.value) });
  return {
    parts: ranked.length,
    most: ranked.length ? shape(ranked[0]) : null,
    least: ranked.length > 1 ? shape(ranked[ranked.length - 1]) : null,
    services: [...services.values()].sort((a, b) => b.value - a.value || compare(a.label, b.label))
      .map((s) => ({ label: s.label, hours: round2(s.hours), value: kes(s.value) })),
  };
}

// rows: { invoice_id, customer_name, day, kind, description, part_number, quantity, line_total_kes, pi_number?, status? }
function buildDemand(rows, top = 15) {
  const parts = new Map();
  const families = new Map();
  const machines = new Map();
  const customers = new Map();
  const months = new Map();
  const invoices = new Set();

  for (const row of rows) {
    const { invoice_id: id, day, kind, description: desc, part_number: pn } = row;
    const ck = customerKey(row.customer_name);
    const qty = Number(row.quantity || 0);
    const total = Math.trunc(Number(row.line_total_kes || 0));
    invoices.add(id);
    const c = get(customers, ck, () => ({
      customer: ck, invoices: new Set(), units: 0, parts_kes: 0, services_kes: 0, service_hours: 0,
      families: new Map(), family_units: new Map(), last: null, pmap: new Map(), smap: new Map(), inv_info: new Map(),
    }));
    c.invoices.add(id);
    if (!c.inv_info.has(id)) c.inv_info.set(id, { pi_number: row.pi_number || null, date: day || null, status: String(row.status || '').toLowerCase() || null });
    if (day && (c.last === null || day > c.last)) c.last = day;
    const month = get(months, day ? day.slice(0, 7) : 'unknown', () => ({ parts_kes: 0, services_kes: 0, invoices: new Set() }));
    month.invoices.add(id);

    if ((kind || 'PART').toUpperCase() === 'SERVICE') {
      c.services_kes += total;
      c.service_hours += qty;
      month.services_kes += total;
      const sv = get(c.smap, serviceKey(desc), () => ({ label: (desc || '').trim() || 'Service', hours: 0, value: 0, invoices: new Set(), last: null }));
      sv.hours += qty;
      sv.value += total;
      sv.invoices.add(id);
      sv.last = laterDay(sv.last, day || null);
      continue;
    }
    c.parts_kes += total;
    c.units += qty;
    month.parts_kes += total;

    const number = (pn || '').trim().toUpperCase();
    const key = itemKey(desc, number);
    const cp = get(c.pmap, key, () => ({
      part_number: number || null, labels: new Map(), family: familyOf(desc), machine: machineOf(desc),
      units: 0, value: 0, invoices: new Set(), last: null,
    }));
    bump(cp.labels, (desc || '').trim(), 1);
    cp.units += qty;
    cp.value += total;
    cp.invoices.add(id);
    cp.last = laterDay(cp.last, day || null);
    const part = get(parts, key, () => ({
      part_number: number || null, descriptions: new Map(), family: familyOf(desc), machine: machineOf(desc),
      units: 0, value: 0, customers: new Set(), invoices: new Set(),
    }));
    bump(part.descriptions, (desc || '').trim(), 1);
    part.units += qty;
    part.value += total;
    part.customers.add(ck);
    part.invoices.add(id);
    if (!part.machine) part.machine = machineOf(desc);

    const fam = familyOf(desc);
    const family = get(families, fam, () => ({
      family: fam, units: 0, value: 0, customers: new Set(), invoices: new Set(), parts: new Set(), byCustomer: new Map(),
    }));
    family.units += qty;
    family.value += total;
    family.customers.add(ck);
    family.invoices.add(id);
    family.parts.add(key);
    bump(family.byCustomer, ck, qty);
    bump(c.families, fam, total);
    bump(c.family_units, fam, qty);

    const machine = machineOf(desc);
    if (machine) {
      const m = get(machines, machine, () => ({ machine, units: 0, value: 0, customers: new Set() }));
      m.units += qty;
      m.value += total;
      m.customers.add(ck);
    }
  }

  const people = [...customers.values()];
  const partsValue = sumOf(people, 'parts_kes');
  const totalValue = partsValue + sumOf(people, 'services_kes');
  // Families at least two companies buy: proven demand, so worth offering others.
  const popular = [...families.values()].filter((f) => f.customers.size >= 2)
    .sort((a, b) => b.customers.size - a.customers.size || b.value - a.value)
    .map((f) => f.family);

  const unnamed = (name) => UNNAMED.test((name || '').trim());
  const customerRows = people
    .slice()
    .sort((a, b) => (b.parts_kes + b.services_kes) - (a.parts_kes + a.services_kes))
    .map((c) => {
      const spent = c.parts_kes + c.services_kes;
      return {
        customer: c.customer,
        unnamed: unnamed(c.customer),
        invoices: c.invoices.size,
        units: round2(c.units),
        parts_value: kes(c.parts_kes),
        services_value: kes(c.services_kes),
        service_hours: round2(c.service_hours),
        total_value: kes(spent),
        share_pct: totalValue ? py.pyRound((100 * spent) / totalValue, 1) : 0,
        avg_invoice: kes(spent / Math.max(1, c.invoices.size)),
        last_invoice: c.last || null,
        top_families: mostCommon(c.families, 3).map(([n, v]) => ({ family: n, value: kes(v), units: round2(c.family_units.get(n)) })),
        could_offer: unnamed(c.customer) ? [] : popular.filter((n) => !c.families.has(n)).slice(0, 3),
      };
    });

  // Company by company: every part and service each one has bought, most -> least.
  const companyBuying = customerRows.map((row) => {
    const c = customers.get(row.customer);
    const plist = [...c.pmap.values()].map((p) => ({
      label: mostCommon(p.labels, 1)[0][0] || p.part_number || 'Part', part_number: p.part_number, family: p.family,
      machine: p.machine, units: round2(p.units), value: kes(p.value), times: p.invoices.size, last: p.last,
    })).sort((a, b) => b.units - a.units || b.value - a.value || compare(a.label, b.label));
    const slist = [...c.smap.values()].map((s) => ({
      label: s.label, hours: round2(s.hours), value: kes(s.value), times: s.invoices.size, last: s.last,
    })).sort((a, b) => b.value - a.value || compare(a.label, b.label));
    const invList = [...c.inv_info.values()].map((i) => ({ pi_number: i.pi_number, date: i.date, status: i.status }))
      .sort((a, b) => compare(a.date || '', b.date || '') || compare(a.pi_number || '', b.pi_number || ''));
    const dates = invList.filter((i) => i.date).map((i) => i.date);
    return {
      customer: row.customer, unnamed: row.unnamed, invoices: invList.length,
      first_date: dates[0] || null, last_date: dates[dates.length - 1] || null,
      parts_value: row.parts_value, services_value: row.services_value, total_value: row.total_value,
      parts: plist, services: slist, invoice_list: invList,
      most_bought: plist[0] || null, least_bought: plist.length > 1 ? plist[plist.length - 1] : null,
    };
  });

  const partRows = [...parts.values()].map((p) => ({
    part_number: p.part_number,
    label: mostCommon(p.descriptions, 1)[0][0],
    family: p.family,
    machine: p.machine,
    units: round2(p.units),
    value: kes(p.value),
    customers: p.customers.size,
    invoices: p.invoices.size,
    buyers: [...p.customers].sort(compare).slice(0, 6),
    all_buyers: [...p.customers].sort(compare),
  }));
  const byValueOrder = (a, b) => b.value - a.value || compare(a.label, b.label);
  const byValue = partRows.slice().sort(byValueOrder).slice(0, top);
  const byUnits = partRows.slice().sort((a, b) => b.units - a.units || compare(a.label, b.label)).slice(0, top);
  const byReach = partRows.filter((r) => r.customers >= 2)
    .sort((a, b) => b.customers - a.customers || b.value - a.value).slice(0, top);

  const familyRows = [...families.values()].map((f) => ({
    family: f.family,
    units: round2(f.units),
    value: kes(f.value),
    customers: f.customers.size,
    invoices: f.invoices.size,
    parts: f.parts.size,
    top_buyer: f.byCustomer.size ? mostCommon(f.byCustomer, 1)[0][0] : null,
  })).sort((a, b) => b.value - a.value || compare(a.family, b.family));

  // Company x family, for the heat map.
  const grid = (names, columns) => names.map((name) => ({
    customer: name,
    cells: columns.map((fam) => ({
      family: fam,
      units: round2(customers.get(name).family_units.get(fam) || 0),
      value: kes(customers.get(name).families.get(fam) || 0),
    })),
  }));
  const named = customerRows.filter((r) => !r.unnamed);
  const topFamilies = familyRows.slice(0, 8).map((r) => r.family);
  const allFamilies = familyRows.map((r) => r.family);

  const monthRows = [...months].sort((a, b) => compare(a[0], b[0])).filter(([k]) => k !== 'unknown')
    .map(([k, v]) => ({ month: k, parts_value: kes(v.parts_kes), services_value: kes(v.services_kes), invoices: v.invoices.size }));
  const machineRows = [...machines.values()]
    .map((m) => ({ machine: m.machine, units: round2(m.units), value: kes(m.value), customers: m.customers.size }))
    .sort((a, b) => b.value - a.value || compare(a.machine, b.machine));

  const insights = [];
  if (familyRows.length) {
    const f = familyRows[0];
    insights.push(`${f.family} bring in the most: KSh ${py.grouped(f.value, 0)} across ${f.customers} ${companies(f.customers)} (${py.grouped(f.units, 0)} units).`);
    const most = familyRows.reduce((best, r) => (r.units > best.units ? r : best), familyRows[0]);
    if (most.family !== f.family) insights.push(`By quantity, ${most.family} are the most requested: ${py.grouped(most.units, 0)} units.`);
  }
  if (byValue.length) {
    const p = byValue[0];
    insights.push(`Highest-earning single part: ${p.label}${p.part_number ? ` (${p.part_number})` : ''} — KSh ${py.grouped(p.value, 0)}.`);
  }
  if (byReach.length) {
    const p = byReach[0];
    insights.push(`Most widely bought part: ${p.label} — wanted by ${p.customers} different companies.`);
  }
  if (named.length) {
    const c = named[0];
    insights.push(`${c.customer} is the biggest client: ${shareText(c.share_pct, totalValue)}% of everything quoted`
      + (c.top_families.length ? `, mostly ${c.top_families[0].family.toLowerCase()}.` : '.'));
    if (named.length >= 3) {
      const top3 = sumOf(named.slice(0, 3), 'share_pct');
      insights.push(`The top 3 companies make up ${py.pyRound(top3, 0).toFixed(0)}% of the value — the rest is spread across ${named.length - 3} others.`);
    }
  }
  if (machineRows.length) {
    const m = machineRows[0];
    insights.push(`Most parts are for the ${m.machine} (KSh ${py.grouped(m.value, 0)} across ${m.customers} ${companies(m.customers)}).`);
  }

  return {
    totals: {
      invoices: invoices.size,
      customers: customers.size,
      part_units: round2(sumOf(people, 'units')),
      parts_value: kes(partsValue),
      services_value: kes(sumOf(people, 'services_kes')),
      service_hours: round2(sumOf(people, 'service_hours')),
      total_value: kes(totalValue),
      distinct_parts: parts.size,
      families: families.size,
    },
    families: familyRows.slice(0, 12),
    top_parts_by_value: byValue,
    top_parts_by_units: byUnits,
    widely_bought: byReach,
    customers: customerRows.slice(0, 20),
    grid: { families: topFamilies, rows: grid(named.slice(0, 8).map((r) => r.customer), topFamilies) },
    machines: machineRows.slice(0, 10),
    monthly: monthRows,
    insights,
    company_buying: companyBuying,
    all: {
      parts: partRows.slice().sort(byValueOrder),
      customers: customerRows,
      families: familyRows,
      grid: { families: allFamilies, rows: grid(named.map((r) => r.customer), allFamilies) },
    },
  };
}

// Python writes the share as a float ("12.0"), or "0" when nothing was quoted.
const shareText = (share, totalValue = true) => (totalValue ? py.floatStr(share) : '0');

module.exports = { buildDemand, summariseLines, customerKey, shareText, title };
