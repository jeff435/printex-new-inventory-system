'use strict';
// The customer demand PDF (render_demand_pdf in analytics/demand_reports.py):
// charts and full tables on landscape A4.
const { createPdf, mm } = require('../lib/pdf');
const py = require('../lib/py');
const { shareText, title } = require('./demand');

const INK = '#14151a';
const ORANGE = '#ff3d00';
const BLUE = '#2563eb';
const TINT = '#ffe3d9';
const BLUE_TINT = '#e3ecfe';
const GREY = '#f5f6f8';
const LINE = '#e6e8eb';
const FRAME = 6;

const flat = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();
const grouped = (x) => py.grouped(x, 0);
const short = (v) => (v >= 1e6 ? `${py.pyRound(v / 1e6, 1).toFixed(1)}M`
  : v >= 1000 ? `${py.pyRound(v / 1000, 0).toFixed(0)}K` : py.pyRound(v, 0).toFixed(0));

// The first "1, 2, 5 x 10^n" step at or above x (reportlab's nextRoundNumber).
function nextRound(x) {
  if (x === 0 || x === 1) return x;
  const lg = Math.trunc(Math.log10(x));
  let base;
  if (lg === 0) base = x < 1 ? 0.1 : 1;
  else base = 10 ** (lg < 0 ? lg - 1 : lg);
  return [1, 2, 5].map((m) => base * m).find((v) => v >= x) ?? base * 10;
}

// Axis ticks from 0 up to the largest value that is not above the data.
function ticks(max, length) {
  const step = nextRound(max / Math.min(6, length / 10));
  return Array.from({ length: Math.floor(max / step + 1e-8) + 1 }, (_, i) => i * step);
}

function text(doc, value, x, y, { size, color = '#000000', align = 'left' }) {
  doc.font('Helvetica').fontSize(size).fillColor(color);
  const width = doc.widthOfString(value);
  const left = align === 'right' ? x - width : align === 'center' ? x - width / 2 : x;
  doc.text(value, left, y, { lineBreak: false, baseline: 'alphabetic' });
}
const line = (doc, x1, y1, x2, y2, color, width = 1) => doc.moveTo(x1, y1).lineTo(x2, y2).lineWidth(width).strokeColor(color).stroke();

// Horizontal bars, first category on top; more than one series is stacked.
function barChart(pdf, { labels, series, colors, width, height, legend }) {
  const { doc } = pdf;
  const left = pdf.margins.left + FRAME;
  const top = pdf.y;
  const x = left + 118;
  const plotWidth = width - 150;
  const plotHeight = height - 26;
  const plotTop = top + height - 14 - plotHeight;
  const bottom = plotTop + plotHeight;
  const sums = labels.map((_, i) => series.reduce((n, s) => n + s[i], 0));
  const max = Math.max(0, ...sums) || 0.01;
  const scale = (v) => (v / max) * plotWidth;

  for (const tick of ticks(max, plotWidth)) {
    const tx = x + scale(tick);
    line(doc, tx, plotTop, tx, bottom, LINE);
    line(doc, tx, bottom, tx, bottom + 5, LINE);
    text(doc, short(tick), tx, bottom + 12, { size: 6.5, align: 'center' });
  }
  const band = plotHeight / (labels.length || 1);
  const thickness = (band * 7) / 11;
  labels.forEach((label, i) => {
    const y = plotTop + band * i + (band - thickness) / 2;
    let from = x;
    series.forEach((s, n) => {
      const w = scale(s[i]);
      if (w > 0) doc.rect(from, y, w, thickness).fill(colors[n]);
      from += w;
    });
    text(doc, label.slice(0, 28), x - 8, plotTop + band * (i + 0.5) + 2.4, { size: 6.8, align: 'right' });
  });
  line(doc, x, plotTop, x, bottom, LINE);
  line(doc, x, bottom, x + plotWidth, bottom, LINE);
  let lx = left + width - 140;
  for (const [name, color] of legend || []) {
    doc.rect(lx, top + 3, 5, 5).fill(color);
    text(doc, name, lx + 9, top + 8, { size: 7, color: INK });
    lx += 55;
  }
  pdf.y += height;
}

// Parts and services by month.
function lineChart(pdf, months, width) {
  const { doc } = pdf;
  const left = pdf.margins.left + FRAME;
  const top = pdf.y;
  const x = left + 44;
  const plotWidth = pdf.width - 110;
  const plotTop = top + 130 - 22 - 92;
  const bottom = plotTop + 92;
  const values = [months.map((m) => m.parts_value), months.map((m) => m.services_value)];
  const max = Math.max(0, ...values.flat()) || 0.01;
  const px = (i) => x + (i / (months.length - 1)) * plotWidth;
  const py2 = (v) => bottom - (v / max) * 92;

  for (const tick of ticks(max, 92)) {
    line(doc, x, py2(tick), x + plotWidth, py2(tick), LINE);
    text(doc, short(tick), x - 8, py2(tick) + 2.2, { size: 6.5, align: 'right' });
  }
  months.forEach((m, i) => {
    line(doc, px(i), bottom, px(i), bottom + 5, '#000000', 0.5);
    text(doc, m.month, px(i), bottom + 12, { size: 6.8, align: 'center' });
  });
  line(doc, x, plotTop, x, bottom, '#000000', 0.5);
  line(doc, x, bottom, x + plotWidth, bottom, '#000000', 0.5);
  values.forEach((list, n) => {
    list.forEach((v, i) => (i ? doc.lineTo(px(i), py2(v)) : doc.moveTo(px(i), py2(v))));
    doc.lineWidth(1.6).strokeColor([ORANGE, BLUE][n]).stroke();
  });
  [['Parts', ORANGE, width - 140], ['Services', BLUE, width - 90]].forEach(([name, color, at]) => {
    doc.rect(left + at, top + 7, 5, 5).fill(color);
    text(doc, name, left + at + 7, top + 12, { size: 7, color });
  });
  pdf.y += 130;
}

const cell = { size: 7.8, leading: 10, cjk: true, color: INK };
const bold = (value) => ({ text: value, bold: true });
const num = (value, extra) => ({ text: value, align: 'right', ...extra });
const head = (value, align = 'left') => ({ text: value, bold: true, color: '#ffffff', align });

function table(pdf, widths, rows, fills = [], extra = {}) {
  pdf.table({
    widths,
    rows,
    header: 1,
    style: cell,
    pad: { top: 3, bottom: 3, left: 4, right: 4 },
    grid: LINE,
    gridWidth: 0.4,
    valign: 'top',
    fills: [{ from: [0, 0], to: [-1, 0], color: INK }, ...fills],
    ...extra,
  });
}
const rowFill = (row, color) => ({ from: [0, row], to: [-1, row], color });

async function render(data, meta) {
  const now = new Date();
  const pdf = createPdf({
    landscape: true,
    margins: { top: 14 * mm, bottom: 14 * mm, left: 13 * mm, right: 13 * mm },
    title: 'Customer demand report',
    onPage: (p) => {
      const y = p.pageHeight - 8 * mm;
      text(p.doc, `Printex Engineers · Customer demand · ${meta.scope_label} · ${meta.period_label}`, 13 * mm, y, { size: 7.5, color: '#8b8f97' });
      text(p.doc, `Page ${p.pageNumber}`, p.pageWidth - 13 * mm, y, { size: 7.5, color: '#8b8f97', align: 'right' });
    },
  });
  const W = pdf.width;
  const muted = { size: 8.5, leading: 12, color: '#6b7078' };
  // Heading2: 10pt above (less what is already there), 2pt below.
  const h2 = (value, gap = 10) => pdf.spacer(gap).paragraph(value, { size: 12, leading: 18, bold: true, color: INK, spaceAfter: 2 });
  const t = data.totals;

  pdf.paragraph('PRINTEX ENGINEERS', { size: 17, leading: 22, bold: true, color: INK });
  pdf.paragraph('Customer demand — who buys what', { size: 12, leading: 12, color: ORANGE, spaceAfter: 2 });
  pdf.paragraph(`${meta.scope_label} · ${meta.period_label} · generated ${py.dayMonthYear(now)} ${py.clock(now)} UTC · built from the proforma invoices in the system`, muted);
  pdf.spacer(5);
  pdf.rule({ thickness: 1.2, color: ORANGE });
  pdf.spacer(8);

  const kpis = [
    ['Companies', grouped(t.customers), `${grouped(t.invoices)} invoices`],
    ['Part units quoted', grouped(t.part_units), `${grouped(t.distinct_parts)} parts · ${t.families} families`],
    ['Parts value', `KSh ${grouped(t.parts_value)}`, ''],
    ['Services value', `KSh ${grouped(t.services_value)}`, `${grouped(t.service_hours)} hours`],
    ['Total quoted', `KSh ${grouped(t.total_value)}`, ''],
  ];
  pdf.table({
    widths: kpis.map(() => W / 5),
    rows: [kpis.map(([a, b, c]) => ({
      text: [{ text: `${a}\n`, size: 7.5, color: '#6b7078' }, { text: `${b}\n` }, { text: c, size: 7, color: '#8b8f97' }],
    }))],
    style: { ...cell, size: 13, leading: 16, bold: true },
    pad: { top: 6, bottom: 6 },
    grid: '#ffffff',
    gridWidth: 2,
    valign: 'bottom',
    fills: [{ from: [0, 0], to: [-1, 0], color: GREY }],
  });
  pdf.spacer(6);

  if (data.insights.length) {
    h2('What stands out');
    for (const s of data.insights) pdf.paragraph(`• ${flat(s)}`, { ...cell, size: 9, leading: 12 });
  }

  const fams = data.all.families;
  const comps = data.all.customers;
  const best = fams.slice(0, 10);
  pdf.keep(30 + 150);
  h2('Which kind of part sells most (value quoted)');
  barChart(pdf, { labels: best.map((f) => f.family), series: [best.map((f) => f.value)], colors: [ORANGE], width: W - 10, height: 150 });
  pdf.pageBreak();
  const firms = comps.slice(0, 10);
  h2('Which companies buy the most (parts + services)', 0);
  barChart(pdf, {
    labels: firms.map((c) => title(c.customer)),
    series: [firms.map((c) => c.parts_value), firms.map((c) => c.services_value)],
    colors: [ORANGE, BLUE], width: W - 10, height: 170, legend: [['Parts', ORANGE], ['Services', BLUE]],
  });

  if (data.monthly.length >= 2) {
    pdf.keep(30 + 130);
    h2('Quoted value over time');
    lineChart(pdf, data.monthly, W - 10);
  }

  // Part families
  pdf.pageBreak();
  h2('Part families', 0);
  const top3 = (rows) => (rows ? [{ from: [0, 1], to: [-1, Math.min(3, rows)], color: TINT }] : []);
  table(pdf, [10, 70, 22, 32, 24, 28].map((w) => w * mm).concat(W - 186 * mm), [
    [head('#'), head('Part family'), head('Units', 'right'), head('Value (KSh)', 'right'), head('Companies', 'right'),
      head('Different parts', 'right'), head('Biggest buyer')],
    ...fams.map((f, n) => {
      const strong = n < 3 ? bold : (x) => x;
      return [strong(String(n + 1)), strong(flat(f.family)), num(grouped(f.units)), num(grouped(f.value), { bold: n < 3 }),
        num(String(f.customers)), num(String(f.parts)), title(f.top_buyer || '')];
    }),
  ], top3(fams.length));

  // Every part
  const parts = data.all.parts;
  pdf.pageBreak();
  h2(`Every part quoted — ${parts.length} parts, highest value first`, 0);
  pdf.paragraph('Orange rows: top 10 by value · blue rows: bought by 2 or more companies', muted);
  pdf.spacer(4);
  const fills = [];
  const partRows = parts.map((p, n) => {
    const strong = n < 3 ? bold : (x) => x;
    if (n < 10) fills.push(rowFill(n + 1, TINT));
    else if (p.customers >= 2) fills.push(rowFill(n + 1, BLUE_TINT));
    return [strong(String(n + 1)), flat(p.part_number || '—'), strong(flat(p.label)), flat(p.family), flat(p.machine || '—'),
      num(grouped(p.units)), num(grouped(p.value), { bold: n < 3 }), num(String(p.customers)),
      flat(p.all_buyers.map(title).join(', '))];
  });
  table(pdf, [8, 27, 66, 36, 17, 14, 23, 10].map((w) => w * mm).concat(W - 201 * mm), [
    [head('#'), head('Part number'), head('Part / description'), head('Family'), head('Machine'), head('Units', 'right'),
      head('Value (KSh)', 'right'), head('Cos.', 'right'), head('Bought by')],
    ...partRows,
  ], fills);

  // Companies
  pdf.pageBreak();
  h2('Companies — what each buys and what to offer next', 0);
  table(pdf, [8, 56, 16, 28, 16, 70].map((w) => w * mm).concat(W - 194 * mm), [
    [head('#'), head('Company'), head('Invoices', 'right'), head('Total (KSh)', 'right'), head('Share', 'right'),
      head('Buys mostly'), head('Could offer')],
    ...comps.map((c, n) => {
      const strong = n < 3 ? bold : (x) => x;
      const name = [{ text: flat(c.customer) }];
      if (c.last_invoice) name.push({ text: `\nlast invoice ${c.last_invoice}`, size: 6.5, color: '#8b8f97' });
      return [strong(String(n + 1)), strong(name), num(String(c.invoices)), num(grouped(c.total_value), { bold: n < 3 }),
        num(`${shareText(c.share_pct, t.total_value)}%`), flat(c.top_families.map((f) => f.family).join(', ') || 'services only'),
        flat(c.could_offer.join(', ') || '—')];
    }),
  ], top3(comps.length));

  // Heat map: the eight biggest companies against the eight biggest families.
  const g = data.grid;
  if (g.rows.length) {
    pdf.spacer(8);
    pdf.keep(10 + 18 + 12 + 40);
    h2('Who buys which kind of part (value quoted, KSh)');
    pdf.paragraph('The darker the cell, the more that company buys of that kind of part.', muted);
    const max = Math.max(0, ...g.rows.flatMap((r) => r.cells.map((c) => c.value))) || 1;
    const hex = (x) => Math.round(x * 255).toString(16).padStart(2, '0');
    const shades = [];
    const rows = g.rows.map((r, ri) => [bold(flat(title(r.customer))), ...r.cells.map((c, ci) => {
      if (c.value) {
        const k = Math.sqrt(c.value / max);
        shades.push({ from: [ci + 1, ri + 1], to: [ci + 1, ri + 1], color: `#ff${hex(1 - 0.78 * k)}${hex(1 - 0.82 * k)}` });
      }
      return { text: c.value ? grouped(c.value) : '', align: 'center', size: 7 };
    })]);
    const first = 40 * mm;
    table(pdf, [first, ...g.families.map(() => (W - first) / Math.max(g.families.length, 1))], [
      [head('Company'), ...g.families.map((f) => ({ ...head(flat(f), 'center'), size: 6.5, leading: 8 }))],
      ...rows,
    ], shades);
  }
  // Company by company: what each buys most and least, services, and the invoices with their dates.
  const buying = data.company_buying || [];
  if (buying.length) {
    pdf.pageBreak();
    h2('Company by company — what each one buys most and least', 0);
    pdf.paragraph('Parts are ranked by units bought. Orange: bought the most · blue: bought the least. '
      + 'Services and the proforma invoices (with dates) are listed under each company.', muted);
    pdf.spacer(4);
    for (const co of buying) {
      const top = co.most_bought;
      const low = co.least_bought;
      let summary = top ? `Buys most: ${flat(top.label)} (${grouped(top.units)} units)` : 'Parts: none, services only';
      if (low) summary += `  ·  Buys least: ${flat(low.label)} (${grouped(low.units)} units)`;
      pdf.keep(14 + 14 + 16 + 3 * 16);
      pdf.spacer(6).paragraph(`${flat(title(co.customer))}${co.unnamed ? ' (no company name on the invoice)' : ''}  —  KSh ${grouped(co.total_value)}`,
        { size: 10.5, leading: 14, bold: true, color: INK });
      pdf.paragraph(`${co.invoices} invoice(s) · ${co.first_date || '-'} to ${co.last_date || '-'}  ·  ${summary}`, { size: 8, leading: 11, color: '#6b7078' });
      const fillsC = [];
      const n = co.parts.length;
      const rows = co.parts.map((p, k) => {
        const tag = n > 1 && k === 0 ? 'MOST' : n > 1 && k === n - 1 ? 'LEAST' : '';
        if (tag) fillsC.push(rowFill(k + 1, tag === 'MOST' ? TINT : BLUE_TINT));
        const strong = tag ? bold : (x) => x;
        return [strong(flat(p.label)), flat(p.part_number || '—'), flat(p.family), num(grouped(p.units)), num(grouped(p.value)),
          num(String(p.times)), flat(p.last || '—'), strong(tag)];
      });
      for (const s of co.services) {
        fillsC.push(rowFill(rows.length + 1, GREY));
        rows.push([`${flat(s.label)} (service)`, '—', 'Service', num(`${py.grouped(s.hours, 1)} h`), num(grouped(s.value)),
          num(String(s.times)), flat(s.last || '—'), '']);
      }
      if (rows.length) {
        table(pdf, [76, 30, 46, 16, 26, 14, 24].map((w) => w * mm).concat(W - 232 * mm), [
          [head('Item bought'), head('Part number'), head('Family'), head('Units', 'right'), head('Value (KSh)', 'right'),
            head('Times', 'right'), head('Last quoted'), head('')],
          ...rows,
        ], fillsC);
      }
      pdf.paragraph(`Invoices: ${co.invoice_list.map((i) => `${i.pi_number || '?'} (${i.date || 'no date'})`).join(', ')}`,
        { size: 7, leading: 10, color: '#6b7078' });
    }
  }
  return pdf.end();
}

// One company on its own (render_company_pdf in analytics/demand_reports.py).
async function renderCompany(co, meta) {
  const name = flat(title(co.customer));
  const pdf = createPdf({
    landscape: true,
    margins: { top: 14 * mm, bottom: 14 * mm, left: 13 * mm, right: 13 * mm },
    title: `${name} - what it buys`,
    onPage: (p) => {
      const y = p.pageHeight - 8 * mm;
      text(p.doc, `Printex Engineers · ${name} · ${meta.scope_label} · ${meta.period_label}`, 13 * mm, y, { size: 7.5, color: '#8b8f97' });
      text(p.doc, `Page ${p.pageNumber}`, p.pageWidth - 13 * mm, y, { size: 7.5, color: '#8b8f97', align: 'right' });
    },
  });
  const W = pdf.width;
  const muted = { size: 8.5, leading: 12, color: '#6b7078' };
  const h2 = (value) => pdf.spacer(10).paragraph(value, { size: 12, leading: 18, bold: true, color: INK, spaceAfter: 3 });
  const tag = (k, n) => (n > 1 && k === 0 ? 'MOST' : n > 1 && k === n - 1 ? 'LEAST' : '');

  pdf.paragraph('PRINTEX ENGINEERS', { size: 17, leading: 22, bold: true, color: INK });
  pdf.paragraph(`${name} — what it buys, most to least`, { size: 12, leading: 14, color: ORANGE, spaceAfter: 2 });
  pdf.paragraph(`${meta.scope_label} · ${meta.period_label} · ${co.invoices} invoice(s), ${co.first_date || '-'} to ${co.last_date || '-'} · `
    + `total KSh ${grouped(co.total_value)} (parts ${grouped(co.parts_value)}, services ${grouped(co.services_value)})`, muted);
  pdf.spacer(6);
  const top = co.most_bought;
  const low = co.least_bought;
  let summary = top ? `Buys most: ${flat(top.label)} (${grouped(top.units)} units)` : 'No parts bought, services only.';
  if (top && low) summary += `  ·  Buys least: ${flat(low.label)} (${grouped(low.units)} units)`;
  pdf.paragraph(summary, { size: 10, leading: 14, bold: true, color: INK });

  const n = co.parts.length;
  if (n) {
    h2('Parts bought, most to least (by units)');
    const fills = [];
    const rows = co.parts.map((p, k) => {
      const t = tag(k, n);
      if (t) fills.push(rowFill(k + 1, t === 'MOST' ? TINT : BLUE_TINT));
      const strong = t ? bold : (x) => x;
      return [String(k + 1), strong(flat(p.label)), flat(p.part_number || '—'), flat(p.family), num(grouped(p.units)),
        num(grouped(p.value)), num(String(p.times)), flat(p.last || '—'), strong(t)];
    });
    table(pdf, [8, 80, 32, 48, 18, 28, 14, 24].map((w) => w * mm).concat(W - 252 * mm), [
      [head('#'), head('Part bought'), head('Part number'), head('Family'), head('Units', 'right'), head('Value (KSh)', 'right'),
        head('Times', 'right'), head('Last quoted'), head('')],
      ...rows,
    ], fills);
  }
  if (co.services.length) {
    h2('Services');
    table(pdf, [110, 22, 32, 16].map((w) => w * mm).concat(W - 180 * mm), [
      [head('Service'), head('Hours', 'right'), head('Value (KSh)', 'right'), head('Times', 'right'), head('Last')],
      ...co.services.map((s) => [flat(s.label), num(py.grouped(s.hours, 1)), num(grouped(s.value)), num(String(s.times)), flat(s.last || '—')]),
    ], co.services.map((_, k) => rowFill(k + 1, GREY)));
  }
  h2('Proforma invoices');
  table(pdf, [50, 40, 40].map((w) => w * mm), [
    [head('Invoice no.'), head('Date'), head('Status')],
    ...co.invoice_list.map((i) => [flat(i.pi_number || '?'), flat(i.date || '—'), flat(title(i.status || ''))]),
  ]);
  return pdf.end();
}

module.exports = { render, renderCompany };
