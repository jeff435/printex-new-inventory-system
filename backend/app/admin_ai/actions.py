"""
Things the assistant can DO, not just look up.

Every action here calls the very same router function the web pages call
(adjust stock, edit a part, add a category, raise / update a proforma invoice),
so the stock ledger, VAT maths, invoice numbering and validation are identical
to clicking the buttons yourself — the assistant never has a private shortcut
into the database.

Permissions mirror the app:
  * every signed-in staff role (super admin, director, secretary) can adjust
    stock, edit part details, add categories and raise proforma invoices;
  * only directors and the super admin may see or change prices / USD costs
    (secretaries never see a price anywhere in the system);
  * nothing here deletes data. The "undo" for a stock change is the opposite
    change; for a part there is deactivate / reactivate.

Each function returns a small dict with `done: True` and a before/after, or
`{"error": "..."}` with a reason in plain words — never a stack trace.
"""
from __future__ import annotations

import logging
import re
import uuid
from decimal import Decimal
from typing import Any, Optional

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import Branch, User, UserRole
from app.core.exceptions import AppException
from app.products.models import Category, InventoryItem, Product, ProductStatus

logger = logging.getLogger("printex.admin_ai.actions")

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
MAX_UNITS = 1_000_000


def _norm(value: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", (value or "").lower())


def _tokens(text: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9][a-z0-9.\-/]*", (text or "").lower()) if t]


async def actor(db: AsyncSession, user_id: str | None) -> User | None:
    return await db.get(User, user_id) if user_id else None


def can_see_prices(user: User | None) -> bool:
    return bool(user and user.role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR))


# ── finding a part from words ────────────────────────────────────────────────
async def resolve_part(db: AsyncSession, ref: str) -> tuple[Product | None, list[Product]]:
    """SKU, part number (dots/dashes ignored), exact name, or a few words of the
    name -> (product, []) when it is unambiguous, else (None, candidates)."""
    ref = (ref or "").strip()
    if not ref:
        return None, []

    if _UUID_RE.match(ref):
        p = await db.get(Product, ref)
        if p:
            return p, []

    p = (await db.execute(select(Product).where(func.lower(Product.sku) == ref.lower()))).scalars().first()
    if p:
        return p, []

    n = _norm(ref)
    pn_clean = func.regexp_replace(func.lower(func.coalesce(Product.part_number, "")), "[^a-z0-9]", "", "g")
    name_clean = func.regexp_replace(func.lower(Product.name), "[^a-z0-9]", "", "g")
    if n:
        exact = (await db.execute(
            select(Product).where(or_(pn_clean == n, name_clean == n)).limit(5))).scalars().all()
        if len(exact) == 1:
            return exact[0], []
        if len(exact) > 1:
            return None, list(exact)

    toks = _tokens(ref)
    if not toks:
        return None, []
    hay = func.lower(func.concat_ws(" ", Product.name, Product.part_number, Product.sku))
    q = select(Product)
    for t in toks:
        clean = _norm(t)
        conds = [hay.like(f"%{t}%")]
        if len(clean) >= 4:
            conds.append(pn_clean.like(f"%{clean}%"))
        q = q.where(or_(*conds))
    rows = (await db.execute(q.limit(40))).scalars().all()
    if len(rows) == 1:
        return rows[0], []
    # Prefer parts that are live in the catalogue, then the shortest name (the
    # tightest match to what was typed).
    rows.sort(key=lambda p: (p.status != ProductStatus.ACTIVE, len(p.name or ""), (p.name or "").lower()))
    return None, rows[:8]


def _choices(options: list[Product]) -> list[dict]:
    return [{"name": o.name, "sku": o.sku, "part_number": o.part_number} for o in options]


def _not_found(part: str, options: list[Product]) -> dict:
    if options:
        return {"error": f"More than one part matches '{part}'. Ask the user which one (or use the exact SKU).",
                "matches": _choices(options)}
    return {"error": f"I couldn't find a part matching '{part}'."}


async def _branch_for(db: AsyncSession, product_id: str) -> str | None:
    bid = (await db.execute(
        select(InventoryItem.branch_id).where(InventoryItem.product_id == product_id).limit(1))).scalar_one_or_none()
    if bid:
        return bid
    return (await db.execute(select(Branch.id).where(Branch.is_active == True).limit(1))).scalar_one_or_none()  # noqa: E712


async def _on_hand(db: AsyncSession, product_id: str, branch_id: str) -> int:
    v = (await db.execute(select(InventoryItem.quantity_on_hand).where(
        InventoryItem.product_id == product_id, InventoryItem.branch_id == branch_id))).scalar_one_or_none()
    return int(v or 0)


def _status(db_item_qty: int, reserved: int, reorder: int) -> str:
    avail = max(0, db_item_qty - reserved)
    return "out_of_stock" if avail <= 0 else ("low_stock" if avail <= reorder else "in_stock")


# ── stock ────────────────────────────────────────────────────────────────────
async def adjust_stock(
    db: AsyncSession, user_id: str, part: str, change: int | None = None, set_to: int | None = None,
    reason: str = "correction", note: str | None = None,
) -> dict:
    from app.products import router as products_router

    user = await actor(db, user_id)
    if not user:
        return {"error": "Not signed in."}
    prod, options = await resolve_part(db, part)
    if not prod:
        return _not_found(part, options)
    branch_id = await _branch_for(db, prod.id)
    if not branch_id:
        return {"error": "There is no active branch to put stock in."}

    before = await _on_hand(db, prod.id, branch_id)
    if set_to is not None:
        delta = int(set_to) - before
    elif change is not None:
        delta = int(change)
    else:
        return {"error": "Tell me either how many to add/remove (change) or the exact count (set_to)."}
    if int(set_to if set_to is not None else 0) < 0:
        return {"error": "Stock can't be negative."}
    if delta == 0:
        return {"done": True, "unchanged": True, "part": prod.name, "sku": prod.sku, "on_hand": before,
                "message": f"{prod.name} already has exactly {before} on hand — nothing to change."}
    if abs(delta) > MAX_UNITS:
        return {"error": f"{abs(delta):,} units looks like a typo — I won't move more than {MAX_UNITS:,} at once."}

    why = (note or "").strip() or "Changed by the Printex assistant"
    try:
        if delta > 0 and (reason or "").lower() in ("received", "goods_received", "restock", "delivery"):
            await products_router.restock(prod.id, branch_id, delta, why, db, user)
        else:
            await products_router.adjust_stock(prod.id, branch_id, delta, why, db, user)
    except AppException as exc:
        await db.rollback()
        return {"error": exc.detail}

    after = await _on_hand(db, prod.id, branch_id)
    item = (await db.execute(select(InventoryItem).where(
        InventoryItem.product_id == prod.id, InventoryItem.branch_id == branch_id))).scalar_one()
    return {
        "done": True, "part": prod.name, "sku": prod.sku, "part_number": prod.part_number,
        "before": before, "after": after, "change": after - before,
        "stock_status": _status(item.quantity_on_hand, item.quantity_reserved, item.reorder_point),
        "open_in_app": f"/admin/inventory?search={prod.sku}",
        "undo": f"adjust_stock with change {before - after:+d} puts it back",
    }


# ── part details ─────────────────────────────────────────────────────────────
async def _category_by_name(db: AsyncSession, name: str) -> tuple[Category | None, list[str]]:
    cats = (await db.execute(select(Category).where(Category.is_active == True))).scalars().all()  # noqa: E712
    n = _norm(name)
    for c in cats:
        if _norm(c.name) == n:
            return c, []
    close = [c for c in cats if n and (n in _norm(c.name) or _norm(c.name) in n)]
    if len(close) == 1:
        return close[0], []
    return None, [c.name for c in (close or cats)][:12]


async def update_part(
    db: AsyncSession, user_id: str, part: str, name: str | None = None, part_number: str | None = None,
    price_kes: float | None = None, buying_price_usd: float | None = None, reorder_point: int | None = None,
    category: str | None = None, description: str | None = None, short_description: str | None = None,
    active: bool | None = None,
) -> dict:
    from app.products import router as products_router
    from app.products.schemas import ProductUpdate

    user = await actor(db, user_id)
    if not user:
        return {"error": "Not signed in."}
    prod, options = await resolve_part(db, part)
    if not prod:
        return _not_found(part, options)

    wants_price = price_kes is not None or buying_price_usd is not None
    if wants_price and not can_see_prices(user):
        return {"error": "Prices and costs can only be changed by a director or the administrator."}

    fields: dict[str, Any] = {}
    changes: dict[str, dict] = {}

    def track(label: str, old: Any, new: Any):
        changes[label] = {"from": old, "to": new}

    if name is not None and name.strip():
        fields["name"] = name.strip()
        track("name", prod.name, name.strip())
    if part_number is not None:
        fields["part_number"] = part_number.strip()
        track("part_number", prod.part_number, part_number.strip())
    if price_kes is not None:
        if price_kes < 0:
            return {"error": "A price can't be negative."}
        fields["price_kes"] = int(round(float(price_kes) * 100))
        track("price_kes", (prod.price_kes or 0) / 100, float(price_kes))
    if buying_price_usd is not None:
        if buying_price_usd < 0:
            return {"error": "A price can't be negative."}
        fields["buying_price_usd"] = int(round(float(buying_price_usd) * 100))
        track("buying_price_usd", (prod.buying_price_usd or 0) / 100, float(buying_price_usd))
    if description is not None:
        fields["description"] = description
        track("description", (prod.description or "")[:80], description[:80])
    if short_description is not None:
        fields["short_description"] = short_description
        track("short_description", prod.short_description, short_description)
    if category is not None:
        cat, known = await _category_by_name(db, category)
        if not cat:
            return {"error": f"There's no category called '{category}'. Existing ones: {', '.join(known)}. "
                             "I can create a new one with create_category if you'd like."}
        old_cat = prod.category.name if getattr(prod, "category", None) else None
        fields["category_id"] = cat.id
        track("category", old_cat, cat.name)
    if active is not None:
        fields["status"] = "active" if active else "inactive"
        track("status", prod.status.value if hasattr(prod.status, "value") else prod.status, fields["status"])

    reorder_done = None
    if not fields and reorder_point is None:
        return {"error": "Nothing to change — tell me which detail to update (name, price, category, reorder level…)."}

    try:
        if fields:
            await products_router.update_product(prod.id, ProductUpdate(**fields), db, None)
        if reorder_point is not None:
            if int(reorder_point) < 0:
                return {"error": "The reorder level can't be negative."}
            items = (await db.execute(select(InventoryItem).where(InventoryItem.product_id == prod.id))).scalars().all()
            old_rp = items[0].reorder_point if items else None
            for it in items:
                it.reorder_point = int(reorder_point)
                it.update_stock_status()
            await db.commit()
            reorder_done = int(reorder_point)
            track("reorder_point", old_rp, reorder_done)
    except AppException as exc:
        await db.rollback()
        return {"error": exc.detail}
    except Exception as exc:  # noqa: BLE001 - e.g. a validation error from the schema
        await db.rollback()
        logger.exception("update_part failed")
        return {"error": f"Couldn't save that: {exc}"}

    return {"done": True, "part": name.strip() if name else prod.name, "sku": prod.sku, "changed": changes,
            "open_in_app": f"/admin/products?open={prod.id}"}


async def add_product(
    db: AsyncSession, name: str, sku: str | None = None, price_kes: float = 0, part_number: str | None = None,
    description: str | None = None, user_id: str | None = None, category: str | None = None,
    buying_price_usd: float | None = None, initial_stock: int | None = None,
) -> dict:
    """Create a part the same way the 'Add part' page does: the SKU is generated
    when none is given, the web address is made unique, and optional opening
    stock is booked through the stock ledger (never typed straight into a column)."""
    from app.products import router as products_router
    from app.products.schemas import ProductCreate

    user = await actor(db, user_id)
    if not (name or "").strip():
        return {"error": "Give the part a name."}
    # Same rule as everywhere else: a secretary doesn't set prices.
    privileged = can_see_prices(user) if user else True  # internal callers (invoice import) are already staff-gated
    cents = int(round(float(price_kes or 0) * 100)) if privileged else 0
    cost = int(round(float(buying_price_usd) * 100)) if (privileged and buying_price_usd is not None) else None

    category_id = None
    if category:
        cat, known = await _category_by_name(db, category)
        if not cat:
            return {"error": f"There's no category called '{category}'. Existing ones: {', '.join(known)}. "
                             "I can create it first with create_category."}
        category_id = cat.id

    existing = None
    if (part_number or "").strip():
        n = _norm(part_number)
        pn_clean = func.regexp_replace(func.lower(func.coalesce(Product.part_number, "")), "[^a-z0-9]", "", "g")
        existing = (await db.execute(select(Product).where(pn_clean == n).limit(1))).scalars().first()
    if existing:
        return {"error": f"A part with number {part_number} already exists: {existing.name} (SKU {existing.sku}). "
                         "Update that one instead, or use a different part number."}

    try:
        created = await products_router.create_product(
            ProductCreate(
                name=name.strip(), sku=(sku or None), part_number=(part_number or None),
                description=description, price_kes=cents, buying_price_usd=cost, category_id=category_id,
            ), db, None)
    except AppException as exc:
        await db.rollback()
        return {"error": exc.detail}
    except Exception as exc:  # noqa: BLE001
        await db.rollback()
        logger.exception("add_product failed")
        return {"error": f"Couldn't add that part: {exc}"}

    out = {"created": True, "done": True, "product_id": created.id, "name": created.name, "sku": created.sku,
           "price_kes": cents / 100, "open_in_app": f"/admin/products?open={created.id}"}
    if not privileged:
        out["note"] = "Added without a price — a director or the administrator sets prices."
    if initial_stock and int(initial_stock) > 0 and user:
        stock = await adjust_stock(db, user.id, created.sku, change=int(initial_stock), reason="received",
                                   note="Opening stock when the part was added")
        out["opening_stock"] = stock.get("after") if stock.get("done") else stock.get("error")
    return out


# ── categories ───────────────────────────────────────────────────────────────
async def list_categories(db: AsyncSession) -> dict:
    from app.products import router as products_router

    cats = await products_router._top_level(db)
    counts = dict((await db.execute(
        select(Product.category_id, func.count(Product.id)).group_by(Product.category_id))).all())
    return {"categories": [{"letter": c.code, "name": c.name, "parts": int(counts.get(c.id, 0))} for c in cats]}


async def create_category(db: AsyncSession, user_id: str, name: str) -> dict:
    from app.products import router as products_router
    from app.products.schemas import CategoryCreate

    if not await actor(db, user_id):
        return {"error": "Not signed in."}
    clean = products_router._clean_category_name(name)
    if not clean:
        return {"error": "Give the category a name."}
    existing = [c for c in await products_router._top_level(db) if _norm(c.name) == _norm(clean)]
    if existing:
        return {"error": f"'{existing[0].name}' already exists as category {existing[0].code}."}
    try:
        cat = await products_router.create_category(CategoryCreate(name=clean), db, None)
    except AppException as exc:
        await db.rollback()
        return {"error": exc.detail}
    return {"done": True, "category": cat.name, "letter": getattr(cat, "code", None),
            "note": "New categories take the next letter in the A, B, C… sequence."}


# ── proforma invoices ────────────────────────────────────────────────────────
async def create_proforma_invoice(
    db: AsyncSession, user_id: str, customer_name: str, items: list[dict], customer_phone: str | None = None,
    customer_email: str | None = None, discount_pct: float = 0, notes: str | None = None,
) -> dict:
    from app.proforma import router as pi_router
    from app.proforma.schemas import ProformaInvoiceCreate, ProformaItemCreate

    user = await actor(db, user_id)
    if not user:
        return {"error": "Not signed in."}
    if not (customer_name or "").strip():
        return {"error": "Who is the invoice for? I need a customer name."}
    if not items:
        return {"error": "The invoice needs at least one part with a quantity."}

    lines: list[ProformaItemCreate] = []
    warnings: list[str] = []
    for raw in items:
        ref = str(raw.get("part") or raw.get("name") or "").strip()
        try:
            qty = Decimal(str(raw.get("quantity", 1)))
        except Exception:  # noqa: BLE001
            return {"error": f"'{raw.get('quantity')}' isn't a valid quantity for {ref}."}
        if qty <= 0:
            return {"error": f"Quantity for {ref} must be more than zero."}
        prod, options = await resolve_part(db, ref)
        if not prod:
            # Nothing has been created yet, so a bad line stops the whole invoice cleanly.
            return _not_found(ref, options)
        unit = raw.get("unit_price_kes")
        cents = int(round(float(unit) * 100)) if unit is not None else int(prod.price_kes or 0)
        if cents == 0:
            warnings.append(f"{prod.name} has no price yet, so it's on the invoice at KSh 0.")
        branch = await _branch_for(db, prod.id)
        have = await _on_hand(db, prod.id, branch) if branch else 0
        if have < qty:
            warnings.append(f"Only {have} of {prod.name} on hand — stock will only drop by what's available.")
        lines.append(ProformaItemCreate(
            product_id=prod.id, description=prod.name, part_number=prod.part_number,
            quantity=qty, unit_price_kes=cents))

    try:
        body = ProformaInvoiceCreate(
            customer_name=customer_name.strip(), customer_phone=customer_phone, customer_email=customer_email,
            notes=notes, discount_pct=Decimal(str(discount_pct or 0)), items=lines)
        pi = await pi_router.create_proforma_invoice(body, db, user)
    except AppException as exc:
        await db.rollback()
        return {"error": exc.detail}
    except Exception as exc:  # noqa: BLE001
        await db.rollback()
        logger.exception("create_proforma_invoice failed")
        return {"error": f"Couldn't create the invoice: {exc}"}

    return {
        "done": True, "pi_number": pi.pi_number, "customer": pi.customer_name, "status": pi.status,
        "lines": [{"part": i.description, "quantity": float(i.quantity)} for i in pi.items],
        "total_kes": pi.total_kes / 100, "vat_kes": pi.tax_kes / 100,
        "stock_note": "Stock is deducted when the invoice is marked paid, not when it is raised.",
        "warnings": warnings, "open_in_app": "/admin/proforma-invoices",
    }


async def set_invoice_status(db: AsyncSession, user_id: str, pi_number: str, status: str) -> dict:
    from app.proforma import router as pi_router
    from app.proforma.models import ProformaInvoice
    from app.proforma.schemas import ProformaStatusUpdate

    user = await actor(db, user_id)
    if not user:
        return {"error": "Not signed in."}
    number = (pi_number or "").strip().upper()
    if number.isdigit():
        number = f"PI-{int(number):06d}"
    inv = (await db.execute(select(ProformaInvoice).where(ProformaInvoice.pi_number == number))).scalars().first()
    if not inv:
        return {"error": f"I couldn't find proforma invoice {pi_number}."}
    old = inv.status.value if hasattr(inv.status, "value") else str(inv.status)
    try:
        out = await pi_router.update_proforma_status(inv.id, ProformaStatusUpdate(status=(status or "").lower()), db, user)
    except AppException as exc:
        await db.rollback()
        return {"error": exc.detail}
    note = ""
    if out.status == "paid" and old != "paid":
        note = "Its parts were taken off the shelf."
    elif old in ("paid", "converted") and out.status != "paid":
        note = "Its parts went back on the shelf."
    elif out.status in ("void", "expired"):
        note = "Any stock it had taken went back on the shelf."
    return {"done": True, "pi_number": out.pi_number, "from": old, "to": out.status, "note": note}



async def list_parts(
    db: AsyncSession, user_id: str | None = None, category: str | None = None, status: str = "any",
    query: str | None = None, limit: int = 25,
) -> dict:
    """Exact, filterable part list: by category (name or letter A, B, C…), by stock
    status and by words in the name. Always returns the true totals, so counting
    questions ('how many valve parts are out of stock?') are answered from data."""
    from app.products import router as products_router

    user = await actor(db, user_id)
    show_price = can_see_prices(user)
    limit = max(1, min(int(limit or 25), 60))

    inv = select(
        InventoryItem.product_id.label("pid"),
        func.coalesce(func.sum(InventoryItem.quantity_on_hand), 0).label("qty"),
        func.coalesce(func.sum(InventoryItem.quantity_reserved), 0).label("reserved"),
        func.coalesce(func.max(InventoryItem.reorder_point), 0).label("rp"),
    ).group_by(InventoryItem.product_id).subquery()
    q = (select(Product, func.coalesce(inv.c.qty, 0), func.coalesce(inv.c.reserved, 0), func.coalesce(inv.c.rp, 0))
         .outerjoin(inv, inv.c.pid == Product.id))

    resolved = None
    if category:
        cats = await products_router._top_level(db)
        key = category.strip()
        match = [c for c in cats if c.code.lower() == key.lower()] if len(key) <= 2 else []
        if not match:
            n = _norm(key)
            match = [c for c in cats if _norm(c.name) == n] or [c for c in cats if n and (n in _norm(c.name))]
        if not match:
            return {"error": f"There's no category '{category}'.",
                    "categories": [f"{c.code} — {c.name}" for c in cats]}
        if len(match) > 1:
            return {"error": f"'{category}' matches more than one category — which one?",
                    "categories": [f"{c.code} — {c.name}" for c in match]}
        resolved = match[0]
        ids = [resolved.id] + [ch.id for ch in (resolved.children or [])]
        q = q.where(Product.category_id.in_(ids))

    for t in _tokens(query or ""):
        q = q.where(func.lower(func.concat_ws(" ", Product.name, Product.part_number, Product.sku)).like(f"%{t}%"))

    rows = (await db.execute(q)).all()
    want = {"out": "out_of_stock", "out_of_stock": "out_of_stock", "low": "low_stock", "low_stock": "low_stock",
            "in": "in_stock", "in_stock": "in_stock"}.get((status or "any").lower())
    counts = {"in_stock": 0, "low_stock": 0, "out_of_stock": 0}
    shown = []
    for p, qty, reserved, rp in rows:
        st = _status(int(qty), int(reserved), int(rp))
        counts[st] += 1
        if want and st != want:
            continue
        shown.append((st, p, int(qty)))
    order = {"out_of_stock": 0, "low_stock": 1, "in_stock": 2}
    shown.sort(key=lambda r: (order[r[0]], r[2], (r[1].name or "").lower()))
    out = {
        "category": f"{resolved.code} — {resolved.name}" if resolved else "all categories",
        "parts_in_scope": len(rows), "counts_in_scope": counts, "matching": len(shown),
        "parts": [{
            "name": p.name, "sku": p.sku, "part_number": p.part_number, "on_hand": qty, "status": st,
            **({"price_kes": (p.price_kes or 0) / 100} if show_price else {}),
        } for st, p, qty in shown[:limit]],
    }
    if len(shown) > limit:
        out["note"] = f"Showing the first {limit} of {len(shown)}."
    return out


# ── history ──────────────────────────────────────────────────────────────────
async def get_part_history(db: AsyncSession, user_id: str, part: str, limit: int = 12) -> dict:
    from app.products.models import StockMovement

    prod, options = await resolve_part(db, part)
    if not prod:
        return _not_found(part, options)
    rows = (await db.execute(
        select(StockMovement).where(StockMovement.product_id == prod.id)
        .order_by(StockMovement.created_at.desc()).limit(max(1, min(int(limit or 12), 40))))).scalars().all()
    return {
        "part": prod.name, "sku": prod.sku,
        "movements": [{
            "when": m.created_at.isoformat() if m.created_at else None,
            "change": m.quantity_delta, "after": m.quantity_after,
            "reason": m.reason.value if hasattr(m.reason, "value") else str(m.reason),
            "reference": m.reference, "note": m.note,
        } for m in rows],
    }


# ── schemas the model sees ───────────────────────────────────────────────────
ACTION_SCHEMAS: list[dict[str, Any]] = [
    {"type": "function", "function": {
        "name": "adjust_stock",
        "description": "Add or remove units of a part, or set its exact count. This really changes stock and is recorded in the ledger. Use 'change' for 'add 20' / 'remove 5' and 'set_to' for 'it should be 40' / 'we counted 40'. 'part' can be the SKU, part number, or a few words of the name; if several parts match you'll get a list back — ask the user which. Use reason 'received' when stock arrived from a supplier.",
        "parameters": {"type": "object", "properties": {
            "part": {"type": "string"},
            "change": {"type": "integer", "description": "Units to add (positive) or remove (negative)."},
            "set_to": {"type": "integer", "description": "Exact on-hand count to set instead of a change."},
            "reason": {"type": "string", "enum": ["received", "correction"], "description": "'received' = goods arrived; default 'correction'."},
            "note": {"type": "string"}}, "required": ["part"]}}},
    {"type": "function", "function": {
        "name": "update_part",
        "description": "Edit a part: name, part number, selling price (KES), buying price (USD), reorder level, category, description, or deactivate/reactivate it. Prices are in whole currency units (price_kes 1500 = KSh 1,500; buying_price_usd 13 = $13). Prices only work for directors and the administrator.",
        "parameters": {"type": "object", "properties": {
            "part": {"type": "string"}, "name": {"type": "string"}, "part_number": {"type": "string"},
            "price_kes": {"type": "number"}, "buying_price_usd": {"type": "number"},
            "reorder_point": {"type": "integer", "description": "Stock level at or below which the part counts as low."},
            "category": {"type": "string", "description": "Name of an existing category."},
            "description": {"type": "string"}, "short_description": {"type": "string"},
            "active": {"type": "boolean", "description": "false hides the part from the catalogue; true brings it back."}},
            "required": ["part"]}}},
    {"type": "function", "function": {
        "name": "list_categories",
        "description": "The categories in order with their letters (A, B, C…) and how many parts each holds.",
        "parameters": {"type": "object", "properties": {}}}},
    {"type": "function", "function": {
        "name": "create_category",
        "description": "Create a new category. It automatically takes the next letter in the A, B, C… sequence.",
        "parameters": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]}}},
    {"type": "function", "function": {
        "name": "create_proforma_invoice",
        "description": "Raise a proforma invoice for a customer. Each item names a part (SKU, part number or name words) and a quantity; the price defaults to the part's catalogue price unless unit_price_kes is given. VAT is added automatically. Stock is NOT deducted until the invoice is marked paid. Needs a customer name and at least one item.",
        "parameters": {"type": "object", "properties": {
            "customer_name": {"type": "string"}, "customer_phone": {"type": "string"}, "customer_email": {"type": "string"},
            "discount_pct": {"type": "number", "description": "Percentage 0-100 off before VAT."},
            "notes": {"type": "string"},
            "items": {"type": "array", "items": {"type": "object", "properties": {
                "part": {"type": "string"}, "quantity": {"type": "number"},
                "unit_price_kes": {"type": "number", "description": "Whole KES; omit to use the catalogue price."}},
                "required": ["part", "quantity"]}}},
            "required": ["customer_name", "items"]}}},
    {"type": "function", "function": {
        "name": "set_invoice_status",
        "description": "Change a proforma invoice's status: draft, sent, accepted, paid, expired or void. Marking one PAID (only after it has been sent) takes its parts off the shelf; voiding or expiring it, or moving it back from paid, returns them.",
        "parameters": {"type": "object", "properties": {
            "pi_number": {"type": "string", "description": "e.g. PI-000012 or just 12"},
            "status": {"type": "string", "enum": ["draft", "sent", "accepted", "paid", "expired", "void"]}},
            "required": ["pi_number", "status"]}}},
    {"type": "function", "function": {
        "name": "list_parts",
        "description": "Exact part list with true totals, filtered by category (name or letter A, B, C…), stock status (out_of_stock, low_stock, in_stock, any) and/or words in the name. Use this for 'how many parts in category X', 'which valves are out of stock', 'show everything low in Belts'. Prefer it over search_products for counting and for category / status questions.",
        "parameters": {"type": "object", "properties": {
            "category": {"type": "string", "description": "Category name or its letter."},
            "status": {"type": "string", "enum": ["any", "out_of_stock", "low_stock", "in_stock"]},
            "query": {"type": "string", "description": "Optional words that must appear in the part name / number."},
            "limit": {"type": "integer"}}}}},
    {"type": "function", "function": {
        "name": "get_part_history",
        "description": "The most recent stock movements of one part (who/what added or removed units, and when).",
        "parameters": {"type": "object", "properties": {"part": {"type": "string"}, "limit": {"type": "integer"}}, "required": ["part"]}}},
    {"type": "function", "function": {
        "name": "get_inventory_insights",
        "description": "Analytics: health of the stock (in / low / out), units moved in the last 4 weeks, weekly movement, stock by category, fastest-moving parts, and the replenishment radar (parts to re-order, with days of cover and a suggested quantity). Use for 'what should I re-order', 'what sells fastest', 'how is stock doing'.",
        "parameters": {"type": "object", "properties": {}}}},
]
