'use strict';
// Error shapes match the Python API: the website reads `detail` as a string.
// FastAPI's HTTPException: the body is just { detail }.
class HttpError extends Error {
  constructor(status, detail) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

class AppError extends Error {
  constructor(status, detail, code = 'ERROR') {
    super(detail);
    this.status = status;
    this.detail = detail;
    this.code = code;
  }
}
const notFound = (resource = 'Resource') => new AppError(404, `${resource} not found`, 'NOT_FOUND');
const unauthorized = (detail = 'Not authenticated') => new AppError(401, detail, 'UNAUTHORIZED');
const forbidden = (detail = 'Permission denied') => new AppError(403, detail, 'FORBIDDEN');
const conflict = (detail = 'Resource already exists') => new AppError(409, detail, 'CONFLICT');
const invalid = (detail) => new AppError(422, detail, 'VALIDATION_ERROR');

const DB_DOWN_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  '28P01', '28000', '57P03', '57P01', '08000', '08001', '08003', '08006', 'XX000',
]);
const isDbDown = (err) => DB_DOWN_CODES.has(err && err.code)
  || /Connection terminated|timeout exceeded when trying to connect|Tenant or user not found/i.test((err && err.message) || '');

function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  if (res.headersSent) return res.end();
  if (err instanceof HttpError) return res.status(err.status).json({ detail: err.detail });
  if (err instanceof AppError) {
    if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
    // A signed-in user reaching for something their role does not allow is worth a line in the log.
    if (err.status === 403) require('./security').securityLog('forbidden', req, { detail: err.detail });
    return res.status(err.status).json({ success: false, code: err.code, detail: err.detail, message: err.detail });
  }
  if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
    const detail = err.type === 'entity.too.large' ? 'value: Request body is too large' : 'value: JSON decode error';
    return res.status(422).json({ success: false, code: 'VALIDATION_ERROR', detail, message: detail });
  }
  if (isDbDown(err)) {
    console.error(`Database unavailable on ${req.method} ${req.path}: ${err.code || ''} ${err.message}`);
    const detail = 'The service is temporarily unavailable (database connection problem). Please try again shortly.';
    return res.status(503).json({ success: false, code: 'DATABASE_UNAVAILABLE', detail, message: detail });
  }
  console.error(`Error on ${req.method} ${req.path}:`, err);
  return res.status(500).type('text/plain').send('Internal Server Error');
}

module.exports = { HttpError, AppError, notFound, unauthorized, forbidden, conflict, invalid, isDbDown, errorHandler };
