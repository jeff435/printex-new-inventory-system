"""The rider portal: a secret link (shown to staff as a QR code) for each bike delivery.

  Staff   GET  /web-orders/{id}/rider-link       - the link and its QR code (created on first use)
          POST /web-orders/{id}/rider-link/reset - a new link; the old one stops working
          GET  /web-orders/{id}/rider-tracking   - who joined, where they are, the trail for the map
  Rider   GET  /public/rider/{token}             - the job (full details only with the rider's key)
          POST /public/rider/{token}/join        - name + phone; returns the key this phone uses from now on
          POST /public/rider/{token}/location    - the rider's position
          POST /public/rider/{token}/action      - picked up / arrived / delivered

The link alone shows nothing about the customer: details, location and actions need the key that the
rider's phone receives when they join. A second person who photographs the QR cannot read the job or move
the order along. The link ends 12 hours after delivery, or when the order is cancelled.
"""
import hashlib
import hmac
import json
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import require_staff
from app.core.exceptions import AppException, NotFoundError, ValidationError
from app.database import get_db

public_router = APIRouter(prefix="/public/rider", tags=["Rider portal"])
staff_router = APIRouter(prefix="/web-orders", tags=["Rider portal"])

TOKEN_OK = re.compile(r"^[A-Za-z0-9_-]{20,64}$")
BASE_OK = re.compile(r"^https?://[A-Za-z0-9.\-]{1,120}(:\d{1,5})?$")
PHONE_OK = re.compile(r"^[0-9+\-()\s]{7,30}$")
LINK_LIFE = timedelta(hours=12)       # how long the link keeps working after delivery
MIN_GAP = timedelta(seconds=2)        # position updates closer together than this are ignored
TRAIL_GAP = timedelta(seconds=10)     # one trail point at most this often
TRAIL_SHOWN = 80


def _clean(value: Optional[str]) -> str:
    return re.sub(r"\s+", " ", value or "").strip()


def _digits(value: str) -> str:
    return re.sub(r"\D", "", value or "")[-9:]


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value) -> Optional[str]:
    return value.isoformat() if value else None


async def _order(db: AsyncSession, token: str):
    """The live bike order behind a link. A wrong, ended or cancelled link all look alike from outside."""
    if not TOKEN_OK.match(token or ""):
        raise NotFoundError("Delivery")
    row = (await db.execute(text("SELECT * FROM web_orders WHERE rider_token = :t"), {"t": token})).first()
    if row is None:
        raise NotFoundError("Delivery")
    m = row._mapping
    ended = m["status"] == "cancelled" or (m["status"] == "delivered" and m["delivered_at"] and _now() - m["delivered_at"] > LINK_LIFE)
    if m["delivery_method"] != "bike" or ended:
        raise AppException(410, "This delivery link has ended.", "LINK_ENDED")
    return m


def _knows(m, key: Optional[str]) -> bool:
    return bool(key and m["rider_key_hash"] and hmac.compare_digest(_hash(key), m["rider_key_hash"]))


def _need_key(m, key: Optional[str]) -> None:
    if not _knows(m, key):
        raise AppException(401, "Please sign in again with your name and phone number.", "RIDER_SIGN_IN")


def _items(m) -> list:
    raw = m["items"]
    return raw if isinstance(raw, list) else json.loads(raw or "[]")


def _step(m) -> str:
    """Where the delivery stands, in the rider's words."""
    status = m["status"]
    if status == "delivered":
        return "done"
    if status == "dispatched":
        return "arrived" if m["rider_arrived_at"] else "on_the_way"
    if status == "packaging":
        return "collect"
    return "waiting"          # the office is still preparing it


# ── The rider ────────────────────────────────────────────────────────────────

class JoinIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=60)
    phone: str = Field(..., min_length=7, max_length=30)


class LocationIn(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    accuracy: Optional[float] = Field(None, ge=0, le=100000)


class ActionIn(BaseModel):
    action: Literal["picked_up", "arrived", "delivered"]


@public_router.get("/{token}")
async def rider_job(token: str, x_rider_key: Optional[str] = Header(None, max_length=100), db: AsyncSession = Depends(get_db)):
    m = await _order(db, token)
    base = {"reference": m["reference"], "joined": m["rider_joined_at"] is not None}
    if not _knows(m, x_rider_key):
        return {**base, "signed_in": False}
    return {
        **base, "signed_in": True, "step": _step(m), "status": m["status"],
        "customer_name": m["customer_name"], "company": m["company"], "phone": m["phone"],
        "address": m["delivery"], "notes": m["notes"], "rider_note": m["rider_note"],
        "rider_name": m["rider_name"], "rider_phone": m["rider_phone"],
        "items": [{"name": i.get("name", ""), "part_number": i.get("part_number"), "quantity": int(i.get("quantity", 1))} for i in _items(m)],
        "dispatched_at": _iso(m["dispatched_at"]), "arrived_at": _iso(m["rider_arrived_at"]), "delivered_at": _iso(m["delivered_at"]),
    }


@public_router.post("/{token}/join")
async def rider_join(token: str, body: JoinIn, db: AsyncSession = Depends(get_db)):
    """The first rider to join gets the job. The same rider (same phone number) can sign in again on another
    phone; anyone else is turned away until the office makes a new link."""
    m = await _order(db, token)
    name, phone = _clean(body.name), _clean(body.phone)
    if len(name) < 2:
        raise ValidationError("Please type your name.")
    if not PHONE_OK.match(phone) or len(_digits(phone)) < 7:
        raise ValidationError("Type a phone number we can call, for example 0712 345 678.")
    if m["status"] == "delivered":
        raise AppException(409, "This parcel has already been delivered.", "DELIVERED")
    if m["rider_joined_at"] and _digits(m["rider_phone"] or "") != _digits(phone):
        raise AppException(409, f"This delivery was already taken by {m['rider_name'] or 'another rider'}. "
                                "Ask the office for a new QR code if that is a mistake.", "TAKEN")
    key = secrets.token_urlsafe(32)
    await db.execute(
        text("UPDATE web_orders SET rider_name = :name, rider_phone = :phone, rider_key_hash = :h, "
             "rider_joined_at = COALESCE(rider_joined_at, now()), updated_at = now() WHERE id = :id"),
        {"name": name, "phone": phone, "h": _hash(key), "id": m["id"]},
    )
    await db.commit()
    return {"key": key}


@public_router.post("/{token}/location")
async def rider_location(token: str, body: LocationIn, x_rider_key: Optional[str] = Header(None, max_length=100),
                         db: AsyncSession = Depends(get_db)):
    m = await _order(db, token)
    _need_key(m, x_rider_key)
    if m["status"] == "delivered":
        return {"ok": True, "stopped": True}
    now = _now()
    if m["rider_seen_at"] and now - m["rider_seen_at"] < MIN_GAP:
        return {"ok": True, "skipped": True}
    await db.execute(
        text("UPDATE web_orders SET rider_lat = :lat, rider_lng = :lng, rider_accuracy = :acc, rider_seen_at = now() WHERE id = :id"),
        {"lat": body.lat, "lng": body.lng, "acc": body.accuracy, "id": m["id"]},
    )
    last = (await db.execute(text("SELECT max(recorded_at) FROM rider_locations WHERE order_id = :id"), {"id": m["id"]})).scalar()
    if last is None or now - last >= TRAIL_GAP:
        await db.execute(
            text("INSERT INTO rider_locations (order_id, lat, lng, accuracy) VALUES (:id, :lat, :lng, :acc)"),
            {"id": m["id"], "lat": body.lat, "lng": body.lng, "acc": body.accuracy},
        )
        if secrets.randbelow(50) == 0:       # now and then, forget trails older than a month
            await db.execute(text("DELETE FROM rider_locations WHERE recorded_at < now() - interval '30 days'"))
    await db.commit()
    return {"ok": True}


@public_router.post("/{token}/action")
async def rider_action(token: str, body: ActionIn, x_rider_key: Optional[str] = Header(None, max_length=100),
                       db: AsyncSession = Depends(get_db)):
    m = await _order(db, token)
    _need_key(m, x_rider_key)
    status = m["status"]
    if body.action == "picked_up":
        if status == "dispatched":
            return {"ok": True}
        if status != "packaging":
            raise AppException(409, "The office is still preparing this order. You can collect it once it is packed.", "NOT_PACKED")
        await db.execute(text("UPDATE web_orders SET status = 'dispatched', dispatched_at = COALESCE(dispatched_at, now()), updated_at = now() "
                              "WHERE id = :id AND status = 'packaging'"), {"id": m["id"]})
    elif body.action == "arrived":
        if status != "dispatched":
            raise AppException(409, "Tap \"I have the parcel\" first.", "NOT_COLLECTED")
        await db.execute(text("UPDATE web_orders SET rider_arrived_at = COALESCE(rider_arrived_at, now()), updated_at = now() WHERE id = :id"),
                         {"id": m["id"]})
    else:
        if status == "delivered":
            return {"ok": True}
        if status != "dispatched":
            raise AppException(409, "Tap \"I have the parcel\" first.", "NOT_COLLECTED")
        await db.execute(text("UPDATE web_orders SET status = 'delivered', delivered_at = now(), updated_at = now() "
                              "WHERE id = :id AND status = 'dispatched'"), {"id": m["id"]})
    await db.commit()
    return {"ok": True}


# ── The office ───────────────────────────────────────────────────────────────

def _qr(url: str) -> dict:
    """The QR code as rows of 0 and 1 (the page draws it, so no picture is fetched from anyone else)."""
    import segno
    code = segno.make(url, error="m", boost_error=False)
    rows = ["".join("1" if cell else "0" for cell in row) for row in code.matrix]
    return {"size": len(rows), "rows": rows}


async def _bike_order(db: AsyncSession, order_id: str):
    try:
        row = (await db.execute(text("SELECT * FROM web_orders WHERE id = CAST(:id AS uuid)"), {"id": order_id})).first()
    except Exception:
        await db.rollback()
        raise NotFoundError("Order")
    if row is None:
        raise NotFoundError("Order")
    if row._mapping["delivery_method"] != "bike":
        raise AppException(409, "This order is not set to go by bike.", "NOT_BIKE")
    return row._mapping


def _link(token: str, base: str) -> str:
    return f"{base}/rider/{token}"


def _check_base(base: str) -> str:
    base = (base or "").strip().rstrip("/")
    if not BASE_OK.match(base):
        raise ValidationError("Could not work out this website's address.")
    return base


@staff_router.get("/{order_id}/rider-link")
async def rider_link(order_id: str, base: str = Query(..., max_length=140), db: AsyncSession = Depends(get_db),
                     _user=Depends(require_staff)):
    base = _check_base(base)
    m = await _bike_order(db, order_id)
    token = m["rider_token"]
    if not token:
        token = secrets.token_urlsafe(24)
        await db.execute(text("UPDATE web_orders SET rider_token = :t WHERE id = :id AND rider_token IS NULL"), {"t": token, "id": m["id"]})
        await db.commit()
        token = (await db.execute(text("SELECT rider_token FROM web_orders WHERE id = :id"), {"id": m["id"]})).scalar()
    url = _link(token, base)
    return {"url": url, "qr": _qr(url), "joined": m["rider_joined_at"] is not None, "rider_name": m["rider_name"] if m["rider_joined_at"] else None}


@staff_router.post("/{order_id}/rider-link/reset")
async def rider_link_reset(order_id: str, base: str = Query(..., max_length=140), db: AsyncSession = Depends(get_db),
                           _user=Depends(require_staff)):
    """A new link and QR code. Whoever had the old one is signed out and their last position is forgotten."""
    base = _check_base(base)
    m = await _bike_order(db, order_id)
    token = secrets.token_urlsafe(24)
    await db.execute(
        text("UPDATE web_orders SET rider_token = :t, rider_key_hash = NULL, rider_joined_at = NULL, rider_arrived_at = NULL, "
             "rider_lat = NULL, rider_lng = NULL, rider_accuracy = NULL, rider_seen_at = NULL, updated_at = now() WHERE id = :id"),
        {"t": token, "id": m["id"]})
    await db.execute(text("DELETE FROM rider_locations WHERE order_id = :id"), {"id": m["id"]})
    await db.commit()
    url = _link(token, base)
    return {"url": url, "qr": _qr(url), "joined": False, "rider_name": None}


class TrailPoint(BaseModel):
    lat: float
    lng: float
    at: str


@staff_router.get("/{order_id}/rider-tracking")
async def rider_tracking(order_id: str, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    m = await _bike_order(db, order_id)
    trail = (await db.execute(
        text("SELECT lat, lng, recorded_at FROM rider_locations WHERE order_id = :id ORDER BY recorded_at DESC LIMIT :n"),
        {"id": m["id"], "n": TRAIL_SHOWN})).all()
    seen = m["rider_seen_at"]
    return {
        "has_link": bool(m["rider_token"]), "joined": m["rider_joined_at"] is not None,
        "rider_name": m["rider_name"], "rider_phone": m["rider_phone"], "step": _step(m), "status": m["status"],
        "joined_at": _iso(m["rider_joined_at"]), "arrived_at": _iso(m["rider_arrived_at"]),
        "lat": m["rider_lat"], "lng": m["rider_lng"], "accuracy": m["rider_accuracy"], "seen_at": _iso(seen),
        "seconds_ago": max(0, int((_now() - seen).total_seconds())) if seen else None,
        "trail": [TrailPoint(lat=r._mapping["lat"], lng=r._mapping["lng"], at=r._mapping["recorded_at"].isoformat()) for r in reversed(trail)],
    }
