from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, or_
from sqlalchemy.orm import selectinload
from sqlalchemy.exc import ProgrammingError, OperationalError
from typing import Optional, List
import re
import uuid
from datetime import datetime, timezone
from slugify import slugify

from app.products.inventory_excel import render_inventory_excel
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
                selectinload(Product.category).selectinload(Category.children),
                selectinload(Product.brand),
                selectinload(Product.suppliers).selectinload(ProductSupplier.supplier),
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
                selectinload(Product.category).selectinload(Category.children),
                selectinload(Product.brand),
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

@categories_router.get("", response_model=List[CategoryOut])
async def list_categories(db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Category)
        .where(Category.is_active == True, Category.parent_id == None)
        .options(selectinload(Category.children))
        # Alphabetical, and it STAYS alphabetical when a category is added.
        # sort_order defaults to 0 for every row, so ordering by it alone left
        # the sequence entirely to the query planner — a newly created
        # category could surface anywhere in the list, and the order could
        # even change between two loads of the same page. Name is the tie-
        # break that makes the result deterministic; sort_order is kept first
        # so an explicit, non-zero ordering can still be set deliberately.
        .order_by(Category.sort_order, func.lower(Category.name))
    )
    return result.scalars().all()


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

    cat = Category(
        id=str(uuid.uuid4()),
        name=body.name,
        slug=slug,
        description=body.description,
        image_url=body.image_url,
        parent_id=body.parent_id,
        sort_order=body.sort_order,
    )
    db.add(cat)
    await db.commit()

    result = await db.execute(
        select(Category)
        .where(Category.id == cat.id)
        .options(selectinload(Category.children))
    )
    return result.scalar_one()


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
        setattr(cat, field, value)

    await db.commit()

    result = await db.execute(
        select(Category)
        .where(Category.id == category_id)
        .options(selectinload(Category.children))
    )
    return result.scalar_one()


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
    sees_cost = current_user is not None and current_user.role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR)

    query = select(Product).options(
        selectinload(Product.category), selectinload(Product.brand),
        selectinload(Product.suppliers).selectinload(ProductSupplier.supplier),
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
            selectinload(Product.category), selectinload(Product.brand),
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
            # Purchase cost is for the administrator and directors only — it
            # used to go out to every caller, including the public storefront
            # and secretaries.
            **({} if sees_cost else {"buying_price_usd": None}),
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
    if current_user is None or current_user.role not in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR):
        # Purchase cost is admin/director-only; never ship it to anyone else.
        update["buying_price_usd"] = None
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
                selectinload(Product.category).selectinload(Category.children),
                selectinload(Product.brand),
                selectinload(Product.suppliers).selectinload(ProductSupplier.supplier),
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
    current_user: User = Depends(require_catalog_manager),
):
    product = await db.get(Product, product_id)
    if not product:
        raise NotFoundError("Product")

    update_data = body.model_dump(exclude_none=True)
    if current_user.role not in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR):
        update_data.pop("buying_price_usd", None)  # cost is admin/director-only
    status_value = update_data.pop("status", None)
    suppliers_value = update_data.pop("suppliers", None)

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

@inventory_router.get("", response_model=dict)
async def list_inventory(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_staff),
    branch_id: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    stock_status: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
):
    """Omit branch_id to see stock across every branch — used by directors
    and the super admin for a full-system view."""
    query = select(InventoryItem).options(selectinload(InventoryItem.product))

    if branch_id:
        query = query.where(InventoryItem.branch_id == branch_id)
    if stock_status:
        query = query.where(InventoryItem.stock_status == stock_status.upper())
    if search:
        query = query.join(Product, InventoryItem.product_id == Product.id).where(
            or_(Product.name.ilike(f"%{search}%"),
                Product.sku.ilike(f"%{search}%"),
                Product.part_number.ilike(f"%{search}%"))
        )

    count_q = select(func.count()).select_from(query.subquery())
    total = (await db.execute(count_q)).scalar()

    offset = (page - 1) * limit
    result = await db.execute(query.order_by(InventoryItem.stock_status).offset(offset).limit(limit))
    items = result.scalars().all()

    return {
        "items": [InventoryOut.model_validate(i) for i in items],
        "total": total,
        "page": page,
        "limit": limit,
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
):
    """Excel workbook for stock analysis: an 'All Inventory' sheet plus
    dedicated 'Low Stock' and 'Out of Stock' sheets, honouring the same
    branch/search/status filters as the on-screen table."""
    query = select(InventoryItem).options(
        selectinload(InventoryItem.product), selectinload(InventoryItem.branch))

    if branch_id:
        query = query.where(InventoryItem.branch_id == branch_id)
    if stock_status:
        query = query.where(InventoryItem.stock_status == stock_status.upper())
    if search:
        query = query.join(Product, InventoryItem.product_id == Product.id).where(
            or_(Product.name.ilike(f"%{search}%"),
                Product.sku.ilike(f"%{search}%"),
                Product.part_number.ilike(f"%{search}%"))
        )

    result = await db.execute(query.order_by(InventoryItem.stock_status))
    rows = result.scalars().all()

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

    all_items = [as_dict(i) for i in rows]
    low_stock_items = [d for d in all_items if d["stock_status"] == "LOW_STOCK"]
    out_of_stock_items = [d for d in all_items if d["stock_status"] == "OUT_OF_STOCK"]

    xlsx_bytes = render_inventory_excel(all_items, low_stock_items, out_of_stock_items)
    filename = f"printex-inventory-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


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
        .options(selectinload(InventoryItem.product))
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
        .options(selectinload(InventoryItem.product))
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
        .options(selectinload(InventoryItem.product))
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
        .options(selectinload(InventoryItem.product))
    )
    return result.scalar_one()
