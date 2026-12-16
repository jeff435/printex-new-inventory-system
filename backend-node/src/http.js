'use strict';
const express = require('express');
const { auth } = require('./auth');

// const r = router(); r.get('/path', 'staff', async (req, res) => ({...}))
// The returned value is sent as JSON. `{ status: 201 }` changes the status code;
// status 204 sends no body. Access level: see auth.js ('public' = no sign-in).
const handlers = new Map(); // "POST /products" -> the route's own function
function router() {
  const inner = express.Router();
  const add = (method) => (path, access, handler, options = {}) => {
    handlers.set(`${method.toUpperCase()} ${path}`, handler);
    const guards = access === 'public' ? [] : [auth(access)];
    inner[method](path, ...guards, (req, res, next) => {
      Promise.resolve(handler(req, res)).then((result) => {
        if (res.headersSent) return;
        const status = options.status || (method === 'delete' && result === undefined ? 204 : 200);
        if (result === undefined) res.status(status).end();
        else res.status(status).json(result);
      }).catch(next);
    });
  };
  return {
    get: add('get'), post: add('post'), put: add('put'), patch: add('patch'), delete: add('delete'),
    express: inner,
  };
}

// Run a route's own function, as the Python assistant calls its router functions:
// same validation and writes, with no access check (the caller does that).
// Fields left undefined count as not sent.
function callRoute(route, { params = {}, query = {}, body, user } = {}) {
  const handler = handlers.get(route);
  if (!handler) throw new Error(`No route ${route}`);
  const sent = (o) => Object.fromEntries(Object.entries(o).filter(([, value]) => value !== undefined));
  return handler({ params, query: sent(query), body: body === undefined ? undefined : sent(body), user, headers: {} });
}

function sendFile(res, buffer, mediaType, filename, disposition = 'attachment') {
  res.status(200);
  res.setHeader('Content-Type', mediaType);
  // A name built from customer or product text must not be able to break out of the header.
  const safeName = String(filename).replace(/[^\w.\- ()]/g, '_').slice(0, 150) || 'download';
  res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
  res.end(buffer);
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

module.exports = { router, callRoute, sendFile, todayUtc };
