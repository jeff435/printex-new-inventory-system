'use strict';
const { kes, money, ddmmyyyy, printedNow, COMPANY_NAME, COMPANY_ADDRESS_LINES } = require('../proforma/common');

const NAVY = '#14151a';
const LIGHT_GREY = '#f5f6f8';
const BORDER_GREY = '#e6e8eb';
const WHITE = '#ffffff';

// Pydantic prints UTC times with "Z" rather than "+00:00".
const zulu = (stamp) => (stamp ? stamp.replace(/\+00:00$/, 'Z') : null);
// ReportLab joins typed line breaks and runs of spaces into one space.
const flat = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

// A navy heading row over striped, ruled lines (every purchasing list).
function listTable(pdf, { widths, head, rows, pad = 4, padY = pad, style = { size: 9, leading: 12 } }) {
  const all = [head.map((h) => ({ bold: true, color: WHITE, ...(typeof h === 'string' ? { text: h } : h) })), ...rows];
  pdf.table({
    widths,
    rows: all,
    header: 1,
    style,
    pad: { top: padY, bottom: padY, left: pad, right: pad },
    grid: BORDER_GREY,
    gridWidth: 0.5,
    valign: 'top',
    fills: [
      { from: [0, 0], to: [-1, 0], color: NAVY },
      ...rows.map((_, i) => ({ from: [0, i + 1], to: [-1, i + 1], color: i % 2 ? LIGHT_GREY : WHITE })),
    ],
  });
}

module.exports = {
  NAVY, BORDER_GREY, zulu, flat, listTable, kes, money, ddmmyyyy, printedNow, COMPANY_NAME, COMPANY_ADDRESS_LINES,
};
