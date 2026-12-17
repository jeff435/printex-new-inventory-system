import json
import time
from typing import Any, Optional
import redis.asyncio as aioredis
from app.config import settings

# Global Redis pool
redis_client: Optional[aioredis.Redis] = None

# If Redis cannot be reached (no REDIS_URL set on the host, the free instance asleep or
# removed) the assistant's conversation memory and the chat rate limit must not take the
# whole request down with an empty "500". They fall back to this per-process memory for
# a minute at a time, then try Redis again. Conversations then last only until the
# server restarts, which is fine for a chat.
_memory: dict[str, tuple[float, str]] = {}   # key -> (expires_at, json text)
_down_until = 0.0
_DOWN_FOR = 60.0


async def get_redis() -> aioredis.Redis:
    global redis_client
    if redis_client is None:
        redis_client = aioredis.from_url(
            settings.REDIS_URL,
            encoding="utf-8",
            decode_responses=True,
            socket_connect_timeout=3,
            socket_timeout=3,
        )
    return redis_client


def _redis_usable() -> bool:
    return time.monotonic() >= _down_until


def _mark_down() -> None:
    global _down_until
    _down_until = time.monotonic() + _DOWN_FOR


def _forget_expired() -> None:
    now = time.time()
    for k in [k for k, (exp, _v) in _memory.items() if exp <= now]:
        _memory.pop(k, None)


async def redis_set(key: str, value: Any, ttl: int = 3600) -> None:
    text = json.dumps(value)
    if _redis_usable():
        try:
            r = await get_redis()
            await r.set(key, text, ex=ttl)
            return
        except Exception:  # noqa: BLE001 - any connection problem: use memory instead
            _mark_down()
    _forget_expired()
    _memory[key] = (time.time() + ttl, text)


async def redis_get(key: str) -> Optional[Any]:
    if _redis_usable():
        try:
            r = await get_redis()
            val = await r.get(key)
            return json.loads(val) if val else None
        except Exception:  # noqa: BLE001
            _mark_down()
    hit = _memory.get(key)
    if not hit or hit[0] <= time.time():
        _memory.pop(key, None)
        return None
    return json.loads(hit[1])


async def redis_delete(key: str) -> None:
    _memory.pop(key, None)
    if _redis_usable():
        try:
            r = await get_redis()
            await r.delete(key)
        except Exception:  # noqa: BLE001
            _mark_down()


async def redis_close():
    global redis_client
    if redis_client:
        await redis_client.aclose()
        redis_client = None
