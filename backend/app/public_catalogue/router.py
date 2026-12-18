"""Public, read-only parts catalogue for the separate Printex Sales website.

The sales site reads the inventory through these three endpoints and nothing else.
Everything here is a WHITELIST: a field is sent only if it is written below. That is
on purpose — the staff product endpoints carry the USD purchase cost, supplier names,
exact stock counts and the register notes, and none of that may ever reach a
customer-facing site, now or after someone adds a column later.

  * only ACTIVE parts (never inactive / discontinued ones);
  * the selling price in KES cents, or null for parts that still need pricing (the
    site then shows "Request a quote"); PUBLIC_SHOW_PRICES=false hides every price;
  * stock as a word — in_stock / limited / on_request — never a number;
  * no suppliers, no buying price, no register notes, no SKU.

Responses carry Cache-Control so the website's host and any CDN can reuse them and the
free backend is not woken for every visitor.
"""
from typing import Any, List, Literal, Optional

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from app.config import settings
from app.core.exceptions import NotFoundError
from app.database import get_db
from app.products.models import Category, InventoryItem, Product, ProductStatus

router = APIRouter(prefix="/public", tags=["Public catalogue"])

CACHE = "public, max-age=60, s-maxage=300, stale-while-revalidate=600"
MAX_IMAGES = 8

Availability = Literal["in_stock", "limited", "on_request"]


class PublicPart(BaseModel):
    slug: str
    name: str
    part_number: Optional[str] = None
    short_description: Optional[str] = None
    unit: Optional[str] = None
    price_kes: Optional[int] = None        # cents; null = ask for a quote
    thumbnail_url: Optional[str] = None
    category_name: Optional[str] = None
    category_slug: Optional[str] = None
    availability: Availability


class PublicPartDetail(PublicPart):
    description: Optional[str] = None
    functionality: Optional[str] = None
    images: List[str] = []
    updated_at: Optional[str] = None
    related: List[PublicPart] = []


class PublicPage(BaseModel):
    items: List[PublicPart]
    total: int
    page: int
    limit: int
    pages: int


class SitemapEntry(BaseModel):
    slug: str
    updated_at: Optional[str] = None


def _images(raw: Any) -> List[str]:
    """Photo addresses as plain strings, whether stored as "url" or {"url": ...}."""
    out: List[str] = []
    for item in raw or []:
        url = item.get("url") if isinstance(item, dict) else item
        if isinstance(url, str) and url.strip() and url.strip() not in out:
            out.append(url.strip())
        if len(out) >= MAX_IMAGES:
            break
    return out


def _price(p: Product) -> Optional[int]:
    if not settings.PUBLIC_SHOW_PRICES or p.needs_pricing:
        return None
    return int(p.price_kes) if p.price_kes and p.price_kes > 0 else None


def _availability(stock: Optional[tuple]) -> Availability:
    qty, reserved, reorder = stock or (0, 0, 0)
    avail = max(0, int(qty) - int(reserved))
    if avail <= 0:
        return "on_request"
    return "limited" if avail <= int(reorder) else "in_stock"


async def _stock_map(db: AsyncSession, ids: List[str]) -> dict:
    """product id -> (on hand, reserved, reorder point), summed over every branch."""
    if not ids:
        return {}
    rows = await db.execute(
        select(
            InventoryItem.product_id,
            func.coalesce(func.sum(InventoryItem.quantity_on_hand), 0),
            func.coalesce(func.sum(InventoryItem.quantity_reserved), 0),
            func.coalesce(func.max(InventoryItem.reorder_point), 0),
        ).where(InventoryItem.product_id.in_(ids)).group_by(InventoryItem.product_id)
    )
    return {pid: (qty, res, rp) for pid, qty, res, rp in rows.all()}


def _card(p: Product, stock: dict) -> PublicPart:
    cat = p.category
    return PublicPart(
        slug=p.slug,
        name=p.name,
        part_number=p.part_number,
        short_description=p.short_description,
        unit=p.unit,
        price_kes=_price(p),
        thumbnail_url=p.thumbnail_url,
        category_name=cat.name if cat else None,
        category_slug=cat.slug if cat else None,
        availability=_availability(stock.get(p.id)),
    )


def _like(text: str) -> str:
    """Escape LIKE wildcards so a visitor typing % or _ searches for those characters."""
    return "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


@router.get("/parts", response_model=PublicPage)
async def list_parts(
    response: Response,
    db: AsyncSession = Depends(get_db),
    search: Optional[str] = Query(None, max_length=100),
    category: Optional[str] = Query(None, max_length=200, description="category slug"),
    page: int = Query(1, ge=1, le=10000),
    limit: int = Query(24, ge=1, le=60),
):
    query = select(Product).where(Product.status == ProductStatus.ACTIVE)

    if category:
        cat = (await db.execute(
            select(Category).where(Category.slug == category, Category.is_active == True)  # noqa: E712
        )).scalar_one_or_none()
        if cat is None:
            raise NotFoundError("Category")
        kids = (await db.execute(select(Category.id).where(Category.parent_id == cat.id))).scalars().all()
        query = query.where(Product.category_id.in_([cat.id, *kids]))

    term = (search or "").strip()
    if term:
        like = _like(term)
        query = query.where(or_(
            Product.name.ilike(like, escape="\\"),
            Product.part_number.ilike(like, escape="\\"),
            Product.short_description.ilike(like, escape="\\"),
        ))

    total = (await db.execute(select(func.count()).select_from(query.subquery()))).scalar() or 0
    rows = (await db.execute(
        query.options(joinedload(Product.category))
        .order_by(Product.name, Product.id)
        .offset((page - 1) * limit).limit(limit)
    )).scalars().all()
    stock = await _stock_map(db, [p.id for p in rows])

    response.headers["Cache-Control"] = CACHE
    return PublicPage(
        items=[_card(p, stock) for p in rows],
        total=total, page=page, limit=limit, pages=(total + limit - 1) // limit,
    )


@router.get("/parts/{slug}", response_model=PublicPartDetail)
async def get_part(slug: str, response: Response, db: AsyncSession = Depends(get_db)):
    p = (await db.execute(
        select(Product)
        .where(Product.slug == slug, Product.status == ProductStatus.ACTIVE)
        .options(joinedload(Product.category))
    )).scalar_one_or_none()
    if p is None:
        raise NotFoundError("Part")

    related: List[Product] = []
    if p.category_id:
        related = (await db.execute(
            select(Product)
            .where(Product.category_id == p.category_id, Product.id != p.id,
                   Product.status == ProductStatus.ACTIVE)
            .options(joinedload(Product.category))
            .order_by(Product.name, Product.id).limit(6)
        )).scalars().all()
    stock = await _stock_map(db, [p.id, *[r.id for r in related]])

    card = _card(p, stock)
    response.headers["Cache-Control"] = CACHE
    return PublicPartDetail(
        **card.model_dump(),
        description=p.description,
        functionality=p.functionality,
        images=_images(p.images) or ([p.thumbnail_url] if p.thumbnail_url else []),
        updated_at=p.updated_at.isoformat() if p.updated_at else None,
        related=[_card(r, stock) for r in related],
    )


@router.get("/sitemap", response_model=List[SitemapEntry])
async def sitemap(response: Response, db: AsyncSession = Depends(get_db)):
    """Every published part's address and last change — for the website's sitemap.xml."""
    rows = (await db.execute(
        select(Product.slug, Product.updated_at)
        .where(Product.status == ProductStatus.ACTIVE)
        .order_by(Product.slug).limit(50000)
    )).all()
    response.headers["Cache-Control"] = CACHE
    return [SitemapEntry(slug=s, updated_at=u.isoformat() if u else None) for s, u in rows]
