'use strict';
// Same setting names as the Python backend, so its .env file works unchanged.
const path = require('path');
const dotenv = require('dotenv');

const ROOT = path.resolve(__dirname, '..');
// Values already set in the environment (cPanel's "Environment variables") win over the file.
dotenv.config({ path: process.env.ENV_FILE || path.join(ROOT, '.env') });

const str = (name, fallback = '') => {
  const v = process.env[name];
  return v === undefined ? fallback : v.trim();
};
const num = (name, fallback) => {
  const n = Number(str(name));
  return str(name) !== '' && Number.isFinite(n) ? n : fallback;
};
const bool = (name, fallback) => {
  const v = str(name).toLowerCase();
  if (v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v);
};

// Pasted keys often carry quotes, spaces, "Bearer " or the setting's own name.
const apiKey = (name) => str(name).replace(/^["']+|["']+$/g, '').trim()
  .replace(new RegExp(`^(${name}\\s*=\\s*|Bearer\\s+)`, 'i'), '').trim().replace(/^["']+|["']+$/g, '').trim();

const settings = {
  ROOT,
  APP_NAME: str('APP_NAME', 'Printex Engineers'),
  APP_ENV: str('APP_ENV', 'development'),
  // Debug mode (it prints one-time codes to the log) can never be on in production.
  DEBUG: str('APP_ENV', 'development') === 'production' ? false : bool('DEBUG', str('APP_ENV', 'development') === 'development'),
  ALLOWED_ORIGINS: str('ALLOWED_ORIGINS', 'http://localhost:3000'),
  // The separate Sales website shows selling prices from /public/parts. false = "Request a quote" everywhere.
  PUBLIC_SHOW_PRICES: bool('PUBLIC_SHOW_PRICES', false),
  ORDER_NOTIFY_EMAIL: str('ORDER_NOTIFY_EMAIL'),
  // Also allow every *.vercel.app preview address. Off in production unless you ask for it.
  ALLOW_VERCEL_PREVIEWS: bool('ALLOW_VERCEL_PREVIEWS', false),
  // How many proxies sit in front of the app (the host's web server = 1). Decides which address counts as the visitor's.
  TRUST_PROXY: num('TRUST_PROXY', 1),

  DATABASE_URL: str('DATABASE_URL'),
  DB_SSL: str('DB_SSL'), // "disable" | "require"; blank = on for remote hosts
  DB_POOL_SIZE: num('DB_POOL_SIZE', 8),
  RUN_MIGRATIONS: bool('RUN_MIGRATIONS', true),

  JWT_SECRET: str('JWT_SECRET'),
  // Only the HMAC family is accepted, so a token can never be signed with "none".
  JWT_ALGORITHM: ['HS256', 'HS384', 'HS512'].includes(str('JWT_ALGORITHM', 'HS256')) ? str('JWT_ALGORITHM', 'HS256') : 'HS256',
  ACCESS_TOKEN_EXPIRE_MINUTES: num('ACCESS_TOKEN_EXPIRE_MINUTES', 60),
  REFRESH_TOKEN_EXPIRE_DAYS: num('REFRESH_TOKEN_EXPIRE_DAYS', 30),

  AT_USERNAME: str('AT_USERNAME', 'sandbox'),
  AT_API_KEY: str('AT_API_KEY'),
  AT_SENDER_ID: str('AT_SENDER_ID', 'PRINTEX'),
  RESEND_API_KEY: str('RESEND_API_KEY'),
  EMAIL_FROM: str('EMAIL_FROM', 'noreply@printexengineers.co.ke'),

  MPESA_CONSUMER_KEY: str('MPESA_CONSUMER_KEY'),
  MPESA_CONSUMER_SECRET: str('MPESA_CONSUMER_SECRET'),
  MPESA_SHORTCODE: str('MPESA_SHORTCODE', '174379'),
  MPESA_PASSKEY: str('MPESA_PASSKEY'),
  MPESA_CALLBACK_URL: str('MPESA_CALLBACK_URL', 'https://example.com/api/v1/payments/mpesa/callback'),
  MPESA_ENV: str('MPESA_ENV', 'sandbox'),
  FLW_SECRET_KEY: str('FLW_SECRET_KEY'),
  FLW_WEBHOOK_SECRET: str('FLW_WEBHOOK_SECRET'),

  // Cloudflare R2; without keys, uploaded photos are kept in MEDIA_DIR.
  R2_ACCOUNT_ID: str('R2_ACCOUNT_ID'),
  R2_ACCESS_KEY_ID: str('R2_ACCESS_KEY_ID'),
  R2_SECRET_ACCESS_KEY: str('R2_SECRET_ACCESS_KEY'),
  R2_BUCKET_NAME: str('R2_BUCKET_NAME', 'printex-media'),
  R2_PUBLIC_URL: str('R2_PUBLIC_URL'),

  // The assistants. All optional: without a key the staff assistant answers from
  // the database alone, and the public chat says it isn't configured.
  GROQ_API_KEY: str('GROQ_API_KEY'),
  GROQ_BASE_URL: str('GROQ_BASE_URL') || 'https://api.groq.com',
  XAI_API_KEY: str('XAI_API_KEY'),
  GEMINI_API_KEY: apiKey('GEMINI_API_KEY'),
  GEMINI_MODEL: str('GEMINI_MODEL') || 'gemini-3.5-flash-lite',
  OLLAMA_BASE_URL: str('OLLAMA_BASE_URL') || 'http://localhost:11434/v1',
  OLLAMA_MODEL: str('OLLAMA_MODEL') || 'llama3.2',
  OLLAMA_ENABLED: ['1', 'true', 'yes'].includes(str('OLLAMA_ENABLED').toLowerCase()),
  GOOGLE_SEARCH_API_KEY: str('GOOGLE_SEARCH_API_KEY'),
  GOOGLE_SEARCH_CX: str('GOOGLE_SEARCH_CX'),
  ALIBABA_APP_KEY: str('ALIBABA_APP_KEY'),

  // Chat sessions and other short-lived values (the Python API uses Redis).
  DATA_DIR: str('DATA_DIR') ? path.resolve(ROOT, str('DATA_DIR')) : path.join(ROOT, '.data'),

  MEDIA_DIR: str('MEDIA_DIR') ? path.resolve(ROOT, str('MEDIA_DIR')) : path.join(ROOT, 'media'),
};

module.exports = settings;
