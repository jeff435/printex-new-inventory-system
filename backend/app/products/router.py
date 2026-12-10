from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, or_, cast, Integer
from sqlalchemy.orm import selectinload, joinedload
from sqlalchemy.exc import ProgrammingError, OperationalError
from typing import Optional, List
import re
import uuid
from datetime import datetime, timezone
from slugify import slugify

from app.products.inventory_excel import render_inventory_excel, render_inventory_pdf
from app.database import get_db
from app.core.deps import (
    get_current_user, get_current_user_optional,
    require_catalog_manager, require_manager_or_director, require_staff,
)
from app.core.exceptions import NotFoundError, ConflictError, ValidationError
from app.products.models import (
    Product, ProductStatus, Category, Brand, InventoryItem, StockStatus,
    StockMovement, StockMovementReason, ProductSupplier,
)
from app.products.schemas import (
    ProductOut, ProductListItem, ProductCreate, ProductUpdate,
    CategoryOut, CategoryCreate, CategoryUpdate,
    BrandOut, BrandCreate, InventoryOut, InventoryUpdate,
)
from app.auth.models import User, UserRole
from app.core.deps import STAFF_ROLES

async def _fetch_product_with_suppliers(db: AsyncSession, product_id: str):
    """Re-fetch a single product with its suppliers eager-loaded, degrading
    gracefully to suppliers=[] if the product_suppliers migration
    (009_product_suppliers.sql) hasn't been run against this database yet —
    same reasoning as the list_products fallback above. Used by every
    endpoint (get/create/update) that returns a full ProductOut, so none of
    them 500 on a missing migration. Returns a plain dict, safe to hand to
    ProductOut.model_validate — never the raw ORM object, since touching an
    un-loaded product.suppliers on that object later would still trigger a
    lazy-load crash (MissingGreenlet) outside this function's await context.
    """
    try:
        result = await db.execute(
            select(Product)
            .where(Product.id == product_id)
            .options(
                joinedload(Product.category).selectinload(Category.children),
                joinedload(Product.brand),
                selectinload(Product.suppliers).joinedload(ProductSupplier.supplier),
            )
        )
        product = result.scalar_one()
        return product
    except (ProgrammingError, OperationalError):
        await db.rollback()
        result = await db.execute(
            select(Product)
            .where(Product.id == product_id)
            .options(
                joinedload(Product.category).selectinload(Category.children),
                joinedload(Product.brand),
            )
        )
        product = result.scalar_one()
        return {
            **{c.name: getattr(product, c.name) for c in product.__table__.columns},
            "category": product.category,
            "brand": product.brand,
            "suppliers": [],
        }


# ── Automatic identifiers ────────────────────────────────────────────────────
# `sku` is this system's own identity for a part and carries a UNIQUE
# constraint. It used to be typed by hand on every "Add Product" form, which
# made it the single most common way to fail a save (a duplicate 409) and let
# two people invent two different conventions for the same shelf. It is now
# generated here and never entered by a human.
#
# Shape: PX-<segment>-<00001>
#   segment = the register column letter ("A".."F") when the category name
#             carries one, else the first three alphanumerics of the category
#             name, else GEN for an uncategorised part.
# The counter is per-segment, so parts group readably by category, and the
# generator re-checks the database for each candidate rather than trusting the
# max — two staff adding a part at the same moment would otherwise compute the
# same next number.
SKU_PREFIX = "PX"
_SKU_SCAN_LIMIT = 50


def _sku_segment_from_category(cat: Optional[Category]) -> str:
    if cat is None or not cat.name:
        return "GEN"
    # "A — Valves" -> "A"
    head = cat.name.split(" — ")[0].strip()
    if head and len(head) <= 3 and head.isalnum():
        return head.upper()
    letters = re.sub(r"[^A-Za-z0-9]", "", cat.name).upper()
    return letters[:3] or "GEN"


async def _generate_sku(db: AsyncSession, category_id: Optional[str]) -> str:
    cat = await db.get(Category, category_id) if category_id else None
    prefix = f"{SKU_PREFIX}-{_sku_segment_from_category(cat)}-"

    result = await db.execute(select(Product.sku).where(Product.sku.like(f"{prefix}%")))
    highest = 0
    for (sku,) in result.all():
        tail = (sku or "")[len(prefix):]
        if tail.isdigit():
            highest = max(highest, int(tail))

    for n in range(highest + 1, highest + 1 + _SKU_SCAN_LIMIT):
        candidate = f"{prefix}{n:05d}"
        taken = await db.execute(select(Product.id).where(Product.sku == candidate))
        if taken.scalar_one_or_none() is None:
            return candidate

    # Pathological case only (50 consecutive numbers all taken by a concurrent
    # import). Still unique, just not sequential — better than raising.
    return f"{prefix}{uuid.uuid4().hex[:6].upper()}"


async def _unique_slug(db: AsyncSession, base: str) -> str:
    """Two parts legitimately share a name ("Gripper Pad" on two presses), but
    `slug` is UNIQUE — so an unsuffixed slug turned the second save into a
    raw 500 from the database driver rather than a usable message."""
    base = (slugify(base) or "part")[:480]
    candidate = base
    n = 2
    while True:
        taken = await db.execute(select(Product.id).where(Product.slug == candidate))
        if taken.scalar_one_or_none() is None:
            return candidate
        candidate = f"{base}-{n}"
        n += 1


router = APIRouter(prefix="/products", tags=["Products"])
inventory_router = APIRouter(prefix="/inventory", tags=["Inventory"])
categories_router = APIRouter(prefix="/categories", tags=["Categories"])
brands_router = APIRouter(prefix="/brands", tags=["Brands"])


# ── Categories ───────────────────────────────────────────────────────────────

# ── Categories: register sequence A, B, C … ─────────────────────────────────
# The parts register is organised in lettered columns (A = Valves, B = Bellows,
# C = Suckers …). Categories keep that order — by `sort_order`, NOT alphabetical
# by name — and the letter is simply the category's place in that sequence. A
# category added later takes the first free letter, and the order can be changed
# with the up/down arrows on the Categories page (that swaps two letters).

_TYPED_LETTER = re.compile(r"\s*\(\s*Category\s+[A-Za-z]+\s*\)\s*$", re.I)


def _clean_category_name(name: str) -> str:
    """The letter is automatic now, so drop a hand-typed "(Category C)" suffix."""
    return _TYPED_LETTER.sub("", name or "").strip()


def _code_for(index: int) -> str:
    """0 -> A, 1 -> B … 25 -> Z, 26 -> AA …"""
    n, out = index + 1, ""
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


_TOP_ORDER = (Category.sort_order, Category.created_at, func.lower(Category.name))


async def _top_level(db: AsyncSession) -> list:
    rows = await db.execute(
        select(Category)
        .where(Category.is_active == True, Category.parent_id == None)  # noqa: E712
        .options(selectinload(Category.children))
        .order_by(*_TOP_ORDER)
    )
    cats = list(rows.scalars().all())
    # The letter is the category's own slot (sort_order 0 = A ... 20 = U ... 25 = Z),
    # so a gap in the register (this shop has A-I then U-Z) keeps every letter
    # where the register has it. If two categories ever share a slot, or one has
    # none, fall back to plain order so nothing shows the same letter twice.
    slots = [c.sort_order for c in cats]
    explicit = all(s is not None and s >= 0 for s in slots) and len(set(slots)) == len(slots)
    for i, c in enumerate(cats):
        c.code = _code_for(c.sort_order if explicit else i)
    return cats


async def _one_with_code(db: AsyncSession, category_id: str):
    for c in await _top_level(db):
        if c.id == category_id:
            return c
    result = await db.execute(
        select(Category).where(Category.id == category_id).options(selectinload(Category.children)))
    return result.scalar_one()


@categories_router.get("", response_model=List[CategoryOut])
async def list_categories(db: AsyncSession = Depends(get_db)):
    return await _top_level(db)


@categories_router.post("", response_model=CategoryOut, status_code=201)
async def create_category(
    body: CategoryCreate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_catalog_manager),
):
    slug = body.slug.strip() if body.slug else slugify(body.name)
    existing = await db.execute(select(Category).where(Category.slug == slug))
    if existing.scalar_one_or_none():
        raise ConflictError(f"Category with slug '{slug}' already exists")

    sort_order = body.sort_order
    if not body.parent_id and not sort_order:
        # next place in the A, B, C … sequence
        used = {s for (s,) in (await db.execute(
            select(Category.sort_order).where(Category.parent_id == None, Category.is_active == True)  # noqa: E711,E712
        )).all() if s is not None}
        sort_order = next(n for n in range(0, len(used) + 1) if n not in used)   # first free letter

    cat = Category(
        id=str(uuid.uuid4()),
        name=_clean_category_name(body.name) or body.name,
        slug=slug,
        description=body.description,
        image_url=body.image_url,
        parent_id=body.parent_id,
        sort_order=sort_order,
    )
    db.add(cat)
    await db.commit()
    return await _one_with_code(db, cat.id)


@categories_router.post("/{category_id}/move", response_model=List[CategoryOut])
async def move_category(
    category_id: str,
    direction: str = Query(..., pattern="^(up|down)$"),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_catalog_manager),
):
    """Swap a category with its neighbour — changes its letter (up = earlier)."""
    cats = await _top_level(db)
    idx = next((i for i, c in enumerate(cats) if c.id == category_id), None)
    if idx is None:
        raise NotFoundError("Category")
    slots = [c.sort_order for c in cats]
    if len(set(slots)) != len(slots) or any(s is None or s < 0 for s in slots):
        for i, c in enumerate(cats):      # ties or blanks: make the order explicit first
            c.sort_order = i
    j = idx - 1 if direction == "up" else idx + 1
    if 0 <= j < len(cats):
        cats[idx].sort_order, cats[j].sort_order = cats[j].sort_order, cats[idx].sort_order
    await db.commit()
    return await _top_level(db)


@categories_router.patch("/{category_id}", response_model=CategoryOut)
async def update_category(
    category_id: str,
    body: CategoryUpdate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_catalog_manager),
):
    cat = await db.get(Category, category_id)
    if not cat:
        raise NotFoundError("Category")

    for field, value in body.model_dump(exclude_none=True).items():
        if field == "name":
            value = _clean_category_name(value) or value
        setattr(cat, field, value)

    await db.commit()
    return await _one_with_code(db, category_id)


@categories_router.delete("/{category_id}", status_code=204)
async def delete_category(
    category_id: str,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_catalog_manager),
):
    cat = await db.get(Category, category_id)
    if not cat:
        raise NotFoundError("Category")
    cat.is_active = False
    await db.commit()


# ── Brands ───────────────────────────────────────────────────────────────────

@brands_router.get("", response_model=List[BrandOut])
async def list_brands(db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Brand).where(Brand.is_active == True).order_by(Brand.name)
    )
    return result.scalars().all()


@brands_router.post("", response_model=BrandOut, status_code=201)
async def create_brand(
    body: BrandCreate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_catalog_manager),
):
    slug = body.slug.strip() if body.slug else slugify(body.name)
    existing = await db.execute(select(Brand).where(Brand.slug == slug))
    if existing.scalar_one_or_none():
        raise ConflictError(f"Brand with slug '{slug}' already exists")

    brand = Brand(id=str(uuid.uuid4()), name=body.name,
                  slug=slug, logo_url=body.logo_url)
    db.add(brand)
    await db.commit()
    await db.refresh(brand)
    return brand


# ── Products ─────────────────────────────────────────────────────────────────

@router.get("", response_model=dict)
async def list_products(
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
    category_id: Optional[str] = Query(None),
    brand_id: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    min_price: Optional[int] = Query(None),
    max_price: Optional[int] = Query(None),
    in_stock: Optional[bool] = Query(None),
    is_online_exclusive: Optional[bool] = Query(None),
    status: Optional[str] = Query(None),
    stock_status: Optional[str] = Query(None, description="in_stock | low_stock | out_of_stock (staff only)"),
    page: int = Query(1, ge=1),
    # le=500: the Purchases page and the proforma part-picker ask for up to 200
    # parts at once; the old cap of 100 answered those with a 422 and the part
    # list silently came back empty.
    limit: int = Query(24, ge=1, le=500),
):
    # Any signed-in staff member (super_admin / director / secretary — see
    # STAFF_ROLES in app.core.deps) sees the full catalog in every status,
    # including parts awaiting pricing or not yet published. This used to
    # check the old, no-longer-used branch_manager/inventory_manager roles
    # and left director/secretary falling through to the public-storefront
    # branch below, silently hiding every non-"active" part from them —
    # including inside the proforma-invoice product-search box, which calls
    # this same endpoint.
    is_manager = current_user is not None and current_user.role in STAFF_ROLES

    query = select(Product).options(
        joinedload(Product.category), joinedload(Product.brand),
        selectinload(Product.suppliers).joinedload(ProductSupplier.supplier),
    )

    if is_manager:
        # Admins/managers can see products in any status (and filter by one specifically)
        if status:
            query = query.where(Product.status == status.upper())
    else:
        # Public storefront only ever sees active products
        query = query.where(Product.status == ProductStatus.ACTIVE)

    if category_id:
        query = query.where(Product.category_id == category_id)
    if brand_id:
        query = query.where(Product.brand_id == brand_id)
    if search:
        # part_number is the identifier staff actually know a part by (e.g.
        # "CD102", "M2.184.1111/05") — sku is an internal generated code, not
        # what's written on the shelf or the customer's PO. Without matching
        # against part_number here, typing the part number staff actually
        # use turned up nothing, in every search box built on this endpoint
        # (Products page, the proforma-invoice line-item search, Inventory).
        query = query.where(
            or_(
                Product.name.ilike(f"%{search}%"),
                Product.description.ilike(f"%{search}%"),
                Product.sku.ilike(f"%{search}%"),
                Product.part_number.ilike(f"%{search}%"),
            )
        )
    if min_price is not None:
        query = query.where(Product.price_kes >= min_price)
    if max_price is not None:
        query = query.where(Product.price_kes <= max_price)
    if is_online_exclusive is not None:
        query = query.where(Product.is_online_exclusive == is_online_exclusive)

    # Stock filter (in_stock / low_stock / out_of_stock), summed over branches —
    # the same rule the badges use, so a filter and its badge never disagree.
    if is_manager and stock_status in ("in_stock", "low_stock", "out_of_stock"):
        inv = (
            select(
                InventoryItem.product_id.label("pid"),
                func.coalesce(func.sum(InventoryItem.quantity_on_hand), 0).label("q"),
                func.coalesce(func.sum(InventoryItem.quantity_reserved), 0).label("r"),
                func.coalesce(func.max(InventoryItem.reorder_point), 0).label("rp"),
            ).group_by(InventoryItem.product_id).subquery()
        )
        query = query.outerjoin(inv, inv.c.pid == Product.id)
        avail = func.coalesce(inv.c.q - inv.c.r, 0)
        rp = func.coalesce(inv.c.rp, 0)
        if stock_status == "out_of_stock":
            query = query.where(avail <= 0)
        elif stock_status == "low_stock":
            query = query.where(avail > 0, avail <= rp)
        else:
            query = query.where(avail > rp)

    # Total count
    count_q = select(func.count()).select_from(query.subquery())
    total = (await db.execute(count_q)).scalar()

    # Paginate
    offset = (page - 1) * limit
    used_fallback = False
    try:
        # Stable order: without one, Postgres may return a different slice each
        # time, so parts could repeat or vanish between pages.
        result = await db.execute(query.order_by(Product.name, Product.id).offset(offset).limit(limit))
        products = result.scalars().all()
    except (ProgrammingError, OperationalError):
        # product_suppliers migration (009_product_suppliers.sql) hasn't been
        # run against this database yet, so the supplier eager-load below
        # fails on every single product listing — this used to take the
        # whole page down silently (frontend showed "No products yet" with
        # no error). Degrade gracefully instead: retry without that eager
        # load so the catalogue still loads; supplier tags just won't show
        # until the migration is applied.
        await db.rollback()
        fallback_query = select(Product).options(
            joinedload(Product.category), joinedload(Product.brand),
        )
        if is_manager:
            if status:
                fallback_query = fallback_query.where(Product.status == status.upper())
        else:
            fallback_query = fallback_query.where(Product.status == ProductStatus.ACTIVE)
        if category_id:
            fallback_query = fallback_query.where(Product.category_id == category_id)
        if brand_id:
            fallback_query = fallback_query.where(Product.brand_id == brand_id)
        if search:
            fallback_query = fallback_query.where(
                or_(
                    Product.name.ilike(f"%{search}%"),
                    Product.description.ilike(f"%{search}%"),
                    Product.sku.ilike(f"%{search}%"),
                    Product.part_number.ilike(f"%{search}%"),
                )
            )
        if min_price is not None:
            fallback_query = fallback_query.where(Product.price_kes >= min_price)
        if max_price is not None:
            fallback_query = fallback_query.where(Product.price_kes <= max_price)
        if is_online_exclusive is not None:
            fallback_query = fallback_query.where(Product.is_online_exclusive == is_online_exclusive)
        result = await db.execute(fallback_query.order_by(Product.name, Product.id).offset(offset).limit(limit))
        products = result.scalars().all()
        used_fallback = True

    if used_fallback:
        # suppliers wasn't eager-loaded on this path (that's the whole point
        # of the fallback — see above), so letting ProductListItem touch
        # p.suppliers here would trigger a lazy-load outside an await
        # context and raise MissingGreenlet, crashing the request anyway.
        # Build items by hand with suppliers forced to [] instead.
        items = [
            ProductListItem.model_validate(
                {**{c.name: getattr(p, c.name) for c in p.__table__.columns}, "suppliers": []}
            )
            for p in products
        ]
    else:
        items = [ProductListItem.model_validate(p) for p in products]

    # Attach stock (summed over branches) + category to each row.
    ids = [p.id for p in products]
    stock_map: dict = {}
    if ids:
        rows = await db.execute(
            select(
                InventoryItem.product_id,
                func.coalesce(func.sum(InventoryItem.quantity_on_hand), 0),
                func.coalesce(func.sum(InventoryItem.quantity_reserved), 0),
                func.coalesce(func.max(InventoryItem.reorder_point), 0),
            ).where(InventoryItem.product_id.in_(ids)).group_by(InventoryItem.product_id)
        )
        for pid, qty, reserved, rp in rows.all():
            stock_map[pid] = (int(qty), int(reserved), int(rp))
    by_id = {p.id: p for p in products}
    enriched = []
    for it in items:
        qty, reserved, rp = stock_map.get(it.id, (0, 0, 0))
        avail = max(0, qty - reserved)
        status_val = "out_of_stock" if avail <= 0 else ("low_stock" if avail <= rp else "in_stock")
        src = by_id.get(it.id)
        cat = src.category if src is not None else None
        enriched.append(it.model_copy(update={
            # Signed-out callers never get the purchase cost (all three staff
            # roles are unchanged and still see it).
            **({"buying_price_usd": None} if current_user is None else {}),
            "quantity_on_hand": qty,
            "reorder_point": rp,
            "stock_status": status_val,
            "category_id": cat.id if cat else None,
            "category_name": cat.name if cat else None,
        }))
    items = enriched

    return {
        "items": items,
        "total": total,
        "page": page,
        "limit": limit,
        "pages": (total + limit - 1) // limit,
    }


@router.get("/{slug_or_id}", response_model=ProductOut)
async def get_product(
    slug_or_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: Optional[User] = Depends(get_current_user_optional),
):
    product = await _get_product_inner(slug_or_id, db)
    out = ProductOut.model_validate(product)
    update: dict = {}

    # Live stock (summed over branches) for the part's detail view.
    row = (await db.execute(
        select(
            func.coalesce(func.sum(InventoryItem.quantity_on_hand), 0),
            func.coalesce(func.sum(InventoryItem.quantity_reserved), 0),
            func.coalesce(func.max(InventoryItem.reorder_point), 0),
        ).where(InventoryItem.product_id == out.id)
    )).one()
    qty, reserved, rp = int(row[0]), int(row[1]), int(row[2])
    avail = max(0, qty - reserved)
    update.update(
        quantity_on_hand=qty, reorder_point=rp,
        stock_status="out_of_stock" if avail <= 0 else ("low_stock" if avail <= rp else "in_stock"),
    )
    if current_user is None:
        update["buying_price_usd"] = None   # never to signed-out callers
    return out.model_copy(update=update)


async def _get_product_inner(slug_or_id: str, db: AsyncSession):
    import re
    is_uuid = bool(re.match(
        r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
        slug_or_id, re.IGNORECASE
    ))

    if is_uuid:
        condition = or_(Product.slug == slug_or_id, Product.id == slug_or_id)
    else:
        condition = Product.slug == slug_or_id

    try:
        result = await db.execute(
            select(Product)
            .where(condition)
            .options(
                joinedload(Product.category).selectinload(Category.children),
                joinedload(Product.brand),
                selectinload(Product.suppliers).joinedload(ProductSupplier.supplier),
            )
        )
        product = result.scalar_one_or_none()
        if not product:
            raise NotFoundError("Product")
        return product
    except (ProgrammingError, OperationalError):
        # Same missing-migration fallback as list_products above. Re-fetch by
        # the *resolved* id through the shared helper, which itself never
        # touches the un-loaded suppliers relationship on the ORM object —
        # doing that here (e.g. via product.id after a plain fallback query)
        # was the same MissingGreenlet trap as before, just one level deeper:
        # it used to make the Edit button's product-detail fetch 500, which
        # the frontend then silently showed as a blank "Add Product" form.
        await db.rollback()
        result = await db.execute(select(Product.id).where(condition))
        product_id = result.scalar_one_or_none()
        if not product_id:
            raise NotFoundError("Product")
        return await _fetch_product_with_suppliers(db, product_id)


@router.post("", response_model=ProductOut, status_code=201)
async def create_product(
    body: ProductCreate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_catalog_manager),
):
    # SKU is generated, not typed — see _generate_sku above. A caller may
    # still pass one explicitly (the register import does, to preserve codes
    # already written on the shelf), and that path keeps its duplicate check.
    supplied_sku = (body.sku or "").strip()
    if supplied_sku:
        existing = await db.execute(select(Product).where(Product.sku == supplied_sku))
        if existing.scalar_one_or_none():
            raise ConflictError(f"SKU '{supplied_sku}' already exists")
        sku = supplied_sku
    else:
        sku = await _generate_sku(db, body.category_id)

    slug = await _unique_slug(db, (body.slug or "").strip() or body.name)

    data = body.model_dump(exclude={"status", "suppliers", "sku", "slug"})
    product = Product(id=str(uuid.uuid4()), sku=sku, slug=slug, **data)
    if body.status:
        try:
            product.status = ProductStatus(body.status.lower())
        except ValueError:
            raise ValidationError(f"Invalid status: '{body.status}'")

    db.add(product)
    try:
        for row in body.suppliers:
            db.add(ProductSupplier(
                id=str(uuid.uuid4()), product_id=product.id,
                supplier_id=row.supplier_id, price_usd=row.price_usd,
            ))
        await db.commit()
    except (ProgrammingError, OperationalError):
        # product_suppliers table doesn't exist yet (migration
        # 009_product_suppliers.sql not applied) — still create the product
        # itself rather than 500ing the whole "Add Product" action; supplier
        # tags just won't be saved until the migration is applied.
        await db.rollback()
        db.add(product)
        await db.commit()

    return await _fetch_product_with_suppliers(db, product.id)


@router.patch("/{product_id}", response_model=ProductOut)
async def update_product(
    product_id: str,
    body: ProductUpdate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_catalog_manager),
):
    product = await db.get(Product, product_id)
    if not product:
        raise NotFoundError("Product")

    update_data = body.model_dump(exclude_none=True)
    status_value = update_data.pop("status", None)
    suppliers_value = update_data.pop("suppliers", None)
    # Giving a part a selling price makes it a priced part; without this a proforma
    # kept calling it "Not yet priced".
    if (update_data.get("price_kes") or 0) > 0:
        update_data["needs_pricing"] = False

    for field, value in update_data.items():
        setattr(product, field, value)

    if status_value:
        try:
            product.status = ProductStatus(status_value.lower())
        except ValueError:
            raise ValidationError(f"Invalid status: '{status_value}'")

    # suppliers is Optional[List[...]] on ProductUpdate — None means "not
    # touched" (edit form didn't send it), an empty list means "clear them
    # all". Either way, full replace rather than a merge: simplest to keep
    # correct, and the edit form always sends its complete current set.
    try:
        if suppliers_value is not None:
            await db.execute(
                ProductSupplier.__table__.delete().where(ProductSupplier.product_id == product_id)
            )
            for row in suppliers_value:
                db.add(ProductSupplier(
                    id=str(uuid.uuid4()), product_id=product_id,
                    supplier_id=row["supplier_id"], price_usd=row.get("price_usd"),
                ))
        await db.commit()
    except (ProgrammingError, OperationalError):
        # product_suppliers table doesn't exist yet — still commit the rest
        # of the edit (name, price, and critically `status`, which is how
        # the Deactivate/Activate toggle button on the Products page works).
        # Without this, a deactivate click was committing the status change
        # underneath, then crashing on this exact re-fetch before it could
        # respond — so the button looked broken even though the row had
        # already flipped in the database.
        await db.rollback()
        for field, value in update_data.items():
            setattr(product, field, value)
        if status_value:
            product.status = ProductStatus(status_value.lower())
        await db.commit()

    return await _fetch_product_with_suppliers(db, product_id)


@router.delete("/{product_id}", status_code=204)
async def delete_product(
    product_id: str,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_catalog_manager),
):
    product = await db.get(Product, product_id)
    if not product:
        raise NotFoundError("Product")
    product.status = ProductStatus.INACTIVE
    await db.commit()


# ── Inventory ─────────────────────────────────────────────────────────────────

def _apply_inventory_filters(query, branch_id, search, stock_status, letter):
    """Shared by the list, the letter tabs and the Excel export so a count on a
    tab, a row in the table and a line in the export always agree.
    Product is always joined (explicitly) because the register letter lives there."""
    query = query.join(Product, InventoryItem.product_id == Product.id)
    if branch_id:
        query = query.where(InventoryItem.branch_id == branch_id)
    if stock_status:
        query = query.where(InventoryItem.stock_status == stock_status.upper())
    if search:
        query = query.where(
            or_(Product.name.ilike(f"%{search}%"),
                Product.sku.ilike(f"%{search}%"),
                Product.part_number.ilike(f"%{search}%"))
        )
    if letter:
        letter = letter.strip().upper()
        if letter in ("OTHER", "-", "NONE"):
            query = query.where(Product.register_column.is_(None))
        elif len(letter) == 1 and "A" <= letter <= "Z":
            query = query.where(Product.register_column == letter)
        else:
            raise ValidationError("register_column must be a letter A-Z or 'other'")
    return query


# Register order: A, B, C ... Z, then the older price-list parts (no letter), and
# inside a letter by part code. InventoryItem.id is the unique tiebreaker so a row
# can never appear on two pages.
# The code's number (PTX-J012 -> 12) orders a letter's parts in register sequence even when a part
# kept an older code (PTX-N070 filed under Z) - plain text order would float those to the top.
_SKU_NUMBER = func.coalesce(cast(func.substring(Product.sku, "([0-9]+)$"), Integer), 0)
_REGISTER_ORDER = (Product.register_column.asc().nulls_last(), _SKU_NUMBER.asc(), Product.sku.asc(), InventoryItem.id.asc())


@inventory_router.get("", response_model=dict)
async def list_inventory(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_staff),
    branch_id: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    stock_status: Optional[str] = Query(None),
    register_column: Optional[str] = Query(None, description="A-Z, or 'other' for parts without a register letter"),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
):
    """Omit branch_id to see stock across every branch — used by directors
    and the super admin for a full-system view. Rows come back in register
    order (A, B, C ... Z); register_column narrows to one letter."""
    query = select(InventoryItem).options(joinedload(InventoryItem.product))
    query = _apply_inventory_filters(query, branch_id, search, stock_status, register_column)

    count_q = select(func.count()).select_from(query.order_by(None).subquery())
    total = (await db.execute(count_q)).scalar()

    offset = (page - 1) * limit
    result = await db.execute(query.order_by(*_REGISTER_ORDER).offset(offset).limit(limit))
    items = result.scalars().unique().all()

    out = [InventoryOut.model_validate(i) for i in items]
    if current_user.role == UserRole.SECRETARY:
        # Buying (USD) prices are for the admin and director only.
        for o in out:
            if o.product:
                o.product.buying_price_usd = None
    return {
        "items": out,
        "total": total,
        "page": page,
        "limit": limit,
        "pages": max(1, -(-total // limit)),
    }


@inventory_router.get("/letters")
async def inventory_letters(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_staff),
    branch_id: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    stock_status: Optional[str] = Query(None),
):
    """One entry per register letter for the A-Z tabs on the Inventory page:
    parts, units on hand, and (admin / director only) the stock value. It honours
    the same branch / search / status filters as the table, so a tab's count is
    exactly what you get when you click it. Letters with no parts are still
    listed (count 0) so the A-Z row is always complete."""
    base = select(
        Product.register_column.label("letter"),
        func.count(func.distinct(Product.id)).label("parts"),
        func.coalesce(func.sum(func.greatest(InventoryItem.quantity_on_hand, 0)), 0).label("units"),
        func.coalesce(func.sum(
            func.greatest(InventoryItem.quantity_on_hand, 0) * func.coalesce(Product.price_kes, 0)), 0).label("value_kes"),
        func.coalesce(func.sum(
            func.greatest(InventoryItem.quantity_on_hand, 0) * func.coalesce(Product.buying_price_usd, 0)), 0).label("cost_usd"),
    ).select_from(InventoryItem)
    base = _apply_inventory_filters(base, branch_id, search, stock_status, None).group_by(Product.register_column)
    found = {r.letter: r for r in (await db.execute(base)).all()}

    # Names of the register categories, for the heading shown when a tab is open.
    cat_rows = (await db.execute(
        select(Product.register_column, Category.name)
        .join(Category, Product.category_id == Category.id)
        .where(Product.register_column.is_not(None))
        .group_by(Product.register_column, Category.name))).all()
    cat_names = {}
    for letter, name in cat_rows:
        cat_names.setdefault(letter, name)

    privileged = current_user.role != UserRole.SECRETARY
    letters = [chr(c) for c in range(ord("A"), ord("Z") + 1)] + [None]
    out = []
    for letter in letters:
        r = found.get(letter)
        row = {
            "letter": letter or "other",
            "name": cat_names.get(letter) if letter else "Older price-list parts",
            "parts": int(r.parts) if r else 0,
            "units": int(r.units) if r else 0,
        }
        if privileged:
            row["value_kes"] = round((int(r.value_kes) if r else 0) / 100, 2)
            row["cost_usd"] = round((int(r.cost_usd) if r else 0) / 100, 2)
        out.append(row)
    return {
        "letters": out,
        "total_parts": sum(x["parts"] for x in out),
        "total_units": sum(x["units"] for x in out),
    }


@inventory_router.get("/export/excel")
async def export_inventory_excel(
    db: AsyncSession = Depends(get_db),
    # Same access as list_inventory above: super_admin, director, secretary —
    # this is what powers the secretary's "Export to Excel" button on
    # /admin/inventory so records can be printed/kept outside the app.
    _: User = Depends(require_staff),
    branch_id: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    stock_status: Optional[str] = Query(None),
    register_column: Optional[str] = Query(None),
):
    """Excel workbook for stock analysis: an 'All Inventory' sheet plus
    dedicated 'Low Stock' and 'Out of Stock' sheets, honouring the same
    branch/search/status filters as the on-screen table."""
    all_items = await _inventory_export_rows(db, branch_id, search, stock_status, register_column)
    low_stock_items = [d for d in all_items if d["stock_status"] == "LOW_STOCK"]
    out_of_stock_items = [d for d in all_items if d["stock_status"] == "OUT_OF_STOCK"]

    xlsx_bytes = render_inventory_excel(all_items, low_stock_items, out_of_stock_items)
    filename = f"printex-inventory-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@inventory_router.get("/export/pdf")
async def export_inventory_pdf(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_staff),
    branch_id: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    stock_status: Optional[str] = Query(None),
    register_column: Optional[str] = Query(None),
):
    """The same list as a PDF (quantities only, no prices) - for sharing."""
    rows = await _inventory_export_rows(db, branch_id, search, stock_status, register_column)
    filename = f"printex-inventory-{datetime.now(timezone.utc).date()}.pdf"
    return Response(content=render_inventory_pdf(rows), media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})


async def _inventory_export_rows(db, branch_id, search, stock_status, register_column) -> list[dict]:
    query = select(InventoryItem).options(
        joinedload(InventoryItem.product), joinedload(InventoryItem.branch))
    query = _apply_inventory_filters(query, branch_id, search, stock_status, register_column)

    result = await db.execute(query.order_by(*_REGISTER_ORDER))
    rows = result.scalars().unique().all()

    def as_dict(item):
        return {
            "sku": item.product.sku if item.product else "",
            "part_number": (item.product.part_number if item.product else None) or "",
            "product_name": item.product.name if item.product else "",
            "branch_name": item.branch.name if item.branch else "",
            "quantity_on_hand": item.quantity_on_hand,
            "quantity_reserved": item.quantity_reserved,
            "reorder_point": item.reorder_point,
            "stock_status": item.stock_status.value if hasattr(item.stock_status, "value") else item.stock_status,
        }

    return [as_dict(i) for i in rows]


@inventory_router.get("/{branch_id}", response_model=List[InventoryOut])
async def get_branch_inventory(
    branch_id: str,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_staff),
    low_stock_only: bool = Query(False),
):
    query = (
        select(InventoryItem)
        .where(InventoryItem.branch_id == branch_id)
        .options(joinedload(InventoryItem.product))
    )
    if low_stock_only:
        query = query.where(
            InventoryItem.stock_status.in_(
                [StockStatus.LOW_STOCK, StockStatus.OUT_OF_STOCK])
        )
    result = await db.execute(query)
    return result.scalars().all()


@inventory_router.patch("/{inventory_id}", response_model=InventoryOut)
async def update_inventory(
    inventory_id: str,
    body: InventoryUpdate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_catalog_manager),
):
    item = await db.get(InventoryItem, inventory_id)
    if not item:
        raise NotFoundError("Inventory item")

    for field, value in body.model_dump(exclude_none=True).items():
        setattr(item, field, value)

    item.update_stock_status()
    await db.commit()

    result = await db.execute(
        select(InventoryItem)
        .where(InventoryItem.id == inventory_id)
        .options(joinedload(InventoryItem.product))
    )
    return result.scalar_one()


@inventory_router.post("/restock/{product_id}/{branch_id}", response_model=InventoryOut)
async def restock(
    product_id: str,
    branch_id: str,
    quantity: int = Query(..., gt=0),
    note: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_catalog_manager),
):
    """Add stock to a branch. Creates inventory record if it doesn't exist.

    Writes a StockMovement row, same as /adjust. It previously moved
    quantity_on_hand without recording anything, which meant stock added this
    way existed on the shelf but was invisible to the whole analytics layer —
    absent from Goods Received, from Top Moving Parts, from Net Stock Movement
    and from the ledger — so the dashboards and the shelf disagreed with no
    way to find out why."""
    result = await db.execute(
        select(InventoryItem).where(
            InventoryItem.product_id == product_id,
            InventoryItem.branch_id == branch_id,
        )
    )
    item = result.scalar_one_or_none()

    if not item:
        item = InventoryItem(
            id=str(uuid.uuid4()),
            product_id=product_id,
            branch_id=branch_id,
            quantity_on_hand=quantity,
            quantity_reserved=0,
        )
        db.add(item)
        await db.flush()  # populate column defaults (reorder_point, etc.) before use
    else:
        item.quantity_on_hand += quantity

    item.update_stock_status()

    db.add(StockMovement(
        id=str(uuid.uuid4()),
        product_id=product_id,
        branch_id=branch_id,
        quantity_delta=quantity,
        quantity_after=item.quantity_on_hand,
        reason=StockMovementReason.GOODS_RECEIVED,
        note=note,
        user_id=current_user.id,
    ))

    await db.commit()

    result = await db.execute(
        select(InventoryItem)
        .where(InventoryItem.product_id == product_id, InventoryItem.branch_id == branch_id)
        .options(joinedload(InventoryItem.product))
    )
    return result.scalar_one()


@inventory_router.post("/adjust/{product_id}/{branch_id}", response_model=InventoryOut)
async def adjust_stock(
    product_id: str,
    branch_id: str,
    delta: int,
    note: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_staff),
):
    """Manually add (positive delta) or deduct (negative delta) stock on
    hand, one button-press at a time. Unlike /restock above, this writes a
    row to stock_movements every time — so "who added or removed how much,
    and when" is answered by the ledger instead of only the current number
    on the shelf. Open to any staff member (including secretary), since
    they're the ones physically counting and adjusting stock day to day.
    """
    if delta == 0:
        raise ValidationError("Adjustment amount can't be zero")

    result = await db.execute(
        select(InventoryItem).where(
            InventoryItem.product_id == product_id,
            InventoryItem.branch_id == branch_id,
        )
    )
    item = result.scalar_one_or_none()

    if not item:
        if delta < 0:
            raise ValidationError("There's no stock on hand for this part yet")
        item = InventoryItem(
            id=str(uuid.uuid4()),
            product_id=product_id,
            branch_id=branch_id,
            quantity_on_hand=0,
            quantity_reserved=0,
        )
        db.add(item)
        await db.flush()

    new_quantity = item.quantity_on_hand + delta
    if new_quantity < 0:
        raise ValidationError(
            f"Only {item.quantity_on_hand} on hand — can't remove {abs(delta)}"
        )

    item.quantity_on_hand = new_quantity
    item.update_stock_status()

    db.add(StockMovement(
        id=str(uuid.uuid4()),
        product_id=product_id,
        branch_id=branch_id,
        quantity_delta=delta,
        quantity_after=new_quantity,
        reason=StockMovementReason.STOCK_TAKE,
        note=note,
        user_id=current_user.id,
    ))

    await db.commit()

    result = await db.execute(
        select(InventoryItem)
        .where(InventoryItem.product_id == product_id, InventoryItem.branch_id == branch_id)
        .options(joinedload(InventoryItem.product))
    )
    return result.scalar_one()


@inventory_router.post("/set/{product_id}/{branch_id}", response_model=InventoryOut)
async def set_stock(
    product_id: str,
    branch_id: str,
    quantity: int = Query(..., ge=0),
    note: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_staff),
):
    """Set the stock on hand to exactly `quantity` ("8 -> 10", "8 -> 3").

    Typing a count on the inventory page used to be sent as a difference worked
    out in the browser from whatever number it last saw. If the same save went
    out twice, or another phone/laptop changed the part in the meantime, the
    difference landed on a different base and the stock ended up somewhere
    random. Here the server locks the row, works the difference out from the real
    current number, and stores exactly the number that was typed - sending the
    same request twice is harmless. The ledger still records who changed it and
    by how much.
    """
    result = await db.execute(
        select(InventoryItem)
        .where(InventoryItem.product_id == product_id, InventoryItem.branch_id == branch_id)
        .with_for_update()
    )
    item = result.scalar_one_or_none()
    if not item:
        item = InventoryItem(
            id=str(uuid.uuid4()),
            product_id=product_id,
            branch_id=branch_id,
            quantity_on_hand=0,
            quantity_reserved=0,
        )
        db.add(item)
        await db.flush()

    delta = quantity - item.quantity_on_hand
    if delta != 0:
        item.quantity_on_hand = quantity
        item.update_stock_status()
        db.add(StockMovement(
            id=str(uuid.uuid4()),
            product_id=product_id,
            branch_id=branch_id,
            quantity_delta=delta,
            quantity_after=quantity,
            reason=StockMovementReason.STOCK_TAKE,
            note=note,
            user_id=current_user.id,
        ))
        await db.commit()

    result = await db.execute(
        select(InventoryItem)
        .where(InventoryItem.product_id == product_id, InventoryItem.branch_id == branch_id)
        .options(joinedload(InventoryItem.product))
        .execution_options(populate_existing=True)
    )
    return result.scalar_one()
