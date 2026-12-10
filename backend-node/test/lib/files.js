'use strict';
// Compare downloaded documents by what is in them rather than byte by byte.
const path = require('path');
const ExcelJS = require('exceljs');

// The two sides stamp documents a moment apart (and the containers' clock can
// drift from this one), so a time of day from the last few minutes is "now".
// Covers both UTC and Nairobi time.
function settle(text) {
  const now = new Date();
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return text.replace(/\b([01]\d|2[0-3]):([0-5]\d)\b/g, (stamp, h, m) => {
    const recent = [0, 180].some((zone) => (minutes + zone - (h * 60 + +m) + 1445) % 1440 <= 10);
    return recent ? '<now>' : stamp;
  });
}

// Every sheet's cells (values or formulas) and column widths.
async function readXlsx(buffer) {
  // ExcelJS cannot load a workbook with charts, so the sheets forget them first.
  const zip = await require('jszip').loadAsync(buffer);
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n))) {
    zip.file(name, (await zip.file(name).async('string')).replace(/<drawing [^>]*\/>/g, ''));
  }
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/worksheets\/_rels\/.+\.rels$/.test(n))) {
    zip.file(name, (await zip.file(name).async('string')).replace(/<Relationship [^>]*relationships\/drawing"[^>]*>/g, ''));
  }
  Object.keys(zip.files).filter((n) => /^xl\/(drawings|charts)\//.test(n)).forEach((n) => zip.remove(n));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await zip.generateAsync({ type: 'nodebuffer' }));
  return wb.worksheets.map((ws) => {
    const cells = {};
    ws.eachRow((row) => row.eachCell({ includeEmpty: false }, (cell) => {
      if (cell.isMerged && cell.master.address !== cell.address) return;
      let value = cell.value;
      if (value && typeof value === 'object') {
        if (value.formula) value = `=${value.formula}`;
        else if (value.sharedFormula) value = `=shared`;
        else if (value instanceof Date) value = value.toISOString().replace('.000Z', '');
        else if (value.richText) value = value.richText.map((x) => x.text).join('');
      }
      if (value === null || value === '') return;
      if (typeof value === 'number') value = Math.round(value * 1e9) / 1e9;
      cells[cell.address] = typeof value === 'string' ? settle(value) : value;
    }));
    return { name: ws.name, cells };
  });
}

// The chart and drawing parts, ignoring how the XML is spaced.
async function readCharts(buffer) {
  const zip = await require('jszip').loadAsync(buffer);
  const names = Object.keys(zip.files).filter((n) => /^xl\/(charts|drawings)\/(chart|drawing)\d+\.xml$/.test(n)).sort();
  const out = {};
  for (const name of names) {
    out[name] = (await zip.file(name).async('string')).replace(/<\?xml[^>]*>/, '').replace(/\s+\/>/g, '/>');
  }
  return out;
}

async function compareCharts(a, b) {
  const [x, y] = [await readCharts(a), await readCharts(b)];
  const problems = [];
  for (const name of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (x[name] === y[name]) continue;
    const [p, q] = [x[name] || '', y[name] || ''];
    let at = 0;
    while (at < p.length && p[at] === q[at]) at += 1;
    problems.push(`${name} at ${at}: py=${p.slice(at - 60, at + 80)} node=${q.slice(at - 60, at + 80)}`);
  }
  return problems.slice(0, 3);
}

async function compareXlsx(a, b) {
  const [x, y] = [await readXlsx(a), await readXlsx(b)];
  const problems = await compareCharts(a, b);
  const names = (s) => s.map((w) => w.name).join(' | ');
  if (names(x) !== names(y)) return [`sheets: py=[${names(x)}] node=[${names(y)}]`];
  x.forEach((sheet, i) => {
    const other = y[i].cells;
    for (const key of new Set([...Object.keys(sheet.cells), ...Object.keys(other)])) {
      if (sheet.cells[key] !== other[key] && problems.length < 8) {
        problems.push(`${sheet.name}!${key}: py=${JSON.stringify(sheet.cells[key])} node=${JSON.stringify(other[key])}`);
      }
    }
  });
  return problems;
}

// The words on each page.
async function readPdf(buffer) {
  const root = path.join(__dirname, '..', 'tools', 'node_modules', 'pdfjs-dist');
  const pdfjs = await import(`file://${path.join(root, 'legacy', 'build', 'pdf.mjs').replace(/\\/g, '/')}`);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), verbosity: 0, standardFontDataUrl: `${path.join(root, 'standard_fonts')}/` }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(settle(content.items.map((it) => it.str).join(' ')).split(/\s+/).filter(Boolean));
  }
  return pages;
}

// Same words (counted), ignoring where on the page they ended up.
async function comparePdf(a, b, { ignore = [] } = {}) {
  const [x, y] = (await Promise.all([readPdf(a), readPdf(b)]))
    .map((pages) => pages.map((words) => words.filter((w) => !ignore.includes(w))));
  const bag = (pages) => pages.flat().reduce((m, w) => m.set(w, (m.get(w) || 0) + 1), new Map());
  const [p, q] = [bag(x), bag(y)];
  const missing = [];
  const extra = [];
  for (const [w, n] of p) if (n > (q.get(w) || 0)) missing.push(`${w}×${n - (q.get(w) || 0)}`);
  for (const [w, n] of q) if (n > (p.get(w) || 0)) extra.push(`${w}×${n - (p.get(w) || 0)}`);
  const problems = [];
  if (x.length !== y.length) problems.push(`pages: py=${x.length} node=${y.length}`);
  if (missing.length) problems.push(`words only in py: ${missing.slice(0, 25).join(' ')}`);
  if (extra.length) problems.push(`words only in node: ${extra.slice(0, 25).join(' ')}`);
  return problems;
}

module.exports = { compareXlsx, comparePdf, readPdf };
