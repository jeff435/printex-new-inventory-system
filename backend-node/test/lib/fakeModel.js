'use strict';
// A stand-in for Groq on this machine, so the assistants' tool handling can be
// compared without calling any real AI service. What it answers depends on the
// last message typed:
//   #tool <name> <json>   asks for that tool, then repeats back what it returned
//   #status <code>        fails with that HTTP status
//   #bad                  reports a malformed tool call (while tools are offered)
//   #loop                 asks for a tool every time
//   #empty                answers with nothing
//   anything else         ECHO <message>
const http = require('http');

const INVOICE_PARTS = [
  { name: 'Parity Invoice Sucker', part_number: 'PAR-INV-1', sku: 'PARITY-INV-1', price_kes: 150, quantity: 2 },
  { name: 'Parity Invoice Valve', part_number: null, sku: 'PARITY-INV-2', price_kes: 2400.5, quantity: 1 },
];

function answer(body) {
  const { messages } = body;
  const last = messages.map((m) => m.role).lastIndexOf('user');
  const text = String(messages[last].content);
  const results = messages.slice(last + 1).filter((m) => m.role === 'tool');
  const call = (name, args) => ({
    content: null,
    tool_calls: [{ id: `call_${messages.length}`, type: 'function', function: { name, arguments: args } }],
  });
  let m = /^#status (\d+)/.exec(text);
  if (m) return { status: Number(m[1]), error: { message: 'fake failure', type: 'fake' } };
  if (text.startsWith('#bad') && body.tools) {
    return { status: 400, error: { message: 'Failed to call a function', code: 'tool_use_failed' } };
  }
  if (text.startsWith('#loop')) return call('list_categories', '{}');
  if (text.startsWith('#empty')) return { content: '' };
  m = /^#tool (\w+) ?([\s\S]*)$/.exec(text);
  if (m && !results.length) return call(m[1], m[2]);
  if (results.length) return { content: `RESULT ${results[results.length - 1].content}` };
  if (text.startsWith('Extract every distinct')) return { content: `Here they are: ${JSON.stringify(INVOICE_PARTS)} Done.` };
  return { content: `ECHO ${text}` };
}

// Listens on this machine only. `log[side]` keeps what each backend sent.
function start(port) {
  const log = { py: [], node: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const side = req.url.split('/')[1];
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      log[side]?.push(body);
      const out = answer(body);
      res.setHeader('Content-Type', 'application/json');
      if (out.status) {
        res.writeHead(out.status, { 'retry-after': '1' });
        return res.end(JSON.stringify({ error: out.error }));
      }
      return res.end(JSON.stringify({
        id: 'fake', object: 'chat.completion', created: 0, model: body.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', ...out } }],
      }));
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ log, close: () => server.close() })));
}

module.exports = { start, INVOICE_PARTS };
