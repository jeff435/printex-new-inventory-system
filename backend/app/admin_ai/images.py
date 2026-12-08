"""
Finding and attaching part photos — used by the admin assistant's tools.

Search uses official image-search APIs only:
  1. Google Programmable Search (image mode) when GOOGLE_SEARCH_API_KEY and
     GOOGLE_SEARCH_CX are set — the only one that reaches supplier / marketplace
     photos of exact part numbers.
  2. Wikimedia Commons and Openverse — keyless, openly licensed.

Attaching a photo downloads it server-side, so the fetch is locked down: http(s)
only, public IPs only (no localhost / private networks / cloud metadata), a size
cap, a real-image check, and a limited redirect count. The saved copy is
re-encoded as JPEG and stored exactly like a staff upload (/media, or R2).

Licensing: Google results are other people's photos. The source page is stored as
the credit link and shown in the part drawer; staff should only keep photos they
have the right to use.
"""
import io
import ipaddress
import os
import re
import socket
import uuid
from urllib.parse import urlparse

import httpx
from PIL import Image, UnidentifiedImageError

from app.config import settings
from app.core.storage import get_r2_client, public_url_for_key

UA = "PrintexInventory/1.0 (staff image lookup)"
MAX_BYTES = 6 * 1024 * 1024
MAX_DIM = 1600
TIMEOUT = httpx.Timeout(15.0)


# ── search ───────────────────────────────────────────────────────────────────
async def _google(client: httpx.AsyncClient, q: str, n: int) -> list[dict]:
    key, cx = os.getenv("GOOGLE_SEARCH_API_KEY", ""), os.getenv("GOOGLE_SEARCH_CX", "")
    if not key or not cx:
        return []
    r = await client.get(
        "https://www.googleapis.com/customsearch/v1",
        params={"key": key, "cx": cx, "q": q, "searchType": "image", "num": min(n, 10), "safe": "active"},
    )
    if r.status_code != 200:
        return []
    out = []
    for it in r.json().get("items", []):
        img = it.get("image", {})
        out.append({
            "url": it.get("link"), "thumbnail": img.get("thumbnailLink") or it.get("link"),
            "title": it.get("title", "")[:90], "page": img.get("contextLink") or it.get("displayLink", ""),
            "source": "Google", "license": "check source site",
        })
    return out


async def _commons(client: httpx.AsyncClient, q: str, n: int) -> list[dict]:
    r = await client.get("https://commons.wikimedia.org/w/api.php", params={
        "action": "query", "format": "json", "generator": "search", "gsrnamespace": 6,
        "gsrsearch": f"{q} filetype:bitmap", "gsrlimit": n, "prop": "imageinfo",
        "iiprop": "url|extmetadata|mime", "iiurlwidth": 900,
    })
    if r.status_code != 200:
        return []
    out = []
    for pg in (r.json().get("query", {}).get("pages", {}) or {}).values():
        ii = (pg.get("imageinfo") or [{}])[0]
        if not str(ii.get("mime", "")).startswith("image/"):
            continue
        meta = ii.get("extmetadata", {})
        out.append({
            "url": ii.get("thumburl") or ii.get("url"), "thumbnail": ii.get("thumburl") or ii.get("url"),
            "title": pg.get("title", "").replace("File:", "")[:90], "page": ii.get("descriptionurl", ""),
            "source": "Wikimedia Commons", "license": (meta.get("LicenseShortName") or {}).get("value", "see page"),
        })
    return out


async def _openverse(client: httpx.AsyncClient, q: str, n: int) -> list[dict]:
    r = await client.get("https://api.openverse.org/v1/images/", params={"q": q, "page_size": n})
    if r.status_code != 200:
        return []
    return [{
        "url": it.get("url"), "thumbnail": it.get("thumbnail") or it.get("url"), "title": (it.get("title") or "")[:90],
        "page": it.get("foreign_landing_url", ""), "source": f"Openverse/{it.get('source', '')}",
        "license": f"{it.get('license', '')} {it.get('license_version', '')}".strip(),
    } for it in r.json().get("results", [])]


def _broaden(query: str) -> list[str]:
    """Most specific first, then fewer words, so a very exact search that finds nothing
    still turns up the closest generic photos."""
    words = query.split()
    variants = [" ".join(words)]
    # drop things that rarely help an image search: dimensions, part-number-like tokens
    plain = [w for w in words if not re.search(r"\d", w) and w.lower() not in ("x", "mm", "printing", "press", "spare", "part")]
    if plain and " ".join(plain) not in variants:
        variants.append(" ".join(plain))
    for n in (3, 2):
        if len(plain) > n:
            v = " ".join(plain[:n])
            if v not in variants:
                variants.append(v)
    return variants[:4]


async def find_images(query: str, limit: int = 6) -> dict:
    """Candidate photos for a query. Never raises — returns what it could find."""
    query = " ".join((query or "").split())[:160]
    if not query:
        return {"query": query, "candidates": [], "note": "Give me a part name or number to search for."}
    cands: list[dict] = []
    used: list[str] = []
    seen: set[str] = set()
    tried = ""
    async with httpx.AsyncClient(timeout=TIMEOUT, headers={"User-Agent": UA}) as client:
        for q in _broaden(query):
            tried = q
            for name, fn in (("Google", _google), ("Wikimedia Commons", _commons), ("Openverse", _openverse)):
                try:
                    got = [c for c in await fn(client, q, limit) if c.get("url") and c["url"] not in seen]
                except Exception:  # noqa: BLE001 — one source failing must not stop the rest
                    got = []
                if got:
                    used.append(name)
                    seen.update(c["url"] for c in got)
                    cands.extend(got)
                if len(cands) >= limit:
                    break
            if cands:
                break
    note = ""
    if tried != query and cands:
        note = f"Nothing matched the exact search, so these are the closest photos for \"{tried}\" — they may show a similar item, not your exact part."
    if not os.getenv("GOOGLE_SEARCH_API_KEY") or not os.getenv("GOOGLE_SEARCH_CX"):
        note = (note + " ").lstrip() + ("Only openly licensed sources are searched right now. For photos of exact part numbers from supplier "
                "sites, set GOOGLE_SEARCH_API_KEY and GOOGLE_SEARCH_CX (Programmable Search Engine with Image search on).")
    if not cands:
        note = (note + " ").lstrip() + "No photos found for that search — try the part's common name, or upload a photo."
    return {"query": query, "searched_as": tried, "candidates": cands[:limit], "searched": sorted(set(used)), "note": note}


# ── safe download ────────────────────────────────────────────────────────────
class ImageFetchError(Exception):
    pass


def _host_is_public(host: str) -> bool:
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved
                or ip.is_multicast or ip.is_unspecified):
            return False
    return bool(infos)


async def fetch_image_bytes(url: str) -> bytes:
    cur = url
    async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False, headers={"User-Agent": UA}) as client:
        for _ in range(4):
            p = urlparse(cur)
            if p.scheme not in ("http", "https") or not p.hostname:
                raise ImageFetchError("Only http(s) image links are allowed.")
            if not _host_is_public(p.hostname):
                raise ImageFetchError("That address isn't a public website, so I won't fetch it.")
            async with client.stream("GET", cur) as r:
                if r.status_code in (301, 302, 303, 307, 308) and r.headers.get("location"):
                    cur = str(httpx.URL(cur).join(r.headers["location"]))
                    continue
                if r.status_code != 200:
                    raise ImageFetchError(f"The image server answered {r.status_code}.")
                if not r.headers.get("content-type", "").lower().startswith("image/"):
                    raise ImageFetchError("That link isn't an image file.")
                buf = bytearray()
                async for chunk in r.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > MAX_BYTES:
                        raise ImageFetchError("That image is larger than 6 MB.")
                return bytes(buf)
    raise ImageFetchError("Too many redirects.")


def store_image(raw: bytes, folder: str = "products") -> str:
    """Validate, re-encode as JPEG and store like a staff upload. Returns the public URL."""
    try:
        Image.open(io.BytesIO(raw)).verify()
        img = Image.open(io.BytesIO(raw))
        img.load()
    except (UnidentifiedImageError, OSError) as exc:
        raise ImageFetchError("That file isn't a valid image.") from exc
    if min(img.size) < 200:
        raise ImageFetchError("That image is too small to be useful (under 200 px).")
    if max(img.size) > MAX_DIM:
        img.thumbnail((MAX_DIM, MAX_DIM), Image.LANCZOS)
    if img.mode != "RGB":
        img = img.convert("RGB")
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=86, optimize=True)
    data = out.getvalue()
    key = f"{folder}/{uuid.uuid4()}.jpg"

    if not (settings.R2_ACCOUNT_ID and settings.R2_ACCESS_KEY_ID and settings.R2_SECRET_ACCESS_KEY):
        from app.uploads.router import MEDIA_DIR
        target = MEDIA_DIR / key
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return f"/media/{key}"
    client = get_r2_client()
    client.put_object(Bucket=settings.R2_BUCKET_NAME, Key=key, Body=data, ContentType="image/jpeg",
                      CacheControl="public, max-age=31536000, immutable")
    return public_url_for_key(key)


def clean_part_query(name: str, part_number: str | None) -> str:
    """Search words for a part: part number first (most specific), then the name."""
    bits = []
    if part_number:
        bits.append(part_number)
    bits.append(re.sub(r"\s+", " ", name or "").strip())
    return " ".join(b for b in bits if b)
