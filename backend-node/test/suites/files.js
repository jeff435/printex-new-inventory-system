'use strict';
// Photo uploads and the inventory exports.
const fs = require('fs');
const path = require('path');
const { imageClass } = require('../../src/lib/images');
const { readPdf } = require('../lib/files');

const A = '/api/v1';
const MEDIA = path.join(__dirname, '..', '.media');
const UP = `${A}/uploads/image`;

module.exports = async ({ step, sql }) => {
  const admin = 'super_admin';
  const Image = await imageClass();
  const picture = async (width, height, mime) => new Image({ width, height, color: 0x2f8f4eff })
    .getBuffer(mime, mime === 'image/png' ? {} : { quality: 90 });
  const form = (bytes, type, field = 'file') => () => {
    const body = new FormData();
    body.append(field, new Blob([bytes], { type }), 'photo');
    return body;
  };

  // The saved copies must have the same shape on both sides.
  const stored = (name, bytes, type, query = '') => step(admin, 'POST', `${UP}${query}`, {
    name,
    form: form(bytes, type),
    compare: async (py, node) => {
      if (py.status !== 200 || node.status !== 200) return [`status py=${py.status} node=${node.status} ${JSON.stringify(node.data)}`];
      const shape = async (side, res) => {
        const { url, key } = res.data;
        const image = await Image.read(fs.readFileSync(path.join(MEDIA, side, key)));
        const pattern = key.replace(/[0-9a-f-]{36}/, 'ID');
        return `${url === `/media/${key}`} ${pattern} ${image.mime} ${image.width}x${image.height}`;
      };
      const [a, b] = [await shape('py', py), await shape('node', node)];
      return a === b ? [] : [`py: ${a}`, `node: ${b}`];
    },
  });
  await stored('wide jpeg', await picture(2600, 900, 'image/jpeg'), 'image/jpeg');
  await stored('tall png', await picture(500, 3001, 'image/png'), 'image/png', '?folder=brands');
  await stored('small webp', await picture(100, 50, 'image/webp'), 'image/webp', '?folder=avatars');
  await stored('big webp', await picture(2400, 2400, 'image/webp'), 'image/webp', '?folder=categories');
  await stored('png called jpeg', await picture(80, 80, 'image/png'), 'image/jpeg');

  const refused = (name, opts, query = '') => step(admin, 'POST', `${UP}${query}`, { name, ...opts });
  const small = await picture(10, 10, 'image/png');
  await refused('bad folder', { form: form(small, 'image/png') }, '?folder=secrets');
  await refused('bad type', { form: form(small, 'image/gif') });
  await refused('empty', { form: form(Buffer.alloc(0), 'image/png') });
  await refused('junk', { form: form(Buffer.from('not a picture'), 'image/png') });
  await refused('too big', { form: form(Buffer.alloc(5 * 1024 * 1024 + 1), 'image/png') });
  await refused('wrong field', { form: form(small, 'image/png', 'photo') });
  await refused('no body', {});
  await step('anon', 'POST', UP, { name: 'signed out', form: form(small, 'image/png') });
  await step('secretary', 'POST', `${UP}?folder=secrets`, { name: 'secretary', form: form(small, 'image/png') });

  // ── Inventory export ─────────────────────────────────────────────────────
  // Python prints the raw status words, and its Low/Out of stock sheets are
  // empty because it looks for them in capitals. Node does what was meant.
  const LABELS = { in_stock: 'In stock', low_stock: 'Low stock', out_of_stock: 'Out of stock' };
  const header = (py, node) => (py.status === 200 && node.status === 200 && py.disposition === node.disposition
    ? [] : [`py=${py.status} ${py.disposition} node=${node.status} ${node.disposition}`]);

  const sheets = async (buffer) => {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    return Object.fromEntries(wb.worksheets.map((ws) => {
      const rows = [];
      ws.eachRow((row) => rows.push(row.values.slice(1).map((x) => LABELS[x] || x)));
      return [ws.name, rows];
    }));
  };
  const branch = sql('printex_py', 'select id from branches where is_active limit 1');
  const excel = (query, name, where) => step(admin, 'GET', `${A}/inventory/export/excel${query}`, {
    name,
    compare: async (py, node) => {
      const problems = header(py, node);
      const [a, b] = [await sheets(py.buffer), await sheets(node.buffer)];
      if (Object.keys(a).join() !== Object.keys(b).join()) problems.push(`sheets ${Object.keys(b)}`);
      const all = JSON.stringify(a['All Inventory']);
      if (all !== JSON.stringify(b['All Inventory'])) problems.push('All Inventory differs');
      for (const [sheet, status] of [['Low Stock', 'LOW_STOCK'], ['Out of Stock', 'OUT_OF_STOCK']]) {
        const wanted = Number(sql('printex_py', `select count(*) from inventory_items i join products p on p.id = i.product_id
          where i.stock_status = '${status}' ${where}`));
        const label = status === 'LOW_STOCK' ? 'Low stock' : 'Out of stock';
        const listed = b[sheet].slice(1);
        const summary = b.Summary.find((r) => r[0] === label)?.[1];
        const expected = JSON.stringify(b['All Inventory'].slice(1).filter((r) => r[8] === label));
        if (listed.length !== wanted || summary !== wanted || JSON.stringify(listed) !== expected) {
          problems.push(`${sheet}: ${listed.length} rows, summary ${summary}, database ${wanted}`);
        }
      }
      return problems;
    },
  });
  await excel('', 'everything', '');
  await excel(`?branch_id=${branch}&register_column=m`, 'one letter', `and i.branch_id = '${branch}' and p.register_column = 'M'`);

  const words = async (buffer) => (await readPdf(buffer)).flat()
    .flatMap((w) => (LABELS[w] || w).split(' ')).filter((w) => !/^\d\d:\d\d$/.test(w)).sort().join(' ');
  const pdf = (query, name) => step(admin, 'GET', `${A}/inventory/export/pdf${query}`, {
    name,
    compare: async (py, node) => {
      const problems = header(py, node);
      const [a, b] = [await words(py.buffer), await words(node.buffer)];
      if (a !== b) {
        let i = 0;
        while (a[i] === b[i]) i += 1;
        problems.push(`words differ: py …${a.slice(i - 40, i + 80)}…`, `          node …${b.slice(i - 40, i + 80)}…`);
      }
      return problems;
    },
  });
  await pdf('?register_column=m', 'one letter');
  await pdf('?search=zzzz-nothing', 'nothing found');
  await pdf('?stock_status=low_stock', 'low stock');
  await step(admin, 'GET', `${A}/inventory/export/pdf?register_column=12`);
  await step('anon', 'GET', `${A}/inventory/export/excel`);
};
