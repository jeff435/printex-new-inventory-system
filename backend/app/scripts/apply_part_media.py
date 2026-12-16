"""
Apply part artwork + descriptions to the catalogue.

Reads part_media.json (produced by scripts/generate_part_media.py), keyed by SKU, and
fills in thumbnail_url / images / description / short_description / tags.

By default it ONLY fills fields that are still empty, so a real photo or hand-written
description a staff member has entered is never overwritten. Pass --force to overwrite
the generated defaults.

    python -m app.scripts.apply_part_media            # fill blanks
    python -m app.scripts.apply_part_media --force    # regenerate everything

Also called automatically on startup (see app.main.lifespan) so a fresh database is
never left with blank, photo-less parts.
"""
import asyncio
import json
import logging
import sys
from pathlib import Path

from sqlalchemy import select

from app.database import AsyncSessionLocal
from app.products.models import Product

logger = logging.getLogger(__name__)
MEDIA_FILE = Path(__file__).parent / "part_media.json"


async def apply_part_media(force: bool = False) -> int:
    """Returns how many products were changed."""
    if not MEDIA_FILE.exists():
        return 0
    media = json.loads(MEDIA_FILE.read_text(encoding="utf-8"))
    changed = 0
    async with AsyncSessionLocal() as db:
        rows = (await db.execute(select(Product))).scalars().all()
        for p in rows:
            m = media.get(p.sku)
            if not m:
                continue
            touched = False
            # Pictures are refreshed while the part still shows OUR artwork
            # (/parts/…) or nothing; a photo staff uploaded themselves (/media/…
            # or any other URL) is never replaced unless --force is given.
            ours = not p.thumbnail_url or str(p.thumbnail_url).startswith("/parts/")
            if (force or ours) and (p.thumbnail_url != m["thumbnail_url"] or p.images != m["images"]):
                p.thumbnail_url = m["thumbnail_url"]
                p.images = m["images"]
                touched = True
            # Our own generated wording is refreshed when the generator improves;
            # text a person wrote (anything without our standard closing line) is
            # never replaced unless --force is given.
            cur = (p.description or "").strip()
            gen = ("when ordering or comparing with a supplier's catalogue." in cur
                   or "match by size/description and photo before ordering." in cur)
            if force or not cur or gen:
                if p.description != m["description"]:
                    p.description = m["description"]
                    touched = True
            if force or not (p.short_description or "").strip() or gen:
                if p.short_description != m["short_description"]:
                    p.short_description = m["short_description"]
                    touched = True
            # What the part does — filled when blank (or on --force); a hand-written
            # explanation is never replaced.
            # Corrections confirmed from the supplier catalogue (part_number_fix):
            # applied only while the record still holds the old, wrong value.
            fix = m.get("part_number_fix")
            if fix and (p.part_number or "").strip() == fix["from"]:
                p.part_number = fix["to"]
                touched = True
            if m.get("functionality") and (force or not (p.functionality or "").strip() or gen):
                if p.functionality != m["functionality"]:
                    p.functionality = m["functionality"]
                    touched = True
            if force or not p.tags:
                p.tags = m["tags"]
                touched = True
            changed += 1 if touched else 0
        await db.commit()
    return changed


if __name__ == "__main__":
    import app.main  # noqa: F401 — registers every model before querying

    n = asyncio.run(apply_part_media(force="--force" in sys.argv))
    print(f"updated {n} parts")
