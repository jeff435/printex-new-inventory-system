"""Promotions: the "On offer" shelves on the public Sales website, managed from the inventory.

  GET    /public/promos     - anyone; only active promos inside their dates, with their parts
                              (the same whitelisted card the catalogue uses: no price, no stock count)
  GET    /promos            - staff; every promo
  POST   /promos            - staff
  PATCH  /promos/{id}       - staff
  DELETE /promos/{id}       - staff

A promo is a title, a short line, an optional badge ("20% off") and a list of parts. The
website shows no prices, so a promo's badge is plain text the staff write.
"""
import json
from datetime import datetime
from typing import List, Optional

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from app.core.deps import require_staff
from sqlalchemy.exc import ProgrammingError

from app.core.exceptions import AppException, NotFoundError
from app.database import get_db
from app.products.models import Product, ProductStatus
from app.public_catalogue.router import PublicPart, _card, _stock_map

public_router = APIRouter(prefix="/public", tags=["Public promos"])
staff_router = APIRouter(prefix="/promos", tags=["Promos"])

MAX_PARTS = 24
MAX_SERVICES = 12


class PromoIn(BaseModel):
    title: str = Field(..., min_length=2, max_length=120)
    blurb: Optional[str] = Field(None, max_length=300)
    badge: Optional[str] = Field(None, max_length=40)
    part_slugs: List[str] = Field(default_factory=list, max_length=MAX_PARTS)
    service_ids: List[str] = Field(default_factory=list, max_length=MAX_SERVICES)
    starts_at: Optional[datetime] = None
    ends_at: Optional[datetime] = None
    is_active: bool = True
    sort_order: int = Field(0, ge=-1000, le=1000)


class PromoPatch(BaseModel):
    title: Optional[str] = Field(None, min_length=2, max_length=120)
    blurb: Optional[str] = Field(None, max_length=300)
    badge: Optional[str] = Field(None, max_length=40)
    part_slugs: Optional[List[str]] = Field(None, max_length=MAX_PARTS)
    service_ids: Optional[List[str]] = Field(None, max_length=MAX_SERVICES)
    starts_at: Optional[datetime] = None
    ends_at: Optional[datetime] = None
    is_active: Optional[bool] = None
    sort_order: Optional[int] = Field(None, ge=-1000, le=1000)
    clear_dates: bool = False


class PromoOut(BaseModel):
    id: str
    title: str
    blurb: Optional[str] = None
    badge: Optional[str] = None
    part_slugs: List[str] = []
    service_ids: List[str] = []
    starts_at: Optional[str] = None
    ends_at: Optional[str] = None
    is_active: bool = True
    sort_order: int = 0


class PublicServiceCard(BaseModel):
    id: str
    slug: str
    title: str
    machine: Optional[str] = None
    summary: Optional[str] = None
    image_url: Optional[str] = None


class PublicPromo(BaseModel):
    id: str
    title: str
    blurb: Optional[str] = None
    badge: Optional[str] = None
    ends_at: Optional[str] = None
    parts: List[PublicPart]
    services: List[PublicServiceCard] = []


def _slugs(raw) -> List[str]:
    data = raw if isinstance(raw, list) else json.loads(raw or "[]")
    return [s for s in data if isinstance(s, str)]


def _out(row) -> PromoOut:
    m = row._mapping
    return PromoOut(
        id=str(m["id"]), title=m["title"], blurb=m["blurb"], badge=m["badge"], part_slugs=_slugs(m["part_slugs"]), service_ids=_slugs(m.get("service_ids") or []),
        starts_at=m["starts_at"].isoformat() if m["starts_at"] else None,
        ends_at=m["ends_at"].isoformat() if m["ends_at"] else None,
        is_active=bool(m["is_active"]), sort_order=int(m["sort_order"]),
    )


async def _known_slugs(db: AsyncSession, slugs: List[str]) -> List[str]:
    """Keep only parts that exist and are on sale, in the order given, without repeats."""
    wanted = list(dict.fromkeys(s.strip() for s in slugs if s and s.strip()))[:MAX_PARTS]
    if not wanted:
        return []
    have = set((await db.execute(
        select(Product.slug).where(Product.slug.in_(wanted), Product.status == ProductStatus.ACTIVE)
    )).scalars().all())
    return [s for s in wanted if s in have]


async def _known_service_ids(db: AsyncSession, ids: List[str]) -> List[str]:
    """Keep only services that exist, in the order given, without repeats."""
    wanted = list(dict.fromkeys(s.strip() for s in ids if s and s.strip()))[:MAX_SERVICES]
    if not wanted:
        return []
    try:
        have = {str(r[0]) for r in (await db.execute(
            text("SELECT id FROM services WHERE id::text = ANY(:ids)"), {"ids": wanted})).all()}
    except ProgrammingError:             # the services table is not there yet
        await db.rollback()
        raise AppException(503, "The system is still updating. Try again in a minute.", "UPDATING")
    return [s for s in wanted if s in have]


def _clean(value: Optional[str]) -> Optional[str]:
    value = (value or "").strip()
    return value or None


@public_router.get("/promos", response_model=List[PublicPromo])
async def public_promos(response: Response, db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(text(
        "SELECT * FROM promos WHERE is_active = true "
        "AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now()) "
        "ORDER BY sort_order, created_at DESC LIMIT 12"
    ))).all()
    every = list(dict.fromkeys(s for r in rows for s in _slugs(r._mapping["part_slugs"])))
    products = {}
    if every:
        found = (await db.execute(
            select(Product).where(Product.slug.in_(every), Product.status == ProductStatus.ACTIVE)
            .options(joinedload(Product.category))
        )).scalars().all()
        products = {p.slug: p for p in found}
    stock = await _stock_map(db, [p.id for p in products.values()])
    wanted_services = list(dict.fromkeys(s for r in rows for s in _slugs(r._mapping.get("service_ids") or [])))
    services = {}
    if wanted_services:
        try:
            srows = (await db.execute(
                text("SELECT * FROM services WHERE is_active = true AND id::text = ANY(:ids)"), {"ids": wanted_services})).all()
            services = {str(x._mapping["id"]): x._mapping for x in srows}
        except ProgrammingError:
            await db.rollback()
    out: List[PublicPromo] = []
    for r in rows:
        m = r._mapping
        parts = [_card(products[s], stock) for s in _slugs(m["part_slugs"]) if s in products]
        cards = [
            PublicServiceCard(id=str(services[s]["id"]), slug=services[s]["slug"], title=services[s]["title"],
                              machine=services[s]["machine"], summary=services[s]["summary"], image_url=services[s]["image_url"])
            for s in _slugs(m.get("service_ids") or []) if s in services
        ]
        if not parts and not cards:
            continue   # an offer with nothing to show is hidden, not shown empty
        out.append(PublicPromo(
            id=str(m["id"]), title=m["title"], blurb=m["blurb"], badge=m["badge"],
            ends_at=m["ends_at"].isoformat() if m["ends_at"] else None, parts=parts, services=cards,
        ))
    response.headers["Cache-Control"] = "public, max-age=30, s-maxage=60, stale-while-revalidate=300"
    return out


@staff_router.get("", response_model=List[PromoOut])
async def list_promos(db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    rows = (await db.execute(text("SELECT * FROM promos ORDER BY sort_order, created_at DESC LIMIT 200"))).all()
    return [_out(r) for r in rows]


@staff_router.post("", response_model=PromoOut, status_code=201)
async def create_promo(body: PromoIn, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    slugs = await _known_slugs(db, body.part_slugs)
    service_ids = await _known_service_ids(db, body.service_ids)
    params = {"title": body.title.strip(), "blurb": _clean(body.blurb), "badge": _clean(body.badge),
              "slugs": json.dumps(slugs), "sids": json.dumps(service_ids), "starts": body.starts_at, "ends": body.ends_at,
              "active": body.is_active, "sort": body.sort_order}
    try:
        row = (await db.execute(
            text("INSERT INTO promos (title, blurb, badge, part_slugs, service_ids, starts_at, ends_at, is_active, sort_order) "
                 "VALUES (:title, :blurb, :badge, CAST(:slugs AS jsonb), CAST(:sids AS jsonb), :starts, :ends, :active, :sort) RETURNING *"),
            params,
        )).first()
    except ProgrammingError:             # the services column is not there yet (the database is still updating)
        await db.rollback()
        if service_ids:
            raise AppException(503, "The system is still updating. Try again in a minute.", "UPDATING")
        row = (await db.execute(
            text("INSERT INTO promos (title, blurb, badge, part_slugs, starts_at, ends_at, is_active, sort_order) "
                 "VALUES (:title, :blurb, :badge, CAST(:slugs AS jsonb), :starts, :ends, :active, :sort) RETURNING *"),
            params,
        )).first()
    await db.commit()
    return _out(row)


@staff_router.patch("/{promo_id}", response_model=PromoOut)
async def update_promo(promo_id: str, body: PromoPatch, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    sets: List[str] = []
    params: dict = {"id": promo_id}
    if body.title is not None:
        sets.append("title = :title"); params["title"] = body.title.strip()
    if body.blurb is not None:
        sets.append("blurb = :blurb"); params["blurb"] = _clean(body.blurb)
    if body.badge is not None:
        sets.append("badge = :badge"); params["badge"] = _clean(body.badge)
    if body.part_slugs is not None:
        sets.append("part_slugs = CAST(:slugs AS jsonb)"); params["slugs"] = json.dumps(await _known_slugs(db, body.part_slugs))
    if body.service_ids is not None:
        sets.append("service_ids = CAST(:sids AS jsonb)"); params["sids"] = json.dumps(await _known_service_ids(db, body.service_ids))
    if body.clear_dates:
        sets.append("starts_at = NULL, ends_at = NULL")
    else:
        if body.starts_at is not None:
            sets.append("starts_at = :starts"); params["starts"] = body.starts_at
        if body.ends_at is not None:
            sets.append("ends_at = :ends"); params["ends"] = body.ends_at
    if body.is_active is not None:
        sets.append("is_active = :active"); params["active"] = body.is_active
    if body.sort_order is not None:
        sets.append("sort_order = :sort"); params["sort"] = body.sort_order
    try:
        if sets:
            row = (await db.execute(text(f"UPDATE promos SET {', '.join(sets)} WHERE id = CAST(:id AS uuid) RETURNING *"), params)).first()
        else:
            row = (await db.execute(text("SELECT * FROM promos WHERE id = CAST(:id AS uuid)"), params)).first()
    except Exception:
        await db.rollback()
        raise NotFoundError("Promo")
    if row is None:
        raise NotFoundError("Promo")
    await db.commit()
    return _out(row)


@staff_router.delete("/{promo_id}", status_code=204)
async def delete_promo(promo_id: str, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    try:
        done = (await db.execute(text("DELETE FROM promos WHERE id = CAST(:id AS uuid) RETURNING id"), {"id": promo_id})).first()
    except Exception:
        await db.rollback()
        raise NotFoundError("Promo")
    if done is None:
        raise NotFoundError("Promo")
    await db.commit()
    return Response(status_code=204)
