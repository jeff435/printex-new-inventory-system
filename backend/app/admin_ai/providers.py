"""
Three real model providers plus one offline fallback, one interface. Groq,
xAI Grok, and Gemini all speak (or can speak) the same OpenAI-compatible
chat-completions + tool-calling shape, so the rest of this module never
needs to know which one is actually answering.

No key is required for the app to boot — same reasoning as
app.chat.router.GROQ_API_KEY: constructing a client with a missing key at
import time previously coupled "no key set" to "the whole API is down",
which took /auth/login down with it on any fresh deploy. Every client here
is built lazily and only raises when someone actually tries to use the
missing one.
"""
import asyncio
import logging
import os
import re
import time
import httpx
from groq import AsyncGroq
from fastapi import HTTPException

logger = logging.getLogger("printex.admin_ai.providers")

GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
GROQ_MODEL = "llama-3.3-70b-versatile"

# xAI's API is intentionally OpenAI-compatible (same request/response shape
# as Groq's), so no separate SDK is needed — a plain httpx POST is enough.
XAI_API_KEY = os.getenv("XAI_API_KEY", "")
XAI_MODEL = "grok-4"
XAI_BASE_URL = "https://api.x.ai/v1"

# Google also publishes an OpenAI-compatible endpoint for Gemini (same
# request/response shape as the two above), so this needs no separate SDK
# either. Get a free key at https://aistudio.google.com/apikey — Gemini's
# free tier is generally the most generous of the three paid options here,
# worth trying first if cost is the concern.
def _clean_key(raw: str) -> str:
    """Render/.env pastes often carry quotes, spaces, a 'Bearer ' prefix or the variable name itself."""
    k = (raw or "").strip().strip("\"'").strip()
    k = re.sub(r"^(GEMINI_API_KEY\s*=\s*|Bearer\s+)", "", k, flags=re.I).strip().strip("\"'").strip()
    return k


GEMINI_API_KEY = _clean_key(os.getenv("GEMINI_API_KEY", ""))
# Quickest first. Measured against the live API with the assistant's own tools
# (10 Dec 2026): 3.5-flash-lite ~1s, 3-flash-preview ~2s, 3.5-flash ~14s and
# often over its free quota. 2.5 models are closed to new keys. Several models
# are listed because each has its own free quota and its own "high demand" (503)
# spells — when one is unavailable the next answers.
GEMINI_MODEL = os.getenv("GEMINI_MODEL") or "gemini-3.5-flash-lite"
GEMINI_FALLBACKS = [
    "gemini-3.5-flash-lite", "gemini-3-flash-preview", "gemini-3.5-flash",
    "gemini-flash-lite-latest", "gemini-3.1-flash-lite", "gemini-flash-latest",
]
GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai"
# A model that retired (404), rate-limited (429), overloaded (5xx) or hung is
# skipped for this long, so one bad model costs the chat a single wait — not one
# per step, per message.
GEMINI_COOLDOWN_SECONDS = 600
_gemini_bad_until: dict[str, float] = {}

# Ollama runs a real open-source model directly on your own machine — free,
# no signup, no API key, and works with the internet fully disconnected
# once the model is downloaded. This is the honest way to get "smart like
# Gemini" without any cloud account: it's a real LLM, just running
# locally instead of in someone else's data center. It DOES need a
# one-time setup step you have to do yourself (see OLLAMA_SETUP_NOTE
# below) — there's no way around installing something somewhere to get
# real language understanding for free.
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434/v1")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2")
# Explicit opt-in flag rather than just checking OLLAMA_BASE_URL's presence
# — the default URL above is always "set" even when Ollama was never
# installed, so without this flag the switcher would claim it's available
# and then fail confusingly on first use.
OLLAMA_ENABLED = os.getenv("OLLAMA_ENABLED", "").lower() in ("1", "true", "yes")

_groq_client: "AsyncGroq | None" = AsyncGroq(api_key=GROQ_API_KEY) if GROQ_API_KEY else None

PROVIDERS = {
    "groq": "Groq (llama-3.3-70b)",
    "xai": "xAI Grok",
    "gemini": "Google Gemini",
    "ollama": f"Local model — {OLLAMA_MODEL} (free, runs on your machine)",
    "mock": "Offline Assistant (no API key needed)",
}


def provider_status() -> dict:
    """What the frontend's model switcher shows — which provider(s) are
    actually usable right now, so a director/secretary/admin never picks
    one that's unconfigured and gets a confusing failure mid-conversation.
    "mock" is always available — it needs no key and no network call to
    any AI provider (see admin_ai.mock_engine) — so this assistant always
    has at least one working option even if every paid provider is down,
    unconfigured, or the API key was rejected.
    """
    return {
        "groq": {"label": PROVIDERS["groq"], "available": bool(GROQ_API_KEY)},
        "xai": {"label": PROVIDERS["xai"], "available": bool(XAI_API_KEY)},
        "gemini": {"label": PROVIDERS["gemini"], "available": bool(GEMINI_API_KEY)},
        "ollama": {"label": PROVIDERS["ollama"], "available": OLLAMA_ENABLED},
        "mock": {"label": PROVIDERS["mock"], "available": True},
    }


async def _openai_compatible_call(base_url: str, api_key: str, model: str, messages: list[dict], tools: list[dict] | None, timeout: float = 60) -> dict:
    """Shared by xAI and Gemini — both are genuinely OpenAI-compatible REST
    APIs, so there's no reason to write this HTTP call twice."""
    async with httpx.AsyncClient(timeout=timeout) as http:
        resp = await http.post(
            f"{base_url}/chat/completions",
            headers={"Authorization": f"Bearer {api_key}"},
            json={
                "model": model,
                "messages": messages,
                **({"tools": tools, "tool_choice": "auto"} if tools else {}),
            },
        )
        resp.raise_for_status()
        data = resp.json()
    return data["choices"][0]["message"]


GEMINI_HEDGE_SECONDS = 5  # a model silent this long gets a second model racing it


def _with_thought_signatures(messages: list[dict]) -> list[dict]:
    """Gemini 3 rejects (400) an earlier tool call that carries no thought
    signature, which happens when the conversation so far was answered by another
    provider. Google's documented placeholder tells it to skip that check."""
    out = []
    for m in messages:
        if m.get("tool_calls"):
            m = {**m, "tool_calls": [
                tc if tc.get("extra_content") else
                {**tc, "extra_content": {"google": {"thought_signature": "skip_thought_signature_validator"}}}
                for tc in m["tool_calls"]
            ]}
        out.append(m)
    return out


async def _gemini_race(messages: list[dict], tools: list[dict] | None) -> dict:
    """Ask Gemini with a safety net. The preferred model goes first; if it hasn't
    answered within GEMINI_HEDGE_SECONDS (or it fails) the next model is started
    alongside it, and whoever answers first wins — the rest are cancelled. One
    slow or rate-limited model therefore costs seconds, never the whole chat.
    Models that fail or hang are benched for GEMINI_COOLDOWN_SECONDS."""
    messages = _with_thought_signatures(messages)
    deadline = time.monotonic() + 45
    order = list(dict.fromkeys([GEMINI_MODEL, *GEMINI_FALLBACKS]))
    now = time.monotonic()
    order.sort(key=lambda m: _gemini_bad_until.get(m, 0) > now)  # healthy first, benched last
    queue = list(order)
    pending: dict[asyncio.Task, str] = {}
    last: Exception | None = None

    async def one(model: str, left: float) -> dict:
        started = time.monotonic()
        try:
            msg = await _openai_compatible_call(GEMINI_BASE_URL, GEMINI_API_KEY, model, messages, tools, timeout=min(25, left))
        except httpx.HTTPStatusError as exc:
            logger.warning("gemini %s -> HTTP %s after %.1fs", model, exc.response.status_code, time.monotonic() - started)
            # 400 usually means a thought signature from a different model — not this model's fault.
            if exc.response.status_code in (404, 429, 500, 502, 503, 504):
                _gemini_bad_until[model] = time.monotonic() + GEMINI_COOLDOWN_SECONDS
            raise
        except httpx.TimeoutException:
            logger.warning("gemini %s timed out after %.1fs", model, time.monotonic() - started)
            _gemini_bad_until[model] = time.monotonic() + GEMINI_COOLDOWN_SECONDS
            raise
        _gemini_bad_until.pop(model, None)
        if time.monotonic() - started > 8:
            logger.warning("gemini %s was slow: %.1fs", model, time.monotonic() - started)
        return msg

    def launch() -> bool:
        left = deadline - time.monotonic()
        if not queue or left < 3:
            return False
        model = queue.pop(0)
        pending[asyncio.create_task(one(model, left))] = model
        return True

    try:
        launch()
        while pending:
            done, _ = await asyncio.wait(
                list(pending), timeout=GEMINI_HEDGE_SECONDS if queue else None, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                pending.pop(task, None)
                try:
                    return task.result()
                except Exception as exc:  # noqa: BLE001 - try the next model
                    last = exc
            # Slow (nobody finished in time) or a model just failed: bring the next one in now.
            launched = launch()
            if not pending and not launched:
                break
    finally:
        for task in pending:
            task.cancel()
    raise last or RuntimeError("Gemini did not respond")


async def create_completion(provider: str, messages: list[dict], tools: list[dict] | None = None) -> dict:
    """Returns a plain dict shaped like OpenAI's
    choices[0].message {content, tool_calls} — the one normalization point
    every caller (the admin chat loop and the invoice extractor) builds on,
    so none of them need to know which provider actually answered.
    """
    if provider == "xai":
        if not XAI_API_KEY:
            raise HTTPException(
                status_code=503,
                detail="xAI Grok isn't configured on this server yet — set XAI_API_KEY and restart the backend.",
            )
        return await _openai_compatible_call(XAI_BASE_URL, XAI_API_KEY, XAI_MODEL, messages, tools)

    if provider == "gemini":
        if not GEMINI_API_KEY:
            raise HTTPException(
                status_code=503,
                detail="Gemini isn't configured on this server yet — get a free key at "
                       "https://aistudio.google.com/apikey, set GEMINI_API_KEY, and restart the backend.",
            )
        return await _gemini_race(messages, tools)

    if provider == "ollama":
        if not OLLAMA_ENABLED:
            raise HTTPException(
                status_code=503,
                detail="The local model isn't set up yet. Install Ollama (ollama.com — free), run "
                       f"'ollama pull {OLLAMA_MODEL}', then set OLLAMA_ENABLED=true in the backend's "
                       ".env and restart. No account or payment needed, just the one-time download.",
            )
        try:
            # Ollama's OpenAI-compatible endpoint doesn't check the
            # Authorization header at all, but _openai_compatible_call
            # always sends one — passing a placeholder here is harmless
            # and keeps this one function shared across all three real
            # providers instead of writing a near-duplicate for Ollama.
            return await _openai_compatible_call(OLLAMA_BASE_URL, "ollama", OLLAMA_MODEL, messages, tools)
        except httpx.ConnectError:
            raise HTTPException(
                status_code=503,
                detail="Can't reach Ollama — is it actually running? Try 'ollama serve' (or check it's "
                       "running as a service) on the machine the backend runs on.",
            )

    # Default / fallback: Groq — matches app.chat.router's existing pattern.
    if not _groq_client:
        raise HTTPException(
            status_code=503,
            detail="Groq isn't configured on this server (GROQ_API_KEY is unset).",
        )
    kwargs = {"model": GROQ_MODEL, "messages": messages}
    if tools:
        kwargs["tools"] = tools
        kwargs["tool_choice"] = "auto"
    completion = await _groq_client.chat.completions.create(**kwargs)
    msg = completion.choices[0].message
    return {
        "content": msg.content,
        "tool_calls": [
            {"id": tc.id, "type": "function", "function": {"name": tc.function.name, "arguments": tc.function.arguments}}
            for tc in (msg.tool_calls or [])
        ] if msg.tool_calls else None,
    }


def provider_available(name: str) -> bool:
    """True if this provider can actually be called right now."""
    return bool(provider_status().get(name, {}).get("available"))


_probe_cache: dict = {"at": 0.0, "val": None}


async def probe_gemini() -> dict:
    """Does Google accept the configured key? Free call (lists models); cached 60s. Never returns the key."""
    if not GEMINI_API_KEY:
        return {"configured": False, "ok": False, "hint": "GEMINI_API_KEY is not set on this server."}
    if _probe_cache["val"] and time.monotonic() - _probe_cache["at"] < 60:
        return _probe_cache["val"]
    try:
        async with httpx.AsyncClient(timeout=15) as http:
            r = await http.get(f"{GEMINI_BASE_URL}/models", headers={"Authorization": f"Bearer {GEMINI_API_KEY}"})
        ok = r.status_code == 200
        hint = "Gemini accepted the key." if ok else _gemini_error_text(r)
        val = {"configured": True, "ok": ok, "http_status": r.status_code, "key_length": len(GEMINI_API_KEY), "hint": hint}
    except Exception as exc:  # noqa: BLE001
        val = {"configured": True, "ok": False, "hint": f"Could not reach Google from this server: {type(exc).__name__}"}
    _probe_cache.update(at=time.monotonic(), val=val)
    return val


def _gemini_error_text(resp: "httpx.Response") -> str:
    try:
        body = resp.json()
        body = body[0] if isinstance(body, list) and body else body
        msg = (body.get("error") or {}).get("message") or ""
    except Exception:  # noqa: BLE001
        msg = ""
    return f"Google answered {resp.status_code}: {msg[:200]}".strip()


def describe_model_error(exc: Exception) -> str:
    """Short, key-free reason a model call failed, for the chat reply."""
    if isinstance(exc, httpx.HTTPStatusError):
        return _gemini_error_text(exc.response)
    if isinstance(exc, httpx.TimeoutException):
        return "the model took too long to answer"
    return type(exc).__name__
