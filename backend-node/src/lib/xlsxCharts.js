'use strict';
// Bar and line charts for Excel files. ExcelJS cannot draw charts, so they are
// added to the finished file, written the way openpyxl (Python) writes them.
const JSZip = require('jszip');
const { letter } = require('./xlsx');

const NS = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  c: 'http://schemas.openxmlformats.org/drawingml/2006/chart',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  xdr: 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing',
  rel: 'http://schemas.openxmlformats.org/package/2006/relationships',
};
const EMU_PER_CM = 360000;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const quoted = (sheet) => `'${sheet.replace(/'/g, "''")}'`;
const cell = (col, row) => `$${letter(col)}$${row}`;
const range = (sheet, col, from, to) => `${quoted(sheet)}!${cell(col, from)}${to === from ? '' : `:${cell(col, to)}`}`;

// One series per value column; the first row holds the series names.
function series(sheet, { minCol, maxCol = minCol, minRow, maxRow }, categories) {
  const out = [];
  for (let col = minCol; col <= maxCol; col += 1) {
    out.push({
      tx: `${quoted(sheet)}!${letter(col)}${minRow}`,
      val: range(sheet, col, minRow + 1, maxRow),
      cat: range(sheet, categories.col, categories.minRow, categories.maxRow),
    });
  }
  return out;
}

const title = (text) => `<title><tx><rich><a:bodyPr/><a:p><a:pPr><a:defRPr/></a:pPr><a:r><a:t>${esc(text)}</a:t></a:r></a:p></rich></tx></title>`;
const SOLID = '<a:ln><a:prstDash val="solid"/></a:ln>';

function chartXml(chart) {
  const isLine = chart.type === 'line';
  const ser = chart.series.map((s, i) => `<ser><idx val="${i}"/><order val="${i}"/><tx><strRef><f>${esc(s.tx)}</f></strRef></tx>`
    + `<spPr>${SOLID}</spPr>${isLine ? `<marker><symbol val="none"/><spPr>${SOLID}</spPr></marker>` : ''}`
    + `<cat><numRef><f>${esc(s.cat)}</f></numRef></cat><val><numRef><f>${esc(s.val)}</f></numRef></val></ser>`).join('');
  const axisIds = '<axId val="10"/><axId val="100"/>';
  const plot = isLine
    ? `<lineChart><grouping val="standard"/>${ser}${axisIds}</lineChart>`
    : `<barChart><barDir val="${chart.barDir || 'col'}"/><grouping val="${chart.grouping || 'clustered'}"/>${ser}`
      + `<gapWidth val="150"/>${chart.overlap === undefined ? '' : `<overlap val="${chart.overlap}"/>`}${axisIds}</barChart>`;
  // Charts that say nothing about "delete" keep openpyxl's default.
  const shown = chart.axesShown ? '<delete val="0"/>' : '';
  const ticks = '<majorTickMark val="none"/><minorTickMark val="none"/>';
  const catAx = `<catAx><axId val="10"/><scaling><orientation val="${chart.reverse ? 'maxMin' : 'minMax'}"/></scaling>${shown}`
    + `<axPos val="l"/>${chart.xTitle ? title(chart.xTitle) : ''}${ticks}<crossAx val="100"/><lblOffset val="100"/></catAx>`;
  const valAx = `<valAx><axId val="100"/><scaling><orientation val="minMax"/></scaling>${shown}`
    + `<axPos val="l"/><majorGridlines/>${chart.yTitle ? title(chart.yTitle) : ''}${ticks}<crossAx val="10"/></valAx>`;
  return `<chartSpace xmlns:a="${NS.a}" xmlns="${NS.c}">${chart.style ? `<style val="${chart.style}"/>` : ''}<chart>`
    + `${title(chart.title)}<plotArea>${plot}${catAx}${valAx}</plotArea>`
    + `${chart.legend === false ? '' : '<legend><legendPos val="r"/></legend>'}`
    + '<plotVisOnly val="1"/><dispBlanksAs val="gap"/></chart></chartSpace>';
}

// "D2" -> zero-based column and row.
function anchorOf(address) {
  const [, col, row] = /^([A-Z]+)(\d+)$/.exec(address);
  return { col: [...col].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1, row: Number(row) - 1 };
}

function drawingXml(charts) {
  const frames = charts.map((chart, i) => {
    const { col, row } = anchorOf(chart.anchor);
    const cx = Math.round((chart.width || 15) * EMU_PER_CM);
    const cy = Math.round((chart.height || 7.5) * EMU_PER_CM);
    return `<oneCellAnchor><from><col>${col}</col><colOff>0</colOff><row>${row}</row><rowOff>0</rowOff></from>`
      + `<ext cx="${cx}" cy="${cy}"/><graphicFrame><nvGraphicFramePr><cNvPr id="${i + 1}" name="Chart ${i + 1}"/>`
      + '<cNvGraphicFramePr/></nvGraphicFramePr><xfrm/><a:graphic><a:graphicData uri="'
      + `${NS.c}"><c:chart r:id="rId${i + 1}"/></a:graphicData></a:graphic></graphicFrame><clientData/></oneCellAnchor>`;
  }).join('');
  return `<wsDr xmlns:a="${NS.a}" xmlns:c="${NS.c}" xmlns:r="${NS.r}" xmlns="${NS.xdr}">${frames}</wsDr>`;
}

const relationships = (list) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS.rel}">${list}</Relationships>`;

/**
 * addCharts(xlsxBuffer, charts) -> Buffer
 * chart: { sheet, anchor, type: 'bar'|'line', series, title, xTitle, yTitle, width, height (cm),
 *          barDir, grouping, overlap, style, reverse, axesShown, legend }
 */
async function addCharts(buffer, charts) {
  if (!charts.length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const read = (name) => zip.file(name).async('string');

  const workbook = await read('xl/workbook.xml');
  const workbookRels = await read('xl/_rels/workbook.xml.rels');
  const sheetPath = (name) => {
    const tag = [...workbook.matchAll(/<sheet [^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`name="${esc(name)}"`));
    const id = /r:id="([^"]+)"/.exec(tag)[1];
    const rel = [...workbookRels.matchAll(/<Relationship [^>]*>/g)].map((m) => m[0]).find((t) => t.includes(`Id="${id}"`));
    const target = /Target="([^"]+)"/.exec(rel)[1];
    return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  };

  let types = await read('[Content_Types].xml');
  const override = (part, type) => `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`;
  const sheets = [...new Set(charts.map((c) => c.sheet))];
  let chartNumber = 0;
  for (const [index, name] of sheets.entries()) {
    const mine = charts.filter((c) => c.sheet === name);
    const drawing = `xl/drawings/drawing${index + 1}.xml`;
    let drawingRels = '';
    mine.forEach((chart, i) => {
      chartNumber += 1;
      const part = `xl/charts/chart${chartNumber}.xml`;
      zip.file(part, chartXml(chart));
      types = types.replace('</Types>', `${override(part, 'drawingml.chart')}</Types>`);
      drawingRels += `<Relationship Id="rId${i + 1}" Type="${NS.r}/chart" Target="/${part}"/>`;
    });
    zip.file(drawing, drawingXml(mine));
    zip.file(`xl/drawings/_rels/drawing${index + 1}.xml.rels`, relationships(drawingRels));
    types = types.replace('</Types>', `${override(drawing, 'drawing')}</Types>`);

    // Point the worksheet at its drawing.
    const path = sheetPath(name);
    const relsPath = path.replace(/([^/]+)$/, '_rels/$1.rels');
    let rels = zip.file(relsPath) ? await read(relsPath) : relationships('');
    rels = rels.replace(/<Relationships([^>]*)\/>/, '<Relationships$1></Relationships>')
      .replace('</Relationships>', `<Relationship Id="rIdDrawing" Type="${NS.r}/drawing" Target="/${drawing}"/></Relationships>`);
    zip.file(relsPath, rels);
    let sheet = await read(path);
    const tag = `<drawing xmlns:r="${NS.r}" r:id="rIdDrawing"/>`;
    // <drawing> comes before these parts of a worksheet, in this order.
    const after = /<(legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)[ />]|<\/worksheet>/.exec(sheet);
    sheet = sheet.slice(0, after.index) + tag + sheet.slice(after.index);
    zip.file(path, sheet);
  }
  zip.file('[Content_Types].xml', types);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { addCharts, series };
