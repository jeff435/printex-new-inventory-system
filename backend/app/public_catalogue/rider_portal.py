"""The riders portal: one QR code for every rider, a rider account, and the deliveries the office hands out.

  Anyone (the rider)  POST /public/riders/register  - name, phone and a 4-digit PIN: creates the account
                      POST /public/riders/signin    - phone + PIN (another phone, or after clearing the browser)
                      GET  /public/riders/me        - the rider and the deliveries assigned to their phone number
                      POST /public/riders/location  - the rider's position (the office follows it on a map)
                      POST /public/riders/jobs/{id}/action - collected / arrived / delivered
  Staff               GET  /web-orders/riders/portal-link  - the address and QR code every rider scans (no order needed)
                      GET  /web-orders/riders/status       - who has an account, who is online, who is busy
                      POST /web-orders/riders/{id}/reset-access - forgotten PIN or lost phone: the rider registers again
                      GET  /web-orders/{id}/rider-tracking - where the rider of one delivery is, and the route so far

How a job reaches a rider: the secretary picks the rider on the order (that stores the rider's phone on the order).
The rider's page lists every live bike order whose rider phone matches their account. No order is needed for
the rider to sign up or to share a location.

Privacy: the QR code only opens a sign-in page. Customer names, phone numbers and addresses are sent only to a
signed-in rider and only for deliveries assigned to that rider. The rider's key is stored hashed; the PIN is stored
salted and slow-hashed; five wrong PINs lock sign-in for 15 minutes.
"""
import asyncio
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
from sqlalchemy.exc import IntegrityError, ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import require_staff
from app.core.exceptions import AppException, NotFoundError, ValidationError
from app.database import get_db
from app.public_catalogue.order_messages import schedule_auto

public_router = APIRouter(prefix="/public/riders", tags=["Riders portal"])
staff_router = APIRouter(prefix="/web-orders", tags=["Riders portal"])

BASE_OK = re.compile(r"^https?://[A-Za-z0-9.\-]{1,120}(:\d{1,5})?$")
PHONE_OK = re.compile(r"^[0-9+\-()\s]{7,30}$")
PIN_OK = re.compile(r"^\d{4}$")
LIVE = ("created", "contacted", "quoted", "packaging", "dispatched")   # a delivery the rider still has to do
DONE_SHOWN = timedelta(hours=12)      # a delivered parcel stays on the rider's list this long
MIN_GAP = timedelta(seconds=2)        # position updates closer together than this are ignored
TRAIL_GAP = timedelta(seconds=10)     # one trail point at most this often
TRAIL_SHOWN = 80
ONLINE_WITHIN = 90                    # seconds since the last position for "online"
MAX_FAILS = 5
LOCK_FOR = timedelta(minutes=15)
SIGNUPS_PER_HOUR = 40                 # a stranger cannot fill the riders list with accounts
OPENED_EVERY = timedelta(minutes=30)  # "came back" is written to the access record at most this often per rider
LOG_KEPT = timedelta(days=90)
PIN_ROUNDS = 60_000


def _clean(value: Optional[str]) -> str:
    return re.sub(r"\s+", " ", value or "").strip()


def _digits(value: Optional[str]) -> str:
    """The last nine digits of a phone number, so 0712 345 678 and +254 712 345 678 match."""
    return re.sub(r"\D", "", value or "")[-9:]


def _hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def _pin_hash(pin: str, salt: Optional[str] = None) -> str:
    salt = salt or secrets.token_hex(8)
    return f"{salt}${hashlib.pbkdf2_hmac('sha256', pin.encode(), salt.encode(), PIN_ROUNDS).hex()}"


def _pin_ok(pin: str, stored: Optional[str]) -> bool:
    salt = (stored or "").partition("$")[0]
    return bool(stored) and hmac.compare_digest(_pin_hash(pin, salt or "-"), stored or "")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _agent(ua: Optional[str]) -> dict:
    """What the rider is using, from the browser's own description: a phone, a tablet or a computer."""
    ua = (ua or "")[:500]
    tablet = "iPad" in ua or ("Android" in ua and "Mobile" not in ua)
    phone = not tablet and bool(re.search(r"iPhone|iPod|Android|Mobile|Windows Phone", ua))
    device = "unknown" if not ua else "tablet" if tablet else "phone" if phone else "computer"
    if "Android" in ua:
        platform = "Android"
    elif re.search(r"iPhone|iPad|iPod", ua):
        platform = "iPhone/iPad"
    elif "Windows" in ua:
        platform = "Windows"
    elif "Macintosh" in ua:
        platform = "Mac"
    elif "CrOS" in ua:
        platform = "ChromeOS"
    elif "Linux" in ua:
        platform = "Linux"
    else:
        platform = "Unknown"
    if re.search(r"Edg/|EdgA/|EdgiOS/", ua):
        browser = "Edge"
    elif "OPR/" in ua or "Opera" in ua:
        browser = "Opera"
    elif "SamsungBrowser" in ua:
        browser = "Samsung Internet"
    elif re.search(r"Firefox|FxiOS", ua):
        browser = "Firefox"
    elif re.search(r"Chrome|CriOS", ua):
        browser = "Chrome"
    elif "Safari" in ua:
        browser = "Safari"
    else:
        browser = "Other"
    in_app = bool(re.search(r"FBAN|FBAV|Instagram|MicroMessenger|Snapchat|TikTok|GSA/|; wv\)|Line/", ua))
    return {"device": device, "platform": platform, "browser": browser, "in_app": in_app}


async def _log(db: AsyncSession, ua: Optional[str], event: str, *, rider_id=None, name: Optional[str] = None, phone: Optional[str] = None) -> None:
    """One line in the access record. The caller commits."""
    a = _agent(ua)
    await db.execute(
        text("INSERT INTO rider_access_log (rider_id, rider_name, rider_phone, event, device, platform, browser, in_app) "
             "VALUES (:rid, :n, :p, :e, :d, :pl, :b, :ia)"),
        {"rid": rider_id, "n": name, "p": phone, "e": event, "d": a["device"], "pl": a["platform"], "b": a["browser"], "ia": a["in_app"]})
    if rider_id is not None and event in ("registered", "signed_in", "opened"):
        await db.execute(
            text("UPDATE riders SET last_device = :d, last_platform = :pl, last_browser = :b, last_signin_at = now() WHERE id = :id"),
            {"d": a["device"], "pl": a["platform"], "b": a["browser"], "id": rider_id})


def _iso(value) -> Optional[str]:
    return value.isoformat() if value else None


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

class RegisterIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=60)
    phone: str = Field(..., min_length=7, max_length=30)
    pin: str = Field(..., min_length=4, max_length=4)


class SignInIn(BaseModel):
    phone: str = Field(..., min_length=7, max_length=30)
    pin: str = Field(..., min_length=4, max_length=4)


class LocationIn(BaseModel):
    lat: float = Field(..., ge=-90, le=90)
    lng: float = Field(..., ge=-180, le=180)
    accuracy: Optional[float] = Field(None, ge=0, le=100000)


class ActionIn(BaseModel):
    action: Literal["picked_up", "arrived", "delivered"]
    # What the customer paid the rider on delivery (payment is on delivery, nothing is paid online).
    amount_kes: Optional[float] = Field(None, ge=0, le=100_000_000)
    method: Optional[Literal["cash", "mpesa", "not_paid"]] = None
    pay_note: Optional[str] = Field(None, max_length=300)


def _valid_phone(phone: str) -> str:
    phone = _clean(phone)
    if not PHONE_OK.match(phone) or len(_digits(phone)) < 7:
        raise ValidationError("Type a phone number we can call, for example 0712 345 678.")
    return phone


def _valid_pin(pin: str) -> str:
    if not PIN_OK.match(pin or ""):
        raise ValidationError("The PIN is 4 digits, for example 4821.")
    return pin


async def _rider(db: AsyncSession, key: Optional[str]):
    """The rider behind a key. Anything wrong looks the same: please sign in again."""
    if key:
        row = (await db.execute(text("SELECT * FROM riders WHERE key_hash = :h"), {"h": _hash(key)})).first()
        if row is not None:
            return row._mapping
    raise AppException(401, "Please sign in again.", "RIDER_SIGN_IN")


async def _jobs_for(db: AsyncSession, phone: Optional[str]) -> list:
    """Bike orders assigned to this phone number that are live, plus those delivered in the last 12 hours."""
    pk = _digits(phone)
    if len(pk) < 7:
        return []
    rows = (await db.execute(
        text("SELECT * FROM web_orders WHERE delivery_method = 'bike' AND rider_phone IS NOT NULL "
             "AND (status IN ('created', 'contacted', 'quoted', 'packaging', 'dispatched') "
             "OR (status = 'delivered' AND delivered_at > :since)) ORDER BY created_at DESC LIMIT 300"),
        {"since": _now() - DONE_SHOWN})).all()
    return [r._mapping for r in rows if _digits(r._mapping["rider_phone"]) == pk]


def _job(m) -> dict:
    return {
        "id": str(m["id"]), "reference": m["reference"], "step": _step(m), "status": m["status"],
        "customer_name": m["customer_name"], "company": m["company"], "phone": m["phone"],
        "address": m["delivery"], "county": m.get("delivery_county"), "city": m.get("delivery_city"),
        "area": m.get("delivery_area"), "landmark": m.get("delivery_landmark"),
        "dest_lat": m.get("delivery_lat"), "dest_lng": m.get("delivery_lng"), "notes": m["notes"], "rider_note": m["rider_note"],
        "items": [{"name": i.get("name", ""), "part_number": i.get("part_number"), "quantity": int(i.get("quantity", 1))} for i in _items(m)],
        "assigned_at": _iso(m.get("updated_at")), "dispatched_at": _iso(m["dispatched_at"]),
        "arrived_at": _iso(m["rider_arrived_at"]), "delivered_at": _iso(m["delivered_at"]),
        "paid_amount": m.get("paid_amount"), "paid_method": m.get("paid_method"),
    }


async def _issue_key(db: AsyncSession, rider_id, pin: str, phone_key: str, *, registering: bool) -> str:
    key = secrets.token_urlsafe(32)
    if registering:
        await db.execute(
            text("UPDATE riders SET phone_key = :pk, key_hash = :h, pin_hash = :pin, registered_at = now(), "
                 "pin_fails = 0, locked_until = NULL WHERE id = :id"),
            {"pk": phone_key, "h": _hash(key), "pin": _pin_hash(pin), "id": rider_id})
    else:
        await db.execute(text("UPDATE riders SET key_hash = :h, pin_fails = 0, locked_until = NULL WHERE id = :id"),
                         {"h": _hash(key), "id": rider_id})
    return key


@public_router.post("/register")
async def rider_register(body: RegisterIn, user_agent: Optional[str] = Header(None, max_length=500), db: AsyncSession = Depends(get_db)):
    """Create the rider's account. A rider the office already saved (same phone number) is claimed, not copied."""
    name, phone, pin = _clean(body.name), _valid_phone(body.phone), _valid_pin(body.pin)
    if len(name) < 2:
        raise ValidationError("Please type your name.")
    pk = _digits(phone)
    taken = (await db.execute(text("SELECT id FROM riders WHERE registered_at IS NOT NULL AND phone_key = :pk"), {"pk": pk})).first()
    if taken is not None:
        raise AppException(409, "This phone number already has an account. Use Sign in with your PIN.", "ALREADY_REGISTERED")
    recent = (await db.execute(text("SELECT count(*) FROM riders WHERE registered_at > :since"), {"since": _now() - timedelta(hours=1)})).scalar()
    if (recent or 0) >= SIGNUPS_PER_HOUR:
        raise AppException(429, "Too many sign-ups right now. Please try again in a little while or call the office.", "BUSY")
    saved = (await db.execute(text("SELECT id, name, phone FROM riders WHERE registered_at IS NULL ORDER BY created_at LIMIT 500"))).all()
    mine = next((r._mapping for r in saved if _digits(r._mapping["phone"]) == pk), None)
    try:
        if mine is not None:
            rider_id = mine["id"]
        else:
            rider_id = (await db.execute(
                text("INSERT INTO riders (name, phone) VALUES (:name, :phone) RETURNING id"), {"name": name, "phone": phone})).scalar()
        key = await _issue_key(db, rider_id, pin, pk, registering=True)
        await _log(db, user_agent, "registered", rider_id=rider_id, name=(mine["name"] if mine is not None and "name" in mine else name), phone=phone)
        await db.commit()
    except IntegrityError:                        # two sign-ups with the same phone at the same moment
        await db.rollback()
        raise AppException(409, "This phone number already has an account. Use Sign in with your PIN.", "ALREADY_REGISTERED")
    return {"key": key}


@public_router.post("/signin")
async def rider_signin(body: SignInIn, user_agent: Optional[str] = Header(None, max_length=500), db: AsyncSession = Depends(get_db)):
    phone, pin = _valid_phone(body.phone), _valid_pin(body.pin)
    pk = _digits(phone)
    row = (await db.execute(text("SELECT * FROM riders WHERE registered_at IS NOT NULL AND phone_key = :pk"), {"pk": pk})).first()
    wrong = AppException(401, "Wrong phone number or PIN.", "BAD_LOGIN")
    if row is None:
        _pin_ok(pin, _pin_hash("0000"))          # the same effort as a real check, so timing gives nothing away
        raise wrong
    r = row._mapping
    if r["locked_until"] and r["locked_until"] > _now():
        raise AppException(429, "Too many wrong tries. Please wait 15 minutes, or ask the office to reset your access.", "LOCKED")
    if not _pin_ok(pin, r["pin_hash"]):
        fails = (r["pin_fails"] or 0) + 1
        locked = fails >= MAX_FAILS
        await db.execute(text("UPDATE riders SET pin_fails = :n, locked_until = :until WHERE id = :id"),
                         {"n": 0 if locked else fails, "until": _now() + LOCK_FOR if locked else None, "id": r["id"]})
        await _log(db, user_agent, "bad_pin", rider_id=r["id"], name=r["name"], phone=r["phone"])
        await db.commit()
        raise wrong
    key = await _issue_key(db, r["id"], pin, pk, registering=False)
    await _log(db, user_agent, "signed_in", rider_id=r["id"], name=r["name"], phone=r["phone"])
    await db.commit()
    return {"key": key}


@public_router.get("/me")
async def rider_me(x_rider_key: Optional[str] = Header(None, max_length=100), x_rider_open: Optional[str] = Header(None, max_length=4),
                   user_agent: Optional[str] = Header(None, max_length=500), db: AsyncSession = Depends(get_db)):
    r = await _rider(db, x_rider_key)
    # The page sends X-Rider-Open on its first load only: the rider came back with their phone still signed in.
    # Recorded at most once every 30 minutes, so the record stays readable.
    if x_rider_open == "1" and (r["last_signin_at"] is None or _now() - r["last_signin_at"] > OPENED_EVERY):
        await _log(db, user_agent, "opened", rider_id=r["id"], name=r["name"], phone=r["phone"])
        await db.commit()
    jobs = await _jobs_for(db, r["phone"])
    return {"rider": {"name": r["name"], "phone": r["phone"]}, "jobs": [_job(m) for m in jobs]}


@public_router.post("/location")
async def rider_location(body: LocationIn, x_rider_key: Optional[str] = Header(None, max_length=100),
                         db: AsyncSession = Depends(get_db)):
    r = await _rider(db, x_rider_key)
    now = _now()
    if r["seen_at"] and now - r["seen_at"] < MIN_GAP:
        return {"ok": True, "skipped": True}
    await db.execute(
        text("UPDATE riders SET last_lat = :lat, last_lng = :lng, last_accuracy = :acc, seen_at = now() WHERE id = :id"),
        {"lat": body.lat, "lng": body.lng, "acc": body.accuracy, "id": r["id"]})
    for m in await _jobs_for(db, r["phone"]):
        if m["status"] == "delivered":
            continue
        await db.execute(
            text("UPDATE web_orders SET rider_lat = :lat, rider_lng = :lng, rider_accuracy = :acc, rider_seen_at = now() WHERE id = :id"),
            {"lat": body.lat, "lng": body.lng, "acc": body.accuracy, "id": m["id"]})
        if m["status"] != "dispatched":
            continue                              # the route is drawn once the parcel is on the bike
        last = (await db.execute(text("SELECT max(recorded_at) FROM rider_locations WHERE order_id = :id"), {"id": m["id"]})).scalar()
        if last is None or now - last >= TRAIL_GAP:
            await db.execute(text("INSERT INTO rider_locations (order_id, lat, lng, accuracy) VALUES (:id, :lat, :lng, :acc)"),
                             {"id": m["id"], "lat": body.lat, "lng": body.lng, "acc": body.accuracy})
    if secrets.randbelow(50) == 0:               # now and then, forget trails older than a month
        await db.execute(text("DELETE FROM rider_locations WHERE recorded_at < :old"), {"old": now - timedelta(days=30)})
        await db.execute(text("DELETE FROM rider_access_log WHERE at < :old"), {"old": now - LOG_KEPT})
    await db.commit()
    return {"ok": True}


@public_router.post("/jobs/{order_id}/action")
async def rider_action(order_id: str, body: ActionIn, x_rider_key: Optional[str] = Header(None, max_length=100),
                       db: AsyncSession = Depends(get_db)):
    r = await _rider(db, x_rider_key)
    m = next((j for j in await _jobs_for(db, r["phone"]) if str(j["id"]) == order_id), None)
    if m is None:
        raise NotFoundError("Delivery")           # not assigned to this rider, or finished long ago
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
        if body.method in ("cash", "mpesa") and not body.amount_kes:
            raise ValidationError("Type the amount the customer paid.")
        if body.method == "not_paid" and not _clean(body.pay_note):
            raise ValidationError("Write why it was not paid, for example the customer will pay tomorrow.")
        cents = int(round(body.amount_kes * 100)) if body.amount_kes is not None and body.method != "not_paid" else None
        done = False
        if body.method:
            try:
                await db.execute(text("UPDATE web_orders SET status = 'delivered', delivered_at = now(), updated_at = now(), "
                                      "paid_amount = :amt, paid_method = :meth, paid_note = :note, paid_at = now() "
                                      "WHERE id = :id AND status = 'dispatched'"),
                                 {"id": m["id"], "amt": cents, "meth": body.method, "note": _clean(body.pay_note)})
                done = True
            except ProgrammingError:          # the payment columns are not there yet: still record the delivery
                await db.rollback()
        if not done:
            await db.execute(text("UPDATE web_orders SET status = 'delivered', delivered_at = now(), updated_at = now() "
                                  "WHERE id = :id AND status = 'dispatched'"), {"id": m["id"]})
        await db.commit()
        if m.get("email"):                     # the customer gets the "delivered" or the full "paid" receipt
            schedule_auto(str(m["id"]), "delivered")
        return {"ok": True}
    await db.commit()
    if body.action == "picked_up" and m.get("email"):
        schedule_auto(str(m["id"]), "dispatched")
    return {"ok": True}


# ── The office ───────────────────────────────────────────────────────────────

def _qr(url: str) -> dict:
    """The QR code as rows of 0 and 1 (the page draws it, so no picture is fetched from anyone else)."""
    import segno
    code = segno.make(url, error="m", boost_error=False)
    rows = ["".join("1" if cell else "0" for cell in row) for row in code.matrix]
    return {"size": len(rows), "rows": rows}


def _check_base(base: str) -> str:
    base = (base or "").strip().rstrip("/")
    if not BASE_OK.match(base):
        raise ValidationError("Could not work out this website's address.")
    return base


@staff_router.get("/riders/portal-link")
async def rider_portal_link(base: str = Query(..., max_length=140), _user=Depends(require_staff)):
    """The one address and QR code every rider scans. It does not belong to any order."""
    url = f"{_check_base(base)}/rider"
    return {"url": url, "qr": _qr(url)}


@staff_router.get("/riders/status")
async def rider_status(db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    riders = (await db.execute(text("SELECT * FROM riders ORDER BY lower(name) LIMIT 200"))).all()
    live = (await db.execute(
        text("SELECT * FROM web_orders WHERE delivery_method = 'bike' AND rider_phone IS NOT NULL "
             "AND status IN ('created', 'contacted', 'quoted', 'packaging', 'dispatched') ORDER BY created_at LIMIT 500"))).all()
    busy: dict = {}
    for o in live:
        m = o._mapping
        busy.setdefault(_digits(m["rider_phone"]), []).append({
            "id": str(m["id"]), "reference": m["reference"], "step": _step(m), "customer_name": m["customer_name"], "address": m["delivery"],
            "county": m.get("delivery_county"), "city": m.get("delivery_city"), "area": m.get("delivery_area"),
            "landmark": m.get("delivery_landmark"), "dest_lat": m.get("delivery_lat"), "dest_lng": m.get("delivery_lng"),
        })
    now, out = _now(), []
    for row in riders:
        r = row._mapping
        seen = r["seen_at"]
        ago = max(0, int((now - seen).total_seconds())) if seen else None
        mine = busy.get(_digits(r["phone"]), [])
        out.append({
            "id": str(r["id"]), "name": r["name"], "phone": r["phone"], "registered": r["registered_at"] is not None,
            "registered_at": _iso(r["registered_at"]), "seen_at": _iso(seen), "seconds_ago": ago,
            "online": ago is not None and ago <= ONLINE_WITHIN, "lat": r["last_lat"], "lng": r["last_lng"],
            "accuracy": r["last_accuracy"], "jobs": len(mine), "deliveries": mine,
            "device": r["last_device"], "platform": r["last_platform"], "browser": r["last_browser"], "last_signin_at": _iso(r["last_signin_at"]),
        })
    return out


@staff_router.get("/riders/activity")
async def rider_activity(limit: int = Query(80, ge=1, le=300), db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    """Who has been into the riders' page, newest first: when, what they did, and from a phone, tablet or computer."""
    rows = (await db.execute(text("SELECT * FROM rider_access_log ORDER BY at DESC LIMIT :n"), {"n": limit})).all()
    return [{
        "id": r._mapping["id"], "rider_id": str(r._mapping["rider_id"]) if r._mapping["rider_id"] else None,
        "name": r._mapping["rider_name"], "phone": r._mapping["rider_phone"], "event": r._mapping["event"],
        "device": r._mapping["device"], "platform": r._mapping["platform"], "browser": r._mapping["browser"],
        "in_app": bool(r._mapping["in_app"]), "at": _iso(r._mapping["at"]),
    } for r in rows]


@staff_router.post("/riders/{rider_id}/reset-access")
async def rider_reset_access(rider_id: str, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    """Forgotten PIN or lost phone: the rider is signed out and registers again. Their saved name and phone stay."""
    try:
        done = (await db.execute(
            text("UPDATE riders SET key_hash = NULL, pin_hash = NULL, phone_key = NULL, registered_at = NULL, pin_fails = 0, "
                 "locked_until = NULL, last_lat = NULL, last_lng = NULL, last_accuracy = NULL, seen_at = NULL "
                 "WHERE id = CAST(:id AS uuid) RETURNING id"), {"id": rider_id})).first()
    except Exception:
        await db.rollback()
        raise NotFoundError("Rider")
    if done is None:
        raise NotFoundError("Rider")
    await db.commit()
    return {"ok": True}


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


class TrailPoint(BaseModel):
    lat: float
    lng: float
    at: str


@staff_router.get("/{order_id}/rider-tracking")
async def rider_tracking(order_id: str, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    m = await _bike_order(db, order_id)
    pk = _digits(m["rider_phone"])
    account = None
    if len(pk) >= 7:
        account = (await db.execute(text("SELECT * FROM riders WHERE registered_at IS NOT NULL AND phone_key = :pk"), {"pk": pk})).first()
    trail = (await db.execute(
        text("SELECT lat, lng, recorded_at FROM rider_locations WHERE order_id = :id ORDER BY recorded_at DESC LIMIT :n"),
        {"id": m["id"], "n": TRAIL_SHOWN})).all()
    seen = (account._mapping["seen_at"] if account is not None else None) or m["rider_seen_at"]
    lat = account._mapping["last_lat"] if account is not None and account._mapping["last_lat"] is not None else m["rider_lat"]
    lng = account._mapping["last_lng"] if account is not None and account._mapping["last_lng"] is not None else m["rider_lng"]
    return {
        "assigned": bool(m["rider_name"] or m["rider_phone"]), "registered": account is not None,
        "rider_name": m["rider_name"], "rider_phone": m["rider_phone"], "step": _step(m), "status": m["status"],
        "arrived_at": _iso(m["rider_arrived_at"]),
        "lat": lat, "lng": lng, "accuracy": m["rider_accuracy"], "seen_at": _iso(seen),
        "seconds_ago": max(0, int((_now() - seen).total_seconds())) if seen else None,
        "trail": [TrailPoint(lat=r._mapping["lat"], lng=r._mapping["lng"], at=r._mapping["recorded_at"].isoformat()) for r in reversed(trail)],
    }
