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
from datetime import datetime, timedelta, timezone
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, Header, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.deps import require_staff
from app.core.exceptions import NotFoundError, ValidationError, AppException
from app.database import get_db
from app.notifications.service import send_email
from app.public_catalogue.customer_accounts import customer_for
from app.public_catalogue.order_messages import auto_send_ref, schedule_auto, STATUS_KIND
from app.products.models import Product, ProductStatus
from sqlalchemy import select

public_router = APIRouter(prefix="/public", tags=["Public orders"])
staff_router = APIRouter(prefix="/web-orders", tags=["Website orders"])

MAX_LINES = 40
MAX_QTY = 9999
PER_HOUR = 6                      # orders one phone number or email may place per hour
STATUSES = ("new", "created", "packaging", "dispatched", "delivered", "cancelled", "contacted", "quoted", "closed")
_PHONE_OK = re.compile(r"^[0-9+\-()\s]{7,30}$")
_KE_PHONE = re.compile(r"^(?:\+?254|0)?[17]\d{8}$")
_INTL_PHONE = re.compile(r"^\+[1-9]\d{7,14}$")


def phone_valid(value: str) -> bool:
    """A real Kenyan mobile number (0712 345 678, +254 712 345 678, 712345678) or an international one starting with +."""
    p = re.sub(r"[\s\-()]", "", value or "")
    return bool(_KE_PHONE.match(p) or _INTL_PHONE.match(p))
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
    delivery_county: Optional[str] = Field(None, max_length=60)      # for example Nairobi, Kiambu
    delivery_city: Optional[str] = Field(None, max_length=80)        # town or city
    delivery_area: Optional[str] = Field(None, max_length=120)       # estate or neighbourhood
    delivery_landmark: Optional[str] = Field(None, max_length=200)   # near ...
    delivery_lat: Optional[float] = Field(None, ge=-90, le=90)
    delivery_lng: Optional[float] = Field(None, ge=-180, le=180)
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
    delivery_county: Optional[str] = None
    delivery_city: Optional[str] = None
    delivery_area: Optional[str] = None
    delivery_landmark: Optional[str] = None
    delivery_lat: Optional[float] = None
    delivery_lng: Optional[float] = None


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
    paid_amount: Optional[int] = None          # cents, as the rider recorded it
    paid_method: Optional[str] = None
    paid_note: Optional[str] = None
    paid_at: Optional[str] = None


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


def _receipt_html(r: OrderReceipt, heading: str, method: str = "pickup", for_customer: bool = False) -> str:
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
            ("Company", r.company), ("County", r.delivery_county), ("Town / city", r.delivery_city),
            ("Area", r.delivery_area), ("Landmark", r.delivery_landmark), ("Delivery", r.delivery), ("Notes", r.notes),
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
        f"{_pay_note(method) if for_customer else ''}"
        "<p style='color:#888;font-size:12px;margin-top:20px'>This is an order request, not an invoice. "
        "Printex Engineers will confirm availability and send a priced proforma invoice.</p></div>"
    )


def _pay_note(method: str) -> str:
    """What the customer needs to know about paying: there is no online payment, they pay on delivery."""
    how = ("Pay the rider when the parcel reaches you, in cash or by M-Pesa. The rider will confirm on their phone the amount you paid."
           if method == "bike" else "Pay when you collect your parts from Printex Engineers.")
    return (
        "<div style='background:#fff7ed;border:1px solid #fed7aa;border-radius:10px;padding:12px 14px;margin-top:16px;font-size:14px;color:#7c2d12'>"
        "<strong>How payment works</strong><br>"
        "Your products are handed over once the payment is made. We do not ask for any money online. "
        f"{html.escape(how)}</div>"
    )


async def _notify(r: OrderReceipt, method: str = "pickup") -> None:
    """Email staff (and the customer, if they gave an address). Never raises: the order
    is already saved, and a mail hiccup must not turn into a failed order."""
    try:
        if settings.ORDER_NOTIFY_EMAIL:
            await send_email(settings.ORDER_NOTIFY_EMAIL, f"New website order {r.reference}",
                             _receipt_html(r, "New website order", method))
        # The customer's own email ("Order received", with the receipt attached) is sent by order_messages.
        if r.email:
            await auto_send_ref(r.reference, "received")
    except Exception as exc:  # noqa: BLE001
        print(f"[web-orders] email failed for {r.reference}: {type(exc).__name__}")


@public_router.post("/orders", response_model=OrderReceipt, status_code=201)
async def place_order(body: OrderIn, x_customer_key: Optional[str] = Header(None, max_length=100),
                      db: AsyncSession = Depends(get_db)):
    # A bot filled the hidden field a person never sees. Store nothing.
    if body.website:
        raise AppException(400, "Could not place the order.", "REJECTED")

    name = _clean(body.customer_name)
    phone = _clean(body.phone)
    email = _clean(body.email)
    signed_in = None
    if x_customer_key:
        try:
            signed_in = await customer_for(db, x_customer_key)
        except Exception:  # noqa: BLE001 - accounts not ready yet: the order is taken as a guest order
            await db.rollback()
    if signed_in is not None and not email:
        email = signed_in["email"]
    if not name or len(name) < 2:
        raise ValidationError("Please enter your name.")
    if not phone or not _PHONE_OK.match(phone) or not phone_valid(phone):
        raise ValidationError("Enter a valid phone number we can call and WhatsApp, for example 0712 345 678.")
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

    county, city = _clean(body.delivery_county), _clean(body.delivery_city)
    area, landmark = _clean(body.delivery_area), _clean(body.delivery_landmark)
    lat, lng = body.delivery_lat, body.delivery_lng
    if (lat is None) != (lng is None):
        lat = lng = None
    street = _clean(body.delivery)
    # One readable line for the office, the receipt and old screens: street, area, city, county.
    parts = []
    for piece in (street, area, city, county):
        if piece and piece.lower() not in [p.lower() for p in parts]:
            parts.append(piece)
    delivery_line = (", ".join(parts))[:300] or None
    base = {"name": name, "phone": phone, "email": email, "company": _clean(body.company),
            "delivery": delivery_line, "notes": _clean(body.notes), "items": json.dumps(items),
            "method": body.delivery_method or "pickup"}
    extra = {"county": county, "city": city, "area": area, "landmark": landmark, "lat": lat, "lng": lng}

    row = None
    for _ in range(5):                       # a clash on the random tail is astronomically rare
        reference = _reference()
        try:
            try:
                row = (await db.execute(
                    text("INSERT INTO web_orders (reference, customer_name, phone, email, company, delivery, notes, items, "
                         "delivery_method, delivery_county, delivery_city, delivery_area, delivery_landmark, delivery_lat, delivery_lng) "
                         "VALUES (:ref, :name, :phone, :email, :company, :delivery, :notes, CAST(:items AS jsonb), :method, "
                         ":county, :city, :area, :landmark, :lat, :lng) RETURNING created_at"),
                    {"ref": reference, **base, **extra},
                )).first()
            except ProgrammingError:
                # The new columns are not there yet (the database is still updating): save without them.
                await db.rollback()
                row = (await db.execute(
                    text("INSERT INTO web_orders (reference, customer_name, phone, email, company, delivery, notes, items, delivery_method) "
                         "VALUES (:ref, :name, :phone, :email, :company, :delivery, :notes, CAST(:items AS jsonb), :method) "
                         "RETURNING created_at"),
                    {"ref": reference, **base},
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
        company=_clean(body.company), delivery=delivery_line, notes=_clean(body.notes),
        items=[OrderLineOut(name=i["name"], part_number=i["part_number"], quantity=i["quantity"]) for i in items],
        delivery_county=county, delivery_city=city, delivery_area=area, delivery_landmark=landmark,
        delivery_lat=lat, delivery_lng=lng,
    )
    if signed_in is not None:                # remember whose order it is (best effort: never fails the order)
        try:
            await db.execute(text("UPDATE web_orders SET account_id = :c WHERE reference = :r"),
                             {"c": signed_in["id"], "r": reference})
            await db.commit()
        except Exception:  # noqa: BLE001
            await db.rollback()
    asyncio.create_task(_notify(receipt, body.delivery_method or "pickup"))
    return receipt


async def send_payment_receipt(order: dict) -> None:
    """After the rider hands the parcel over: tell the customer what was paid. Never raises."""
    try:
        email = order.get("email")
        if not email:
            return
        e = html.escape
        cents = order.get("paid_amount")
        method = {"cash": "Cash", "mpesa": "M-Pesa", "not_paid": "Not paid yet"}.get(order.get("paid_method") or "", "")
        if cents is None:
            paid_line = "Your parcel was delivered."
        elif order.get("paid_method") == "not_paid":
            paid_line = "Your parcel was delivered. No payment has been recorded yet. Please call us to settle it."
        else:
            paid_line = f"Payment received: <strong>KES {cents / 100:,.2f}</strong> ({e(method)})."
        body = (
            "<div style='font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px'>"
            "<h2 style='color:#ff3d00;margin:0 0 4px'>Thank you for your order</h2>"
            f"<p style='margin:0 0 12px;color:#555'>Order reference <strong>{e(order['reference'])}</strong></p>"
            f"<p style='font-size:15px'>{paid_line}</p>"
            "<p style='color:#888;font-size:12px;margin-top:20px'>Printex Engineers. If anything looks wrong, reply to this email or call us.</p></div>"
        )
        await send_email(email, f"Receipt for your Printex order {order['reference']}", body)
    except Exception as exc:  # noqa: BLE001
        print(f"[web-orders] receipt email failed: {type(exc).__name__}")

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
        delivery_county=m.get("delivery_county"), delivery_city=m.get("delivery_city"),
        delivery_area=m.get("delivery_area"), delivery_landmark=m.get("delivery_landmark"),
        delivery_lat=m.get("delivery_lat"), delivery_lng=m.get("delivery_lng"),
        paid_amount=m.get("paid_amount"), paid_method=m.get("paid_method"), paid_note=m.get("paid_note"),
        paid_at=m["paid_at"].isoformat() if m.get("paid_at") else None,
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
    if body.status and body.status in STATUS_KIND:     # each step emails the customer once, on its own
        schedule_auto(str(row._mapping["id"]), STATUS_KIND[body.status])
    return _out(row)


# ── Visitor analytics for the Sales website ──────────────────────────────────────────────────────

class EventIn(BaseModel):
    kind: Literal["view", "part", "search", "scan", "add"]
    path: Optional[str] = Field(None, max_length=200)
    term: Optional[str] = Field(None, max_length=100)
    slug: Optional[str] = Field(None, max_length=200)
    results: Optional[int] = Field(None, ge=0, le=100000)


@public_router.post("/events", status_code=201)
async def record_event(body: EventIn, db: AsyncSession = Depends(get_db)):
    """The Sales website reports what visitors do (never who they are). Failing to record must never
    break the website, so any database trouble is swallowed."""
    try:
        await db.execute(
            text("INSERT INTO site_events (kind, path, term, slug, results) VALUES (:kind, :path, :term, :slug, :results)"),
            {"kind": body.kind, "path": _clean(body.path), "term": (_clean(body.term) or "").lower() or None,
             "slug": _clean(body.slug), "results": body.results},
        )
        await db.commit()
    except Exception:
        await db.rollback()
    return {"ok": True}


@staff_router.get("/analytics")
async def web_analytics(
    days: int = Query(14, ge=7, le=90),
    db: AsyncSession = Depends(get_db),
    _user=Depends(require_staff),
):
    """Numbers for the Sales website tab: visits and orders per day, the most viewed parts, what people
    search for and the searches that found nothing (parts worth stocking or naming better)."""
    nairobi = timezone(timedelta(hours=3))
    today = datetime.now(nairobi).date()
    first = today - timedelta(days=days - 1)
    since = "now() - make_interval(days => :days)"

    async def rows(sql: str, **params):
        return (await db.execute(text(sql), {"days": days, **params})).all()

    ev = await rows(
        "SELECT (created_at AT TIME ZONE 'Africa/Nairobi')::date AS d, "
        "count(*) FILTER (WHERE kind = 'view') AS views, count(*) FILTER (WHERE kind = 'search') AS searches "
        f"FROM site_events WHERE created_at >= {since} GROUP BY d")
    od = await rows(
        "SELECT (created_at AT TIME ZONE 'Africa/Nairobi')::date AS d, count(*) AS n "
        f"FROM web_orders WHERE created_at >= {since} GROUP BY d")
    ev_by = {r._mapping["d"]: r._mapping for r in ev}
    od_by = {r._mapping["d"]: int(r._mapping["n"]) for r in od}
    daily = []
    for i in range(days):
        d = first + timedelta(days=i)
        e = ev_by.get(d)
        daily.append({"date": d.isoformat(), "views": int(e["views"]) if e else 0,
                      "searches": int(e["searches"]) if e else 0, "orders": od_by.get(d, 0)})

    totals = (await rows(
        "SELECT count(*) FILTER (WHERE kind = 'view') AS views, count(*) FILTER (WHERE kind = 'part') AS part_views, "
        "count(*) FILTER (WHERE kind = 'search') AS searches, count(*) FILTER (WHERE kind = 'scan') AS scans, "
        f"count(*) FILTER (WHERE kind = 'add') AS adds FROM site_events WHERE created_at >= {since}"))[0]._mapping
    prev_views = (await rows(
        "SELECT count(*) AS n FROM site_events WHERE kind = 'view' "
        f"AND created_at >= now() - make_interval(days => :days2) AND created_at < {since}", days2=days * 2))[0]._mapping["n"]
    orders_n = (await rows(f"SELECT count(*) AS n FROM web_orders WHERE created_at >= {since}"))[0]._mapping["n"]
    by_status = {r._mapping["status"]: int(r._mapping["n"]) for r in await rows(
        "SELECT status, count(*) AS n FROM web_orders GROUP BY status")}

    top_parts = [{"slug": r._mapping["slug"], "name": r._mapping["name"] or r._mapping["slug"], "views": int(r._mapping["c"])}
                 for r in await rows(
        "SELECT e.slug, p.name, count(*) AS c FROM site_events e LEFT JOIN products p ON p.slug = e.slug "
        f"WHERE e.kind = 'part' AND e.slug IS NOT NULL AND e.created_at >= {since} "
        "GROUP BY e.slug, p.name ORDER BY c DESC, e.slug LIMIT 8")]
    top_searches = [{"term": r._mapping["term"], "count": int(r._mapping["c"]), "results": int(r._mapping["avg_results"] or 0)}
                    for r in await rows(
        "SELECT term, count(*) AS c, round(avg(results)) AS avg_results FROM site_events "
        f"WHERE kind = 'search' AND term IS NOT NULL AND created_at >= {since} GROUP BY term ORDER BY c DESC, term LIMIT 8")]
    no_results = [{"term": r._mapping["term"], "count": int(r._mapping["c"])}
                  for r in await rows(
        "SELECT term, count(*) AS c FROM site_events "
        f"WHERE kind = 'search' AND term IS NOT NULL AND results = 0 AND created_at >= {since} "
        "GROUP BY term ORDER BY c DESC, term LIMIT 8")]

    return {
        "days": days,
        "totals": {"views": int(totals["views"]), "views_before": int(prev_views), "part_views": int(totals["part_views"]),
                   "searches": int(totals["searches"]), "scans": int(totals["scans"]), "adds": int(totals["adds"]),
                   "orders": int(orders_n)},
        "daily": daily, "top_parts": top_parts, "top_searches": top_searches, "no_results": no_results,
        "by_status": by_status,
    }

# ── Riders: the people who deliver website orders ────────────────────────────────────────────────

class RiderIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    phone: str = Field(..., min_length=7, max_length=30)


@staff_router.get("/riders")
async def list_riders(db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    rows = (await db.execute(text("SELECT id, name, phone FROM riders ORDER BY lower(name) LIMIT 200"))).all()
    return [{"id": str(r._mapping["id"]), "name": r._mapping["name"], "phone": r._mapping["phone"]} for r in rows]


@staff_router.post("/riders", status_code=201)
async def add_rider(body: RiderIn, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    row = (await db.execute(
        text("INSERT INTO riders (name, phone) VALUES (:name, :phone) RETURNING id, name, phone"),
        {"name": body.name.strip(), "phone": body.phone.strip()},
    )).first()
    await db.commit()
    return {"id": str(row._mapping["id"]), "name": row._mapping["name"], "phone": row._mapping["phone"]}


@staff_router.delete("/riders/{rider_id}", status_code=204)
async def remove_rider(rider_id: str, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    try:
        done = (await db.execute(text("DELETE FROM riders WHERE id = CAST(:id AS uuid) RETURNING id"), {"id": rider_id})).first()
    except Exception:
        await db.rollback()
        raise NotFoundError("Rider")
    if done is None:
        raise NotFoundError("Rider")
    await db.commit()
    return Response(status_code=204)