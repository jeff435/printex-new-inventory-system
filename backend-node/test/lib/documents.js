'use strict';
// A `step` option set that compares two downloaded PDF or Excel files.
const fs = require('fs');
const path = require('path');
const { compareXlsx, comparePdf } = require('./files');

const OUT = process.env.PARITY_OUT; // set to keep the generated documents

module.exports = (name, options) => ({
  name,
  compare: async (py, node) => {
    if (py.status !== node.status) return [`status py=${py.status} node=${node.status}`];
    if (py.status !== 200) return py.buffer.equals(node.buffer) ? [] : ['error body differs'];
    const problems = [];
    if (py.type !== node.type) problems.push(`type py=${py.type} node=${node.type}`);
    if (py.disposition !== node.disposition) problems.push(`filename py=${py.disposition} node=${node.disposition}`);
    const pdf = py.type.includes('pdf');
    if (OUT) {
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, `${name}-py.${pdf ? 'pdf' : 'xlsx'}`), py.buffer);
      fs.writeFileSync(path.join(OUT, `${name}-node.${pdf ? 'pdf' : 'xlsx'}`), node.buffer);
    }
    problems.push(...await (pdf ? comparePdf : compareXlsx)(py.buffer, node.buffer, options));
    return problems;
  },
});
