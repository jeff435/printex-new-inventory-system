"""Customer accounts for the public Printex Sales website.

  POST  /public/customers/register   name, email, phone, password  -> signed in
  POST  /public/customers/login      email, password               -> signed in
  POST  /public/customers/google     the Google sign-in credential -> signed in (creates the account the first time)
  GET   /public/customers/me         who is signed in (header X-Customer-Key)
  PATCH /public/customers/me         change name / phone
  POST  /public/customers/password   set or change the password
  POST  /public/customers/logout     end this sign-in
  GET   /public/customers/orders     orders placed by this customer

These are customers of the website only; they are separate from the staff users of the inventory.
Passwords are stored as salted PBKDF2 hashes, never as text. The sign-in key is random, only its hash is
stored, and it expires after 30 days. Five wrong passwords lock that account's sign-in for 15 minutes.
"""
import asyncio
import hashlib
import hmac
import json
import re
import secrets
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Header
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.exceptions import AppException, NotFoundError, ValidationError
from app.database import get_db

router = APIRouter(prefix="/public/customers", tags=["Customer accounts"])

ROUNDS = 150_000
MAX_FAILS = 5
LOCK_FOR = timedelta(minutes=15)
SESSION_DAYS = 30
SIGNUPS_PER_HOUR = 60
_EMAIL_OK = re.compile(r"^[^@\s]{1,100}@[^@\s]{1,100}\.[^@\s]{2,}$")
_PHONE_OK = re.compile(r"^[0-9+\-()\s]{7,30}$")
_DUMMY = f"{'0' * 32}${'0' * 64}"          # compared against when the email is unknown, so the timing is the same


def _email(value: Optional[str]) -> str:
    """One canonical form of an email, used for signup, sign-in and lookup alike."""
    return unicodedata.normalize("NFKC", (value or "")).strip().casefold()


def _name(value: Optional[str]) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value or "")).strip()


def _hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    return f"{salt}${hashlib.pbkdf2_hmac('sha256', password.encode(), salt.encode(), ROUNDS).hex()}"


def _password_ok(password: str, stored: Optional[str]) -> bool:
    salt, _, digest = (stored or _DUMMY).partition("$")
    got = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), ROUNDS).hex()
    return hmac.compare_digest(got, digest) and stored is not None


def _key_hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def _check_password(password: str) -> None:
    if len(password) < 8:
        raise ValidationError("Your password needs at least 8 characters.")
    if len(password) > 100:
        raise ValidationError("That password is too long. Use 100 characters or fewer.")
    if password.lower() in {"password", "12345678", "123456789", "qwertyui", "password1", "11111111"}:
        raise ValidationError("That password is too easy to guess. Choose another one.")


def _profile(m) -> dict:
    return {"id": str(m["id"]), "name": m["name"], "email": m["email"], "phone": m["phone"],
            "has_password": bool(m["pw_hash"]), "google": bool(m["google_sub"])}


async def _open_session(db: AsyncSession, customer_id) -> str:
    key = secrets.token_urlsafe(32)
    await db.execute(
        text("INSERT INTO shop_account_sessions (key_hash, customer_id, expires_at) VALUES (:h, :c, :e)"),
        {"h": _key_hash(key), "c": customer_id, "e": datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)},
    )
    # Tidy up: this customer's expired sign-ins, and keep only their newest 10.
    await db.execute(text("DELETE FROM shop_account_sessions WHERE customer_id = :c AND expires_at < now()"), {"c": customer_id})
    await db.execute(
        text("DELETE FROM shop_account_sessions WHERE customer_id = :c AND key_hash NOT IN "
             "(SELECT key_hash FROM shop_account_sessions WHERE customer_id = :c ORDER BY created_at DESC LIMIT 10)"),
        {"c": customer_id},
    )
    return key


async def customer_for(db: AsyncSession, key: Optional[str]):
    """The signed-in customer's row (as a mapping), or None."""
    if not key or len(key) > 100:
        return None
    row = (await db.execute(
        text("SELECT c.* FROM shop_account_sessions s JOIN shop_accounts c ON c.id = s.customer_id "
             "WHERE s.key_hash = :h AND s.expires_at > now()"), {"h": _key_hash(key)},
    )).first()
    return row._mapping if row else None


async def _need(db: AsyncSession, key: Optional[str]):
    me = await customer_for(db, key)
    if me is None:
        raise AppException(401, "Please sign in again.", "SIGN_IN")
    return me


class RegisterIn(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=5, max_length=200)
    phone: Optional[str] = Field(None, max_length=30)
    password: str = Field(..., min_length=1, max_length=200)


class LoginIn(BaseModel):
    email: str = Field(..., min_length=3, max_length=200)
    password: str = Field(..., min_length=1, max_length=200)


class GoogleIn(BaseModel):
    credential: str = Field(..., min_length=20, max_length=4000)


class ProfileIn(BaseModel):
    name: Optional[str] = Field(None, min_length=2, max_length=120)
    phone: Optional[str] = Field(None, max_length=30)


class PasswordIn(BaseModel):
    current: Optional[str] = Field(None, max_length=200)
    new: str = Field(..., min_length=1, max_length=200)


@router.post("/register", status_code=201)
async def register(body: RegisterIn, db: AsyncSession = Depends(get_db)):
    name, email = _name(body.name), _email(body.email)
    phone = re.sub(r"\s+", " ", body.phone or "").strip() or None
    if len(name) < 2:
        raise ValidationError("Please enter your name.")
    if not _EMAIL_OK.match(email):
        raise ValidationError("That email address does not look right. Check it and try again.")
    if phone and not _PHONE_OK.match(phone):
        raise ValidationError("Enter a phone number we can call, for example 0712 345 678.")
    _check_password(body.password)
    recent = (await db.execute(text("SELECT count(*) FROM shop_accounts WHERE created_at > now() - interval '1 hour'"))).scalar() or 0
    if recent >= SIGNUPS_PER_HOUR:
        raise AppException(429, "Too many new accounts just now. Please try again in a few minutes.", "RATE_LIMITED")
    pw = await asyncio.to_thread(_hash_password, body.password)
    try:
        row = (await db.execute(
            text("INSERT INTO shop_accounts (email, name, phone, pw_hash, last_login_at) VALUES (:e, :n, :p, :h, now()) RETURNING *"),
            {"e": email, "n": name, "p": phone, "h": pw},
        )).first()
    except IntegrityError:
        await db.rollback()
        raise AppException(409, "There is already an account with that email. Sign in instead, or use Continue with Google.", "EXISTS")
    key = await _open_session(db, row._mapping["id"])
    await db.commit()
    return {"key": key, "customer": _profile(row._mapping)}


@router.post("/login")
async def login(body: LoginIn, db: AsyncSession = Depends(get_db)):
    email = _email(body.email)
    row = (await db.execute(text("SELECT * FROM shop_accounts WHERE lower(email) = :e"), {"e": email})).first()
    m = row._mapping if row else None
    now = datetime.now(timezone.utc)
    if m is not None and m["locked_until"] and m["locked_until"] > now:
        raise AppException(429, "Too many wrong passwords. Wait 15 minutes and try again.", "LOCKED")
    ok = await asyncio.to_thread(_password_ok, body.password, m["pw_hash"] if m else None)
    if m is None or not ok:
        if m is not None:
            fails = (m["pw_fails"] or 0) + 1
            await db.execute(
                text("UPDATE shop_accounts SET pw_fails = :f, locked_until = :l WHERE id = :id"),
                {"f": 0 if fails >= MAX_FAILS else fails, "l": now + LOCK_FOR if fails >= MAX_FAILS else None, "id": m["id"]})
            await db.commit()
        hint = " This account was made with Google: use Continue with Google." if m is not None and not m["pw_hash"] else ""
        raise AppException(401, "That email and password do not match." + hint, "BAD_LOGIN")
    await db.execute(text("UPDATE shop_accounts SET pw_fails = 0, locked_until = NULL, last_login_at = now() WHERE id = :id"), {"id": m["id"]})
    key = await _open_session(db, m["id"])
    await db.commit()
    return {"key": key, "customer": _profile(m)}


def _verify_google(credential: str) -> dict:
    from google.auth.transport import requests as google_requests
    from google.oauth2 import id_token as google_id_token
    return google_id_token.verify_oauth2_token(credential, google_requests.Request(), settings.GOOGLE_CLIENT_ID)


@router.post("/google")
async def google_sign_in(body: GoogleIn, db: AsyncSession = Depends(get_db)):
    if not settings.GOOGLE_CLIENT_ID:
        raise AppException(503, "Google sign-in is not switched on yet. Create an account with your email instead.", "NO_GOOGLE")
    try:
        info = await asyncio.to_thread(_verify_google, body.credential)
    except Exception:  # noqa: BLE001 - a bad, expired or foreign token is just "not signed in"
        raise AppException(401, "Google could not confirm who you are. Please try again.", "BAD_GOOGLE")
    sub, email = str(info.get("sub") or ""), _email(info.get("email"))
    if not sub or not email or info.get("email_verified") is not True:
        raise AppException(401, "Google did not give us a verified email address.", "BAD_GOOGLE")
    name = _name(info.get("name")) or email.split("@")[0]
    row = (await db.execute(text("SELECT * FROM shop_accounts WHERE google_sub = :s"), {"s": sub})).first()
    if row is None:
        row = (await db.execute(text("SELECT * FROM shop_accounts WHERE lower(email) = :e"), {"e": email})).first()
        if row is not None:                      # same verified email: attach this Google sign-in to that account
            await db.execute(text("UPDATE shop_accounts SET google_sub = :s WHERE id = :id AND google_sub IS NULL"), {"s": sub, "id": row._mapping["id"]})
    if row is None:
        try:
            row = (await db.execute(
                text("INSERT INTO shop_accounts (email, name, google_sub, last_login_at) VALUES (:e, :n, :s, now()) RETURNING *"),
                {"e": email, "n": name[:120], "s": sub})).first()
        except IntegrityError:
            await db.rollback()
            raise AppException(409, "Please try again.", "RETRY")
    await db.execute(text("UPDATE shop_accounts SET last_login_at = now() WHERE id = :id"), {"id": row._mapping["id"]})
    fresh = (await db.execute(text("SELECT * FROM shop_accounts WHERE id = :id"), {"id": row._mapping["id"]})).first()
    key = await _open_session(db, fresh._mapping["id"])
    await db.commit()
    return {"key": key, "customer": _profile(fresh._mapping)}


@router.get("/me")
async def me(x_customer_key: Optional[str] = Header(None, max_length=100), db: AsyncSession = Depends(get_db)):
    return {"customer": _profile(await _need(db, x_customer_key))}


@router.patch("/me")
async def update_me(body: ProfileIn, x_customer_key: Optional[str] = Header(None, max_length=100), db: AsyncSession = Depends(get_db)):
    m = await _need(db, x_customer_key)
    name = _name(body.name) if body.name is not None else m["name"]
    phone = re.sub(r"\s+", " ", body.phone or "").strip() if body.phone is not None else m["phone"]
    if len(name) < 2:
        raise ValidationError("Please enter your name.")
    if phone and not _PHONE_OK.match(phone):
        raise ValidationError("Enter a phone number we can call, for example 0712 345 678.")
    row = (await db.execute(text("UPDATE shop_accounts SET name = :n, phone = :p WHERE id = :id RETURNING *"),
                            {"n": name, "p": phone or None, "id": m["id"]})).first()
    await db.commit()
    return {"customer": _profile(row._mapping)}


@router.post("/password")
async def set_password(body: PasswordIn, x_customer_key: Optional[str] = Header(None, max_length=100), db: AsyncSession = Depends(get_db)):
    m = await _need(db, x_customer_key)
    if m["pw_hash"]:
        if not body.current or not await asyncio.to_thread(_password_ok, body.current, m["pw_hash"]):
            raise AppException(401, "Your current password is not right.", "BAD_LOGIN")
    _check_password(body.new)
    pw = await asyncio.to_thread(_hash_password, body.new)
    await db.execute(text("UPDATE shop_accounts SET pw_hash = :h, pw_fails = 0, locked_until = NULL WHERE id = :id"), {"h": pw, "id": m["id"]})
    await db.commit()
    return {"ok": True}


@router.post("/logout")
async def logout(x_customer_key: Optional[str] = Header(None, max_length=100), db: AsyncSession = Depends(get_db)):
    if x_customer_key and len(x_customer_key) <= 100:
        await db.execute(text("DELETE FROM shop_account_sessions WHERE key_hash = :h"), {"h": _key_hash(x_customer_key)})
        await db.commit()
    return {"ok": True}


@router.get("/orders")
async def my_orders(x_customer_key: Optional[str] = Header(None, max_length=100), db: AsyncSession = Depends(get_db)):
    m = await _need(db, x_customer_key)
    rows = (await db.execute(
        text("SELECT reference, status, delivery_method, created_at, phone, delivery, items FROM web_orders "
             "WHERE account_id = :c OR lower(email) = :e ORDER BY created_at DESC LIMIT 30"),
        {"c": m["id"], "e": _email(m["email"])},
    )).all()
    out = []
    for r in rows:
        x = r._mapping
        raw = x["items"]
        items = raw if isinstance(raw, list) else json.loads(raw or "[]")
        out.append({
            "reference": x["reference"], "status": x["status"], "delivery_method": x["delivery_method"],
            "created_at": x["created_at"].isoformat(), "phone": x["phone"], "delivery": x["delivery"],
            "items": [{"name": i.get("name", ""), "part_number": i.get("part_number"), "quantity": int(i.get("quantity", 1))} for i in items],
        })
    return {"orders": out}
