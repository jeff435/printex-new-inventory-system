import uuid
from decimal import Decimal, ROUND_HALF_UP
from datetime import datetime, timezone, date
from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from sqlalchemy.orm import selectinload, joinedload
from typing import Optional, List

from app.database import get_db
from app.core.deps import get_current_user, require_secretary
from app.core.exceptions import NotFoundError, ForbiddenError, ValidationError
from app.auth.models import User, UserRole, Branch
from app.proforma.models import ProformaInvoice, ProformaInvoiceItem, ProformaPayment, ProformaStatus
from app.proforma.schemas import (
    ProformaInvoiceCreate, ProformaInvoiceUpdate, ProformaInvoiceOut, ProformaStatusUpdate,
    ProformaPaymentCreate,
)
from app.proforma.pdf import render_proforma_pdf
from app.proforma.excel_export import render_proforma_excel
from app.proforma.register import render_register_excel, render_register_pdf
from app.products.models import Product, InventoryItem, StockMovement, StockMovementReason

router = APIRouter(prefix="/proforma-invoices", tags=["Proforma Invoices"])

# CONVERTED is the retired name for PAID; it stays in the enum only so old rows
# still load, and can no longer be chosen.
VALID_STATUSES = {s.value for s in ProformaStatus if s != ProformaStatus.CONVERTED}

# Kenya's standard VAT rate. This is a LEGAL rate, not a business setting —
# it must never be accepted from the client and must never drift per-request.
# If the Kenya Revenue Authority changes the standard rate, update this one
# constant; every PI computed from that point on will use the new figure,
# while PIs already issued keep whatever tax_kes was stamped onto them at
# creation time (see app.proforma.pdf / excel_export, which read tax_kes
# straight off the row rather than recomputing it).
VAT_RATE = Decimal("0.16")

# Directors and the super admin can see and act on every proforma invoice —
# not just ones they personally raised — so they can pick up a secretary's
# work. A secretary only sees their own.
_FULL_VISIBILITY_ROLES = (UserRole.SUPER_ADMIN, UserRole.DIRECTOR)


def _load_query():
    return select(ProformaInvoice).options(
        selectinload(ProformaInvoice.items),
        joinedload(ProformaInvoice.created_by),
        joinedload(ProformaInvoice.paid_by),
        selectinload(ProformaInvoice.payments),
    )


def paid_and_balance(inv: ProformaInvoice) -> tuple[int, int]:
    """(paid so far, still owed) in KES cents. A PAID invoice owes nothing, even
    an older one with no payment rows (it was paid in full before part payments
    existed); every other invoice owes its total minus the payments on file."""
    status = inv.status.value if hasattr(inv.status, "value") else str(inv.status)
    if status.lower() in ("paid", "converted"):
        return inv.total_kes, 0
    paid = sum(p.amount_kes for p in inv.payments)
    return paid, max(inv.total_kes - paid, 0)


def _money(value: Decimal) -> int:
    """Round a Decimal KES-cents amount to the nearest integer cent."""
    return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


async def _build_items(raw_items, db: AsyncSession) -> tuple[list[ProformaInvoiceItem], int]:
    """Turn request lines into ProformaInvoiceItem rows, snapshotting the
    catalogue part number onto each one.

    The part number is resolved here, once, at write time — not read through
    the product relationship when the PDF is printed. Parts get renumbered
    and superseded, and a reprint of an old invoice has to show the number
    the customer was quoted. A caller may also send part_number explicitly
    (free-text lines with no catalogue link), which wins over the lookup.
    """
    # One query for every product referenced, rather than one per line.
    product_ids = {l.product_id for l in raw_items if l.product_id}
    part_numbers: dict[str, str | None] = {}
    if product_ids:
        result = await db.execute(
            select(Product.id, Product.part_number).where(Product.id.in_(product_ids)))
        part_numbers = {pid: pn for pid, pn in result.all()}

    subtotal = 0
    items: List[ProformaInvoiceItem] = []
    for line in raw_items:
        line_total = _money(Decimal(str(line.quantity)) * Decimal(line.unit_price_kes))
        subtotal += line_total
        explicit = (getattr(line, "part_number", None) or "").strip() or None
        items.append(ProformaInvoiceItem(
            id=str(uuid.uuid4()),
            product_id=line.product_id,
            description=line.description,
            part_number=explicit or part_numbers.get(line.product_id),
            kind=getattr(line, "kind", None) or "PART",
            quantity=line.quantity,
            unit_price_kes=line.unit_price_kes,
            line_total_kes=line_total,
        ))
    return items, subtotal


def _compute_totals(subtotal: int, discount_pct: Decimal) -> tuple[int, int, int]:
    """Returns (discount_kes, tax_kes, total_kes). VAT (16%) is always charged
    on the subtotal AFTER the discount is applied — never on the gross amount."""
    subtotal_d = Decimal(subtotal)
    discount_kes = _money(subtotal_d * discount_pct / Decimal(100))
    taxable = subtotal_d - Decimal(discount_kes)
    tax_kes = _money(taxable * VAT_RATE)
    total_kes = int(taxable) + tax_kes
    return discount_kes, tax_kes, total_kes


def _serialize(inv: ProformaInvoice) -> ProformaInvoiceOut:
    paid_total, balance = paid_and_balance(inv)
    return ProformaInvoiceOut(
        paid_total_kes=paid_total,
        balance_kes=balance,
        payments=[
            {
                "id": p.id, "amount_kes": p.amount_kes, "paid_on": p.paid_on.isoformat(),
                "method": p.method, "reference": p.reference, "note": p.note,
            }
            for p in inv.payments
        ],
        id=inv.id,
        pi_number=inv.pi_number,
        customer_name=inv.customer_name,
        customer_phone=inv.customer_phone,
        customer_email=inv.customer_email,
        customer_address=inv.customer_address,
        branch_id=inv.branch_id,
        status=inv.status.value if hasattr(inv.status, "value") else inv.status,
        notes=inv.notes,
        valid_until=inv.valid_until,
        invoice_date=inv.invoice_date.isoformat() if getattr(inv, "invoice_date", None) else None,
        subtotal_kes=inv.subtotal_kes,
        discount_pct=inv.discount_pct,
        discount_kes=inv.discount_kes,
        tax_kes=inv.tax_kes,
        total_kes=inv.total_kes,
        created_by_id=inv.created_by_id,
        created_by_name=inv.created_by.full_name if inv.created_by else None,
        created_at=inv.created_at.isoformat() if getattr(inv, "created_at", None) else None,
        paid_on=inv.paid_on.isoformat() if getattr(inv, "paid_on", None) else None,
        payment_method=inv.payment_method,
        payment_reference=inv.payment_reference,
        paid_by_name=inv.paid_by.full_name if getattr(inv, "paid_by", None) else None,
        parts_subtotal_kes=sum(it.line_total_kes for it in inv.items if (it.kind or "PART") == "PART"),
        services_subtotal_kes=sum(it.line_total_kes for it in inv.items if it.kind == "SERVICE"),
        items=[
            {
                "id": it.id,
                "product_id": it.product_id,
                "description": it.description,
                "part_number": it.part_number,
                "kind": it.kind or "PART",
                "quantity": it.quantity,
                "unit_price_kes": it.unit_price_kes,
                "line_total_kes": it.line_total_kes,
            }
            for it in inv.items
        ],
    )


async def _next_pi_number(db: AsyncSession) -> str:
    """Next free PI number, from the highest one ever issued — NOT from a row
    count. Counting rows broke as soon as a draft was deleted: with PI-000001..3
    on file and #2 deleted, count()+1 gave PI-000003 again and the insert died
    on the unique constraint with a bare 500."""
    result = await db.execute(select(func.max(ProformaInvoice.pi_number)))
    highest = result.scalar_one_or_none()
    n = 0
    if highest:
        digits = "".join(ch for ch in highest if ch.isdigit())
        n = int(digits) if digits else 0
    # Skip any number already taken (staff can type their own numbers now).
    while True:
        n += 1
        candidate = f"PI-{n:06d}"
        taken = await db.execute(select(ProformaInvoice.id).where(ProformaInvoice.pi_number == candidate))
        if taken.first() is None:
            return candidate


async def _ensure_pi_number_free(db: AsyncSession, number: str, except_id: Optional[str] = None) -> None:
    """A typed proforma invoice number must not already be used (any capitalisation)."""
    query = select(ProformaInvoice.id).where(func.lower(ProformaInvoice.pi_number) == number.lower())
    if except_id:
        query = query.where(ProformaInvoice.id != except_id)
    if (await db.execute(query)).first() is not None:
        raise ValidationError(f"Proforma invoice number {number} is already used. Please type a different number")


async def _restore_stock_for_pi(db: AsyncSession, pi_number: str, user_id: str, why: str) -> None:
    """Put back whatever this proforma has taken off the shelf.

    Works from the ledger rather than from the invoice lines: it sums every
    SALE/RETURN movement already recorded against this PI number, per part and
    branch, and returns the net amount still outstanding. That makes it safe to
    call more than once (a second call finds nothing left to return) and
    correct after edits, where the lines on the invoice no longer match what
    was originally deducted."""
    rows = await db.execute(
        select(
            StockMovement.product_id, StockMovement.branch_id,
            func.sum(StockMovement.quantity_delta),
        ).where(
            StockMovement.reference == pi_number,
            StockMovement.reason.in_([StockMovementReason.SALE, StockMovementReason.RETURN]),
        ).group_by(StockMovement.product_id, StockMovement.branch_id)
    )
    for product_id, branch_id, net in rows.all():
        outstanding = -int(net or 0)
        if outstanding <= 0:
            continue
        result = await db.execute(select(InventoryItem).where(
            InventoryItem.product_id == product_id, InventoryItem.branch_id == branch_id))
        inv_item = result.scalar_one_or_none()
        if not inv_item:
            continue
        inv_item.quantity_on_hand += outstanding
        inv_item.update_stock_status()
        db.add(StockMovement(
            id=str(uuid.uuid4()), product_id=product_id, branch_id=branch_id,
            quantity_delta=outstanding, quantity_after=inv_item.quantity_on_hand,
            reason=StockMovementReason.RETURN, reference=pi_number,
            note=f"Stock returned — proforma invoice {pi_number} {why}", user_id=user_id,
        ))


async def _deduct_stock_for_items(
    db: AsyncSession, items: List[ProformaInvoiceItem], branch_id: Optional[str],
    pi_number: str, user_id: str, why: str = "marked paid",
) -> int:
    """Take the parts on a proforma off the shelf. Called when the invoice is
    marked PAID, and also when a pending payment is recorded (the customer has
    the parts and is paying in instalments, so the balance is a debt) — and at
    no other time. Only PART lines linked to a catalogue product (product_id set)
    move stock; services and freehand lines have nothing to deduct. Deducts at
    most what is on hand (never goes negative, never blocks the payment) and
    writes every deduction to the stock_movements ledger against this PI
    number. Safe to call twice: if the ledger already shows this invoice's
    stock as out (e.g. an invoice from before deduction moved to payment time)
    nothing more is taken. Returns the number of parts lines deducted.
    """
    already = await db.execute(
        select(func.coalesce(func.sum(StockMovement.quantity_delta), 0)).where(
            StockMovement.reference == pi_number,
            StockMovement.reason.in_([StockMovementReason.SALE, StockMovementReason.RETURN]),
        ))
    if int(already.scalar_one() or 0) < 0:
        return 0
    deducted_lines = 0
    target_branch_id = branch_id
    if not target_branch_id:
        result = await db.execute(select(Branch.id).where(Branch.is_active == True).limit(1))
        target_branch_id = result.scalar_one_or_none()
    if not target_branch_id:
        return 0  # no branch to deduct against — nothing we can do

    for line in items:
        if not line.product_id or (line.kind or "PART") != "PART":
            continue

        result = await db.execute(
            select(InventoryItem).where(
                InventoryItem.product_id == line.product_id,
                InventoryItem.branch_id == target_branch_id,
            )
        )
        inv_item = result.scalar_one_or_none()
        if not inv_item or inv_item.quantity_on_hand <= 0:
            continue

        deduct = min(inv_item.quantity_on_hand, int(Decimal(str(line.quantity))))
        if deduct <= 0:
            continue

        inv_item.quantity_on_hand -= deduct
        inv_item.update_stock_status()

        db.add(StockMovement(
            id=str(uuid.uuid4()),
            product_id=line.product_id,
            branch_id=target_branch_id,
            quantity_delta=-deduct,
            quantity_after=inv_item.quantity_on_hand,
            reason=StockMovementReason.SALE,
            reference=pi_number,
            note=f"Deducted — proforma invoice {pi_number} {why}",
            user_id=user_id,
        ))
        deducted_lines += 1
    return deducted_lines


async def _get_owned_or_visible(db: AsyncSession, pi_id: str, current_user: User) -> ProformaInvoice:
    result = await db.execute(_load_query().where(ProformaInvoice.id == pi_id))
    inv = result.scalar_one_or_none()
    if not inv:
        raise NotFoundError("Proforma invoice")
    if current_user.role not in _FULL_VISIBILITY_ROLES and inv.created_by_id != current_user.id:
        raise ForbiddenError("You can only access proforma invoices you created")
    return inv


@router.post("", response_model=ProformaInvoiceOut, status_code=201)
async def create_proforma_invoice(
    body: ProformaInvoiceCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Draft a new proforma invoice. Open to secretaries, directors, and the
    super admin — directors can do a secretary's work when needed. VAT (16%)
    and the discount amount are always computed here, server-side."""
    items, subtotal = await _build_items(body.items, db)
    discount_kes, tax_kes, total_kes = _compute_totals(subtotal, body.discount_pct)

    if body.pi_number:
        await _ensure_pi_number_free(db, body.pi_number)
        pi_number = body.pi_number
    else:
        pi_number = await _next_pi_number(db)
    inv = ProformaInvoice(
        id=str(uuid.uuid4()),
        pi_number=pi_number,
        customer_name=body.customer_name,
        customer_phone=body.customer_phone,
        customer_email=body.customer_email,
        customer_address=body.customer_address,
        branch_id=body.branch_id,
        notes=body.notes,
        valid_until=body.valid_until,
        invoice_date=body.invoice_date,
        subtotal_kes=subtotal,
        discount_pct=body.discount_pct,
        discount_kes=discount_kes,
        tax_kes=tax_kes,
        total_kes=total_kes,
        created_by_id=current_user.id,
        items=items,
    )
    db.add(inv)
    await db.commit()

    result = await db.execute(_load_query().where(ProformaInvoice.id == inv.id))
    return _serialize(result.scalar_one())


@router.get("", response_model=List[ProformaInvoiceOut])
async def list_proforma_invoices(
    status_filter: Optional[str] = Query(None, alias="status"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Secretaries see only the proforma invoices they raised; directors and
    the super admin see every one across the business, so nothing a
    secretary produces goes unseen."""
    query = _load_query()
    if current_user.role not in _FULL_VISIBILITY_ROLES:
        query = query.where(ProformaInvoice.created_by_id == current_user.id)
    if status_filter:
        if status_filter not in VALID_STATUSES:
            raise ValidationError(f"Invalid status: {status_filter}")
        query = query.where(ProformaInvoice.status == status_filter)
    query = query.order_by(ProformaInvoice.created_at.desc())

    result = await db.execute(query)
    return [_serialize(inv) for inv in result.scalars().all()]


async def _register_invoices(db, current_user, status_filter):
    query = _load_query()
    if current_user.role not in _FULL_VISIBILITY_ROLES:
        query = query.where(ProformaInvoice.created_by_id == current_user.id)
    if status_filter:
        if status_filter not in VALID_STATUSES:
            raise ValidationError(f"Invalid status: {status_filter}")
        query = query.where(ProformaInvoice.status == status_filter)
    result = await db.execute(query.order_by(ProformaInvoice.created_at.desc()))
    return result.scalars().all()


@router.get("/register/excel")
async def export_register_excel(
    status_filter: Optional[str] = Query(None, alias="status"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """One-line-per-invoice register (soft copy for tracking / filing)."""
    invoices = await _register_invoices(db, current_user, status_filter)
    return Response(
        content=render_register_excel(invoices),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="proforma_register.xlsx"'},
    )


@router.get("/register/pdf")
async def export_register_pdf(
    status_filter: Optional[str] = Query(None, alias="status"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Printable register (hard copy)."""
    invoices = await _register_invoices(db, current_user, status_filter)
    return Response(
        content=render_register_pdf(invoices), media_type="application/pdf",
        headers={"Content-Disposition": 'inline; filename="proforma_register.pdf"'},
    )


@router.get("/{pi_id}", response_model=ProformaInvoiceOut)
async def get_proforma_invoice(
    pi_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    inv = await _get_owned_or_visible(db, pi_id, current_user)
    return _serialize(inv)


@router.patch("/{pi_id}", response_model=ProformaInvoiceOut)
async def update_proforma_invoice(
    pi_id: str,
    body: ProformaInvoiceUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Full edit of a proforma invoice — customer details, line items,
    discount. Only ever allowed while the PI is still a DRAFT: once it has
    been sent/accepted/converted its figures are frozen, matching how the
    status workflow (see update_proforma_status) treats every other stage."""
    inv = await _get_owned_or_visible(db, pi_id, current_user)
    if inv.status != ProformaStatus.DRAFT:
        raise ForbiddenError("Only a draft proforma invoice can be edited")

    if body.pi_number and body.pi_number != inv.pi_number:
        await _ensure_pi_number_free(db, body.pi_number, except_id=inv.id)
        inv.pi_number = body.pi_number
    if body.customer_name is not None:
        inv.customer_name = body.customer_name
    if body.customer_phone is not None:
        inv.customer_phone = body.customer_phone
    if body.customer_email is not None:
        inv.customer_email = body.customer_email
    if body.customer_address is not None:
        inv.customer_address = body.customer_address
    if body.branch_id is not None:
        inv.branch_id = body.branch_id
    if body.notes is not None:
        inv.notes = body.notes
    if body.valid_until is not None:
        inv.valid_until = body.valid_until
    if body.invoice_date is not None:
        inv.invoice_date = body.invoice_date

    discount_pct = body.discount_pct if body.discount_pct is not None else inv.discount_pct

    if body.items is not None:
        # Replace the whole line-item set — recomputing totals from a mix of
        # old and new lines would be ambiguous about which lines survived.
        # The relationship's cascade="all, delete-orphan" (see
        # ProformaInvoice.items in models.py) takes care of deleting the old
        # rows once they're no longer referenced — reassigning the
        # collection is enough, no explicit db.delete() needed.
        # Stock only moves when an invoice is marked PAID, and only a draft can
        # be edited, so there is normally nothing to hand back here; this just
        # covers drafts raised before deduction moved to payment time.
        await _restore_stock_for_pi(db, inv.pi_number, current_user.id, "edited")
        items, subtotal = await _build_items(body.items, db)
        inv.items = items
        inv.subtotal_kes = subtotal
        if body.branch_id is not None:
            inv.branch_id = body.branch_id
        await db.flush()
    else:
        subtotal = inv.subtotal_kes

    discount_kes, tax_kes, total_kes = _compute_totals(subtotal, discount_pct)
    inv.discount_pct = discount_pct
    inv.discount_kes = discount_kes
    inv.tax_kes = tax_kes
    inv.total_kes = total_kes

    await db.commit()

    result = await db.execute(_load_query().where(ProformaInvoice.id == inv.id))
    return _serialize(result.scalar_one())


@router.patch("/{pi_id}/status", response_model=ProformaInvoiceOut)
async def update_proforma_status(
    pi_id: str,
    body: ProformaStatusUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    if body.status not in VALID_STATUSES:
        raise ValidationError(f"Invalid status: {body.status}")

    inv = await _get_owned_or_visible(db, pi_id, current_user)
    old_status, new_status = inv.status, ProformaStatus(body.status)
    was_paid = old_status in (ProformaStatus.PAID, ProformaStatus.CONVERTED)
    if new_status == old_status or (new_status == ProformaStatus.PAID and was_paid):
        result = await db.execute(_load_query().where(ProformaInvoice.id == inv.id))
        return _serialize(result.scalar_one())

    if new_status == ProformaStatus.PAID:
        # Only an invoice that has gone to the customer can be paid.
        if old_status not in (ProformaStatus.SENT, ProformaStatus.ACCEPTED):
            raise ValidationError("Mark the proforma invoice as sent before marking it paid")
        # Whatever is still owed (after any deposits) is received now, so the
        # Debts page and its calendar show this payment too.
        _paid_before, still_owed = paid_and_balance(inv)
        inv.status = new_status
        inv.paid_on = body.paid_on or date.today()
        inv.payment_method = body.payment_method
        inv.payment_reference = (body.payment_reference or "").strip() or None
        inv.paid_by_id = current_user.id
        if still_owed > 0:
            inv.payments.append(ProformaPayment(
                id=str(uuid.uuid4()), amount_kes=still_owed, paid_on=inv.paid_on,
                method=inv.payment_method, reference=inv.payment_reference,
                note="Balance paid — marked as paid", closes_invoice=True,
                recorded_by_id=current_user.id,
            ))
        # The customer has paid, so the parts are sold: take them off the shelf.
        await _deduct_stock_for_items(db, list(inv.items), inv.branch_id, inv.pi_number, current_user.id)
    else:
        inv.status = new_status
        if was_paid:
            # No longer paid: forget the payment and put the parts back.
            inv.paid_on = inv.payment_method = inv.payment_reference = inv.paid_by_id = None
            # The payment that closed the invoice goes; earlier deposits stay.
            for closing in [p for p in inv.payments if p.closes_invoice]:
                inv.payments.remove(closing)
            # With deposits still on file it is a pending payment again: the
            # customer keeps the parts and the balance is a debt. Otherwise put them back.
            if new_status in (ProformaStatus.DRAFT, ProformaStatus.VOID, ProformaStatus.EXPIRED) or not inv.payments:
                await _restore_stock_for_pi(db, inv.pi_number, current_user.id, f"changed from paid to {new_status.value}")
        elif new_status in (ProformaStatus.DRAFT, ProformaStatus.VOID, ProformaStatus.EXPIRED):
            # A pending payment's parts go back when the invoice is voided,
            # expires or goes back to a draft.
            await _restore_stock_for_pi(db, inv.pi_number, current_user.id, f"marked {new_status.value}")
    await db.commit()

    result = await db.execute(_load_query().where(ProformaInvoice.id == inv.id))
    return _serialize(result.scalar_one())


@router.post("/{pi_id}/payments", response_model=ProformaInvoiceOut, status_code=201)
async def record_proforma_payment(
    pi_id: str,
    body: ProformaPaymentCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Record a deposit or instalment against a sent / accepted invoice. Any
    staff member can record money received (it is logged with who recorded
    it), including for invoices raised by a colleague, because the Debts page
    is shared by everyone. When the payments add up to the invoice total the
    invoice becomes PAID and its parts come off the shelf."""
    result = await db.execute(_load_query().where(ProformaInvoice.id == pi_id))
    inv = result.scalar_one_or_none()
    if not inv:
        raise NotFoundError("Proforma invoice")
    if inv.status == ProformaStatus.DRAFT:
        raise ValidationError("Mark the proforma invoice as sent before recording a payment")
    if inv.status not in (ProformaStatus.SENT, ProformaStatus.ACCEPTED):
        raise ValidationError("Payments can only be recorded on a sent or accepted proforma invoice")

    _paid, balance = paid_and_balance(inv)
    if body.amount_kes > balance:
        raise ValidationError(f"That is more than the balance still owed (KSh {balance / 100:,.2f})")
    paid_on = body.paid_on or date.today()
    if paid_on > date.today():
        raise ValidationError("The payment date cannot be in the future")

    completes = body.amount_kes == balance
    inv.payments.append(ProformaPayment(
        id=str(uuid.uuid4()), amount_kes=body.amount_kes, paid_on=paid_on,
        method=body.method, reference=(body.reference or "").strip() or None,
        note=(body.note or "").strip() or None, closes_invoice=completes,
        recorded_by_id=current_user.id,
    ))
    if completes:
        inv.status = ProformaStatus.PAID
        inv.paid_on = paid_on
        inv.payment_method = body.method
        inv.payment_reference = (body.reference or "").strip() or None
        inv.paid_by_id = current_user.id
    # Either way the parts are sold: fully paid, or a pending payment where the
    # customer takes the parts and the balance becomes a debt. (Safe to repeat:
    # parts already off the shelf for this PI are not taken twice.)
    await _deduct_stock_for_items(db, list(inv.items), inv.branch_id, inv.pi_number, current_user.id,
                                  "marked paid" if completes else "pending payment recorded (balance is a debt)")
    await db.commit()

    result = await db.execute(_load_query().where(ProformaInvoice.id == inv.id))
    return _serialize(result.scalar_one())


@router.post("/{pi_id}/release-parts", response_model=ProformaInvoiceOut)
async def release_parts_on_credit(
    pi_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Pending payment with nothing paid yet: the customer takes the parts now
    and pays slowly. The parts come off the shelf and the whole total stays on
    the Debts page as owed. Repeating it takes nothing more."""
    inv = await _get_owned_or_visible(db, pi_id, current_user)
    if inv.status not in (ProformaStatus.SENT, ProformaStatus.ACCEPTED):
        raise ValidationError("Mark the proforma invoice as sent before releasing its parts on credit")
    await _deduct_stock_for_items(db, list(inv.items), inv.branch_id, inv.pi_number, current_user.id,
                                  "pending payment (nothing paid yet, total is a debt)")
    await db.commit()
    result = await db.execute(_load_query().where(ProformaInvoice.id == inv.id))
    return _serialize(result.scalar_one())


@router.patch("/{pi_id}/payments/{payment_id}", response_model=ProformaInvoiceOut)
async def edit_proforma_payment(
    pi_id: str,
    payment_id: str,
    body: ProformaPaymentCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Correct a payment that was typed wrongly (say 5,000 instead of 50,000):
    its amount, date, method, reference or note. Any staff member can do this.
    The invoice follows the new figures: payments that now reach the total make it
    PAID, and a PAID invoice whose payments now fall short goes back to SENT.
    Stock is never touched - parts were released when the payment was first recorded."""
    result = await db.execute(_load_query().where(ProformaInvoice.id == pi_id))
    inv = result.scalar_one_or_none()
    if not inv:
        raise NotFoundError("Proforma invoice")
    if inv.status not in (ProformaStatus.SENT, ProformaStatus.ACCEPTED, ProformaStatus.PAID):
        raise ValidationError("Payments can only be edited on a sent, accepted or paid proforma invoice")
    pay = next((p for p in inv.payments if p.id == payment_id), None)
    if not pay:
        raise NotFoundError("Payment")
    paid_on = body.paid_on or pay.paid_on
    if paid_on > date.today():
        raise ValidationError("The payment date cannot be in the future")
    others = sum(p.amount_kes for p in inv.payments if p.id != payment_id)
    if others + body.amount_kes > inv.total_kes:
        raise ValidationError(
            f"That would make the payments more than the invoice total. The most this payment can be is KSh {(inv.total_kes - others) / 100:,.2f}")

    pay.amount_kes = body.amount_kes
    pay.paid_on = paid_on
    pay.method = body.method
    pay.reference = (body.reference or "").strip() or None
    pay.note = (body.note or "").strip() or None
    if others + body.amount_kes == inv.total_kes:
        pay.closes_invoice = True
        if inv.status != ProformaStatus.PAID:
            inv.status = ProformaStatus.PAID
        inv.paid_on = max(p.paid_on for p in inv.payments)
        inv.payment_method = pay.method
        inv.payment_reference = pay.reference
        inv.paid_by_id = current_user.id
    else:
        pay.closes_invoice = False
        if inv.status == ProformaStatus.PAID:
            inv.status = ProformaStatus.SENT
            inv.paid_on = None
            inv.payment_method = None
            inv.payment_reference = None
            inv.paid_by_id = None
    await db.commit()

    result = await db.execute(_load_query().where(ProformaInvoice.id == inv.id))
    return _serialize(result.scalar_one())


@router.delete("/{pi_id}/payments/{payment_id}", response_model=ProformaInvoiceOut)
async def delete_proforma_payment(
    pi_id: str,
    payment_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Remove a payment entered by mistake. Directors and the administrator
    only. If the invoice had been marked paid it goes back to sent, with the
    balance owed again. Stock is not touched (use Redo this invoice for that)."""
    if current_user.role not in _FULL_VISIBILITY_ROLES:
        raise ForbiddenError("Only a director or the administrator can remove a recorded payment")
    result = await db.execute(_load_query().where(ProformaInvoice.id == pi_id))
    inv = result.scalar_one_or_none()
    if not inv:
        raise NotFoundError("Proforma invoice")
    if inv.status == ProformaStatus.CONVERTED:
        raise ValidationError("This invoice was converted to a sale, so its payments cannot be removed")
    pay = next((p for p in inv.payments if p.id == payment_id), None)
    if not pay:
        raise NotFoundError("Payment")
    inv.payments.remove(pay)
    if inv.status == ProformaStatus.PAID:
        # No longer paid in full: back to sent, the balance is a debt again.
        inv.status = ProformaStatus.SENT
        inv.paid_on = None
        inv.payment_method = None
        inv.payment_reference = None
        inv.paid_by_id = None
    await db.commit()

    result = await db.execute(_load_query().where(ProformaInvoice.id == inv.id))
    return _serialize(result.scalar_one())


@router.delete("/{pi_id}", status_code=204)
async def delete_proforma_invoice(
    pi_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Only a still-editable draft can be deleted, and only by whoever
    raised it (or a director / the super admin)."""
    inv = await _get_owned_or_visible(db, pi_id, current_user)
    if inv.status != ProformaStatus.DRAFT:
        raise ForbiddenError("Only a draft proforma invoice can be deleted")
    await _restore_stock_for_pi(db, inv.pi_number, current_user.id, "deleted")
    await db.delete(inv)
    await db.commit()


@router.get("/{pi_id}/pdf")
async def export_proforma_pdf(
    pi_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    """Print-quality PDF of the proforma invoice — same document whether it's
    downloaded, printed, or opened inline in the browser's print dialog."""
    inv = await _get_owned_or_visible(db, pi_id, current_user)
    pdf_bytes = render_proforma_pdf(inv)
    filename = f"{inv.pi_number}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@router.get("/{pi_id}/export/excel")
async def export_proforma_excel(
    pi_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_secretary),
):
    inv = await _get_owned_or_visible(db, pi_id, current_user)
    xlsx_bytes = render_proforma_excel(inv)
    filename = f"{inv.pi_number}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
