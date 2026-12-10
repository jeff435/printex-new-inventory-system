'use strict';
// Same results as python-slugify for the text Printex uses.
const MAP = { '×': 'x', '÷': '/', '°': 'deg', 'µ': 'u', 'ø': 'o', 'Ø': 'O', 'æ': 'ae', 'Æ': 'AE', 'ß': 'ss', 'đ': 'd', 'Đ': 'D', 'ł': 'l', 'Ł': 'L', '⁄': '/' };

module.exports = (text) => String(text)
  .replace(/'+/g, '-')
  .normalize('NFKD')
  .replace(/[̀-ͯ]/g, '')
  .replace(/[×÷°µøØæÆßđĐłŁ⁄]/g, (c) => MAP[c])
  .toLowerCase()
  .replace(/(?<=\d),(?=\d)/g, '')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');
