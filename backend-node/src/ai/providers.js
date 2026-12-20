'use strict';
// Port of backend/app/admin_ai/providers.py: Groq, xAI Grok, Google Gemini and a
// local Ollama model, all through the OpenAI-style chat API. No key is needed to
// start; a missing one only matters when that model is asked for.
const settings = require('../config');
const { HttpError } = require('../errors');

const GROQ_MODEL = 'llama-3.3-70b-versatile';
const XAI_MODEL = 'grok-4';
const XAI_BASE_URL = 'https://api.x.ai/v1';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
// Quickest first. Each has its own free quota and its own "high demand" spells,
// so when one is unavailable the next answers.
const GEMINI_FALLBACKS = [
  'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.5-flash',
  'gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-flash-latest',
];
const GEMINI_COOLDOWN_MS = 600000; // a failing model is skipped this long
const GEMINI_HEDGE_MS = 5000; // a model silent this long gets a second one racing it
const geminiBadUntil = new Map();

const PROVIDERS = {
  groq: 'Groq (llama-3.3-70b)',
  xai: 'xAI Grok',
  gemini: 'Google Gemini',
  ollama: `Local model — ${settings.OLLAMA_MODEL} (free, runs on your machine)`,
  mock: 'Offline Assistant (no API key needed)',
};

// What the website's model switcher shows.
const providerStatus = () => ({
  groq: { label: PROVIDERS.groq, available: Boolean(settings.GROQ_API_KEY) },
  xai: { label: PROVIDERS.xai, available: Boolean(settings.XAI_API_KEY) },
  gemini: { label: PROVIDERS.gemini, available: Boolean(settings.GEMINI_API_KEY) },
  ollama: { label: PROVIDERS.ollama, available: settings.OLLAMA_ENABLED },
  mock: { label: PROVIDERS.mock, available: true },
});
const providerAvailable = (name) => Boolean(providerStatus()[name]?.available);

// ── Calls ────────────────────────────────────────────────────────────────────
// `kind` is the name the Python library gives the same failure.
class ModelError extends Error {
  constructor(kind, message, { status, body } = {}) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.body = body || '';
  }
}

async function postJson(url, key, payload, { timeout, signal }) {
  const limit = AbortSignal.timeout(timeout);
  const stop = new AbortController();
  const abort = () => stop.abort();
  limit.addEventListener('abort', abort);
  signal?.addEventListener('abort', abort);
  try {
    const res = await fetch(url, {
      method: 'POST', signal: stop.signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    if (!res.ok) {
      const retryAfter = Number(res.headers.get('retry-after'));
      const error = new ModelError('HTTPStatusError', `HTTP ${res.status}`, { status: res.status, body: text });
      error.retryAfter = retryAfter;
      throw error;
    }
    return JSON.parse(text);
  } catch (e) {
    if (e instanceof ModelError) throw e;
    if (limit.aborted) throw new ModelError('TimeoutException', 'the model took too long to answer');
    if (e instanceof SyntaxError) throw new ModelError('JSONDecodeError', e.message);
    throw new ModelError('ConnectError', e.cause?.message || e.message);
  } finally {
    limit.removeEventListener('abort', abort);
    signal?.removeEventListener('abort', abort);
  }
}

const chatPayload = (model, messages, tools, extra) => ({
  model, messages, ...(tools?.length ? { tools, tool_choice: 'auto' } : {}), ...extra,
});

async function openaiCall(baseUrl, key, model, messages, tools, { timeout = 60000, signal } = {}) {
  const data = await postJson(`${baseUrl}/chat/completions`, key, chatPayload(model, messages, tools), { timeout, signal });
  return data.choices[0].message;
}

const GROQ_NAMES = {
  400: 'BadRequestError', 401: 'AuthenticationError', 403: 'PermissionDeniedError', 404: 'NotFoundError',
  409: 'ConflictError', 422: 'UnprocessableEntityError', 429: 'RateLimitError',
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Like the Groq library: two more tries on overload, rate limit or a lost connection.
async function groqCompletion(messages, tools, extra) {
  const url = `${settings.GROQ_BASE_URL.replace(/\/+$/, '')}/openai/v1/chat/completions`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const data = await postJson(url, settings.GROQ_API_KEY, chatPayload(GROQ_MODEL, messages, tools, extra), { timeout: 60000 });
      return data.choices[0].message;
    } catch (e) {
      const retry = !e.status || e.status === 408 || e.status === 409 || e.status === 429 || e.status >= 500;
      if (retry && attempt < 2 && e.kind !== 'JSONDecodeError') {
        const wait = e.retryAfter > 0 && e.retryAfter <= 60 ? e.retryAfter * 1000 : 500 * 2 ** attempt;
        await sleep(wait);
        continue;
      }
      if (e.status) {
        e.kind = GROQ_NAMES[e.status] || (e.status >= 500 ? 'InternalServerError' : 'APIStatusError');
        e.message = `Error code: ${e.status} - ${e.body.slice(0, 500)}`;
      } else {
        e.kind = e.kind === 'TimeoutException' ? 'APITimeoutError' : 'APIConnectionError';
      }
      throw e;
    }
  }
}

// Gemini 3 rejects an earlier tool call without a "thought signature" (as when
// another model answered that turn). Google's placeholder skips the check.
const withThoughtSignatures = (messages) => messages.map((m) => (m.tool_calls ? {
  ...m,
  tool_calls: m.tool_calls.map((tc) => (tc.extra_content ? tc
    : { ...tc, extra_content: { google: { thought_signature: 'skip_thought_signature_validator' } } })),
} : m));

// The preferred model goes first; if it is slow or fails, the next is started
// alongside it and whoever answers first wins.
async function geminiRace(messages, tools) {
  const prepared = withThoughtSignatures(messages);
  const deadline = Date.now() + 45000;
  const now = Date.now();
  const benched = (m) => Number((geminiBadUntil.get(m) || 0) > now);
  const queue = [...new Set([settings.GEMINI_MODEL, ...GEMINI_FALLBACKS])].sort((a, b) => benched(a) - benched(b));
  const pending = new Map();
  let last = null;

  const one = async (model, left, signal) => {
    try {
      const message = await openaiCall(GEMINI_BASE_URL, settings.GEMINI_API_KEY, model, prepared, tools,
        { timeout: Math.min(25000, left), signal });
      geminiBadUntil.delete(model);
      return message;
    } catch (e) {
      if (!signal.aborted) {
        console.warn(`gemini ${model} -> ${e.status ? `HTTP ${e.status}` : e.kind}`);
        // A 400 is usually another model's thought signature: not this model's fault.
        if (e.kind === 'TimeoutException' || [404, 429, 500, 502, 503, 504].includes(e.status)) {
          geminiBadUntil.set(model, Date.now() + GEMINI_COOLDOWN_MS);
        }
      }
      throw e;
    }
  };
  const launch = () => {
    const left = deadline - Date.now();
    if (!queue.length || left < 3000) return false;
    const model = queue.shift();
    const control = new AbortController();
    const result = one(model, left, control.signal)
      .then((message) => ({ model, message }), (error) => ({ model, error }));
    pending.set(model, { control, result });
    return true;
  };

  try {
    launch();
    while (pending.size) {
      let timer;
      const racers = [...pending.values()].map((p) => p.result);
      if (queue.length) racers.push(new Promise((resolve) => { timer = setTimeout(resolve, GEMINI_HEDGE_MS, null); }));
      const first = await Promise.race(racers);
      clearTimeout(timer);
      if (first) {
        pending.delete(first.model);
        if (!first.error) return first.message;
        last = first.error;
      }
      const launched = launch(); // nobody answered in time, or one just failed
      if (!pending.size && !launched) break;
    }
  } finally {
    for (const { control } of pending.values()) control.abort();
  }
  throw last || new ModelError('RuntimeError', 'Gemini did not respond');
}

// Returns {content, tool_calls}, whichever model answers.
async function createCompletion(provider, messages, tools) {
  if (provider === 'xai') {
    if (!settings.XAI_API_KEY) {
      throw new HttpError(503, "xAI Grok isn't configured on this server yet — set XAI_API_KEY and restart the backend.");
    }
    return openaiCall(XAI_BASE_URL, settings.XAI_API_KEY, XAI_MODEL, messages, tools);
  }
  if (provider === 'gemini') {
    if (!settings.GEMINI_API_KEY) {
      throw new HttpError(503, "Gemini isn't configured on this server yet — get a free key at "
        + 'https://aistudio.google.com/apikey, set GEMINI_API_KEY, and restart the backend.');
    }
    return geminiRace(messages, tools);
  }
  if (provider === 'ollama') {
    if (!settings.OLLAMA_ENABLED) {
      throw new HttpError(503, "The local model isn't set up yet. Install Ollama (ollama.com — free), run "
        + `'ollama pull ${settings.OLLAMA_MODEL}', then set OLLAMA_ENABLED=true in the backend's `
        + '.env and restart. No account or payment needed, just the one-time download.');
    }
    try {
      return await openaiCall(settings.OLLAMA_BASE_URL, 'ollama', settings.OLLAMA_MODEL, messages, tools);
    } catch (e) {
      if (e.kind !== 'ConnectError') throw e;
      throw new HttpError(503, "Can't reach Ollama — is it actually running? Try 'ollama serve' (or check it's "
        + 'running as a service) on the machine the backend runs on.');
    }
  }
  if (!settings.GROQ_API_KEY) throw new HttpError(503, "Groq isn't configured on this server (GROQ_API_KEY is unset).");
  const message = await groqCompletion(messages, tools);
  return {
    content: message.content ?? null,
    tool_calls: message.tool_calls?.length ? message.tool_calls.map((tc) => ({
      id: tc.id, type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments },
    })) : null,
  };
}

// ── Health and errors ────────────────────────────────────────────────────────
function geminiErrorText(status, body) {
  let message = '';
  try {
    let data = JSON.parse(body);
    if (Array.isArray(data) && data.length) [data] = data;
    message = data.error?.message || '';
  } catch { /* not JSON */ }
  return `Google answered ${status}: ${String(message).slice(0, 200)}`.trim();
}

// A short reason without any key in it, for the chat reply.
function describeModelError(e) {
  if (e.kind === 'HTTPStatusError') return geminiErrorText(e.status, e.body);
  if (e.kind === 'TimeoutException') return 'the model took too long to answer';
  return e.kind || e.constructor.name;
}

let probe = { at: 0, value: null };
// Does Google accept the key? A free call (lists models), remembered for a minute.
async function probeGemini() {
  const key = settings.GEMINI_API_KEY;
  if (!key) return { configured: false, ok: false, hint: 'GEMINI_API_KEY is not set on this server.' };
  if (probe.value && Date.now() - probe.at < 60000) return probe.value;
  let value;
  try {
    const res = await fetch(`${GEMINI_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000),
    });
    const ok = res.status === 200;
    const hint = ok ? 'Gemini accepted the key.' : geminiErrorText(res.status, await res.text());
    value = { configured: true, ok, http_status: res.status, key_length: key.length, hint };
  } catch (e) {
    const kind = e.name === 'TimeoutError' ? 'ConnectTimeout' : 'ConnectError';
    value = { configured: true, ok: false, hint: `Could not reach Google from this server: ${kind}` };
  }
  probe = { at: Date.now(), value };
  return value;
}

module.exports = {
  providerStatus, providerAvailable, createCompletion, groqCompletion, describeModelError, probeGemini, PROVIDERS,
};
