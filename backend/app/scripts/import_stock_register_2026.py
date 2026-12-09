"""
One-time import of the December 2026 stock register (columns A-I and U-Z).

Source: stock_register_2026.json — the register as the staff wrote it (314 lines:
part name, part number, quantity, USD buying price, KES selling price).

For every line it either
  * updates the part that is already in the catalogue (same register line), or
  * adds the part under its register letter,
then puts the counted quantity on the shelf and writes every change to the
stock ledger (reason "stock take" / "opening balance"), so each figure can be
traced back to this import.

Rules
  * A figure the register gives replaces the catalogue's; a figure it leaves
    blank is never touched (no price or count is wiped by a gap).
  * Parts missing from the register are left exactly as they are.
  * Category letters follow the register: A-F (existing), G-I, U-Z, with J-T
    left free. The older price-list categories move to AA / AB.
  * Runs ONCE per database (recorded in data_imports): a part someone later
    edits or deletes is never touched again. Also runnable by hand:
        python -m app.scripts.import_stock_register_2026 [--dry]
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

IMPORT_NAME = "stock_register_dec_2026"
DATA_FILE = Path(__file__).parent / "stock_register_2026.json"
DEFAULT_REORDER_POINT = 5
REF = "Stock register Dec 2026"

# letter -> (slug, name, description, other names/slugs an existing category may already have)
CATEGORIES = {
    "A": ("valves-cylinders-pistons", "Valves, Cylinders & Pistons", "Control, vibrator, solenoid and pneumatic valves, cylinders and pistons.", []),
    "B": ("bellows-diaphragms-spindles", "Bellows, Diaphragms & Spindles", "Bellows, autoplate diaphragms, clips, friction wheels and adjusting spindles.", []),
    "C": ("suckers-cups-gears", "Suckers, Cups & Gears", "Rubber, cap and feeder suckers, cups, worm gears and swash plates.", []),
    "D": ("cam-followers-bearings", "Cam Followers & Bearings", "Cam followers, needle, one-way and HK bearings.", []),
    "E": ("grippers-pins-blanket-hooks", "Grippers, Pins & Blanket Hooks", "Grippers, tapered and guide pins, blanket hooks, couplings and sponges.", []),
    "F": ("springs-screws-ink-dividers", "Springs, Screws & Ink Dividers", "Compression, tension and torsion springs, screws and ink dividers.", []),
    "G": ("sensors-bulbs-category-g", "Sensors, Switches, Buttons & Bulbs", "Sensors, limit switches, push buttons, bulbs, lenses, ink zone motors and potentiometers.",
          ["sensors,bulbs", "sensors, bulbs"]),
    "H": ("lifting-suckers-nozzles-spanners", "Lifting Suckers, Nozzles & Spanners", "Lifting suckers, suction nozzles, hickey removers, spanners, doctor blades and paper wedges.", []),
    "I": ("blades-pins-bolts-misc-parts", "Blades, Pins, Bolts & Misc. Parts", "Toothed blades, pins, bolts, latches, locks, holders and other loose parts.", []),
    "U": ("sponge-underlay-tape-film", "Sponge, Underlay, Tape & Film", "Sponge strip, pneumatic underlay, insulating tape, protective film and ink duct foil.", []),
    "V": ("lamps-washers-filters-numbering", "Lamps, Washers, Filters & Numbering Boxes", "Lamps, washers, compressor filter elements, brushes and numbering boxes.", []),
    "W": ("guard-springs-gears-rollers", "Guard Springs, Gears & Rollers", "Guard springs, roller gears, shafts, water and damper rollers and journals.", []),
    "X": ("plate-clamps-accessories", "Plate Clamps & Accessories", "Plate clamps, rubber sacks, adhesive tape and backrings.", []),
    "Y": ("blankets-cloths-bags-films", "Blankets, Cloths, Bags & Films", "Barred and coating blankets, damping cloths, Technotrans bags, filter mats and ink duct film.", []),
    "Z": ("jackets-cutting-sticks-matrix", "Impression Jackets, Cutting Sticks & Creasing Matrix", "Impression and transfer jackets, packing, cutting stick rollers and creasing matrix.", []),
}
# older price-list categories keep their parts but move behind Z
LEGACY = {"belts-films-sponges": 26, "sensors-switches-motors": 27}


def _slot(letter: str) -> int:
    return ord(letter) - ord("A")


async def _arrange_categories(db) -> dict:
    """Make sure each register letter has a category in its own slot; returns {letter: Category}."""
    top = (await db.execute(select(Category).where(Category.parent_id == None))).scalars().all()  # noqa: E711
    by_slug = {c.slug: c for c in top}
    by_name = {re.sub(r"\s+", " ", c.name.lower()).strip(): c for c in top}
    out, used = {}, set()
    for letter, (slug, name, desc, aliases) in CATEGORIES.items():
        cat = by_slug.get(slug)
        if not cat:
            for a in aliases:
                cat = by_name.get(a)
                if cat:
                    break
        if not cat:
            cat = Category(id=str(uuid.uuid4()), name=name, slug=slug, description=desc, is_active=True)
            db.add(cat)
        cat.name, cat.is_active = name, True
        if not (cat.description or "").strip():
            cat.description = desc
        cat.sort_order = _slot(letter)
        used.add(cat.id)
        out[letter] = cat
    for slug, slot in LEGACY.items():
        cat = by_slug.get(slug)
        if cat and cat.id not in used:
            cat.sort_order = slot
            used.add(cat.id)
    # anything else someone created goes after those, in its current order
    nxt = max(list(LEGACY.values()) + [25]) + 1
    for c in sorted((c for c in top if c.id not in used and c.is_active), key=lambda c: (c.sort_order or 0, c.created_at)):
        c.sort_order = nxt
        nxt += 1
    await db.flush()
    return out


def _compose_note(row: dict, product: Product | None) -> str | None:
    parts = []
    if row.get("register_note"):
        parts.append(row["register_note"])
    if product is not None:
        old_pn = (product.part_number or "").strip()
        new_pn = (row.get("part_number") or "").strip()
        if old_pn and new_pn and re.sub(r"[^a-z0-9]", "", old_pn.lower()) != re.sub(r"[^a-z0-9]", "", new_pn.lower()):
            parts.append(f"Number was recorded as {old_pn} before the Dec 2026 register")
        old_note = (product.register_note or "").strip()
        if old_note.lower().startswith("cross-ref"):
            parts.append(old_note)
    return "; ".join(parts) or None


async def import_stock_register_2026(dry: bool = False) -> int:
    """Returns how many parts were added or changed (0 if it has already run)."""
    rows = json.loads(DATA_FILE.read_text(encoding="utf-8"))["rows"]
    async with AsyncSessionLocal() as db:
        await db.execute(text(
            "CREATE TABLE IF NOT EXISTS data_imports ("
            "name VARCHAR(100) PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now())"))
        if not dry and (await db.execute(text("SELECT 1 FROM data_imports WHERE name = :n"), {"n": IMPORT_NAME})).first():
            await db.rollback()
            return 0
        branch = (await db.execute(select(Branch).where(Branch.is_active == True).order_by(Branch.created_at).limit(1))).scalar_one_or_none()  # noqa: E712
        if not branch:
            await db.rollback()
            return 0   # nothing to hold stock yet; try again next start

        cats = await _arrange_categories(db)
        products = {p.sku: p for p in (await db.execute(select(Product))).scalars().all()}
        from app.products.router import _unique_slug

        added = changed = stock_moves = price_changes = 0
        for row in rows:
            letter = row["col"]
            cat = cats[letter]
            p = products.get(row["sku"])
            is_new = p is None
            if is_new:
                p = Product(id=str(uuid.uuid4()), sku=row["sku"], slug=await _unique_slug(db, f"{row['name']} {row.get('part_number') or row['sku']}"),
                            name=row["name"], status=ProductStatus.ACTIVE, price_kes=0, needs_pricing=True)
                db.add(p)
                products[row["sku"]] = p
            else:
                changed += 1
            old_price, old_usd = p.price_kes or 0, p.buying_price_usd or 0

            p.name = row["name"]
            if row.get("part_number"):
                p.part_number = row["part_number"]
            p.register_column = letter
            p.category_id = cat.id
            if row.get("unit"):
                p.unit = row["unit"]
            if row.get("sell_kes_cents"):
                p.price_kes = row["sell_kes_cents"]
            if row.get("buy_usd_cents"):
                p.buying_price_usd = row["buy_usd_cents"]
            p.needs_pricing = (p.price_kes or 0) <= 0
            p.register_note = _compose_note(row, None if is_new else p)
            if is_new:
                p.short_description = row["name"] + (f" — Part No. {row['part_number']}" if row.get("part_number") else "")
                added += 1
            if (p.price_kes or 0) != old_price or (p.buying_price_usd or 0) != old_usd:
                price_changes += 1
            await db.flush()

            # ── stock ──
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
    print(asyncio.run(import_stock_register_2026(dry="--dry" in sys.argv)), "parts")
