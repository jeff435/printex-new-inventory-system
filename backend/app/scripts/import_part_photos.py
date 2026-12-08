"""
Attach your own photos to parts in bulk.

Put image files in  backend/part_photos_inbox/  named after the part — the part
number or the SKU (dots, dashes and spaces are ignored, case doesn't matter):

    66.028.405.jpg        PTX-C020.png        F-233282.01.webp
    66.028.405_2.jpg      (a "_2", "_3"... suffix adds extra gallery photos to the same part)

Then run, from the project folder:

    docker exec printex-backend python -m app.scripts.import_part_photos
    docker exec printex-backend python -m app.scripts.import_part_photos --dry-run   # preview only

The first photo for a part becomes its main picture; the existing pictures stay
as extra gallery views. Processed files move to part_photos_inbox/done/.
"""
import asyncio
import re
import shutil
import sys
from pathlib import Path

from sqlalchemy import select

from app.admin_ai.images import ImageFetchError, store_image
from app.database import AsyncSessionLocal
from app.products.models import Product

INBOX = Path(__file__).resolve().parents[2] / "part_photos_inbox"
EXTS = {".jpg", ".jpeg", ".png", ".webp"}
norm = lambda v: re.sub(r"[^a-z0-9]", "", (v or "").lower())  # noqa: E731


async def main(dry: bool) -> None:
    import app.main  # noqa: F401 — registers every model
    if not INBOX.exists():
        INBOX.mkdir(parents=True)
        print(f"Created {INBOX} — put photos named by part number there, then run this again.")
        return
    files = sorted(f for f in INBOX.iterdir() if f.suffix.lower() in EXTS and f.is_file())
    if not files:
        print(f"No photos in {INBOX}.")
        return
    done_dir = INBOX / "done"
    ok = skipped = 0
    async with AsyncSessionLocal() as db:
        products = (await db.execute(select(Product))).scalars().all()
        by_key: dict[str, Product] = {}
        for p in products:
            for k in (norm(p.sku), norm(p.part_number)):
                if k:
                    by_key.setdefault(k, p)
        for f in files:
            stem = re.sub(r"_(\d{1,2})$", "", f.stem)
            extra = bool(re.search(r"_(\d{1,2})$", f.stem))
            prod = by_key.get(norm(stem))
            if not prod:
                print(f"  ? no part matches '{f.name}' — skipped")
                skipped += 1
                continue
            try:
                url = store_image(f.read_bytes()) if not dry else "(dry run)"
            except ImageFetchError as exc:
                print(f"  ! {f.name}: {exc}")
                skipped += 1
                continue
            print(f"  ✓ {f.name} -> {prod.name} ({prod.part_number or prod.sku}){' [extra photo]' if extra else ''}")
            if not dry:
                entry = {"url": url, "alt": f"{prod.name} {prod.part_number or ''}".strip(), "source": "staff photo"}
                old = [i for i in (prod.images or [])]
                if extra:
                    prod.images = old + [entry]
                    if not prod.thumbnail_url:
                        prod.thumbnail_url = url
                else:
                    prod.images = [entry] + old
                    prod.thumbnail_url = url
                done_dir.mkdir(exist_ok=True)
                shutil.move(str(f), str(done_dir / f.name))
            ok += 1
        if not dry:
            await db.commit()
    print(f"\n{'Would attach' if dry else 'Attached'} {ok} photo(s); skipped {skipped}.")


if __name__ == "__main__":
    asyncio.run(main("--dry-run" in sys.argv))
