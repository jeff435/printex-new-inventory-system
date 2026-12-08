"""
Add the parts from the Printex price list (KES selling price + USD buying
price side by side) that are not in the catalogue yet.

Source: printex_parts_2.json — prepared from the staff price list. Each part
carries TWO independent recorded figures: the Kenya-shilling price (what a
proforma invoice quotes) and the US-dollar buying price (what the part costs
to buy). There is no exchange rate anywhere and none should be introduced.

Safe to run on every start-up:
  * a part is created only if its SKU is not there yet, so re-running never
    duplicates anything and never touches stock or prices staff have edited;
  * for parts that already exist, a price is only filled where it is still
    blank (0 KES / no USD) — a figure someone typed is never overwritten.

Called automatically from app.main (see _database_setup). Also runnable:
    python -m app.scripts.import_price_list
"""
import asyncio
import json
import re
import uuid
from pathlib import Path

from sqlalchemy import select

from app.database import AsyncSessionLocal
from app.auth.models import Branch
from app.products.models import (
    Category, Product, ProductStatus, InventoryItem, StockMovement, StockMovementReason,
)

DATA_FILE = Path(__file__).parent / "printex_parts_2.json"
DEFAULT_REORDER_POINT = 5


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:80] or "part"


async def import_price_list() -> int:
    """Returns how many rows were created or filled."""
    if not DATA_FILE.exists():
        return 0
    data = json.loads(DATA_FILE.read_text(encoding="utf-8"))
    changed = 0
    async with AsyncSessionLocal() as db:
        # Categories (only ones that are missing).
        cats = {c.slug: c for c in (await db.execute(select(Category))).scalars().all()}
        for c in data.get("categories", []):
            if c["slug"] not in cats:
                cat = Category(id=str(uuid.uuid4()), name=c["name"], slug=c["slug"],
                               description=c.get("description"), sort_order=50, is_active=True)
                db.add(cat)
                cats[c["slug"]] = cat
        await db.flush()

        branch = (await db.execute(select(Branch).order_by(Branch.created_at))).scalars().first() \
            if hasattr(Branch, "created_at") else (await db.execute(select(Branch))).scalars().first()

        existing = {s for (s,) in (await db.execute(select(Product.sku))).all()}
        slugs = {s for (s,) in (await db.execute(select(Product.slug))).all()}

        for p in data.get("parts", []):
            if p["sku"] in existing:
                continue
            cat = cats.get(p["category"])
            if not cat:
                continue
            slug = _slug(f'{p["name"]}-{p["sku"]}')
            n = 2
            while slug in slugs:
                slug = f'{_slug(p["name"])}-{p["sku"].lower()}-{n}'
                n += 1
            slugs.add(slug)
            prod = Product(
                id=str(uuid.uuid4()), sku=p["sku"], slug=slug, name=p["name"],
                part_number=p.get("part_number"), category_id=cat.id,
                price_kes=p.get("price_kes") or 0, buying_price_usd=p.get("buying_price_usd"),
                needs_pricing=bool(p.get("needs_pricing")), unit=p.get("unit") or "pcs",
                status=ProductStatus.ACTIVE,
                short_description=p["name"] + (f' — Part No. {p["part_number"]}' if p.get("part_number") else ""),
            )
            db.add(prod)
            await db.flush()
            if branch:
                qty = int(p.get("quantity") or 0)
                inv = InventoryItem(id=str(uuid.uuid4()), product_id=prod.id, branch_id=branch.id,
                                    quantity_on_hand=qty, quantity_reserved=0, reorder_point=DEFAULT_REORDER_POINT)
                db.add(inv)
                inv.update_stock_status()
                if qty:
                    db.add(StockMovement(
                        id=str(uuid.uuid4()), product_id=prod.id, branch_id=branch.id,
                        quantity_delta=qty, quantity_after=qty, reason=StockMovementReason.OPENING_BALANCE,
                        reference="Price list import", note="Count taken from the price list.",
                    ))
            changed += 1

        # Blanks on parts that already exist.
        for f in data.get("fills", []):
            prod = (await db.execute(select(Product).where(Product.sku == f["sku"]))).scalar_one_or_none()
            if not prod:
                continue
            touched = False
            if f.get("price_kes") and not prod.price_kes:
                prod.price_kes = f["price_kes"]
                prod.needs_pricing = False
                touched = True
            if f.get("buying_price_usd") is not None and prod.buying_price_usd is None:
                prod.buying_price_usd = f["buying_price_usd"]
                touched = True
            changed += 1 if touched else 0

        await db.commit()
    return changed


if __name__ == "__main__":
    import app.main  # noqa: F401  (registers every model, like normal start-up)
    print(f"{asyncio.run(import_price_list())} rows added/filled")
