'use strict';
// The analytics panel on the Inventory page (analytics/inventory_insights.py)
// and the PDF of parts with missing details (analytics/missing_pdf.py).
const db = require('../db');
const { createPdf, mm } = require('../lib/pdf');
const py = require('../lib/py');
const stock = require('./stockReport');

const WEEKS = 8;
const RECENT_WEEKS = 4; // "last 4 weeks" is the demand window for sell-through and cover
const WEEK_MS = 7 * 86400000;
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a, b) => compare(a.name.toLowerCase(), b.name.toLowerCase());

// Per part and per rolling week: units out, units received, last move.
function movements(branchId) {
  const where = db.where();
  where.add('created_at >= now() - make_interval(days => ?)', 7 * WEEKS);
  where.add("reason != 'OPENING_BALANCE'");
  if (branchId) where.add('branch_id = ?', branchId);
  return db.q(`SELECT product_id AS pid, floor(extract(epoch FROM now() - created_at) / 604800)::int AS idx,
      coalesce(sum(CASE WHEN quantity_delta < 0 THEN -quantity_delta ELSE 0 END), 0) AS out,
      coalesce(sum(CASE WHEN quantity_delta > 0 THEN quantity_delta ELSE 0 END), 0) AS inn,
      max(created_at) AS last
    FROM stock_movements ${where} GROUP BY product_id, 2`, where.params);
}

// Parts with no part number, selling price or (privileged) buying price.
function missingDetails(rows, showPrice) {
  const keys = ['part_number', 'price', ...(showPrice ? ['cost'] : [])];
  const totals = Object.fromEntries(keys.map((k) => [k, { missing: 0, missing_in_stock: 0 }]));
  const categories = new Map();
  const gaps = [];
  for (const r of rows) {
    const missing = { part_number: !(r.part_number || '').trim(), price: !r.has_price };
    if (showPrice) missing.cost = !r.has_cost;
    if (!categories.has(r.category)) {
      categories.set(r.category, {
        name: r.category, letter: r.letter, parts: 0,
        ...Object.fromEntries(keys.map((k) => [`missing_${k}`, 0])),
        ...(showPrice ? { value_kes: 0, cost_usd: 0 } : {}),
      });
    }
    const c = categories.get(r.category);
    c.letter = c.letter || r.letter;
    c.parts += 1;
    if (showPrice) {
      c.value_kes += r.stock_value_kes || 0;
      c.cost_usd += r.stock_cost_usd || 0;
    }
    for (const k of keys) {
      if (!missing[k]) continue;
      totals[k].missing += 1;
      totals[k].missing_in_stock += r.quantity_on_hand > 0 ? 1 : 0;
      c[`missing_${k}`] += 1;
    }
    if (keys.some((k) => missing[k])) {
      gaps.push({
        product_id: r.product_id, name: r.name, sku: r.sku, part_number: r.part_number, category: r.category,
        unit: r.unit, thumbnail_url: r.thumbnail_url, on_hand: r.quantity_on_hand,
        ...Object.fromEntries(keys.map((k) => [`missing_${k}`, missing[k]])),
        ...(showPrice ? { price_kes: r.price_kes, buying_price_usd: r.buying_price_usd } : {}),
      });
    }
  }
  if (showPrice) {
    for (const c of categories.values()) {
      c.value_kes = py.pyRound(c.value_kes, 2);
      c.cost_usd = py.pyRound(c.cost_usd, 2);
    }
  }
  const byCategory = [...categories.values()].sort((a, b) => (a.letter === null) - (b.letter === null)
    || (a.letter || '').length - (b.letter || '').length
    || compare(a.letter || '', b.letter || '')
    || byName(a, b));
  gaps.sort((a, b) => b.on_hand - a.on_hand || byName(a, b));
  return [{ total: rows.length, ...totals }, byCategory, gaps];
}

async function build(showPrice, branchId) {
  const [rows, moves] = await Promise.all([stock.buildRows(showPrice, branchId), movements(branchId)]);
  return assemble(rows, moves, showPrice);
}

function assemble(rows, moves, showPrice) {
  const now = Date.now();
  const count = stock.counts(rows);

  // Movements -> a weekly series (oldest first) and totals per part.
  const series = new Map();
  const recentOut = new Map();
  const recentIn = new Map();
  const lastMove = new Map();
  const weekOut = new Array(WEEKS).fill(0);
  const weekIn = new Array(WEEKS).fill(0);
  for (const { pid, idx, out, inn, last } of moves) {
    if (idx === null || idx < 0 || idx >= WEEKS) continue;
    const slot = WEEKS - 1 - idx;
    if (!series.has(pid)) series.set(pid, new Array(WEEKS).fill(0));
    series.get(pid)[slot] += Number(out || 0);
    weekOut[slot] += Number(out || 0);
    weekIn[slot] += Number(inn || 0);
    if (idx < RECENT_WEEKS) {
      recentOut.set(pid, (recentOut.get(pid) || 0) + Number(out || 0));
      recentIn.set(pid, (recentIn.get(pid) || 0) + Number(inn || 0));
    }
    if (last !== null && (!lastMove.has(pid) || last > lastMove.get(pid))) lastMove.set(pid, last);
  }

  const weekly = weekOut.map((out, i) => {
    const start = py.nairobi(now - WEEK_MS * (WEEKS - i));
    return { label: `${start.getUTCDate()} ${py.MONTHS[start.getUTCMonth()]}`, received: weekIn[i], out };
  });
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const kpis = {
    parts: count.total, units: count.units, in_stock: count.in_stock, low_stock: count.low_stock,
    out_of_stock: count.out_of_stock, attention: count.attention,
    health_pct: count.total ? py.pyRound((100 * count.in_stock) / count.total, 0) : 0,
    moved_out_4w: sum(weekOut.slice(WEEKS - RECENT_WEEKS)),
    received_4w: sum(weekIn.slice(WEEKS - RECENT_WEEKS)),
  };
  if (showPrice && 'value_kes' in count) {
    kpis.value_kes = count.value_kes;
    kpis.cost_usd = count.cost_usd;
  }

  // Stock by category: the eight with most units.
  const cats = new Map();
  for (const r of rows) {
    if (!cats.has(r.category)) cats.set(r.category, { name: r.category, parts: 0, units: 0, attention: 0, value_kes: 0 });
    const c = cats.get(r.category);
    c.parts += 1;
    c.units += r.quantity_on_hand;
    c.attention += r.status === 'in_stock' ? 0 : 1;
    c.value_kes += r.stock_value_kes || 0;
  }
  const categories = [...cats.values()].sort((a, b) => b.units - a.units || byName(a, b)).slice(0, 8);
  for (const c of categories) {
    if (showPrice) c.value_kes = py.pyRound(c.value_kes, 2);
    else delete c.value_kes;
  }

  const [completeness, byCategory, gaps] = missingDetails(rows, showPrice);

  const enriched = rows.map((r) => {
    const pid = r.product_id;
    const onHand = r.quantity_on_hand;
    const out4 = recentOut.get(pid) || 0;
    // Sell-through: the share of what was there that left. Cover: days left at this pace.
    const sellThrough = out4 + onHand > 0 ? py.pyRound((100 * out4) / (out4 + onHand), 0) : 0;
    const cover = out4 > 0 ? py.pyRound(onHand / (out4 / (RECENT_WEEKS * 7)), 0) : null;
    // Re-order up to the larger of twice the reorder point and a month of demand.
    const suggested = Math.max(Math.max(r.reorder_point * 2, out4) - onHand, 0);
    const last = lastMove.get(pid);
    return {
      product_id: pid, name: r.name, part_number: r.part_number, sku: r.sku, category: r.category,
      thumbnail_url: r.thumbnail_url, status: r.status, on_hand: onHand, reorder_point: r.reorder_point,
      out_4w: out4, in_4w: recentIn.get(pid) || 0, series: series.get(pid) || new Array(WEEKS).fill(0),
      sell_through_pct: sellThrough, cover_days: cover === null ? null : Math.trunc(cover),
      suggested_qty: suggested, last_moved: last ? py.toNairobi(last) : null,
    };
  });

  const movers = enriched.filter((e) => e.out_4w > 0).sort((a, b) => b.out_4w - a.out_4w || byName(a, b)).slice(0, 6);
  // What to act on first: parts customers are taking, soonest to run dry first.
  const rank = { out_of_stock: 0, low_stock: 1, in_stock: 2 };
  const radar = enriched
    .filter((e) => e.status !== 'in_stock' || (e.cover_days !== null && e.cover_days <= 14))
    .sort((a, b) => (a.out_4w > 0 ? 0 : 1) - (b.out_4w > 0 ? 0 : 1)
      || (a.cover_days ?? 9999) - (b.cover_days ?? 9999)
      || rank[a.status] - rank[b.status]
      || b.out_4w - a.out_4w
      || byName(a, b))
    .slice(0, 12);

  return {
    generated_at: new Date(now).toISOString().replace('Z', '000+00:00'),
    window_weeks: WEEKS, recent_weeks: RECENT_WEEKS, kpis, weekly, categories, completeness,
    by_category: byCategory, gaps, movers, radar,
  };
}

// ── Missing details PDF ──────────────────────────────────────────────────────
const TITLES = {
  price: 'Parts with no selling price', cost: 'Parts with no buying price', part_number: 'Parts with no part number',
};

function selectMissing(rows, field, inStock, category, search) {
  const q = (search || '').trim().toLowerCase();
  const isMissing = (r) => (field === 'part_number' ? !(r.part_number || '').trim() : !r[field === 'price' ? 'has_price' : 'has_cost']);
  return rows
    .filter((r) => isMissing(r) && (!category || r.category === category) && (!inStock || r.quantity_on_hand > 0)
      && (!q || `${r.name} ${r.sku} ${r.part_number || ''}`.toLowerCase().includes(q)))
    .sort((a, b) => b.quantity_on_hand - a.quantity_on_hand || byName(a, b));
}

async function renderMissingPdf(rows, field, showPrice, category) {
  const pdf = createPdf({
    landscape: true,
    margins: { left: 12 * mm, right: 12 * mm, top: 12 * mm, bottom: 12 * mm },
    title: TITLES[field],
  });
  const ink = '#14151a';
  const cell = { size: 8, leading: 10, cjk: true, color: ink };
  const head = (text, align = 'left') => ({ text, bold: true, color: '#ffffff', align });
  const num = (text) => ({ text, align: 'right' });
  const flat = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();

  pdf.paragraph(`Printex Engineers — ${TITLES[field]}`, { ...cell, size: 15, leading: 19, bold: true });
  pdf.paragraph(`${rows.length} part${rows.length !== 1 ? 's' : ''}${category ? ` in ${flat(category)}` : ''} · most stock first`, cell);
  pdf.spacer(8);
  if (!rows.length) {
    pdf.paragraph('No parts here.', cell);
    return pdf.end();
  }
  const headers = [...['Part', 'SKU', 'Part number', 'Category'].map((x) => head(x)), head('On hand', 'right')];
  const widths = [80, 28, 36, 52, 18];
  if (showPrice) {
    headers.push(head('Selling (KSh)', 'right'), head('Buying (USD)', 'right'));
    widths.push(24, 24);
  }
  const lines = rows.map((r) => {
    const line = [flat(r.name), flat(r.sku), flat(r.part_number || 'not set'), flat(r.category), num(String(r.quantity_on_hand))];
    if (showPrice) {
      line.push(num(r.price_kes === null ? 'not set' : py.grouped(r.price_kes, 2)),
        num(r.buying_price_usd === null ? 'not set' : `$${py.grouped(r.buying_price_usd, 2)}`));
    }
    return line;
  });
  const total = widths.reduce((a, b) => a + b, 0);
  pdf.table({
    widths: widths.map((w) => (w * pdf.width) / total),
    rows: [headers, ...lines],
    header: 1,
    style: cell,
    grid: '#d0d3d8',
    gridWidth: 0.4,
    fills: [
      { from: [0, 0], to: [-1, 0], color: ink },
      ...lines.map((_, i) => ({ from: [0, i + 1], to: [-1, i + 1], color: i % 2 ? '#f5f6f8' : '#ffffff' })),
    ],
  });
  return pdf.end();
}

module.exports = { build, selectMissing, renderMissingPdf };
