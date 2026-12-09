"""
Download real, openly licensed photographs of each TYPE of part from Wikimedia Commons
into frontend/public/parts/photos/<type>.jpg, and record the author + licence of every
one in credits.json (shown under the photo in the part viewer).

These are representative photos of the kind of part (a suction cup, a solenoid valve, a
ball bearing…), not photographs of Printex's exact stock item — the viewer says so.

    python scripts/fetch_part_photos.py        # then: python scripts/generate_part_media.py

Needs: requests, Pillow. Wikimedia rate-limits bursts, so downloads back off and retry.
"""
import html
import io
import json
import re
import sys
import time
from pathlib import Path

import requests
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "frontend" / "public" / "parts" / "photos"
UA = {"User-Agent": "InventoryPhotoFetcher/1.0 (internal inventory tool)"}
API = "https://commons.wikimedia.org/w/api.php"
MAX_SIDE = 900

# part type (see detect() in generate_part_media.py) -> Commons file title
SELECTION = {
    "sponge": "Éponge type 3 (2).jpg",
    "sucker": "Suction cup 1.jpg",
    "bellows": "Flanged Rubber Bellows.jpg",
    "valve": "Didiesse Frog - AE SFA00-9192.jpg",
    "cylinder": "Pneumatic cylinder.jpg",
    "piston": "Nüral piston H268X -3985.jpg",
    "gripper": "TH149.jpg",
    "spring": "Compression Springs.JPG",
    "bearing": None,   # filled below (title is long)
    "worm": "Worm Gear and Pinion.jpg",
    "gear": "Engrenages 2.jpg",
    "wheel": None,
    "divider": "Flexographic print roller with anilox.jpg",
    "hook": None,
    "coupling": "Highly flexible coupling next to RENK geardrive.jpg",
    "screw": "Screw (39610901175).jpg",
    "pin": "Steel-Dowel-Pins.jpg",
    "spindle": "Close up on threaded rod.jpg",
    "motor": "A bipolar stepper motor used in DVD writers.jpg",
    "sensor": "SICK WL12G-3B2531 Photoelectric reflex switch angled upright.png",
    "switch": "Limit Switches.JPG",
    "bulb": "Light bulb Edison 2.jpg",
    "blade": "Circular saw blades gn.jpg",
    "spanner": "Late 20th century Matador Mercedes Benz 11 x 13 mm DIN 895 double open end spanner made in Germany view 1.jpg",
    "bar": "Steel ruler closeup.jpg",
    "default": "Offset press 4 color.jpg",
}
# Long titles are matched by prefix against the search result.
PREFIX = {
    "bearing": "Second half of 20th century ball bearing 6203 C3 M7",
    "wheel": "Kryptonics Classic skateboard polyurethane wheel",
    "hook": "Lifting hook with a safety latch hanging from a bridg",
}


def get(url, **kw):
    for attempt in range(8):
        r = requests.get(url, headers=UA, timeout=60, **kw)
        ct = r.headers.get("content-type", "")
        if r.status_code == 200 and ("json" in ct or "image" in ct):
            return r
        time.sleep(10 + attempt * 10)   # 429 = slow down; back off harder each time
    raise RuntimeError(f"gave up on {url[:90]} ({r.status_code})")


def lookup(title=None, prefix=None):
    params = {"action": "query", "format": "json", "prop": "imageinfo", "iiprop": "url|extmetadata", "iiurlwidth": MAX_SIDE}
    if title:
        params["titles"] = "File:" + title
    else:
        params.update(generator="allpages", gapnamespace=6, gapprefix=prefix, gaplimit=5)
    pages = (get(API, params=params).json().get("query") or {}).get("pages", {})
    for p in pages.values():
        ii = (p.get("imageinfo") or [None])[0]
        if ii:
            return p["title"], ii
    raise RuntimeError(f"not found: {title or prefix}")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    cfile = OUT / "credits.json"
    credits = json.loads(cfile.read_text(encoding="utf-8")) if cfile.exists() else {}
    for kind, title in SELECTION.items():
        if kind in credits and (OUT / f"{kind}.jpg").exists():
            continue   # resumable: already downloaded on an earlier run
        t, ii = lookup(title=title, prefix=None if title else PREFIX[kind])
        md = ii.get("extmetadata", {})
        data = get(ii.get("thumburl") or ii["url"]).content
        im = Image.open(io.BytesIO(data)).convert("RGB")
        im.thumbnail((MAX_SIDE, MAX_SIDE))
        im.save(OUT / f"{kind}.jpg", quality=82, optimize=True)
        credits[kind] = {
            "title": t,
            "page": ii.get("descriptionurl"),
            "license": (md.get("LicenseShortName") or {}).get("value", ""),
            "artist": re.sub(r"<[^>]+>", "", html.unescape((md.get("Artist") or {}).get("value", ""))).strip()[:80],
        }
        print(f"{kind:9} {credits[kind]['license']:14} {t[:60]}")
        cfile.write_text(json.dumps(credits, indent=1, ensure_ascii=False), encoding="utf-8")  # save as we go
        time.sleep(6)
    print(f"saved {len(credits)} photos -> {OUT}")


if __name__ == "__main__":
    sys.exit(main())
