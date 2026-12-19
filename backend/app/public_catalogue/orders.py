"""Orders placed on the public Printex Sales website, and the staff view of them.

  POST /public/orders        - anyone; the website's checkout. No prices are involved:
                               the customer lists parts and quantities, staff price it.
  GET  /web-orders           - staff only; newest first.
  PATCH /web-orders/{id}     - staff only; move an order along (new -> contacted ...).

The public endpoint is the only write open to the internet, so it is deliberately
strict: every field is length-limited, quantities are bounded, parts are looked up by
slug on the server (a made-up part is dropped, never trusted), a hidden "website"
field catches simple bots, and one phone number / email may place only a handful of
orders an hour.
"""
import asyncio
import html
import json
import re
import secrets
from datetime import datetime, timezone
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.deps import require_staff
from app.core.exceptions import NotFoundError, ValidationError, AppException
from app.database import get_db
from app.notifications.service import send_email
from app.products.models import Product, ProductStatus
from sqlalchemy import select

public_router = APIRouter(prefix="/public", tags=["Public orders"])
staff_router = APIRouter(prefix="/web-orders", tags=["Website orders"])

MAX_LINES = 40
MAX_QTY = 9999
PER_HOUR = 6                      # orders one phone number or email may place per hour
STATUSES = ("new", "created", "packaging", "dispatched", "delivered", "cancelled", "contacted", "quoted", "closed")
_PHONE_OK = re.compile(r"^[0-9+\-()\s]{7,30}$")
_EMAIL_OK = re.compile(r"^[^@\s]{1,100}@[^@\s]{1,100}\.[^@\s]{2,}$")


class OrderLineIn(BaseModel):
    slug: str = Field(..., min_length=1, max_length=200)
    quantity: int = Field(1, ge=1, le=MAX_QTY)


class OrderIn(BaseModel):
    customer_name: str = Field(..., min_length=2, max_length=120)
    phone: str = Field(..., min_length=7, max_length=30)
    email: Optional[str] = Field(None, max_length=200)
    company: Optional[str] = Field(None, max_length=160)
    delivery: Optional[str] = Field(None, max_length=300)
    notes: Optional[str] = Field(None, max_length=1000)
    delivery_method: Optional[Literal["pickup", "bike"]] = "pickup"
    items: List[OrderLineIn] = Field(..., min_length=1, max_length=MAX_LINES)
    website: Optional[str] = Field(None, max_length=200)   # honeypot: humans leave it empty


class OrderLineOut(BaseModel):
    name: str
    part_number: Optional[str] = None
    quantity: int


class OrderReceipt(BaseModel):
    reference: str
    created_at: str
    customer_name: str
    phone: str
    email: Optional[str] = None
    company: Optional[str] = None
    delivery: Optional[str] = None
    notes: Optional[str] = None
    items: List[OrderLineOut]


class WebOrderOut(OrderReceipt):
    id: str
    status: str
    delivery_method: str = "pickup"
    claimed_by: Optional[str] = None
    rider_name: Optional[str] = None
    rider_phone: Optional[str] = None
    rider_note: Optional[str] = None
    dispatched_at: Optional[str] = None
    delivered_at: Optional[str] = None


class StatusIn(BaseModel):
    status: Optional[Literal["new", "created", "packaging", "dispatched", "delivered", "cancelled"]] = None
    delivery_method: Optional[Literal["pickup", "bike"]] = None
    rider_name: Optional[str] = Field(None, max_length=120)
    rider_phone: Optional[str] = Field(None, max_length=30)
    rider_note: Optional[str] = Field(None, max_length=500)


def _clean(value: Optional[str]) -> Optional[str]:
    value = re.sub(r"\s+", " ", (value or "")).strip()
    return value or None


def _reference() -> str:
    """WEB-YYMMDD-XXXX. The letters come from secrets, so a reference cannot be guessed."""
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    tail = "".join(secrets.choice(alphabet) for _ in range(4))
    return f"WEB-{datetime.now(timezone.utc):%y%m%d}-{tail}"


def _receipt_html(r: OrderReceipt, heading: str) -> str:
    """The order as an HTML email. Every customer-supplied value is escaped."""
    e = html.escape
    rows = "".join(
        f"<tr><td style='padding:6px 8px;border-bottom:1px solid #eee'>{e(i.name)}"
        f"{'<br><span style=color:#888;font-size:12px>' + e(i.part_number) + '</span>' if i.part_number else ''}</td>"
        f"<td style='padding:6px 8px;border-bottom:1px solid #eee;text-align:right'>{i.quantity}</td></tr>"
        for i in r.items
    )
    extra = "".join(
        f"<p style='margin:4px 0'><strong>{label}:</strong> {e(val)}</p>"
        for label, val in (
            ("Name", r.customer_name), ("Phone", r.phone), ("Email", r.email),
            ("Company", r.company), ("Delivery", r.delivery), ("Notes", r.notes),
        ) if val
    )
    return (
        "<div style='font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px'>"
        f"<h2 style='color:#ff3d00;margin:0 0 4px'>{e(heading)}</h2>"
        f"<p style='margin:0 0 16px;color:#555'>Order reference <strong>{e(r.reference)}</strong></p>"
        f"{extra}"
        "<table style='width:100%;border-collapse:collapse;margin-top:16px;font-size:14px'>"
        "<tr><th style='text-align:left;padding:6px 8px;border-bottom:2px solid #222'>Part</th>"
        "<th style='text-align:right;padding:6px 8px;border-bottom:2px solid #222'>Qty</th></tr>"
        f"{rows}</table>"
        "<p style='color:#888;font-size:12px;margin-top:20px'>This is an order request, not an invoice. "
        "Printex Engineers will confirm availability and send a priced proforma invoice.</p></div>"
    )


async def _notify(r: OrderReceipt) -> None:
    """Email staff (and the customer, if they gave an address). Never raises: the order
    is already saved, and a mail hiccup must not turn into a failed order."""
    try:
        if settings.ORDER_NOTIFY_EMAIL:
            await send_email(settings.ORDER_NOTIFY_EMAIL, f"New website order {r.reference}",
                             _receipt_html(r, "New website order"))
        if r.email:
            await send_email(r.email, f"Your Printex order {r.reference}",
                             _receipt_html(r, "We have received your order"))
    except Exception as exc:  # noqa: BLE001
        print(f"[web-orders] email failed for {r.reference}: {type(exc).__name__}")


@public_router.post("/orders", response_model=OrderReceipt, status_code=201)
async def place_order(body: OrderIn, db: AsyncSession = Depends(get_db)):
    # A bot filled the hidden field a person never sees. Store nothing.
    if body.website:
        raise AppException(400, "Could not place the order.", "REJECTED")

    name = _clean(body.customer_name)
    phone = _clean(body.phone)
    email = _clean(body.email)
    if not name or len(name) < 2:
        raise ValidationError("Please enter your name.")
    if not phone or not _PHONE_OK.match(phone):
        raise ValidationError("Enter a phone number we can call, for example 0712 345 678.")
    if email and not _EMAIL_OK.match(email):
        raise ValidationError("That email address does not look right. Check it, or leave it blank.")

    # One phone / email may only place a few orders an hour.
    recent = (await db.execute(
        text("SELECT count(*) FROM web_orders WHERE created_at > now() - interval '1 hour' "
             "AND (phone = :phone OR (CAST(:email AS text) IS NOT NULL AND lower(email) = lower(CAST(:email AS text))))"),
        {"phone": phone, "email": email},
    )).scalar() or 0
    if recent >= PER_HOUR:
        raise AppException(429, "You have placed several orders in the last hour. "
                                "Please call us if you need to add more.", "RATE_LIMITED")

    # Merge duplicate lines, then look the parts up on the server. Anything unknown or
    # no longer sold is dropped rather than trusted.
    wanted: dict = {}
    for line in body.items:
        slug = line.slug.strip()
        wanted[slug] = min(MAX_QTY, wanted.get(slug, 0) + line.quantity)
    products = (await db.execute(
        select(Product).where(Product.slug.in_(list(wanted)), Product.status == ProductStatus.ACTIVE)
    )).scalars().all()
    if not products:
        raise ValidationError("None of those parts are available any more. Refresh the page and try again.")
    items = [
        {"slug": p.slug, "name": p.name, "part_number": p.part_number, "quantity": wanted[p.slug]}
        for p in products
    ]

    row = None
    for _ in range(5):                       # a clash on the random tail is astronomically rare
        reference = _reference()
        try:
            row = (await db.execute(
                text("INSERT INTO web_orders (reference, customer_name, phone, email, company, delivery, notes, items, delivery_method) "
                     "VALUES (:ref, :name, :phone, :email, :company, :delivery, :notes, CAST(:items AS jsonb), :method) "
                     "RETURNING created_at"),
                {"ref": reference, "name": name, "phone": phone, "email": email,
                 "company": _clean(body.company), "delivery": _clean(body.delivery),
                 "notes": _clean(body.notes), "items": json.dumps(items),
                 "method": body.delivery_method or "pickup"},
            )).first()
            await db.commit()
            break
        except IntegrityError:
            await db.rollback()
    if row is None:
        raise AppException(503, "We could not save your order just now. Please try again.", "TRY_AGAIN")

    receipt = OrderReceipt(
        reference=reference, created_at=row[0].isoformat(),
        customer_name=name, phone=phone, email=email,
        company=_clean(body.company), delivery=_clean(body.delivery), notes=_clean(body.notes),
        items=[OrderLineOut(name=i["name"], part_number=i["part_number"], quantity=i["quantity"]) for i in items],
    )
    asyncio.create_task(_notify(receipt))
    return receipt


class TrackIn(BaseModel):
    reference: str = Field(..., min_length=6, max_length=30)
    phone: str = Field(..., min_length=7, max_length=30)


class TrackOut(BaseModel):
    reference: str
    status: str
    delivery_method: str = "pickup"
    claimed_by: Optional[str] = None
    rider_name: Optional[str] = None
    rider_phone: Optional[str] = None
    created_at: str
    updated_at: str
    items: List[OrderLineOut]


def _digits_tail(value: str) -> str:
    """The last nine digits of a phone number, so 0712 345 678 and +254 712 345 678 match."""
    return re.sub(r"\D", "", value or "")[-9:]


@public_router.post("/orders/track", response_model=TrackOut)
async def track_order(body: TrackIn, db: AsyncSession = Depends(get_db)):
    """Where is my order? Needs the reference AND the phone number used, so one cannot be
    read by guessing a reference. Both mismatches give the same answer."""
    ref = re.sub(r"\s+", "", body.reference).upper()
    tail = _digits_tail(body.phone)
    row = (await db.execute(
        text("SELECT reference, status, created_at, updated_at, items, phone, delivery_method, claimed_by, rider_name, rider_phone "
             "FROM web_orders WHERE reference = :ref"),
        {"ref": ref},
    )).first()
    if row is None or len(tail) < 7 or _digits_tail(row._mapping["phone"]) != tail:
        raise NotFoundError("Order")
    m = row._mapping
    raw = m["items"]
    items = raw if isinstance(raw, list) else json.loads(raw or "[]")
    return TrackOut(
        reference=m["reference"], status=m["status"], delivery_method=m["delivery_method"],
        claimed_by=m["claimed_by"], rider_name=m["rider_name"], rider_phone=m["rider_phone"],
        created_at=m["created_at"].isoformat(), updated_at=(m["updated_at"] or m["created_at"]).isoformat(),
        items=[OrderLineOut(name=i.get("name", ""), part_number=i.get("part_number"),
                            quantity=int(i.get("quantity", 1))) for i in items],
    )


def _out(row) -> WebOrderOut:
    m = row._mapping
    raw = m["items"]
    items = raw if isinstance(raw, list) else json.loads(raw or "[]")
    return WebOrderOut(
        id=str(m["id"]), reference=m["reference"], status=m["status"], delivery_method=m["delivery_method"],
        claimed_by=m["claimed_by"], rider_name=m["rider_name"], rider_phone=m["rider_phone"], rider_note=m["rider_note"],
        dispatched_at=m["dispatched_at"].isoformat() if m["dispatched_at"] else None,
        delivered_at=m["delivered_at"].isoformat() if m["delivered_at"] else None,
        created_at=m["created_at"].isoformat(), customer_name=m["customer_name"],
        phone=m["phone"], email=m["email"], company=m["company"],
        delivery=m["delivery"], notes=m["notes"],
        items=[OrderLineOut(name=i.get("name", ""), part_number=i.get("part_number"),
                            quantity=int(i.get("quantity", 1))) for i in items],
    )


@staff_router.get("", response_model=List[WebOrderOut])
async def list_web_orders(
    status: Optional[str] = Query(None, max_length=20),
    limit: int = Query(100, ge=1, le=300),
    db: AsyncSession = Depends(get_db),
    _user=Depends(require_staff),
):
    if status and status not in STATUSES:
        raise ValidationError("Unknown status.")
    sql = "SELECT * FROM web_orders" + (" WHERE status = :status" if status else "") + \
          " ORDER BY created_at DESC LIMIT :limit"
    params = {"limit": limit, **({"status": status} if status else {})}
    rows = (await db.execute(text(sql), params)).all()
    return [_out(r) for r in rows]


@staff_router.get("/summary")
async def web_orders_summary(
    db: AsyncSession = Depends(get_db),
    _user=Depends(require_staff),
):
    """Orders still waiting for someone to tap "Create order". Every admin screen polls this to show a
    badge and a notification; once one person creates the order it drops out of everyone's list."""
    rows = (await db.execute(text(
        "SELECT id, reference, customer_name, delivery_method, created_at FROM web_orders "
        "WHERE status = 'new' ORDER BY created_at DESC LIMIT 5"
    ))).all()
    total = (await db.execute(text("SELECT count(*) FROM web_orders WHERE status = 'new'"))).scalar() or 0
    return {
        "new": int(total),
        "latest_at": rows[0]._mapping["created_at"].isoformat() if rows else None,
        "orders": [
            {"id": str(r._mapping["id"]), "reference": r._mapping["reference"], "customer_name": r._mapping["customer_name"],
             "delivery_method": r._mapping["delivery_method"], "created_at": r._mapping["created_at"].isoformat()}
            for r in rows
        ],
    }


@staff_router.patch("/{order_id}", response_model=WebOrderOut)
async def set_web_order_status(
    order_id: str, body: StatusIn,
    db: AsyncSession = Depends(get_db),
    user=Depends(require_staff),
):
    """Move an order along, or record how it is being delivered. "Create order" claims a new order for
    the person who tapped it; if someone else got there first they simply see that person's name."""
    who = (getattr(user, "full_name", None) or "Staff")[:120]
    try:
        if body.status == "created":
            row = (await db.execute(
                text("UPDATE web_orders SET status = 'created', claimed_by = :who, updated_at = now() "
                     "WHERE id = CAST(:id AS uuid) AND status = 'new' RETURNING *"),
                {"who": who, "id": order_id},
            )).first()
            if row is None:   # already created by someone else (or not new): return it unchanged
                row = (await db.execute(text("SELECT * FROM web_orders WHERE id = CAST(:id AS uuid)"), {"id": order_id})).first()
        else:
            sets, params = ["updated_at = now()"], {"id": order_id}
            if body.status:
                sets.append("status = :status")
                params["status"] = body.status
                if body.status == "dispatched":
                    sets.append("dispatched_at = now()")
                if body.status == "delivered":
                    sets.append("delivered_at = now()")
            for column in ("delivery_method", "rider_name", "rider_phone", "rider_note"):
                value = getattr(body, column)
                if value is not None:
                    sets.append(f"{column} = :{column}")
                    params[column] = _clean(value) if column != "delivery_method" else value
            row = (await db.execute(
                text(f"UPDATE web_orders SET {', '.join(sets)} WHERE id = CAST(:id AS uuid) RETURNING *"), params,
            )).first()
    except Exception:  # a malformed id is a 404, not a 500
        await db.rollback()
        raise NotFoundError("Order")
    if row is None:
        raise NotFoundError("Order")
    await db.commit()
    return _out(row)