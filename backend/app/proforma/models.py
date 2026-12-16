import enum
import uuid
from sqlalchemy import (
    Column, String, Text, Integer, Numeric, Date, Boolean,
    ForeignKey, Enum as SAEnum
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import relationship
from app.database import Base


def gen_uuid():
    return str(uuid.uuid4())


class ProformaStatus(str, enum.Enum):
    DRAFT = "draft"          # still being put together, editable
    SENT = "sent"            # handed to the customer for review
    ACCEPTED = "accepted"    # customer has agreed to the quoted terms
    EXPIRED = "expired"      # valid_until has passed, unconverted
    PAID = "paid"            # customer has paid; this is when stock comes off the shelf
    CONVERTED = "converted"  # legacy: replaced by PAID (migration 018 moved old rows across)
    VOID = "void"            # cancelled, never actioned


# What a line on a proforma is: a physical part, or a service (labour hours,
# repairs, servicing). An invoice may hold only parts, only services, or both.
LINE_KINDS = ("PART", "SERVICE")


class ProformaInvoice(Base):
    """A quote issued ahead of a sale — drafted mainly by secretaries, with
    directors and the super admin able to see and work every one raised
    across the business (not just their own)."""

    __tablename__ = "proforma_invoices"

    id = Column(UUID(as_uuid=False), primary_key=True, default=gen_uuid)

    # Human-facing reference, e.g. "PI-000042". Generated server-side.
    pi_number = Column(String(20), nullable=False, unique=True, index=True)

    customer_name = Column(String(255), nullable=False)
    customer_phone = Column(String(20), nullable=True)
    customer_email = Column(String(255), nullable=True)
    customer_address = Column(String(500), nullable=True)

    branch_id = Column(UUID(as_uuid=False), ForeignKey(
        "branches.id"), nullable=True)

    status = Column(SAEnum(ProformaStatus),
                     default=ProformaStatus.DRAFT, nullable=False, index=True)
    notes = Column(Text, nullable=True)

    # ISO date string — kept as a simple string like OTPCode.expires_at
    # elsewhere in this codebase, rather than a typed date column.
    valid_until = Column(String(50), nullable=True)

    # The date printed on the invoice, picked from a calendar. NULL = use the
    # creation date (how every invoice behaved before this column existed).
    invoice_date = Column(Date, nullable=True)

    # Integer minor units (KES cents), same convention as Product.price_kes.
    subtotal_kes = Column(Integer, nullable=False, default=0)

    # Discount applied to the subtotal before VAT. Percentage is what staff
    # enter; the KES amount is stored alongside it so a PI still reads
    # correctly even if nobody recalculates it later.
    discount_pct = Column(Numeric(5, 2), nullable=False, default=0)
    discount_kes = Column(Integer, nullable=False, default=0)

    # Always computed server-side as 16% of (subtotal - discount) — Kenya's
    # standard VAT rate. Never accepted from the client; see VAT_RATE in
    # app.proforma.router. Kept as a column (not derived at read time) so a
    # PDF/Excel export of an old PI still shows the rate that applied when it
    # was raised, even if VAT_RATE is ever amended by law in future.
    tax_kes = Column(Integer, nullable=False, default=0)
    total_kes = Column(Integer, nullable=False, default=0)

    # Set when the invoice is marked PAID: when the customer paid, how, the
    # M-Pesa / cheque / bank reference, and which employee recorded it.
    paid_on = Column(Date, nullable=True)
    payment_method = Column(String(30), nullable=True)      # CASH | MPESA | BANK | CHEQUE | OTHER
    payment_reference = Column(String(100), nullable=True)
    paid_by_id = Column(UUID(as_uuid=False), ForeignKey("users.id"), nullable=True)

    created_by_id = Column(UUID(as_uuid=False), ForeignKey(
        "users.id"), nullable=False)

    created_by = relationship("User", foreign_keys=[created_by_id])
    branch = relationship("Branch")
    items = relationship(
        "ProformaInvoiceItem", back_populates="invoice",
        cascade="all, delete-orphan", order_by="ProformaInvoiceItem.created_at",
    )
    paid_by = relationship("User", foreign_keys=[paid_by_id])
    payments = relationship(
        "ProformaPayment", back_populates="invoice",
        cascade="all, delete-orphan", order_by="ProformaPayment.paid_on, ProformaPayment.created_at",
    )


class ProformaPayment(Base):
    """One payment (a deposit, an instalment or the final balance) received
    against a proforma invoice. The invoice's balance is its total minus the
    sum of these. Table defined in migration 029_proforma_payments.sql."""

    __tablename__ = "proforma_payments"

    id = Column(UUID(as_uuid=False), primary_key=True, default=gen_uuid)
    proforma_invoice_id = Column(UUID(as_uuid=False), ForeignKey(
        "proforma_invoices.id", ondelete="CASCADE"), nullable=False, index=True)
    amount_kes = Column(Integer, nullable=False)          # KES cents
    paid_on = Column(Date, nullable=False)
    method = Column(String(30), nullable=True)            # CASH | MPESA | BANK | CHEQUE | OTHER
    reference = Column(String(100), nullable=True)
    note = Column(String(300), nullable=True)
    closes_invoice = Column(Boolean, nullable=False, default=False)
    recorded_by_id = Column(UUID(as_uuid=False), ForeignKey("users.id"), nullable=True)

    invoice = relationship("ProformaInvoice", back_populates="payments")


class ProformaInvoiceItem(Base):
    __tablename__ = "proforma_invoice_items"

    id = Column(UUID(as_uuid=False), primary_key=True, default=gen_uuid)
    proforma_invoice_id = Column(UUID(as_uuid=False), ForeignKey(
        "proforma_invoices.id", ondelete="CASCADE"), nullable=False)

    # Optional link back to the catalogue; description is always stored so
    # the line still reads correctly even if the product is later renamed
    # or removed.
    product_id = Column(UUID(as_uuid=False), ForeignKey(
        "products.id"), nullable=True)
    description = Column(String(500), nullable=False)

    # Snapshot of the catalogue part number at the moment the line was
    # raised. Stored on the line rather than read through `product` at print
    # time for the same reason `description` is: the part may later be
    # renumbered, superseded or deleted, and a reissued copy of an old
    # invoice must still show the number the customer was actually quoted.
    part_number = Column(String(100), nullable=True)

    # PART or SERVICE — decides which quotation (Parts / Services) the line is
    # printed under. Only PART lines linked to a catalogue product move stock.
    kind = Column(String(10), nullable=False, default="PART")

    quantity = Column(Numeric(10, 2), nullable=False, default=1)
    unit_price_kes = Column(Integer, nullable=False, default=0)
    line_total_kes = Column(Integer, nullable=False, default=0)

    invoice = relationship("ProformaInvoice", back_populates="items")
    product = relationship("Product")

