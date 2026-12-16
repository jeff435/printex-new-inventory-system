from pydantic import BaseModel, field_validator
from typing import Optional, List
from decimal import Decimal
from datetime import date


class ProformaItemCreate(BaseModel):
    product_id: Optional[str] = None
    description: str
    # Optional. When the line links to a catalogue product the server fills
    # this in from that product; supply it only for free-text lines that have
    # no product_id but still need a number printed.
    part_number: Optional[str] = None
    # PART or SERVICE. An invoice may mix both, or hold only one kind.
    kind: str = "PART"
    quantity: Decimal = Decimal("1")
    unit_price_kes: int = 0

    @field_validator("kind")
    @classmethod
    def kind_valid(cls, v):
        v = (v or "PART").strip().upper()
        if v not in ("PART", "SERVICE"):
            raise ValueError("Line kind must be PART or SERVICE")
        return v

    @field_validator("quantity")
    @classmethod
    def quantity_positive(cls, v):
        if v <= 0:
            raise ValueError("Quantity must be greater than zero")
        return v

    @field_validator("unit_price_kes")
    @classmethod
    def price_non_negative(cls, v):
        if v < 0:
            raise ValueError("Unit price cannot be negative")
        return v


def _clean_pi_number(v):
    """The proforma invoice number typed by staff: trimmed, optional, at most 20 characters."""
    if v is None:
        return None
    v = " ".join(str(v).split())
    if not v:
        return None
    if len(v) > 20:
        raise ValueError("The proforma invoice number can be at most 20 characters")
    return v


class ProformaInvoiceCreate(BaseModel):
    # Typed by staff. When left empty the system numbers it (PI-000123).
    pi_number: Optional[str] = None
    customer_name: str
    customer_phone: Optional[str] = None
    customer_email: Optional[str] = None
    customer_address: Optional[str] = None
    branch_id: Optional[str] = None
    notes: Optional[str] = None
    valid_until: Optional[str] = None  # ISO date, e.g. "2026-09-01"
    invoice_date: Optional[date] = None  # date shown on the invoice; defaults to the creation date

    # Percentage (0-100) discount taken off the subtotal before VAT. NOT a
    # KES amount — the server derives the KES figure from this and the
    # computed subtotal, so the two can never drift apart.
    discount_pct: Decimal = Decimal("0")

    # NOTE: there is deliberately no `tax_kes` field here. VAT is always
    # 16% of the discounted subtotal, computed server-side in the router
    # (see VAT_RATE) — a client can never set or override it.
    items: List[ProformaItemCreate]

    @field_validator("pi_number")
    @classmethod
    def pi_number_clean(cls, v):
        return _clean_pi_number(v)

    @field_validator("items")
    @classmethod
    def at_least_one_item(cls, v):
        if not v:
            raise ValueError("A proforma invoice needs at least one item")
        return v

    @field_validator("discount_pct")
    @classmethod
    def discount_in_range(cls, v):
        if v < 0 or v > 100:
            raise ValueError("Discount must be between 0 and 100 percent")
        return v


class ProformaInvoiceUpdate(BaseModel):
    """Full edit of a still-draft proforma invoice. Every field is optional
    so the client can PATCH just what changed, but `items` — when supplied —
    replaces the whole line-item set (partial item edits aren't meaningful
    once totals have to be recomputed)."""
    pi_number: Optional[str] = None
    customer_name: Optional[str] = None
    customer_phone: Optional[str] = None
    customer_email: Optional[str] = None
    customer_address: Optional[str] = None
    branch_id: Optional[str] = None
    notes: Optional[str] = None
    valid_until: Optional[str] = None
    invoice_date: Optional[date] = None
    discount_pct: Optional[Decimal] = None
    items: Optional[List[ProformaItemCreate]] = None

    @field_validator("pi_number")
    @classmethod
    def pi_number_clean(cls, v):
        return _clean_pi_number(v)

    @field_validator("discount_pct")
    @classmethod
    def discount_in_range(cls, v):
        if v is not None and (v < 0 or v > 100):
            raise ValueError("Discount must be between 0 and 100 percent")
        return v

    @field_validator("items")
    @classmethod
    def at_least_one_item(cls, v):
        if v is not None and not v:
            raise ValueError("A proforma invoice needs at least one item")
        return v


class ProformaStatusUpdate(BaseModel):
    status: str  # draft | sent | accepted | paid | expired | void
    # Only used when status is "paid" — how and when the customer paid.
    paid_on: Optional[date] = None       # defaults to today
    payment_method: Optional[str] = None  # CASH | MPESA | BANK | CHEQUE | OTHER
    payment_reference: Optional[str] = None  # M-Pesa code, cheque no., bank ref

    @field_validator("payment_method")
    @classmethod
    def method_valid(cls, v):
        if v is None or not v.strip():
            return None
        v = v.strip().upper()
        if v not in ("CASH", "MPESA", "BANK", "CHEQUE", "OTHER"):
            raise ValueError("Payment method must be CASH, MPESA, BANK, CHEQUE or OTHER")
        return v


class ProformaItemOut(BaseModel):
    id: str
    product_id: Optional[str]
    description: str
    part_number: Optional[str] = None
    kind: str = "PART"
    quantity: Decimal
    unit_price_kes: int
    line_total_kes: int

    model_config = {"from_attributes": True}


class ProformaPaymentCreate(BaseModel):
    """A deposit / instalment received against a proforma invoice."""
    amount_kes: int            # KES cents
    paid_on: Optional[date] = None   # defaults to today
    method: Optional[str] = None     # CASH | MPESA | BANK | CHEQUE | OTHER
    reference: Optional[str] = None
    note: Optional[str] = None

    @field_validator("amount_kes")
    @classmethod
    def amount_positive(cls, v):
        if v <= 0:
            raise ValueError("The payment amount must be greater than zero")
        return v

    @field_validator("method")
    @classmethod
    def method_valid(cls, v):
        if v is None or not v.strip():
            return None
        v = v.strip().upper()
        if v not in ("CASH", "MPESA", "BANK", "CHEQUE", "OTHER"):
            raise ValueError("Payment method must be CASH, MPESA, BANK, CHEQUE or OTHER")
        return v


class ProformaPaymentOut(BaseModel):
    id: str
    amount_kes: int
    paid_on: str
    method: Optional[str] = None
    reference: Optional[str] = None
    note: Optional[str] = None


class ProformaInvoiceOut(BaseModel):
    id: str
    pi_number: str
    customer_name: str
    customer_phone: Optional[str]
    customer_email: Optional[str]
    customer_address: Optional[str] = None
    branch_id: Optional[str]
    status: str
    notes: Optional[str]
    valid_until: Optional[str]
    invoice_date: Optional[str] = None
    subtotal_kes: int
    discount_pct: Decimal
    discount_kes: int
    tax_kes: int
    total_kes: int
    created_by_id: str
    created_by_name: Optional[str] = None
    created_at: Optional[str] = None
    # Filled in when the invoice is marked paid
    paid_on: Optional[str] = None
    payment_method: Optional[str] = None
    payment_reference: Optional[str] = None
    paid_by_name: Optional[str] = None
    # Parts / services quotations (before discount and VAT)
    parts_subtotal_kes: int = 0
    services_subtotal_kes: int = 0
    # Part payments (deposits) received, and what is still owed
    paid_total_kes: int = 0
    balance_kes: int = 0
    payments: List[ProformaPaymentOut] = []
    items: List[ProformaItemOut] = []

    model_config = {"from_attributes": True}
