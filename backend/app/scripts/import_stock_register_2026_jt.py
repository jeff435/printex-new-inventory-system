"""
One-time import of the handwritten stock register pages for columns J-T.

Source: stock_register_2026_b.json — transcribed from the photographed register
pages (part name, part number, quantity, USD buying price, KES selling price).
Anything that was hard to read carries a "CHECK:" note in the part's register note.

For every line it either
  * updates the catalogue part the line belongs to (rows with new=false: the part
    is moved under its register letter, its name is kept), or
  * adds the part under its register letter,
then puts the counted quantity on the shelf and writes the change to the stock
ledger, exactly like the A-I / U-Z import.

Rules (same as the first register import)
  * A figure the register gives replaces the catalogue's; a blank is never written.
  * Parts missing from these pages are left exactly as they are.
  * Runs ONCE per database (recorded in data_imports) and only after the A-I/U-Z
    import has run. Also runnable by hand:
        python -m app.scripts.import_stock_register_2026_jt [--dry]
"""
import asyncio
import json
import re
import sys
import uuid
from pathlib import Path

from sqlalchemy import select, text

from app.database import AsyncSessionLocal
from app.auth.models import Branch
from app.products.models import (
    Category, Product, ProductStatus, InventoryItem, StockMovement, StockMovementReason,
)
from app.scripts.import_stock_register_2026 import _compose_note, DEFAULT_REORDER_POINT

IMPORT_NAME = "stock_register_dec_2026_jt"
FIRST_IMPORT = "stock_register_dec_2026"
DATA_FILE = Path(__file__).parent / "stock_register_2026_b.json"
REF = "Stock register Dec 2026 (J-T)"

# letter -> (slug, name, description)
CATEGORIES = {
    "J": ("gears-pinions-screws-levers", "Gears, Pinions, Screws & Clamping Levers", "Worm and pinion gears, shear and knife bolts, adjusting screws, sheet smoothers, gripper holders and clamping levers."),
    "K": ("sheet-separators-sponges-gripper-bars", "Sheet Separators, Plate Sponges & Gripper Bars", "Sheet separators and leads, separator brushes, plate sponges and clamp levers, gripper bars, stitch heads, valve seats and nozzles."),
    "L": ("springs-shims-guide-pieces-rollers", "Springs, Shims, Guide Pieces & Rollers", "Spring plates, clamp shims, ball cages, vibrators, guide pieces, folder rollers, spacers, pins and grease guns."),
    "M": ("carbon-vanes-brush-wheels-needles", "Carbon Vanes, Brush Wheels & Needles", "Pump carbon vanes, brush wheels and needles with hooks."),
    "N": ("pneumatic-fittings-couplers-gears", "Pneumatic Fittings, Couplers & Gears", "P.U, T and L connector fittings, quick couplers, spring tubes, pressure guns and intermediate gears."),
    "O": ("aerotapes-allen-keys-fans-brakes", "Aerotapes, Allen Keys, Fans & Brake Discs", "Aerotapes, Allen keys, fans, brake discs and pads, brake disc compound."),
    "P": ("stoppers-screws-bearings-pins", "QM Stoppers, Screws, Bearings & Pins", "QM stoppers, gripper tip and adjusting screws, gauge paper, SM102 gears, bearings and pin shafts."),
    "Q": ("super-blue-nets-oil-filters-knives", "Super Blue Nets, Oil Filters & Scooping Knives", "Super blue nets, oil filters and scooping knives."),
    "R": ("toothed-timing-drive-belts", "Toothed, Timing & Drive Belts", "Toothed, timing, drive, master, cutter and V-ribbed belts."),
    "S": ("suction-transport-folding-belts", "Suction, Transport & Folding Belts", "Feeder suction belts and tapes, transport belts and Stahl folding belts."),
    "T": ("wash-up-blades", "Wash-up Blades", "Wash-up blades for XL105, CD/SM102, SM/PM74, GTO52, MO, SM52 and CD74."),
}


def _slot(letter: str) -> int:
    return ord(letter) - ord("A")


async def _ensure_categories(db) -> dict:
    top = (await db.execute(select(Category).where(Category.parent_id == None))).scalars().all()  # noqa: E711
    by_slug = {c.slug: c for c in top}
    out = {}
    for letter, (slug, name, desc) in CATEGORIES.items():
        cat = by_slug.get(slug)
        if not cat:
            cat = Category(id=str(uuid.uuid4()), name=name, slug=slug, description=desc, is_active=True)
            db.add(cat)
        cat.name, cat.is_active = name, True
        if not (cat.description or "").strip():
            cat.description = desc
        cat.sort_order = _slot(letter)   # J-T are slots 9-19, between I and U
        out[letter] = cat
    await db.flush()
    return out


async def import_stock_register_2026_jt(dry: bool = False) -> int:
    """Returns how many parts were added or updated (0 if it has already run)."""
    rows = json.loads(DATA_FILE.read_text(encoding="utf-8"))["rows"]
    async with AsyncSessionLocal() as db:
        await db.execute(text(
            "CREATE TABLE IF NOT EXISTS data_imports ("
            "name VARCHAR(100) PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now())"))
        if not dry and (await db.execute(text("SELECT 1 FROM data_imports WHERE name = :n"), {"n": IMPORT_NAME})).first():
            await db.rollback()
            return 0
        if not (await db.execute(text("SELECT 1 FROM data_imports WHERE name = :n"), {"n": FIRST_IMPORT})).first():
            await db.rollback()
            return 0   # the A-I / U-Z register goes first; try again next start
        branch = (await db.execute(select(Branch).where(Branch.is_active == True).order_by(Branch.created_at).limit(1))).scalar_one_or_none()  # noqa: E712
        if not branch:
            await db.rollback()
            return 0

        cats = await _ensure_categories(db)
        products = {p.sku: p for p in (await db.execute(select(Product))).scalars().all()}
        from app.products.router import _unique_slug

        added = changed = stock_moves = price_changes = 0
        for row in rows:
            letter = row["col"]
            cat = cats.get(letter)   # None for a row that belongs back in an earlier column (e.g. I): its category stays
            p = products.get(row["sku"])
            is_new = p is None
            if is_new:
                p = Product(id=str(uuid.uuid4()), sku=row["sku"], slug=await _unique_slug(db, f"{row['name']} {row.get('part_number') or row['sku']}"),
                            name=row["name"], status=ProductStatus.ACTIVE, price_kes=0, needs_pricing=True)
                db.add(p)
                products[row["sku"]] = p
                added += 1
            else:
                changed += 1
            old_price, old_usd = p.price_kes or 0, p.buying_price_usd or 0

            if is_new:
                p.name = row["name"]
            if row.get("part_number") and not (p.part_number or "").strip():
                p.part_number = row["part_number"]
            p.register_column = letter
            if cat is not None:
                p.category_id = cat.id
            if row.get("unit") and (is_new or not p.unit):
                p.unit = row["unit"]
            if row.get("sell_kes_cents"):
                p.price_kes = row["sell_kes_cents"]
            if row.get("buy_usd_cents"):
                p.buying_price_usd = row["buy_usd_cents"]
            p.needs_pricing = (p.price_kes or 0) <= 0
            p.register_note = _compose_note(row, None if is_new else p)
            if is_new:
                pn = row.get("part_number")
                p.short_description = row["name"] + (f" — Part No. {pn}" if pn else "")
            if (p.price_kes or 0) != old_price or (p.buying_price_usd or 0) != old_usd:
                price_changes += 1
            await db.flush()

            inv = (await db.execute(select(InventoryItem).where(
                InventoryItem.product_id == p.id, InventoryItem.branch_id == branch.id))).scalar_one_or_none()
            if inv is None:
                inv = InventoryItem(id=str(uuid.uuid4()), product_id=p.id, branch_id=branch.id, quantity_on_hand=0,
                                    quantity_reserved=0, reorder_point=DEFAULT_REORDER_POINT)
                db.add(inv)
            qty = row.get("qty")
            if qty is not None and qty != inv.quantity_on_hand:
                delta = qty - inv.quantity_on_hand
                inv.quantity_on_hand = qty
                db.add(StockMovement(
                    id=str(uuid.uuid4()), product_id=p.id, branch_id=branch.id, quantity_delta=delta, quantity_after=qty,
                    reason=StockMovementReason.OPENING_BALANCE if is_new else StockMovementReason.STOCK_TAKE,
                    reference=REF, note=f"Column {letter} of the December 2026 stock register",
                ))
                stock_moves += 1
            inv.update_stock_status()

        if dry:
            await db.rollback()
        else:
            await db.execute(text("INSERT INTO data_imports (name) VALUES (:n)"), {"n": IMPORT_NAME})
            await db.commit()
        print(f"  parts added: {added}, updated: {changed}, price changes: {price_changes}, stock ledger entries: {stock_moves}")
        return added + changed


if __name__ == "__main__":
    import app.main  # noqa: F401 — registers every model so relationships resolve
    print("Imported" if "--dry" not in sys.argv else "Dry run (nothing saved):")
    print(asyncio.run(import_stock_register_2026_jt(dry="--dry" in sys.argv)), "parts")
