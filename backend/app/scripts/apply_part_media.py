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
            if force or not p.thumbnail_url:
                p.thumbnail_url = m["thumbnail_url"]
                touched = True
            if force or not p.images:
                p.images = m["images"]
                touched = True
            if force or not (p.description or "").strip():
                p.description = m["description"]
                touched = True
            if force or not (p.short_description or "").strip():
                p.short_description = m["short_description"]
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
