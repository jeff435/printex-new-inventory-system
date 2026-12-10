'use strict';
// The text of a PDF, line by line (the Python API uses pdfplumber for this).
// Words on the same baseline are joined left to right, so a table row stays one line.
const MAX_PAGES = 30;

async function pdfText(buffer) {
  const { getDocumentProxy } = require('unpdf'); // large, so loaded on first use
  const pdf = await getDocumentProxy(new Uint8Array(buffer), { isEvalSupported: false, verbosity: 0 });
  const pages = [];
  for (let n = 1; n <= Math.min(pdf.numPages, MAX_PAGES); n += 1) {
    const { items } = await (await pdf.getPage(n)).getTextContent();
    const words = items.filter((i) => i.str && i.str.trim())
      .map((i) => ({ text: i.str, x: i.transform[4], y: i.transform[5], width: i.width }))
      .sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const word of words) {
      const line = lines[lines.length - 1];
      if (line && Math.abs(line.y - word.y) <= 3) line.words.push(word);
      else lines.push({ y: word.y, words: [word] });
    }
    pages.push(lines.map(({ words: row }) => {
      row.sort((a, b) => a.x - b.x);
      let text = '';
      let end = null;
      for (const word of row) {
        if (end !== null && word.x - end > 1 && !text.endsWith(' ') && !word.text.startsWith(' ')) text += ' ';
        text += word.text;
        end = word.x + word.width;
      }
      return text.trim();
    }).join('\n'));
  }
  return pages.join('\n');
}

module.exports = { pdfText };
