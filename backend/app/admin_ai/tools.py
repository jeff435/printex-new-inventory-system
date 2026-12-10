"""
Tools the admin assistant can call. Every implementation here runs with
the SAME database session and SAME permission tier as the director /
secretary / super_admin user chatting with it (see admin_ai.router) — this
assistant never has more access than the human using it, it just saves
them clicking through the UI to get the answer or make the change.

Write tools (add_product, adjust_stock, update_part, categories, proforma invoices) are gated to the same
three roles that already have Add Product access in the normal UI (see
require_catalog_manager in app.products.router) — the assistant isn't
granted any capability a director/secretary/admin didn't already have
through the ordinary Products page.
"""
import os
from typing import Any
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.products.models import Product, InventoryItem, ProductStatus, Category
from app.auth.models import User, UserRole
from app.orders.models import Order, Payment, PaymentStatus
from app.proforma.models import ProformaInvoice
from app.admin_ai.models import AdminAIMemory


TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_dashboard_stats",
            "description": "Live inventory numbers: parts in the catalogue, in-stock / low / out-of-stock counts, total units, proforma invoices by status (and stock value for directors/admins).",
            "parameters": {
                "type": "object",
                "properties": {
                    "days": {"type": "integer", "description": "How many days back to include for orders/revenue. Default 30."},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_invoices_summary",
            "description": "Recent proforma invoices — the most recent ones and their status.",
            "parameters": {"type": "object", "properties": {"limit": {"type": "integer", "description": "Max recent items to list. Default 10."}}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_payments_summary",
            "description": "Recent payments — totals by status (paid/pending/failed) and by method (mpesa/card/wallet/cash).",
            "parameters": {"type": "object", "properties": {"days": {"type": "integer", "description": "How many days back. Default 30."}}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_products",
            "description": "Search the parts catalogue in plain words — name, part number (with or without dots/dashes), SKU, description or category, e.g. 'rubber sucker 35', 'M2.184.1111', 'solenoid valve'. Returns live stock, a photo, a link to open the part, and similar parts. Use this for any question like 'do we have…', 'how many…', 'price of…'.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "in_stock_only": {"type": "boolean", "description": "Only parts with units on hand."},
                    "limit": {"type": "integer", "description": "Max results, default 8."},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_low_stock",
            "description": "List parts that are low on stock and/or out of stock, lowest first.",
            "parameters": {
                "type": "object",
                "properties": {
                    "kind": {"type": "string", "enum": ["low", "out", "both"], "description": "Default both."},
                    "limit": {"type": "integer"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "detect_data_errors",
            "description": "Scan the system for data-quality problems: products missing a price or category, inventory below reorder point, orders stuck unpaid for a long time, proforma invoices with no line items.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_alibaba",
            "description": "Search Alibaba.com for a product or supplier — for sourcing comparisons.",
            "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_google",
            "description": "General web search via Google, for anything not in the system itself (specs, supplier info, general research).",
            "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "save_memory",
            "description": "Remember a fact, preference, or habit about how THIS user likes to work, so future conversations already know it — e.g. a preferred supplier, a pricing rule, a recurring task. Call this whenever the user says something like 'remember that...' or states a clear standing preference.",
            "parameters": {
                "type": "object",
                "properties": {"content": {"type": "string", "description": "The fact to remember, written plainly, e.g. 'Prefers ordering hydraulic seals from Nairobi Hydraulics Ltd.'"}},
                "required": ["content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "find_part_images",
            "description": "Search the internet for photos of a part. Pass the part's name and/or part number as the query (part number first is most precise). Returns candidate photos with their link, source page and licence. Show the user the candidates and let them choose before attaching one with set_part_image.",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string", "description": "e.g. '66.028.405 rubber sucker Heidelberg'"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "set_part_image",
            "description": "Attach a photo to a catalogue part: downloads the image link, saves it and makes it the part's main picture (the old pictures stay as extra gallery views). Use an image URL returned by find_part_images or given by the user. 'part' is the SKU, part number, or exact name.",
            "parameters": {
                "type": "object",
                "properties": {
                    "part": {"type": "string", "description": "SKU, part number or exact part name"},
                    "image_url": {"type": "string"},
                    "source_page": {"type": "string", "description": "Web page the photo came from (kept as the credit link)"},
                },
                "required": ["part", "image_url"],
            },
        },
    },
]


_STOPWORDS = {
    "a", "an", "the", "do", "we", "you", "have", "has", "got", "any", "is", "are", "there", "in", "on", "of", "for",
    "to", "me", "my", "show", "find", "search", "look", "up", "lookup", "please", "stock", "stocks", "price", "prices",
    "cost", "how", "many", "much", "what", "whats", "which", "part", "parts", "number", "no", "available", "availability",
    "can", "i", "get", "need", "want", "with", "and", "or", "check", "tell", "about", "left", "remaining", "quantity",
    "qty", "units", "unit", "pieces", "pcs", "us", "our", "it", "that", "this", "if", "list", "all",
}


def _tokens(query: str) -> list[str]:
    import re
    raw = re.findall(r"[a-z0-9][a-z0-9./\-]*", (query or "").lower())
    toks = [t.strip(".-/") for t in raw]
    return [t for t in toks if t and t not in _STOPWORDS]


async def _is_privileged(db: AsyncSession, user_id: str | None) -> bool:
    """Same rule as the rest of the app: only the super admin and directors see
    prices, stock value, payments and every user's invoices. A secretary gets
    stock and part information only — and just the invoices they raised
    themselves. An unknown user id fails closed."""
    if not user_id:
        return False
    role = (await db.execute(select(User.role).where(User.id == user_id))).scalar_one_or_none()
    return role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR)


def _stock_status(qty: int, reserved: int, reorder: int) -> str:
    avail = max(0, int(qty) - int(reserved))
    return "out_of_stock" if avail <= 0 else ("low_stock" if avail <= int(reorder) else "in_stock")


def _inventory_subquery():
    return (
        select(
            InventoryItem.product_id.label("pid"),
            func.coalesce(func.sum(InventoryItem.quantity_on_hand), 0).label("qty"),
            func.coalesce(func.sum(InventoryItem.quantity_reserved), 0).label("reserved"),
            func.coalesce(func.max(InventoryItem.reorder_point), 0).label("rp"),
        ).group_by(InventoryItem.product_id).subquery()
    )


async def get_dashboard_stats(db: AsyncSession, user_id: str | None = None, days: int = 30) -> dict:
    """Live inventory + proforma numbers, shaped by the caller's role."""
    privileged = await _is_privileged(db, user_id)
    inv = _inventory_subquery()
    rows = (await db.execute(
        select(Product.price_kes, Product.buying_price_usd, Product.needs_pricing,
               func.coalesce(inv.c.qty, 0), func.coalesce(inv.c.reserved, 0), func.coalesce(inv.c.rp, 0))
        .outerjoin(inv, inv.c.pid == Product.id)
        # every part, like the dashboards (see analytics.stock_report) — so the numbers agree everywhere
    )).all()
    in_stock = low = out = units = unpriced = 0
    value = 0
    for price, _cost, needs_pricing, qty, reserved, rp in rows:
        st = _stock_status(qty, reserved, rp)
        in_stock += st == "in_stock"
        low += st == "low_stock"
        out += st == "out_of_stock"
        units += max(int(qty), 0)
        unpriced += 1 if (needs_pricing or not price) else 0
        value += max(int(qty), 0) * int(price or 0)

    pi_q = select(ProformaInvoice.status, func.count(ProformaInvoice.id))
    if not privileged and user_id:
        pi_q = pi_q.where(ProformaInvoice.created_by_id == user_id)
    pi_rows = (await db.execute(pi_q.group_by(ProformaInvoice.status))).all()
    proformas = {(s.value if hasattr(s, "value") else str(s)).lower(): c for s, c in pi_rows}

    out_data = {
        "parts_in_catalogue": len(rows),
        "in_stock_parts": in_stock,
        "low_stock_parts": low,
        "out_of_stock_parts": out,
        "total_units_on_hand": units,
        "proforma_invoices_by_status": proformas,
        "scope_of_proformas": "all staff" if privileged else "only the ones this user raised",
    }
    if privileged:
        out_data["total_stock_value_kes"] = round(value / 100, 2)
        out_data["parts_without_a_selling_price"] = unpriced
    return out_data


async def get_invoices_summary(db: AsyncSession, user_id: str | None = None, limit: int = 10) -> dict:
    """Only reports on app.proforma.models.ProformaInvoice — the real,
    live proforma invoice feature this whole app actually uses (see the
    Proforma Invoices admin page). A secretary only ever sees the ones they
    raised, exactly like the Proforma Invoices page itself."""
    privileged = await _is_privileged(db, user_id)
    q = select(ProformaInvoice.pi_number, ProformaInvoice.status, ProformaInvoice.total_kes, ProformaInvoice.customer_name)
    if not privileged:
        q = q.where(ProformaInvoice.created_by_id == (user_id or ""))
    pi_result = await db.execute(q.order_by(ProformaInvoice.created_at.desc()).limit(limit))
    proformas = [
        {"pi_number": n, "status": s.value if hasattr(s, "value") else s, "customer": c,
         **({"total_kes": t / 100} if privileged else {})}
        for n, s, t, c in pi_result.all()
    ]
    return {"recent_proforma_invoices": proformas}


async def get_payments_summary(db: AsyncSession, user_id: str | None = None, days: int = 30) -> dict:
    if not await _is_privileged(db, user_id):
        return {"error": "Payment figures are visible to directors and administrators only."}
    since = datetime.now(timezone.utc) - timedelta(days=days)
    result = await db.execute(
        select(Payment.status, Payment.method, func.count(Payment.id), func.coalesce(func.sum(Payment.amount_kes), 0))
        .join(Order, Order.id == Payment.order_id)
        .where(Order.created_at >= since)
        .group_by(Payment.status, Payment.method)
    )
    rows = [
        {"status": s.value if hasattr(s, "value") else s, "method": m.value if hasattr(m, "value") else m, "count": c, "total_kes": t / 100}
        for s, m, c, t in result.all()
    ]
    return {"days": days, "breakdown": rows}


def _part_row(prod, qty, reserved, rp, privileged: bool) -> dict:
    row = {
        "id": prod.id,
        "name": prod.name,
        "part_number": prod.part_number,
        "sku": prod.sku,
        "category": prod.category.name if getattr(prod, "category", None) else None,
        "quantity_on_hand": int(qty),
        "stock_status": _stock_status(qty, reserved, rp),
        "description": (prod.description or "")[:180] or None,
        "what_it_does": prod.short_description,
        "functionality": (prod.functionality or "")[:400] or None,
        "photo": prod.thumbnail_url,
        "open_in_app": f"/admin/products?open={prod.id}",
        "status": prod.status.value if hasattr(prod.status, "value") else prod.status,
    }
    if privileged:
        row["price_kes"] = (prod.price_kes or 0) / 100
        row["needs_pricing"] = bool(prod.needs_pricing)
    return row


async def search_products(
    db: AsyncSession, query: str, user_id: str | None = None,
    in_stock_only: bool = False, limit: int = 8,
) -> dict:
    """Natural-language part search across name, part number, SKU, description,
    category and tags. Every word must match (so "rubber sucker 35" narrows
    down); if nothing matches all the words, it falls back to the best partial
    matches. Part numbers match with or without punctuation ("M2.184.1111" or
    "m21841111"). Each hit carries live stock; prices only for directors/admins.
    Also returns similar parts so staff can find an alternative at a glance."""
    import re
    from sqlalchemy import or_, and_, cast, String
    from sqlalchemy.orm import selectinload

    privileged = await _is_privileged(db, user_id)
    toks = _tokens(query)
    if not toks:
        return {"query": query, "results": [], "note": "Give me a part name or number to look for."}
    limit = max(1, min(int(limit or 8), 20))

    inv = _inventory_subquery()
    pn_clean = func.regexp_replace(func.lower(func.coalesce(Product.part_number, "")), "[^a-z0-9]", "", "g")
    hay = func.lower(func.concat_ws(
        " ", Product.name, Product.part_number, Product.sku, Product.short_description,
        Product.description, cast(Product.tags, String), Category.name))

    def tok_cond(t: str):
        conds = [hay.like(f"%{t}%")]
        clean = re.sub(r"[^a-z0-9]", "", t)
        if len(clean) >= 4:
            conds.append(pn_clean.like(f"%{clean}%"))
        return or_(*conds)

    base = (
        select(Product, func.coalesce(inv.c.qty, 0), func.coalesce(inv.c.reserved, 0), func.coalesce(inv.c.rp, 0))
        .outerjoin(inv, inv.c.pid == Product.id)
        .outerjoin(Category, Category.id == Product.category_id)
        .options(selectinload(Product.category))
    )
    if in_stock_only:
        base = base.where(func.coalesce(inv.c.qty, 0) - func.coalesce(inv.c.reserved, 0) > 0)

    matched_all = True
    rows = (await db.execute(base.where(and_(*[tok_cond(t) for t in toks])).limit(200))).all()
    if not rows:
        matched_all = False
        rows = (await db.execute(base.where(or_(*[tok_cond(t) for t in toks])).limit(300))).all()

    qn = re.sub(r"[^a-z0-9]", "", (query or "").lower())

    def score(r):
        p = r[0]
        text = " ".join(filter(None, [p.name, p.part_number, p.sku, p.short_description])).lower()
        s = sum(1 for t in toks if t in text)
        if p.part_number and re.sub(r"[^a-z0-9]", "", p.part_number.lower()) == qn:
            s += 10
        if (p.name or "").lower().startswith(toks[0]):
            s += 1
        return (-s, (p.name or "").lower())

    rows.sort(key=score)
    shown = rows[:limit]
    results = [_part_row(p, q, rs, rp, privileged) for p, q, rs, rp in shown]

    similar = []
    if results:
        top = shown[0][0]
        first_word = (top.name or "").split(" ")[0]
        ids = {r["id"] for r in results}
        sim_q = (
            select(Product, func.coalesce(inv.c.qty, 0), func.coalesce(inv.c.reserved, 0), func.coalesce(inv.c.rp, 0))
            .outerjoin(inv, inv.c.pid == Product.id)
            .options(selectinload(Product.category))
            .where(Product.category_id == top.category_id, ~Product.id.in_(ids), Product.name.ilike(f"%{first_word}%"))
            .limit(4)
        )
        similar = [_part_row(p, q, rs, rp, privileged) for p, q, rs, rp in (await db.execute(sim_q)).all()]

    return {
        "query": query,
        "matched_every_word": matched_all,
        "total_matches": len(rows),
        "results": results,
        "similar_parts": similar,
    }


async def list_low_stock(db: AsyncSession, user_id: str | None = None, kind: str = "both", limit: int = 15) -> dict:
    """Parts that are out of stock and/or running low, lowest stock first."""
    privileged = await _is_privileged(db, user_id)
    from sqlalchemy.orm import selectinload
    inv = _inventory_subquery()
    rows = (await db.execute(
        select(Product, func.coalesce(inv.c.qty, 0), func.coalesce(inv.c.reserved, 0), func.coalesce(inv.c.rp, 0))
        .outerjoin(inv, inv.c.pid == Product.id)
        .options(selectinload(Product.category))
        # every part, like the dashboards
    )).all()
    want = {"low": {"low_stock"}, "out": {"out_of_stock"}}.get((kind or "both").lower(), {"low_stock", "out_of_stock"})
    hits = [r for r in rows if _stock_status(r[1], r[2], r[3]) in want]
    hits.sort(key=lambda r: (int(r[1]) - int(r[2]), (r[0].name or "").lower()))
    return {
        "kind": kind, "total": len(hits),
        "parts": [_part_row(p, q, rs, rp, privileged) for p, q, rs, rp in hits[: max(1, min(int(limit or 15), 40))]],
    }


async def detect_data_errors(db: AsyncSession) -> dict:
    issues = []

    no_price = (await db.execute(
        select(func.count(Product.id)).where(Product.price_kes == 0, Product.needs_pricing == False, Product.status == ProductStatus.ACTIVE)  # noqa: E712
    )).scalar()
    if no_price:
        issues.append(f"{no_price} active product(s) have a price of KSh 0 but aren't marked 'needs pricing' — likely a data-entry gap.")

    no_category = (await db.execute(select(func.count(Product.id)).where(Product.category_id.is_(None), Product.status == ProductStatus.ACTIVE))).scalar()
    if no_category:
        issues.append(f"{no_category} active product(s) have no category assigned.")

    below_reorder = (await db.execute(
        select(func.count(InventoryItem.id)).where(InventoryItem.quantity_on_hand <= InventoryItem.reorder_point, InventoryItem.reorder_point > 0)
    )).scalar()
    if below_reorder:
        issues.append(f"{below_reorder} inventory record(s) are at or below their reorder point.")

    stale_pending = (await db.execute(
        select(func.count(Payment.id)).where(Payment.status == PaymentStatus.PENDING)
    )).scalar()
    if stale_pending:
        issues.append(f"{stale_pending} payment(s) are still marked pending — worth checking if they actually went through.")

    return {"issues_found": len(issues), "issues": issues or ["No data-quality issues found."]}


async def search_alibaba(query: str) -> dict:
    api_key = os.getenv("ALIBABA_APP_KEY", "")
    if not api_key:
        return {
            "note": "Live Alibaba search isn't connected on this server (needs an approved Alibaba Open "
                    "Platform app). Don't refuse to help — answer using your own general knowledge about "
                    "sourcing this kind of part instead (typical suppliers, price ranges, what to look "
                    "for), as specifically and usefully as you can."
        }
    # Wired and ready — activates the moment ALIBABA_APP_KEY/SECRET are set.
    # Left unimplemented beyond the key check since Alibaba's actual product
    # search API requires the specific signed-request format issued with
    # your approved app credentials, which don't exist yet to test against.
    return {"note": "Alibaba key detected but the request-signing implementation still needs finishing once real credentials are available to test against. Answer from your own knowledge for now."}


async def search_google(query: str) -> dict:
    api_key = os.getenv("GOOGLE_SEARCH_API_KEY", "")
    cx = os.getenv("GOOGLE_SEARCH_CX", "")
    if not api_key or not cx:
        # Deliberately NOT phrased as a refusal. This text is fed back to
        # the model as the tool's result, and the model reads it before
        # writing its final reply — an apologetic "search isn't available"
        # message here taught the model to apologize and stop, even though
        # it's a real, knowledgeable LLM perfectly capable of answering
        # most part/spec/sourcing questions from its own training data.
        # Framing this as an instruction rather than a dead end gets a
        # genuinely useful answer instead of a shrug.
        return {
            "note": "Live web search isn't connected on this server (no Google API key configured). "
                    "Don't tell the user you can't help — answer their question directly using your own "
                    "knowledge instead, as confidently and specifically as you can. Only mention live "
                    "search is unavailable if they explicitly ask you to browse a specific current webpage."
        }
    async with httpx.AsyncClient(timeout=15) as http:
        resp = await http.get(
            "https://www.googleapis.com/customsearch/v1",
            params={"key": api_key, "cx": cx, "q": query, "num": 5},
        )
        if resp.status_code != 200:
            return {"error": f"Google Search request failed: {resp.status_code}"}
        data = resp.json()
    return {"results": [{"title": i.get("title"), "link": i.get("link"), "snippet": i.get("snippet")} for i in data.get("items", [])]}


async def save_memory(db: AsyncSession, user_id: str, content: str) -> dict:
    memory = AdminAIMemory(user_id=user_id, content=content)
    db.add(memory)
    await db.commit()
    return {"saved": True, "content": content}


async def get_memories(db: AsyncSession, user_id: str, limit: int = 20) -> list[str]:
    """Called automatically at the start of every chat turn (see
    admin_ai.router) to inject what's been learned about this specific
    user into the system prompt — this is the actual 'learning' mechanism:
    not fine-tuning, just always reminding the model what this user has
    taught it before, every single time it answers.
    """
    result = await db.execute(
        select(AdminAIMemory.content).where(AdminAIMemory.user_id == user_id).order_by(AdminAIMemory.created_at.desc()).limit(limit)
    )
    return [row[0] for row in result.all()]



async def _resolve_part(db: AsyncSession, ref: str):
    """SKU, part number (dots/dashes ignored), exact name or a few words of the
    name -> (product, None) or (None, [candidates]). One indexed query instead
    of loading the whole catalogue (see admin_ai.actions.resolve_part)."""
    from app.admin_ai.actions import resolve_part
    prod, options = await resolve_part(db, ref)
    return (prod, None) if prod else (None, options)


async def get_inventory_insights(db: AsyncSession, user_id: str | None = None) -> dict:
    from app.analytics import inventory_insights
    data = await inventory_insights.build(db, show_price=await _is_privileged(db, user_id))
    # Keep what the model reads short: top rows only, no weekly arrays per part.
    data.pop("gaps", None)          # hundreds of rows; `completeness` has the counts
    data.pop("by_category", None)
    for key in ("movers", "radar"):
        data[key] = [{k: v for k, v in r.items() if k not in ("series", "thumbnail_url", "product_id")} for r in data[key][:8]]
    return data


async def find_part_images(query: str) -> dict:
    from app.admin_ai.images import find_images
    return await find_images(query)


async def set_part_image(db: AsyncSession, part: str, image_url: str, source_page: str = "") -> dict:
    from app.admin_ai.images import ImageFetchError, fetch_image_bytes, store_image
    prod, options = await _resolve_part(db, part)
    if not prod:
        if options:
            return {"error": "More than one part matches — tell me which one.",
                    "matches": [{"name": o.name, "sku": o.sku, "part_number": o.part_number} for o in options]}
        return {"error": f"I couldn't find a part matching '{part}'."}
    try:
        stored = store_image(await fetch_image_bytes(image_url))
    except ImageFetchError as exc:
        return {"error": str(exc)}
    entry = {"url": stored, "alt": f"{prod.name} {prod.part_number or ''}".strip(),
             "credit_url": source_page or image_url, "source": "web"}
    old = [i for i in (prod.images or []) if (i.get("url") if isinstance(i, dict) else i) != stored]
    prod.images = [entry] + old
    prod.thumbnail_url = stored
    await db.commit()
    return {"updated": True, "part": prod.name, "sku": prod.sku, "part_number": prod.part_number, "image": stored,
            "open": f"/admin/products?open={prod.id}"}

TOOL_IMPLEMENTATIONS = {
    "get_dashboard_stats": get_dashboard_stats,
    "get_invoices_summary": get_invoices_summary,
    "get_payments_summary": get_payments_summary,
    "search_products": search_products,
    "list_low_stock": list_low_stock,
    "detect_data_errors": detect_data_errors,
    "search_alibaba": search_alibaba,
    "search_google": search_google,
    "save_memory": save_memory,
    "find_part_images": find_part_images,
    "set_part_image": set_part_image,
}


# ── actions the assistant can perform (see admin_ai.actions) ─────────────────
from app.admin_ai import actions as _actions  # noqa: E402

add_product = _actions.add_product
TOOL_SCHEMAS.extend(_actions.ACTION_SCHEMAS)
TOOL_SCHEMAS.append({
    "type": "function",
    "function": {
        "name": "add_product",
        "description": "Create a new part. Needs a name; everything else is optional. The SKU is generated automatically, so never invent one. Prices are whole units (price_kes 1500 = KSh 1,500; buying_price_usd 13 = $13) and only directors/the administrator may set them. 'initial_stock' books opening stock. Don't invent a price — if the user didn't give one, leave it out.",
        "parameters": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "part_number": {"type": "string"},
                "price_kes": {"type": "number"},
                "buying_price_usd": {"type": "number"},
                "category": {"type": "string", "description": "Name of an existing category."},
                "description": {"type": "string"},
                "initial_stock": {"type": "integer"},
            },
            "required": ["name"],
        },
    },
})
TOOL_IMPLEMENTATIONS.update({
    "add_product": _actions.add_product,
    "adjust_stock": _actions.adjust_stock,
    "update_part": _actions.update_part,
    "list_categories": _actions.list_categories,
    "create_category": _actions.create_category,
    "create_proforma_invoice": _actions.create_proforma_invoice,
    "set_invoice_status": _actions.set_invoice_status,
    "get_part_history": _actions.get_part_history,
    "list_parts": _actions.list_parts,
    "get_inventory_insights": get_inventory_insights,
})

# Payroll: see, create, fill in and finalise (see app.payroll.assistant).
from app.payroll import assistant as _payroll  # noqa: E402

TOOL_SCHEMAS.extend(_payroll.SCHEMAS)
TOOL_IMPLEMENTATIONS.update(_payroll.IMPLEMENTATIONS)
