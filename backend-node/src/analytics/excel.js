'use strict';
// The analytics Excel workbooks (backend/app/analytics/excel_export.py).
const { workbook, save, solid, font } = require('../lib/xlsx');
const { addCharts, series } = require('../lib/xlsxCharts');
const py = require('../lib/py');
const { toKes } = require('./rate');

const HEADER = '1F2937';

function header(ws, columns) {
  for (let column = 1; column <= columns; column += 1) {
    const cell = ws.getCell(1, column);
    cell.fill = solid(HEADER);
    cell.font = font({ color: 'FFFFFF', bold: true });
    cell.alignment = { horizontal: 'center' };
  }
}

// openpyxl's ws.append: the next row, leaving empty values blank.
function appender(ws) {
  let row = 0;
  return (values) => {
    row += 1;
    values.forEach((value, i) => {
      if (value !== null && value !== undefined && value !== '') ws.getCell(row, i + 1).value = value;
    });
    return row;
  };
}
const widths = (ws, list) => list.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
const bar = (sheet, anchor, chart) => ({ sheet, anchor, type: 'bar', width: 18, height: 10, ...chart });

async function analytics(summary, movements, topParts, rate) {
  const wb = workbook();
  const ws = wb.addWorksheet('Summary');
  const add = appender(ws);
  add(['Metric', 'Value']);
  header(ws, 2);
  const n = Number;
  [
    ['Total parts tracked', summary.total_parts],
    ['Low stock parts', summary.low_stock_parts],
    ['Out of stock parts', summary.out_of_stock_parts],
    ['Stock value at cost (USD)', n(summary.total_stock_cost_usd)],
    ...(rate.positive ? [[`Stock value at cost in KES (at ${py.grouped(rate.text, 2)} per USD)`,
      toKes(summary.total_stock_cost_usd, rate)]] : []),
    ['Potential sales at selling price (KES)', n(summary.total_stock_value)],
    ['Stocked parts with no buying price', summary.unpriced_cost_items],
    ['Stocked parts with no selling price', summary.unpriced_sales_items],
    ['Goods received qty (period)', summary.goods_received_qty],
    ['Goods received value (KES)', n(summary.goods_received_value)],
    ['Manual stock added qty (period)', summary.manual_stock_added_qty],
    ['Manual stock added value (KES)', n(summary.manual_stock_added_value)],
    ['Sales qty (period)', summary.sales_qty],
    ['Sales value (KES)', n(summary.sales_value)],
    ['Customer returns qty (period)', summary.returns_qty],
    ['Customer returns value (KES)', n(summary.returns_value)],
    ['Damage written off qty (period)', summary.damage_qty],
    ['Damage written off value (KES)', n(summary.damage_value)],
    ['Total purchases value (KES)', n(summary.total_purchases_value)],
    ['Total expenses (KES)', n(summary.total_expenses)],
    ['Net stock movement value (KES)', n(summary.net_movement_value)],
  ].forEach(add);
  widths(ws, [34, 20]);

  const chartSheet = wb.addWorksheet('ChartData');
  const addChartRow = appender(chartSheet);
  addChartRow(['Category', 'Value (KES)']);
  const chartRows = [
    ['Goods Received', n(summary.goods_received_value)],
    ['Manual Stock Added', n(summary.manual_stock_added_value)],
    ['Sales', n(summary.sales_value)],
    ['Purchases', n(summary.total_purchases_value)],
    ['Expenses', n(summary.total_expenses)],
  ];
  chartRows.forEach(addChartRow);
  const charts = [bar('Summary', 'D2', {
    title: 'Value by Category (KES)', yTitle: 'KES', xTitle: 'Category',
    series: series('ChartData', { minCol: 2, minRow: 1, maxRow: 1 + chartRows.length },
      { col: 1, minRow: 2, maxRow: 1 + chartRows.length }),
  })];

  const top = wb.addWorksheet('Top Moving Parts');
  const addTop = appender(top);
  addTop(['SKU', 'Part Number', 'Product', 'Qty Moved', 'Value Moved (KES)']);
  header(top, 5);
  for (const r of topParts) addTop([r.sku, r.part_number, r.product_name, r.quantity_moved, n(r.value_moved)]);
  widths(top, [16, 20, 36, 12, 18]);
  if (topParts.length) {
    const last = 1 + topParts.length;
    charts.push(bar('Top Moving Parts', 'G2', {
      title: 'Top Moving Parts by Quantity', yTitle: 'Qty Moved',
      series: series('Top Moving Parts', { minCol: 4, minRow: 1, maxRow: last }, { col: 3, minRow: 2, maxRow: last }),
    }));
  }

  const ledger = wb.addWorksheet('Stock Movements');
  const addMove = appender(ledger);
  const heads = ['Date', 'Product ID', 'Branch ID', 'Qty Delta', 'Qty After', 'Reason', 'Reference', 'User ID', 'Note'];
  addMove(heads);
  header(ledger, heads.length);
  for (const m of movements) {
    addMove([m.created_at.replace(/T/, ' ').replace(/Z$/, '+00:00'), m.product_id, m.branch_id, m.quantity_delta,
      m.quantity_after, m.reason, m.reference, m.user_id, m.note]);
  }
  widths(ledger, heads.map((h) => Math.max(14, h.length + 4)));
  return addCharts(await save(wb), charts);
}

async function goodsReceived(rows) {
  const wb = workbook();
  const ws = wb.addWorksheet('Goods Received');
  const add = appender(ws);
  const heads = ['Part No.', 'Product', 'SKU', 'Qty Added', 'Value Added (KES)', 'Last Received'];
  add(heads);
  header(ws, heads.length);
  for (const r of rows) {
    add([r.part_number, r.product_name, r.sku, r.quantity_received, Number(r.value_received),
      r.last_received_at ? r.last_received_at.slice(0, 16).replace('T', ' ') : '']);
  }
  widths(ws, [18, 34, 16, 12, 18, 18]);
  const charts = [];
  if (rows.length) {
    const last = 1 + rows.length;
    charts.push(bar('Goods Received', 'H2', {
      title: 'Goods Received by Part (Qty)', yTitle: 'Qty Added',
      series: series('Goods Received', { minCol: 4, minRow: 1, maxRow: last }, { col: 2, minRow: 2, maxRow: last }),
    }));
  }
  return addCharts(await save(wb), charts);
}

async function categoryValue(rows, rate) {
  const wb = workbook();
  const ws = wb.addWorksheet('Stock Value');
  const add = appender(ws);
  const heads = ['Col', 'Category', 'Line Items', 'Total Qty', 'Stock Value at Cost (USD)',
    'Potential Sales at Selling Price (KES)', 'No Buying Price', 'No Selling Price'];
  add(heads);
  header(ws, heads.length);
  const total = { items: 0, qty: 0, usd: 0, kes: 0, noCost: 0, noSell: 0 };
  for (const r of rows) {
    add([r.register_column, r.category_name, r.line_items, r.total_qty, Number(r.stock_value_usd),
      Number(r.potential_sales_kes), r.unpriced_cost_items, r.unpriced_sales_items]);
    total.items += r.line_items;
    total.qty += r.total_qty;
    total.usd += Number(r.stock_value_usd);
    total.kes += Number(r.potential_sales_kes);
    total.noCost += r.unpriced_cost_items;
    total.noSell += r.unpriced_sales_items;
  }
  const totalRow = add(['', 'TOTAL', total.items, total.qty, total.usd, total.kes, total.noCost, total.noSell]);
  for (let column = 1; column <= 8; column += 1) ws.getCell(totalRow, column).font = font({ bold: true });
  for (let row = 2; row <= totalRow; row += 1) {
    for (const column of [5, 6]) ws.getCell(row, column).numFmt = '#,##0.00';
  }
  if (rate.positive) { // the last column, so the chart's column numbers stay as they are
    ws.getCell(1, 9).value = `Cost in KES (at ${py.grouped(rate.text, 2)} per USD)`;
    header(ws, 9);
    for (let row = 2; row <= totalRow; row += 1) {
      const cell = ws.getCell(row, 9);
      cell.value = toKes(ws.getCell(row, 5).value, rate);
      cell.numFmt = '#,##0.00';
      cell.font = font({ bold: row === totalRow });
    }
    ws.getColumn(9).width = 34;
  }
  add([]);
  add(['', 'Stock value at cost = quantity x buying price (USD). Potential sales = quantity x selling price (KES). '
    + "Parts counted under 'No Buying / Selling Price' are on the shelf but have no price recorded, so they add nothing to that column."]);
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  widths(ws, [6, 46, 12, 12, 24, 30, 16, 16]);
  const charts = [];
  if (rows.length) {
    const last = 1 + rows.length;
    charts.push(bar('Stock Value', 'K2', {
      title: 'Potential Sales by Category (KES)', yTitle: 'KES',
      series: series('Stock Value', { minCol: 6, minRow: 1, maxRow: last }, { col: 2, minRow: 2, maxRow: last }),
    }));
  }
  return addCharts(await save(wb), charts);
}

// A sheet with a styled heading row and the given lines.
function table(wb, name, heads, lines, columnWidths) {
  const ws = wb.addWorksheet(name);
  const add = appender(ws);
  add(heads);
  header(ws, heads.length);
  lines.forEach(add);
  widths(ws, columnWidths);
}

async function stockStatus(report) {
  const wb = workbook();
  const heads = ['Category', 'Part Name', 'SKU', 'Part Number', 'Qty on Hand', 'Reorder Point'];
  const showPrice = report.categories.some((c) => c.out_of_stock.some((p) => p.price_kes !== null));
  if (showPrice) heads.push('Price (KES)');
  for (const [name, key] of [['Out of Stock', 'out_of_stock'], ['Low Stock', 'low_stock']]) {
    const lines = report.categories.flatMap((c) => c[key].map((p) => {
      const line = [c.category_name, p.name, p.sku, p.part_number, p.quantity_on_hand, p.reorder_point];
      if (showPrice) line.push(p.price_kes === null ? '' : Number(p.price_kes));
      return line;
    }));
    table(wb, name, heads, lines, [20, 34, 14, 16, 12, 14, 14]);
  }
  return save(wb);
}

async function customerPurchases(rows) {
  const wb = workbook();
  table(wb, 'Customer Purchases',
    ['Customer', 'Part Number', 'Part / Description', 'Total Qty', 'Total Value (KES)', 'Times Purchased'],
    rows.map((r) => [r.customer_name, r.part_number, r.description, Number(r.total_quantity),
      Number(r.total_value_kes), r.purchase_count]),
    [28, 20, 40, 12, 18, 16]);
  return save(wb);
}

module.exports = { analytics, goodsReceived, categoryValue, stockStatus, customerPurchases };
