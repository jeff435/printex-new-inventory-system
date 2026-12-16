from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, cast, BigInteger, case, and_, Date as SADate
from sqlalchemy.orm import selectinload, joinedload, aliased
from typing import Optional, List
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from app.database import get_db, fetch_parallel
from app.core.deps import require_director, require_secretary
from app.auth.models import User, UserRole
from app.products.models import (
    Product, Category, InventoryItem, StockStatus, StockMovement, StockMovementReason,
)
from app.purchases.models import Purchase, PurchaseStatus, Expense
from app.proforma.models import ProformaInvoice, ProformaInvoiceItem, ProformaStatus
from app.analytics import stock_report, exchange_rate
from pydantic import BaseModel, Field
from app.analytics.schemas import (
    StockMovementOut, TopPartRow, GoodsReceivedRow, CategoryValueRow, AnalyticsSummary,
    StockStatusPart, StockStatusCategory, StockStatusReport, CustomerPurchaseRow,
)
from app.analytics.excel_export import (
    render_analytics_excel, render_stock_status_excel, render_goods_received_excel,
    render_category_value_excel,
)
from app.analytics.pdf import (
    render_stock_status_pdf, render_customer_purchases_pdf, render_summary_pdf,
    render_goods_received_pdf, render_category_value_pdf,
)

router = APIRouter(prefix="/analytics", tags=["Analytics"])


class ExchangeRateIn(BaseModel):
    rate: Decimal = Field(..., gt=0, le=10000)   # KES for 1 USD


@router.get("/exchange-rate")
async def get_exchange_rate(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_secretary),   # every staff role sees USD buying prices; changing the rate stays director-only
):
    rate, updated_at = await exchange_rate.get_rate(db)
    return {"usd_to_kes": float(rate), "updated_at": updated_at}


@router.put("/exchange-rate")
async def put_exchange_rate(
    body: ExchangeRateIn,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
):
    """Changes only how USD figures are converted for display - no stored price moves."""
    rate = await exchange_rate.set_rate(db, body.rate)
    return {"usd_to_kes": float(rate)}

# ── MONEY CONVENTION FOR THIS ROUTER ─────────────────────────────────────────
# Every monetary figure this router returns is in WHOLE currency units
# (KSh 12,400.00 -> Decimal("12400.00")), never minor units.
#
# This is the fix for the dashboards disagreeing with each other. The database
# deliberately mixes two conventions:
#   * Product.price_kes / buying_price_usd / ProformaInvoice.total_kes
#       -> INTEGER cents
#   * Purchase.total_amount / Expense.amount  (Numeric(12,2))
#       -> whole shillings
# The old code passed both straight through untouched, so on one and the same
# screen "Total Stock Value" was 100x too large while "Expenses" beside it was
# right, and /admin (which divided everything by 100) and
# /admin/directors/analytics (which divided nothing) showed different numbers
# for the identical field. Converting once, here at the boundary, means every
# consumer — the two dashboards, the Excel workbooks and the PDFs — reads the
# same figure and none of them do arithmetic on it.
#
# Anything added to this router must go through _kes()/_usd() or already be in
# whole units. Never return a raw *_kes / *_usd integer column.
_CENTS = Decimal(100)
_2DP = Decimal("0.01")


def _money(cents) -> Decimal:
    """Integer minor units -> whole units, rounded to 2dp exactly once.

    Rounded here rather than in the UI so that a figure can't come out as
    12399.999999 in one export and 12400.00 in another.
    """
    return (Decimal(cents or 0) / _CENTS).quantize(_2DP)


def _whole(amount) -> Decimal:
    """A column already stored in whole units — normalise to 2dp so it
    formats identically to a converted one."""
    return Decimal(amount or 0).quantize(_2DP)


# Sent/accepted-but-not-yet-paid PIs represent money the business is still
# waiting to collect — this is what "pending payments" means anywhere in this
# router. Marking a PI paid (status PAID) is what takes it out of this set.
_PENDING_PI_STATUSES = (ProformaStatus.SENT, ProformaStatus.ACCEPTED)


def _period_filter(query, column, start: Optional[datetime], end: Optional[datetime]):
    if start:
        query = query.where(column >= start)
    if end:
        query = query.where(column <= end)
    return query


_MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


@router.get("/dashboard")
async def get_dashboard(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
    months: int = Query(12, ge=1, le=24),
):
    """One call that feeds the Overview page for EVERY role, shaped by role.

    super_admin / director  -> everything, including stock value, cost, prices,
                               pending money and every proforma on file.
    secretary               -> units, counts and statuses only (never a price or
                               a cost — same rule as /analytics/stock-status),
                               and only the proformas they raised themselves.
    Money fields are whole shillings / whole dollars (see MONEY CONVENTION)."""
    privileged = current_user.role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR)

    # ── parts with stock, one row per product ───────────────────────────────
    inv = (
        select(
            InventoryItem.product_id.label("pid"),
            func.coalesce(func.sum(InventoryItem.quantity_on_hand), 0).label("qty"),
            func.coalesce(func.sum(InventoryItem.quantity_reserved), 0).label("reserved"),
            func.coalesce(func.max(InventoryItem.reorder_point), 0).label("rp"),
        ).group_by(InventoryItem.product_id).subquery()
    )
    rows_stmt = (
        select(Product, func.coalesce(inv.c.qty, 0), func.coalesce(inv.c.reserved, 0),
               func.coalesce(inv.c.rp, 0))
        .outerjoin(inv, inv.c.pid == Product.id)
        .options(joinedload(Product.category))
    )

    # Every query this endpoint needs is independent of the others, so they all
    # run at the same moment (see fetch_parallel) instead of one after another.
    now = datetime.now(timezone.utc)
    first = datetime(now.year, now.month, 1, tzinfo=timezone.utc)
    y, m = first.year, first.month - (months - 1)
    while m <= 0:
        m += 12
        y -= 1
    window_start = datetime(y, m, 1, tzinfo=timezone.utc)
    bucket = func.date_trunc("month", StockMovement.created_at)
    mv_stmt = select(
        bucket.label("b"),
        func.coalesce(func.sum(func.greatest(StockMovement.quantity_delta, 0)), 0).label("received"),
        func.coalesce(func.sum(func.greatest(-StockMovement.quantity_delta, 0)), 0).label("out"),
    ).where(
        StockMovement.created_at >= window_start,
        StockMovement.reason != StockMovementReason.OPENING_BALANCE,
    ).group_by(bucket)

    pi_filter = []
    if not privileged:
        pi_filter.append(ProformaInvoice.created_by_id == current_user.id)
    st_stmt = (select(ProformaInvoice.status, func.count(ProformaInvoice.id),
                      func.coalesce(func.sum(ProformaInvoice.total_kes), 0))
               .where(*pi_filter).group_by(ProformaInvoice.status))
    window_30 = now.replace(hour=0, minute=0, second=0, microsecond=0)
    last30 = window_30 - timedelta(days=29)
    dow_stmt = (select(func.extract("isodow", ProformaInvoice.created_at), func.count(ProformaInvoice.id))
                .where(*pi_filter, ProformaInvoice.created_at >= last30)
                .group_by(func.extract("isodow", ProformaInvoice.created_at)))
    recent_stmt = (select(ProformaInvoice).where(*pi_filter)
                   .order_by(ProformaInvoice.created_at.desc()).limit(5))
    since = now - timedelta(days=30)
    trend_stmt = (select(
        func.coalesce(func.sum(StockMovement.quantity_delta), 0),
        func.coalesce(func.sum(cast(StockMovement.quantity_delta, BigInteger) * cast(Product.price_kes, BigInteger)), 0),
    ).join(Product, Product.id == StockMovement.product_id)
        .where(StockMovement.created_at >= since,
               StockMovement.reason != StockMovementReason.OPENING_BALANCE))

    rows, mv, st_rows, dow_rows, recent, tr_rows = await fetch_parallel(
        rows_stmt, mv_stmt, st_stmt, dow_stmt, recent_stmt, trend_stmt, scalars=(4,))
    tr = tr_rows[0]

    in_stock = low = n_out = 0
    units = 0
    stock_value = Decimal(0)
    stock_cost_usd = Decimal(0)
    cats: dict = {}
    top = []
    for prod, qty, reserved, rp in rows:
        qty = max(int(qty), 0)
        avail = max(0, qty - int(reserved))
        state = "out_of_stock" if avail <= 0 else ("low_stock" if avail <= int(rp) else "in_stock")
        if state == "out_of_stock":
            n_out += 1
        elif state == "low_stock":
            low += 1
        else:
            in_stock += 1
        units += qty
        stock_value += Decimal(qty) * Decimal(prod.price_kes or 0)
        stock_cost_usd += Decimal(qty) * Decimal(prod.buying_price_usd or 0)
        cname = prod.category.name if prod.category else "Uncategorised"
        c = cats.setdefault(cname, {"name": cname, "parts": 0, "units": 0, "value_kes": Decimal(0)})
        c["parts"] += 1
        c["units"] += qty
        c["value_kes"] += Decimal(qty) * Decimal(prod.price_kes or 0)
        top.append((qty, prod, state))

    total_units = units or 1
    categories = sorted(cats.values(), key=lambda c: c["units"], reverse=True)
    categories_out = [{
        "name": c["name"], "parts": c["parts"], "units": c["units"],
        "share_pct": round(c["units"] * 100 / total_units, 1),
        **({"value_kes": _money(c["value_kes"])} if privileged else {}),
    } for c in categories]

    top.sort(key=lambda t: t[0], reverse=True)
    top_parts = []
    for qty, prod, state in top[:8]:
        row = {
            "id": prod.id, "name": prod.name, "part_number": prod.part_number, "sku": prod.sku,
            "thumbnail_url": prod.thumbnail_url, "quantity_on_hand": qty, "stock_status": state,
            "category_name": prod.category.name if prod.category else None,
        }
        if privileged:
            row["price_kes"] = _money(prod.price_kes)
            row["buying_price_usd"] = _money(prod.buying_price_usd)
        top_parts.append(row)

    # ── monthly stock movement (in vs out) for the bar chart ────────────────
    by_month = {(r.b.year, r.b.month): (int(r.received), int(r.out)) for r in mv}
    monthly = []
    yy, mm = window_start.year, window_start.month
    for _ in range(months):
        rec, outq = by_month.get((yy, mm), (0, 0))
        monthly.append({"month": f"{yy}-{mm:02d}", "label": _MONTH_LABELS[mm - 1],
                        "received": rec, "out": outq})
        mm += 1
        if mm > 12:
            mm, yy = 1, yy + 1

    # ── proformas (own only for a secretary) ────────────────────────────────
    pi_status = {(s.value if hasattr(s, "value") else str(s)).lower(): (int(c), int(v)) for s, c, v in st_rows}
    pi_total = sum(c for c, _ in pi_status.values())
    pending = [pi_status.get(k, (0, 0)) for k in ("sent", "accepted")]
    dow = {int(d): int(c) for d, c in dow_rows}
    weekdays = [{"label": lbl, "count": dow.get(i + 1, 0)}
                for i, lbl in enumerate(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])]
    payload = {
        "role": current_user.role.value,
        "privileged": privileged,
        "generated_at": now.isoformat(),
        "parts": {"total": len(rows), "in_stock": in_stock, "low_stock": low,
                  "out_of_stock": n_out, "units_on_hand": units},
        "categories": categories_out,
        "monthly_movement": monthly,
        "top_parts": top_parts,
        "proforma": {
            "total": pi_total,
            "by_status": {k: v[0] for k, v in pi_status.items()},
            "open_count": sum(pi_status.get(k, (0, 0))[0] for k in ("draft", "sent", "accepted")),
            "paid_count": pi_status.get("paid", (0, 0))[0] + pi_status.get("converted", (0, 0))[0],
            "converted_count": pi_status.get("paid", (0, 0))[0] + pi_status.get("converted", (0, 0))[0],  # old name, kept for cached clients
            "paid_value_kes": _money(pi_status.get("paid", (0, 0))[1] + pi_status.get("converted", (0, 0))[1]) if privileged else None,
            "weekday_last_30d": weekdays,
            "recent": [{
                "id": p.id, "pi_number": p.pi_number, "customer_name": p.customer_name,
                "status": p.status.value if hasattr(p.status, "value") else str(p.status),
                **({"total_kes": _money(p.total_kes)} if privileged else {}),
                "created_at": p.created_at.isoformat() if p.created_at else None,
            } for p in recent],
        },
    }
    # ── 30-day trend: net units / value added (+) or taken out (-) ───────────
    # Summed from the stock-movement ledger (opening balances excluded, same as
    # the chart), valued at each part's current KES price.
    payload["parts"]["units_change_30d"] = int(tr[0] or 0)
    if privileged:
        payload["money"] = {
            "stock_value_change_30d_kes": _money(tr[1] or 0),
            "stock_value_kes": _money(stock_value),
            "stock_cost_usd": _money(stock_cost_usd),
            "pending_payments_kes": _money(pending[0][1] + pending[1][1]),
            "pending_payments_count": pending[0][0] + pending[1][0],
            "proforma_total_kes": _money(sum(v for _, v in pi_status.values())),
        }
    return payload


@router.get("/summary", response_model=AnalyticsSummary)
async def get_summary(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    total_parts = (await db.execute(select(func.count(Product.id)))).scalar() or 0

    # Count DISTINCT PRODUCTS, not inventory rows. inventory_items holds one
    # row per product per branch, so counting rows meant a part that is low on
    # three branches was reported as three low-stock parts — and the dashboard
    # then divided that inflated count by the (per-product) catalogue total to
    # get "% of catalogue affected", which could sail past 100%. These two
    # numbers are compared against total_parts, so they have to be counted in
    # the same unit as total_parts.
    low_stock = (await db.execute(
        select(func.count(func.distinct(InventoryItem.product_id))).where(
            InventoryItem.stock_status == StockStatus.LOW_STOCK)
    )).scalar() or 0

    out_of_stock = (await db.execute(
        select(func.count(func.distinct(InventoryItem.product_id))).where(
            InventoryItem.stock_status == StockStatus.OUT_OF_STOCK)
    )).scalar() or 0

    # A part sitting in both buckets across different branches would otherwise
    # be counted twice over; low stock is the softer signal, so out-of-stock
    # wins and the two figures stay addable.
    # Aliased: both halves hit inventory_items, and without a distinct alias
    # SQLAlchemy auto-correlates the inner SELECT against the outer one, drops
    # its FROM clause and silently returns the wrong count.
    _oos = aliased(InventoryItem)
    both = (await db.execute(
        select(func.count(func.distinct(InventoryItem.product_id))).where(
            InventoryItem.stock_status == StockStatus.LOW_STOCK,
            InventoryItem.product_id.in_(
                select(_oos.product_id).where(
                    _oos.stock_status == StockStatus.OUT_OF_STOCK)
            ),
        )
    )).scalar() or 0
    low_stock = max(0, low_stock - both)

    # greatest(quantity_on_hand, 0): a negative on-hand figure is a data fault,
    # not negative money, and letting it through silently reduced the total
    # stock value of every other part on the shelf.
    _qty = func.greatest(InventoryItem.quantity_on_hand, 0)
    stock_value_q = select(
        # potential sales: qty x selling price (KES minor units)
        func.coalesce(func.sum(_qty * func.coalesce(Product.price_kes, 0)), 0),
        # what the stock cost: qty x buying price (USD minor units)
        func.coalesce(func.sum(_qty * func.coalesce(Product.buying_price_usd, 0)), 0),
        # stocked parts whose value is missing from the totals because no price is set
        func.count(func.distinct(case(
            (and_(_qty > 0, func.coalesce(Product.buying_price_usd, 0) <= 0), Product.id), else_=None))),
        func.count(func.distinct(case(
            (and_(_qty > 0, func.coalesce(Product.price_kes, 0) <= 0), Product.id), else_=None))),
    ).select_from(InventoryItem).join(Product, InventoryItem.product_id == Product.id)
    (total_stock_value, total_stock_cost, unpriced_cost_items, unpriced_sales_items) = (
        await db.execute(stock_value_q)).one()

    def movement_qty_value(reason: StockMovementReason, positive: bool):
        q = select(
            func.coalesce(func.sum(func.abs(StockMovement.quantity_delta)), 0),
            func.coalesce(
                func.sum(func.abs(StockMovement.quantity_delta) * Product.price_kes), 0),
        ).join(Product, StockMovement.product_id == Product.id).where(
            StockMovement.reason == reason
        )
        return _period_filter(q, StockMovement.created_at, start, end)

    gr_qty, gr_value = (await db.execute(
        movement_qty_value(StockMovementReason.GOODS_RECEIVED, True))).one()
    sale_qty, sale_value = (await db.execute(
        movement_qty_value(StockMovementReason.SALE, False))).one()

    # Stock added manually on the Inventory page (the "+" button) is logged
    # as reason=stock_take but with no sign recorded on the reason itself —
    # only the movement's own quantity_delta says whether it was an add or
    # a deduct. Restrict to quantity_delta > 0 so a manual deduction isn't
    # counted as stock coming in.
    manual_add_q = _period_filter(
        select(
            func.coalesce(func.sum(StockMovement.quantity_delta), 0),
            func.coalesce(
                func.sum(StockMovement.quantity_delta * Product.price_kes), 0),
        ).join(Product, StockMovement.product_id == Product.id).where(
            StockMovement.reason == StockMovementReason.STOCK_TAKE,
            StockMovement.quantity_delta > 0,
        ),
        StockMovement.created_at, start, end,
    )
    manual_qty, manual_value = (await db.execute(manual_add_q)).one()

    # Customer returns (stock comes BACK in) and damage write-offs (stock
    # goes OUT) both change quantity_on_hand but were previously left out of
    # every total on this page entirely — so a period with returns or damage
    # showed a Net Stock Movement that didn't match what actually happened to
    # the shelf. Counted the same way as goods-received/sales: qty is the
    # absolute movement, value is that qty times the part's own price_kes.
    returns_qty, returns_value = (await db.execute(
        movement_qty_value(StockMovementReason.RETURN, True))).one()
    damage_qty, damage_value = (await db.execute(
        movement_qty_value(StockMovementReason.DAMAGE, False))).one()

    # Fall back to created_at only where the real event date was never
    # recorded. A received PO whose received_at is null used to vanish from
    # every date-filtered range entirely (a NULL fails both >= and <=), so the
    # 30D purchases figure silently under-reported.
    purchases_q = _period_filter(
        select(func.coalesce(func.sum(Purchase.total_amount), 0)).where(
            Purchase.status == PurchaseStatus.RECEIVED),
        func.coalesce(Purchase.received_at, Purchase.created_at), start, end,
    )
    total_purchases_value = (await db.execute(purchases_q)).scalar() or 0

    # incurred_at, not created_at: last month's rent keyed in today belongs to
    # last month. Filtering on the row's creation timestamp dropped it into
    # whichever period the data-entry happened to land in.
    expenses_q = _period_filter(
        select(func.coalesce(func.sum(Expense.amount), 0)),
        func.coalesce(Expense.incurred_at, Expense.created_at), start, end,
    )
    total_expenses = (await db.execute(expenses_q)).scalar() or 0

    pending_q = select(
        func.count(ProformaInvoice.id),
        func.coalesce(func.sum(ProformaInvoice.total_kes), 0),
    ).where(ProformaInvoice.status.in_(_PENDING_PI_STATUSES))
    pending_count, pending_value = (await db.execute(pending_q)).one()

    # Everything below is converted to whole shillings exactly once — see the
    # MONEY CONVENTION note at the top of this file.
    goods_received_value = _money(gr_value)
    manual_added_value = _money(manual_value)
    sales_value = _money(sale_value)
    returns_value = _money(returns_value)
    damage_value = _money(damage_value)

    # Net movement = stock going out minus stock coming in, from EVERY source
    # that touches quantity_on_hand: a received Purchase Order, a manual "+"
    # add, a customer return (in), and damage written off (out). Leaving
    # returns/damage out — the old behaviour — meant this figure could not
    # be reconciled against the real change in stock for any period that had
    # either. Computed from the already-converted figures so it can never
    # disagree with the cards it is derived from.
    net_movement = (
        sales_value + damage_value
        - goods_received_value - manual_added_value - returns_value
    ).quantize(_2DP)

    return AnalyticsSummary(
        period_start=start,
        period_end=end,
        total_parts=total_parts,
        low_stock_parts=low_stock,
        out_of_stock_parts=out_of_stock,
        total_stock_value=_money(total_stock_value),
        total_stock_cost_usd=_money(total_stock_cost),
        unpriced_cost_items=unpriced_cost_items or 0,
        unpriced_sales_items=unpriced_sales_items or 0,
        goods_received_value=goods_received_value,
        goods_received_qty=gr_qty or 0,
        manual_stock_added_value=manual_added_value,
        manual_stock_added_qty=manual_qty or 0,
        sales_value=sales_value,
        sales_qty=sale_qty or 0,
        returns_value=returns_value,
        returns_qty=returns_qty or 0,
        damage_value=damage_value,
        damage_qty=damage_qty or 0,
        # Already Numeric(12,2) in whole shillings — normalised, not divided.
        total_expenses=_whole(total_expenses),
        total_purchases_value=_whole(total_purchases_value),
        net_movement_value=net_movement,
        pending_payments_count=pending_count or 0,
        pending_payments_value=_money(pending_value),
    )


@router.get("/summary/pdf")
async def export_summary_pdf(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    """Print-quality PDF of the headline analytics — the same figures shown
    on the Overview page's summary cards — for the director/admin."""
    summary = await get_summary(db=db, _=current_user, start=start, end=end)
    rate, _at = await exchange_rate.get_rate(db)
    pdf_bytes = render_summary_pdf(summary, rate)
    filename = f"printex-analytics-summary-{datetime.now(timezone.utc).date()}.pdf"
    return Response(
        content=pdf_bytes, media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@router.get("/stock-movements", response_model=List[StockMovementOut])
async def get_stock_movements(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
    product_id: Optional[str] = Query(None),
    branch_id: Optional[str] = Query(None),
    reason: Optional[str] = Query(None),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
    limit: int = Query(200, ge=1, le=1000),
):
    """Full traceable ledger: who moved what part, when, and why."""
    query = select(StockMovement)
    if product_id:
        query = query.where(StockMovement.product_id == product_id)
    if branch_id:
        query = query.where(StockMovement.branch_id == branch_id)
    if reason:
        query = query.where(StockMovement.reason == reason.upper())
    query = _period_filter(query, StockMovement.created_at, start, end)
    query = query.order_by(StockMovement.created_at.desc()).limit(limit)

    result = await db.execute(query)
    return result.scalars().all()


@router.get("/top-parts", response_model=List[TopPartRow])
async def get_top_parts(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
    limit: int = Query(15, ge=1, le=100),
):
    q = select(
        Product.id, Product.name, Product.sku, Product.part_number,
        func.sum(func.abs(StockMovement.quantity_delta)).label("qty"),
        func.sum(func.abs(StockMovement.quantity_delta)
                 * Product.price_kes).label("value"),
    ).join(Product, StockMovement.product_id == Product.id).group_by(
        Product.id, Product.name, Product.sku, Product.part_number
    )
    q = _period_filter(q, StockMovement.created_at, start, end)
    # Secondary sort key: without it, parts tied on quantity came back in
    # whatever order the planner felt like, so the same range re-queried a
    # moment later could reshuffle the chart's bars for no visible reason.
    q = q.order_by(
        func.sum(func.abs(StockMovement.quantity_delta)).desc(),
        Product.name.asc(),
    ).limit(limit)

    result = await db.execute(q)
    return [
        TopPartRow(product_id=r.id, product_name=r.name, sku=r.sku,
                   part_number=r.part_number,
                   quantity_moved=r.qty or 0, value_moved=_money(r.value))
        for r in result.all()
    ]


@router.get("/goods-received", response_model=List[GoodsReceivedRow])
async def get_goods_received(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
    limit: int = Query(200, ge=1, le=1000),
):
    """Per-product breakdown of new stock added in the period — a received
    Purchase Order (goods_received) or a manual "+" on Inventory
    (stock_take, quantity_delta > 0) — so a director can see exactly which
    part came in and how much, instead of one combined total."""
    q = select(
        Product.id, Product.name, Product.sku, Product.part_number,
        func.sum(StockMovement.quantity_delta).label("qty"),
        func.sum(StockMovement.quantity_delta * Product.price_kes).label("value"),
        func.max(StockMovement.created_at).label("last_received_at"),
    ).join(Product, StockMovement.product_id == Product.id).where(
        (StockMovement.reason == StockMovementReason.GOODS_RECEIVED) |
        ((StockMovement.reason == StockMovementReason.STOCK_TAKE) &
         (StockMovement.quantity_delta > 0))
    ).group_by(Product.id, Product.name, Product.sku, Product.part_number)
    q = _period_filter(q, StockMovement.created_at, start, end)
    q = q.order_by(
        func.max(StockMovement.created_at).desc(),
        Product.name.asc(),
    ).limit(limit)

    result = await db.execute(q)
    return [
        GoodsReceivedRow(
            product_id=r.id, product_name=r.name, sku=r.sku,
            part_number=r.part_number,
            quantity_received=r.qty or 0, value_received=_money(r.value),
            last_received_at=r.last_received_at,
        )
        for r in result.all()
    ]


@router.get("/goods-received/export/excel")
async def export_goods_received_excel(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    rows = await get_goods_received(db=db, _=current_user, start=start, end=end, limit=1000)
    xlsx_bytes = render_goods_received_excel(rows)
    filename = f"printex-goods-received-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/goods-received/pdf")
async def export_goods_received_pdf(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    rows = await get_goods_received(db=db, _=current_user, start=start, end=end, limit=1000)
    pdf_bytes = render_goods_received_pdf(rows)
    filename = f"printex-goods-received-{datetime.now(timezone.utc).date()}.pdf"
    return Response(
        content=pdf_bytes, media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@router.get("/stock-value", response_model=List[CategoryValueRow])
async def get_stock_value_by_category(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
):
    """Current stock on hand, grouped by category (A–F) — mirrors the
    register's 'Summary by Register Column' table: line items, qty,
    stock value in USD, potential sales in KES. Computed live from
    InventoryItem so it always reflects today's stock, not the day the
    register was transcribed."""
    # Driven from Product, not Category, with both joins OUTER. The previous
    # inner-join version quietly dropped two whole classes of part:
    #   * anything with no category — so this table's KES column could not be
    #     reconciled against "Total Stock Value" on the same screen, and the
    #     gap was invisible because nothing said rows were missing;
    #   * anything with no inventory_items row yet — a part that exists in the
    #     catalogue but has never been stocked simply wasn't a line item.
    # Both now appear, the second at qty 0, so the column totals tie out.
    qty = func.greatest(func.coalesce(InventoryItem.quantity_on_hand, 0), 0)
    q = select(
        Category.id.label("category_id"),
        func.coalesce(Category.name, "Uncategorised").label("category_name"),
        func.min(Category.sort_order).label("sort_order"),
        func.count(func.distinct(Product.id)).label("line_items"),
        func.coalesce(func.sum(qty), 0).label("qty"),
        func.coalesce(
            func.sum(qty * func.coalesce(Product.buying_price_usd, 0)), 0
        ).label("stock_value_usd"),
        func.coalesce(
            func.sum(qty * func.coalesce(Product.price_kes, 0)), 0
        ).label("potential_sales_kes"),
        # stocked parts missing a price: their value is not in the two columns above
        func.count(func.distinct(case(
            (and_(qty > 0, func.coalesce(Product.buying_price_usd, 0) <= 0), Product.id), else_=None))).label("unpriced_cost"),
        func.count(func.distinct(case(
            (and_(qty > 0, func.coalesce(Product.price_kes, 0) <= 0), Product.id), else_=None))).label("unpriced_sales"),
    ).select_from(Product).outerjoin(
        Category, Product.category_id == Category.id
    ).outerjoin(
        InventoryItem, InventoryItem.product_id == Product.id
    ).group_by(
        Category.id, Category.name
    ).order_by(
        # Register order (A, B, C ... then the older price-list groups, then
        # anything uncategorised) — the same order the Parts page uses.
        func.coalesce(func.min(Category.sort_order), 9999).asc(),
        func.coalesce(Category.name, "Uncategorised").asc(),
    )

    result = await db.execute(q)
    rows = []
    for r in result.all():
        # Categories sit in register slots: 0-25 are the letters A-Z, 26/27 the
        # older price-list groups (AA / AB). Anything beyond has no letter.
        so = r.sort_order
        code = None
        if r.category_id and so is not None:
            code = chr(65 + so) if 0 <= so < 26 else ("A" + chr(65 + so - 26) if 26 <= so < 28 else None)
        rows.append(CategoryValueRow(
            category_id=r.category_id, category_name=r.category_name, register_column=code,
            line_items=r.line_items, total_qty=r.qty,
            stock_value_usd=_money(r.stock_value_usd),
            potential_sales_kes=_money(r.potential_sales_kes),
            unpriced_cost_items=r.unpriced_cost or 0,
            unpriced_sales_items=r.unpriced_sales or 0,
        ))
    return rows


@router.get("/stock-value/export/excel")
async def export_stock_value_excel(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_director),
):
    rows = await get_stock_value_by_category(db=db, _=current_user)
    rate, _at = await exchange_rate.get_rate(db)
    xlsx_bytes = render_category_value_excel(rows, rate)
    filename = f"printex-stock-value-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/stock-value/pdf")
async def export_stock_value_pdf(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_director),
):
    rows = await get_stock_value_by_category(db=db, _=current_user)
    rate, _at = await exchange_rate.get_rate(db)
    pdf_bytes = render_category_value_pdf(rows, rate)
    filename = f"printex-stock-value-{datetime.now(timezone.utc).date()}.pdf"
    return Response(
        content=pdf_bytes, media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@router.get("/inventory-insights")
async def get_inventory_insights(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
    branch_id: Optional[str] = Query(None),
):
    """Everything the analytics dashboard on the Inventory page draws: KPI tiles,
    weekly stock movement, stock by category, fast movers and the replenishment
    radar. Prices / stock value / cost only for directors and the super admin."""
    import asyncio
    from app.analytics import inventory_insights

    show_price = current_user.role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR)
    # The part list and the movement ledger are independent — fetch them together.
    rows, (moves,) = await asyncio.gather(
        stock_report.build_rows(db, show_price, branch_id),
        fetch_parallel(inventory_insights.movement_statement(branch_id=branch_id)),
    )
    return inventory_insights.assemble(rows, moves, show_price)


@router.get("/missing-details/pdf")
async def missing_details_pdf(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
    field: str = Query(..., pattern="^(price|cost|part_number)$"),
    in_stock: bool = Query(False),
    category: Optional[str] = Query(None),
    search: str = Query(""),
    branch_id: Optional[str] = Query(None),
):
    """The parts missing a selling price, buying price or part number - the same
    filters as the list on the Inventory page, as a PDF to print or share."""
    from app.analytics import missing_pdf

    show_price = current_user.role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR)
    if field == "cost" and not show_price:
        raise HTTPException(status_code=403, detail="Buying prices are for directors and the administrator.")
    rows = await stock_report.build_rows(db, show_price, branch_id)
    rows = missing_pdf.select_missing(rows, field, in_stock, category, search)
    return Response(content=missing_pdf.render(rows, field, show_price, category), media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="printex-missing-{field}.pdf"'})


@router.get("/stock-status", response_model=StockStatusReport)
async def get_stock_status(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
    branch_id: Optional[str] = Query(None),
):
    """Out-of-stock and low-stock parts, grouped by category. Open to
    secretaries as well as directors/admins — but a secretary never sees
    `price_kes` on any row. Parts that have never been priced
    (`needs_pricing`) are still counted here either way; pricing status has
    no bearing on whether a part is physically out of stock."""
    show_price = current_user.role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR)

    query = (
        select(InventoryItem)
        .options(selectinload(InventoryItem.product).selectinload(Product.category))
        .where(InventoryItem.stock_status.in_(
            [StockStatus.OUT_OF_STOCK, StockStatus.LOW_STOCK]))
    )
    if branch_id:
        query = query.where(InventoryItem.branch_id == branch_id)

    result = await db.execute(query)
    items = result.scalars().all()

    by_category: dict = {}
    total_out = 0
    total_low = 0

    for item in items:
        product = item.product
        if not product:
            continue
        cat = product.category
        cat_key = cat.id if cat else "uncategorised"
        cat_name = cat.name if cat else "Uncategorised"
        if cat_key not in by_category:
            by_category[cat_key] = StockStatusCategory(
                category_id=cat.id if cat else None,
                category_name=cat_name,
                out_of_stock=[], low_stock=[],
            )

        part = StockStatusPart(
            product_id=product.id,
            name=product.name,
            sku=product.sku,
            part_number=product.part_number,
            quantity_on_hand=item.quantity_on_hand,
            reorder_point=item.reorder_point,
            needs_pricing=product.needs_pricing,
            price_kes=_money(product.price_kes) if show_price else None,
        )

        if item.stock_status == StockStatus.OUT_OF_STOCK:
            by_category[cat_key].out_of_stock.append(part)
            total_out += 1
        else:
            by_category[cat_key].low_stock.append(part)
            total_low += 1

    return StockStatusReport(
        generated_at=datetime.now(timezone.utc),
        total_out_of_stock=total_out,
        total_low_stock=total_low,
        categories=list(by_category.values()),
    )


@router.get("/stock-status/pdf")
async def export_stock_status_pdf(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
    branch_id: Optional[str] = Query(None),
):
    report = await get_stock_status(db=db, current_user=current_user, branch_id=branch_id)
    pdf_bytes = render_stock_status_pdf(report)
    filename = f"printex-stock-status-{datetime.now(timezone.utc).date()}.pdf"
    return Response(
        content=pdf_bytes, media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@router.get("/stock-status/export/excel")
async def export_stock_status_excel(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
    branch_id: Optional[str] = Query(None),
):
    report = await get_stock_status(db=db, current_user=current_user, branch_id=branch_id)
    xlsx_bytes = render_stock_status_excel(report)
    filename = f"printex-stock-status-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# ── Stock report (Analytics page lists + exports) ────────────────────────────
# Open to every staff role. Prices / stock value are included only for
# director and super admin; a secretary's rows and files never carry money.
def _can_see_prices(user: User) -> bool:
    return user.role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR)


def _clean_filter(status: str) -> str:
    return status if status in stock_report.FILTERS else "all"


@router.get("/stock-report")
async def get_stock_report(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
    status: str = Query("all", description="all | attention | low | out | in"),
    branch_id: Optional[str] = Query(None),
):
    show_price = _can_see_prices(current_user)
    rows = await stock_report.build_rows(db, show_price, branch_id or None)
    flt = _clean_filter(status)
    return {
        "generated_at": datetime.now(timezone.utc), "show_price": show_price, "filter": flt,
        "counts": stock_report.counts(rows),
        "items": [r for r in rows if stock_report.matches(r["status"], flt)],
    }


@router.get("/stock-report/excel")
async def export_stock_report_excel(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
    status: str = Query("all"),
    branch_id: Optional[str] = Query(None),
):
    show_price = _can_see_prices(current_user)
    flt = _clean_filter(status)
    rows = [r for r in await stock_report.build_rows(db, show_price, branch_id or None) if stock_report.matches(r["status"], flt)]
    data = stock_report.render_stock_report_excel(rows, flt, show_price, current_user.full_name or "")
    name = f"printex-stock-{flt}-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{name}"'},
    )


@router.get("/stock-report/pdf")
async def export_stock_report_pdf(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
    status: str = Query("all"),
    branch_id: Optional[str] = Query(None),
):
    show_price = _can_see_prices(current_user)
    flt = _clean_filter(status)
    rows = [r for r in await stock_report.build_rows(db, show_price, branch_id or None) if stock_report.matches(r["status"], flt)]
    data = stock_report.render_stock_report_pdf(rows, flt, show_price)
    name = f"printex-stock-{flt}-{datetime.now(timezone.utc).date()}.pdf"
    return Response(content=data, media_type="application/pdf", headers={"Content-Disposition": f'inline; filename="{name}"'})


@router.get("/movement-trend")
async def get_movement_trend(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_secretary),
    range: str = Query("ytd", description="24h | 1m | 2m | 3m | 6m | 1y | ytd"),
    branch_id: Optional[str] = Query(None),
):
    """Units received vs removed per hour/day/week/month. Quantities only — no money."""
    return await stock_report.movement_trend(db, range if range in stock_report.RANGES else "ytd", branch_id or None)


@router.get("/recent-activity")
async def get_recent_activity(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_secretary),
    limit: int = Query(6, ge=1, le=30),
    branch_id: Optional[str] = Query(None),
):
    q = (select(StockMovement, Product)
         .join(Product, Product.id == StockMovement.product_id)
         .order_by(StockMovement.created_at.desc()).limit(limit))
    if branch_id:
        q = q.where(StockMovement.branch_id == branch_id)
    out = []
    for m, p in (await db.execute(q)).all():
        out.append({
            "id": m.id, "name": p.name, "part_number": p.part_number, "sku": p.sku, "thumbnail_url": p.thumbnail_url,
            "quantity_delta": m.quantity_delta, "reason": m.reason.value if hasattr(m.reason, "value") else str(m.reason),
            "created_at": m.created_at,
        })
    return out


@router.get("/customer-purchases", response_model=List[CustomerPurchaseRow])
async def get_customer_purchases(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
    limit: int = Query(200, ge=1, le=1000),
):
    """Which company/customer bought which specific part, and how much of
    it — director/admin only. Sourced from PAID proforma invoices, since a
    paid PI is what "an order has been completed" means in this system."""
    query = (
        select(
            ProformaInvoice.customer_name,
            ProformaInvoiceItem.product_id,
            # The number snapshot onto the line when the PI was raised is the
            # one the customer was actually quoted; fall back to the current
            # catalogue only for older lines raised before that was recorded.
            func.coalesce(ProformaInvoiceItem.part_number,
                          Product.part_number).label("part_number"),
            ProformaInvoiceItem.description,
            func.sum(ProformaInvoiceItem.quantity).label("qty"),
            func.sum(ProformaInvoiceItem.line_total_kes).label("value"),
            func.count(func.distinct(ProformaInvoice.id)).label("purchase_count"),
        )
        .join(ProformaInvoiceItem, ProformaInvoiceItem.proforma_invoice_id == ProformaInvoice.id)
        .outerjoin(Product, ProformaInvoiceItem.product_id == Product.id)
        .where(ProformaInvoice.status.in_([ProformaStatus.PAID, ProformaStatus.CONVERTED]))
        .group_by(ProformaInvoice.customer_name, ProformaInvoiceItem.product_id,
                  ProformaInvoiceItem.part_number, Product.part_number,
                  ProformaInvoiceItem.description)
        .order_by(func.sum(ProformaInvoiceItem.line_total_kes).desc())
        .limit(limit)
    )
    if start:
        query = query.where(ProformaInvoice.created_at >= start)
    if end:
        query = query.where(ProformaInvoice.created_at <= end)

    result = await db.execute(query)
    return [
        CustomerPurchaseRow(
            customer_name=r.customer_name,
            product_id=r.product_id,
            part_number=r.part_number,
            description=r.description,
            total_quantity=r.qty,
            total_value_kes=_money(r.value),
            purchase_count=r.purchase_count,
        )
        for r in result.all()
    ]


@router.get("/customer-purchases/export/excel")
async def export_customer_purchases_excel(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    rows = await get_customer_purchases(db=db, _=current_user, start=start, end=end, limit=1000)
    xlsx_bytes = render_stock_status_excel(None, customer_rows=rows)
    filename = f"printex-customer-purchases-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/customer-purchases/pdf")
async def export_customer_purchases_pdf(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    rows = await get_customer_purchases(db=db, _=current_user, start=start, end=end, limit=1000)
    pdf_bytes = render_customer_purchases_pdf(rows)
    filename = f"printex-customer-purchases-{datetime.now(timezone.utc).date()}.pdf"
    return Response(
        content=pdf_bytes, media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@router.get("/export/excel")
async def export_excel(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_director),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    summary = await get_summary(db=db, _=current_user, start=start, end=end)
    # Direct calls bypass FastAPI's dependency injection, so every Query(...)
    # default must be passed explicitly or the parameter arrives as a Query
    # object (which crashed this export with AttributeError).
    movements = await get_stock_movements(
        db=db, _=current_user, product_id=None, branch_id=None, reason=None,
        start=start, end=end, limit=1000)
    top_parts = await get_top_parts(
        db=db, _=current_user, start=start, end=end, limit=15)

    rate, _at = await exchange_rate.get_rate(db)
    xlsx_bytes = render_analytics_excel(
        summary.model_dump(),
        # get_stock_movements returns raw ORM rows (FastAPI normally converts
        # them through response_model) — convert here, or this export 500s as
        # soon as the ledger has a single row.
        [StockMovementOut.model_validate(m).model_dump() for m in movements],
        [TopPartRow.model_validate(p).model_dump() for p in top_parts],
        usd_to_kes=rate,
    )
    filename = f"printex-analytics-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


async def _demand_data(db: AsyncSession, paid_only: bool, start, end, top: int = 15) -> dict:
    """Shared by the screen and the downloadable reports. Reads every proforma
    invoice line (drafts and voided quotes left out); `paid_only` narrows it to
    paid invoices. See app.analytics.demand for how lines are grouped."""
    from app.analytics.demand import build_demand

    statuses = [ProformaStatus.PAID, ProformaStatus.CONVERTED] if paid_only else [
        ProformaStatus.SENT, ProformaStatus.ACCEPTED, ProformaStatus.PAID,
        ProformaStatus.CONVERTED, ProformaStatus.EXPIRED,
    ]
    day = func.coalesce(ProformaInvoice.invoice_date, cast(ProformaInvoice.created_at, SADate))
    query = (
        select(
            ProformaInvoice.id, ProformaInvoice.customer_name, day,
            ProformaInvoiceItem.kind, ProformaInvoiceItem.description,
            func.coalesce(ProformaInvoiceItem.part_number, Product.part_number),
            ProformaInvoiceItem.quantity, ProformaInvoiceItem.line_total_kes,
            ProformaInvoice.pi_number, ProformaInvoice.status,
        )
        .join(ProformaInvoiceItem, ProformaInvoiceItem.proforma_invoice_id == ProformaInvoice.id)
        .outerjoin(Product, ProformaInvoiceItem.product_id == Product.id)
        .where(ProformaInvoice.status.in_(statuses))
    )
    if start:
        query = query.where(day >= start.date())
    if end:
        query = query.where(day <= end.date())
    rows = (await db.execute(query)).all()
    data = build_demand(rows, top=top)
    data["scope"] = "paid" if paid_only else "all_quotes"
    return data


def _demand_meta(paid_only: bool, start) -> dict:
    return {
        "scope_label": "Paid invoices only" if paid_only else "All quotations (sent, accepted, paid, expired)",
        "period_label": f"since {start.date().isoformat()}" if start else "All time",
    }


@router.get("/demand")
async def get_customer_demand(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),   # directors + administrator only; a secretary gets 403
    paid_only: bool = Query(False, description="Only invoices that have been paid"),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
    top: int = Query(15, ge=5, le=50),
):
    """What customers buy, and which companies buy it."""
    data = await _demand_data(db, paid_only, start, end, top)
    data.pop("all", None)    # the full lists are for the downloadable reports
    return data


async def _company_data(db: AsyncSession, company: str, paid_only: bool, start, end) -> dict:
    from app.analytics.demand import customer_key

    data = await _demand_data(db, paid_only, start, end)
    key = customer_key(company)
    co = next((c for c in data["company_buying"] if c["customer"] == key), None)
    if not co:
        raise HTTPException(status_code=404, detail="That company has no quoted invoices in this period.")
    return co


def _file_slug(name: str) -> str:
    import re as _re
    return _re.sub(r"[^A-Za-z0-9]+", "-", name).strip("-").lower() or "company"


@router.get("/demand/company/excel")
async def export_company_excel(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
    company: str = Query(..., min_length=1, max_length=200),
    paid_only: bool = Query(False),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    from app.analytics.demand_reports import render_company_excel
    co = await _company_data(db, company, paid_only, start, end)
    xlsx = render_company_excel(co, _demand_meta(paid_only, start))
    filename = f"printex-{_file_slug(co['customer'])}-purchases-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=xlsx,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/demand/company/pdf")
async def export_company_pdf(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
    company: str = Query(..., min_length=1, max_length=200),
    paid_only: bool = Query(False),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    from app.analytics.demand_reports import render_company_pdf
    co = await _company_data(db, company, paid_only, start, end)
    pdf = render_company_pdf(co, _demand_meta(paid_only, start))
    filename = f"printex-{_file_slug(co['customer'])}-purchases-{datetime.now(timezone.utc).date()}.pdf"
    return Response(
        content=pdf, media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@router.get("/demand/excel")
async def export_demand_excel(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
    paid_only: bool = Query(False),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    from app.analytics.demand_reports import render_demand_excel
    data = await _demand_data(db, paid_only, start, end)
    xlsx = render_demand_excel(data, _demand_meta(paid_only, start))
    filename = f"printex-customer-demand-{datetime.now(timezone.utc).date()}.xlsx"
    return Response(
        content=xlsx,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/demand/pdf")
async def export_demand_pdf(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_director),
    paid_only: bool = Query(False),
    start: Optional[datetime] = Query(None),
    end: Optional[datetime] = Query(None),
):
    from app.analytics.demand_reports import render_demand_pdf
    data = await _demand_data(db, paid_only, start, end)
    pdf = render_demand_pdf(data, _demand_meta(paid_only, start))
    filename = f"printex-customer-demand-{datetime.now(timezone.utc).date()}.pdf"
    return Response(
        content=pdf, media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )
