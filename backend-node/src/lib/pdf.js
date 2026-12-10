'use strict';
// A small page-layout helper over PDFKit that lays documents out the way the
// Python version does with ReportLab: paragraphs and tables flowing down pages,
// repeated table headings, coloured and merged cells.
const PDFDocument = require('pdfkit');

const mm = 72 / 25.4;
const SIZES = { A4: [595.2756, 841.8898], A5: [419.5276, 595.2756] };
const INK = '#14151a';
const FRAME = 6; // ReportLab keeps 6pt of space inside the margins

const fontName = (bold, italic) => {
  if (bold && italic) return 'Helvetica-BoldOblique';
  if (bold) return 'Helvetica-Bold';
  return italic ? 'Helvetica-Oblique' : 'Helvetica';
};

// Text is a string, or runs: [{ text, bold, italic, size, color }]
// Helvetica has no minus sign (ReportLab borrows one from another font), so an en dash stands in.
const printable = (text) => String(text ?? '').replace(/\u2212/g, '\u2013');
const asRuns = (text) => (Array.isArray(text) ? text : [{ text }]).map((run) => ({ ...run, text: printable(run.text) }));

function createPdf({ size = 'A4', landscape = false, margins, title = '', onPage } = {}) {
  const [w, h] = SIZES[size] || size;
  const width = landscape ? h : w;
  const height = landscape ? w : h;
  const m = { left: 36, right: 36, top: 36, bottom: 36, ...margins };
  const doc = new PDFDocument({ size: [width, height], margin: 0, autoFirstPage: false, bufferPages: true, info: { Title: title } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const pdf = {
    doc,
    width: width - m.left - m.right, // ReportLab's doc.width
    pageWidth: width,
    pageHeight: height,
    margins: m,
    y: 0,
    pageNumber: 0,
  };
  const textLeft = m.left + FRAME;
  const textWidth = pdf.width - FRAME * 2;
  const top = m.top + FRAME;
  const bottom = height - m.bottom - FRAME;
  let fresh = true; // nothing drawn on the current page yet

  const newPage = () => {
    doc.addPage({ size: [width, height], margin: 0 });
    pdf.pageNumber += 1;
    pdf.y = top;
    fresh = true;
    if (onPage) onPage(pdf);
  };

  // ── Text measuring and drawing ───────────────────────────────────────────
  const measure = (text, run, style) => {
    doc.font(fontName(run.bold ?? style.bold, run.italic ?? style.italic)).fontSize(run.size ?? style.size);
    return doc.widthOfString(text);
  };

  // ReportLab's wordWrap="CJK": fill each line character by character, going
  // back to the last space if there is one in the second half of the line.
  const CANNOT_START = '!\',.:;?!")]――‐°′″℃‰';
  function layoutAnywhere(runs, max, style) {
    const chars = [];
    for (const run of runs) for (const ch of String(run.text)) chars.push({ ch, run, width: ch === '\n' ? 0 : measure(ch, run, style) });
    const lines = [];
    const push = (from, to) => {
      const part = chars.slice(from, to);
      while (part.length && part[0].ch === ' ') part.shift();
      while (part.length && part[part.length - 1].ch === ' ') part.pop();
      const parts = [];
      for (const c of part) {
        const last = parts[parts.length - 1];
        if (last && last.run === c.run) last.text += c.ch;
        else parts.push({ text: c.ch, run: c.run });
      }
      for (const p of parts) p.width = measure(p.text, p.run, style);
      lines.push({ parts, width: parts.reduce((n, p) => n + p.width, 0) });
    };
    let i = 0;
    let used = 0;
    let start = 0;
    while (i < chars.length) {
      let c = chars[i];
      used += c.width;
      i += 1;
      if (c.ch === '\n') {
        push(start, i - 1);
        start = i;
        used = 0;
        continue;
      }
      if (!(used > max + 1e-6)) continue;
      const limit = (start + i) >> 1;
      for (let j = i - 1; j > limit; j -= 1) {
        if (/\s/.test(chars[j].ch) && j + 1 < i) {
          c = chars[j + 1];
          i = j + 2;
          break;
        }
      }
      if (!CANNOT_START.includes(c.ch) && i > start + 1) i -= 1;
      push(start, i);
      start = i;
      used = 0;
    }
    if (used > 0 || !lines.length) push(start, chars.length);
    return lines;
  }

  // Break runs into lines no wider than `max`. "\n" forces a new line.
  function layout(runs, max, style) {
    if (style.cjk) return layoutAnywhere(runs, max, style);
    const lines = [];
    let line = [];
    let used = 0;
    const push = () => { lines.push({ parts: line, width: used }); line = []; used = 0; };
    const add = (text, run, wordWidth) => {
      const last = line[line.length - 1];
      if (last && last.run === run) { last.text += text; last.width += wordWidth; } else line.push({ text, run, width: wordWidth });
      used += wordWidth;
    };
    for (const run of runs) {
      const pieces = String(run.text).split('\n');
      pieces.forEach((piece, n) => {
        if (n) push();
        for (const token of piece.split(/(\s+)/)) {
          if (!token) continue;
          if (/^\s+$/.test(token)) {
            if (line.length) add(' ', run, measure(' ', run, style));
            continue;
          }
          let word = token;
          let ww = measure(word, run, style);
          if (used + ww > max + 0.01 && line.length) push();
          while (ww > max && word.length > 1) { // a word longer than the line
            let cut = word.length - 1;
            while (cut > 1 && measure(word.slice(0, cut), run, style) > max) cut -= 1;
            add(word.slice(0, cut), run, measure(word.slice(0, cut), run, style));
            push();
            word = word.slice(cut);
            ww = measure(word, run, style);
          }
          add(word, run, ww);
        }
      });
    }
    if (line.length || !lines.length) push();
    // Trailing spaces do not count when centring or right-aligning.
    for (const l of lines) {
      const last = l.parts[l.parts.length - 1];
      if (last && last.text.endsWith(' ')) {
        const trimmed = last.text.replace(/\s+$/, '');
        const w2 = measure(trimmed, last.run, style);
        l.width -= last.width - w2;
        last.text = trimmed;
      }
    }
    return lines;
  }

  const styleOf = (o = {}) => {
    const sz = o.size ?? 10;
    return { size: sz, leading: o.leading ?? sz + 2, bold: !!o.bold, italic: !!o.italic, color: o.color || INK, align: o.align || 'left', cjk: !!o.cjk };
  };

  function drawLines(lines, x, y, w, style) {
    lines.forEach((line, i) => {
      let cx = x;
      if (style.align === 'right') cx = x + w - line.width;
      else if (style.align === 'center') cx = x + (w - line.width) / 2;
      const ly = y + i * style.leading;
      for (const part of line.parts) {
        const sz = part.run.size ?? style.size;
        doc.font(fontName(part.run.bold ?? style.bold, part.run.italic ?? style.italic)).fontSize(sz)
          .fillColor(part.run.color || style.color);
        // ReportLab puts the first baseline one font size below the top.
        doc.text(part.text, cx, ly + style.size, { lineBreak: false, baseline: 'alphabetic' });
        cx += part.width;
      }
    });
  }

  // ── Flowing content ──────────────────────────────────────────────────────
  pdf.paragraph = (text, o = {}) => {
    const style = styleOf(o);
    const lines = layout(asRuns(text), textWidth, style);
    let rest = lines;
    // Like ReportLab, split a paragraph over two pages if at least two lines fit.
    while (pdf.y + rest.length * style.leading > bottom) {
      const fit = Math.floor((bottom - pdf.y) / style.leading);
      if (fit >= 2) {
        drawLines(rest.slice(0, fit), textLeft, pdf.y, textWidth, style);
        rest = rest.slice(fit);
      } else if (fresh) break;
      newPage();
    }
    drawLines(rest, textLeft, pdf.y, textWidth, style);
    pdf.y += rest.length * style.leading + (o.spaceAfter || 0);
    fresh = false;
    return pdf;
  };
  // A horizontal line across the page (ReportLab's HRFlowable).
  pdf.rule = ({ thickness = 1, color = INK } = {}) => {
    if (!fresh && pdf.y + thickness + 2 > bottom) newPage();
    const ly = pdf.y + 1 + thickness / 2;
    doc.moveTo(textLeft, ly).lineTo(textLeft + textWidth, ly).lineWidth(thickness).strokeColor(color).stroke();
    pdf.y += thickness + 2;
    return pdf;
  };
  pdf.spacer = (h2) => { if (!fresh) pdf.y += h2; return pdf; };
  pdf.pageBreak = () => { if (!fresh) newPage(); return pdf; };
  pdf.keep = (h2) => { if (!fresh && pdf.y + h2 > bottom) newPage(); return pdf; };
  pdf.space = () => bottom - pdf.y;

  /**
   * table({ widths, rows, header, heights, style, pad, grid, fills, spans, align, valign })
   *   rows: arrays of cells; a cell is a string, or { text, ...paragraph style }
   *   fills: [{ from: [col, row], to: [col, row], color }]  (-1 = last)
   *   spans: [{ from: [col, row], to: [col, row] }]
   *   header: number of rows repeated on each new page
   */
  pdf.table = (t) => {
    const { widths, rows } = t;
    const pad = { left: 6, right: 6, top: 3, bottom: 3, ...t.pad };
    const cols = widths.length;
    const total = widths.reduce((a, b) => a + b, 0);
    const x0 = textLeft + (textWidth - total) * ({ left: 0, right: 1 }[t.align] ?? 0.5);
    const valign = t.valign || 'middle';
    const base = t.style || {};
    const col = (i) => (i < 0 ? cols + i : i);
    const rowIndex = (i) => (i < 0 ? rows.length + i : i);
    const within = (r, c, area) => r >= rowIndex(area.from[1]) && r <= rowIndex(area.to[1])
      && c >= col(area.from[0]) && c <= col(area.to[0]);
    const spans = t.spans || [];
    const spanAt = (r, c) => spans.find((s) => within(r, c, s));
    const lefts = widths.reduce((acc, wd) => [...acc, acc[acc.length - 1] + wd], [x0]);

    const prepared = rows.map((cells, r) => {
      const out = [];
      let h2 = 0;
      cells.forEach((cell, c) => {
        const span = spanAt(r, c);
        if (span && (r !== rowIndex(span.from[1]) || c !== col(span.from[0]))) return;
        const endCol = span ? col(span.to[0]) : c;
        const cw = lefts[endCol + 1] - lefts[c];
        const spec = cell !== null && typeof cell === 'object' && !Array.isArray(cell) ? cell : { text: cell };
        const inner = Math.max(1, cw - pad.left - pad.right);
        // A cell holds one paragraph, or several stacked ones in `blocks`.
        const blocks = (spec.blocks || [spec]).map((b) => {
          const style = styleOf({ ...base, ...spec, ...b });
          const empty = b.text === '' || b.text === null || b.text === undefined;
          const lines = empty ? [] : layout(asRuns(b.text), inner, style);
          return { lines, style, height: lines.length * style.leading };
        });
        const th = blocks.reduce((a, b) => a + b.height, 0);
        h2 = Math.max(h2, th + pad.top + pad.bottom);
        out.push({ c, endCol, x: lefts[c], width: cw, blocks, height: th, checkbox: spec.checkbox });
      });
      const fixed = t.heights && t.heights[r];
      // An empty row is still as tall as one line of text.
      return { cells: out, height: fixed || Math.max(h2, (base.leading || (base.size || 10) + 2) + pad.top + pad.bottom) };
    });

    const drawRow = (row, r) => {
      const { y } = pdf;
      for (const cell of row.cells) {
        for (const fill of t.fills || []) {
          if (within(r, cell.c, fill)) doc.rect(cell.x, y, cell.width, row.height).fill(fill.color);
        }
      }
      for (const cell of row.cells) {
        let ty = y + pad.top;
        if (valign === 'middle') ty = y + (row.height - cell.height) / 2;
        else if (valign === 'bottom') ty = y + row.height - pad.bottom - cell.height;
        for (const block of cell.blocks) {
          drawLines(block.lines, cell.x + pad.left, ty, cell.width - pad.left - pad.right, block.style);
          ty += block.height;
        }
        // An empty box to tick by hand (Helvetica has no such character).
        if (cell.checkbox) doc.lineWidth(0.8).strokeColor(INK).rect(cell.x + pad.left, y + pad.top + 2, 7, 7).stroke();
        if (t.grid !== null) {
          doc.lineWidth(t.gridWidth || 0.4).strokeColor(t.grid || '#d0d3d8').rect(cell.x, y, cell.width, row.height).stroke();
        }
      }
      for (const line of t.lines || []) { // a line above a row
        if (rowIndex(line.row) === r) doc.moveTo(x0, y).lineTo(x0 + total, y).lineWidth(line.width).strokeColor(line.color).stroke();
      }
      pdf.y += row.height;
      fresh = false;
    };

    const header = t.header || 0;
    const headerHeight = prepared.slice(0, header).reduce((a, r) => a + r.height, 0);
    prepared.forEach((row, r) => {
      // Move to a new page if the row (with the heading, at the start) will not fit.
      const needed = r < header ? headerHeight + (prepared[header]?.height || 0) : row.height;
      if (!fresh && pdf.y + (r === 0 ? needed : row.height) > bottom) {
        newPage();
        if (r >= header) prepared.slice(0, header).forEach((h2, i) => drawRow(h2, i));
      }
      drawRow(row, r);
    });
    return pdf;
  };

  // ReportLab's Title and Heading2 styles.
  pdf.title = (text) => pdf.paragraph(text, { size: 18, leading: 22, bold: true, align: 'center', spaceAfter: 6 });
  // `gap` is the room still owed above it (12pt less what is already there).
  pdf.heading2 = (text, gap = 12) => pdf.spacer(gap).paragraph(text, { size: 14, leading: 18, bold: true, spaceAfter: 6 });
  pdf.newPage = newPage;
  pdf.end = () => { doc.end(); return done; };
  newPage();
  return pdf;
}

module.exports = { createPdf, mm, INK };
