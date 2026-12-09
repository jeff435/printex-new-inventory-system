"""
One-time import of the proforma invoices Printex raised between 19 Oct and
9 Dec 2026, plus the November 2026 fuel summary, transcribed from the
company's own Excel/Word files.

Runs ONCE per database (a row in `data_imports` records that it has run), so
an invoice someone later deletes or edits is never re-created or overwritten.
Called from app.main start-up like the price-list import; also runnable:

    python -m app.scripts.import_proformas_2026

What it does NOT do:
  * it never touches stock — lines are free-text with the part number
    snapshotted, no product link, so nothing is deducted from the shelf;
  * it never changes an invoice number that already exists.

Every total is recomputed with the same VAT/discount code the app uses and
checked against the figure printed on the original document; if one differs
the whole import aborts and nothing is written.
"""
import asyncio
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import select, text

from app.database import AsyncSessionLocal
from app.auth.models import User, UserRole, Branch
from app.proforma.models import ProformaInvoice, ProformaInvoiceItem, ProformaStatus
from app.proforma.kinds import infer_line_kind
from app.proforma.router import _compute_totals, _money
from app.purchases.models import Expense, ExpenseCategory

IMPORT_NAME = "proformas_oct_dec_2026"

REVIEW = "CHECK: "  # prefix on notes that need a person to look

# (description, part_number, quantity, unit price in whole KES)
# Units other than pieces are kept in the description, e.g. "(hrs)", because a
# line has only a number for its quantity.
INVOICES = [
    dict(no=870, customer="MODERNLITHO LIMITED", date=date(2026, 12, 5), printed="15103.20",
         items=[("Coating unit toothed belt", "F3.040.352", 1, 7500),
                ("Filter mats 250x300 (bag)", None, 1, 2720),
                ("Filter mats 250x470 (bag)", None, 1, 2800)]),
    dict(no=873, customer="CARTON EXPERTS LIMITED", date=date(2026, 12, 5), printed="114620.76", discount=10,
         items=[("Pneumatic cylinder", "00.580.4275", 1, 21250),
                ("Intermediate gear & pin (sets)", "71.030.234 / 71.030.235", 2, 15020),
                ("Intermediate gear & pin (sets)", "71.030.236 / 71.010.229", 2, 12750),
                ("CD102 Diaphram", None, 2, 16500)],
         notes="Final version. An earlier copy of this number held only the pneumatic cylinder (24,650.00 incl. VAT)."),
    dict(no=874, customer="SMART PRINTERS LIMITED", date=date(2026, 12, 7), printed="9744", status=ProformaStatus.CONVERTED,
         items=[("CD74 Roller locking screw", "G2.030.023", 2, 4200)],
         notes="Billed as invoice 1559 (07/12/2026, 9,744.00) on the Smart Printers statement of account of 8 Dec 2026 — not yet paid."),
    dict(no=875, customer="IPRESS LIMITED", date=date(2026, 12, 7), printed="66294", discount=10,
         items=[("Damper Pneumatic valve", "00.580.3930", 2, 18250),
                ("SM74 pan roller flange D.S", "63.030.505", 4, 6750)],
         notes="Final version with 10% discount. Earlier copies had no discount (73,660.00 incl. VAT)."),
    dict(no=878, customer="BTL LIMITED", date=date(2026, 12, 8), printed="4640",
         items=[("SM 52 machine check (hrs)", None, 2, 2000)]),
    dict(no=879, customer="PRESS MASTERS LTD", date=date(2026, 12, 9), printed="20300",
         items=[("Oil filter", "00.581.0246/02", 2, 8750)]),
    dict(no=888, customer="MODERNLITHO LIMITED", date=date(2026, 10, 19), printed="230550",
         items=[("Compressor blower, 230VAC 50/60HZ 94W 5400MIN 600Pa 0.7A IP20, original new Germany",
                 "F2.115.2521/03", 1, 198750)],
         notes=REVIEW + "the year was cut off on the source file (19/10/202…); entered as 2026."),
    dict(no=890, customer="IPRESS LIMITED", date=date(2026, 12, 1), printed="17052",
         discount_kes=3850, discount_pct="20.75",
         items=[("Pneumatic Cylinder valve", "92.184.1011/A", 1, 18550)],
         notes="Revised proforma invoice. Discount of 3,850.00 as printed (about 20.75%)."),
    dict(no=894, customer="THE REGAL PRESS LIMITED", date=date(2026, 12, 2), printed="89320",
         items=[("ELECTRICAL WORKS — October 2026 and November 2026 hours (hrs)", None, "38.5", 2000)]),
    dict(no=895, customer="THE REGAL PRESS LIMITED", date=date(2026, 12, 2), printed="34800",
         items=[("ELECTRICAL WORKS — SM74 IR dryer module repairs (lot)", None, 1, 30000)]),
    dict(no=897, customer="THE REGAL PRESS LIMITED", date=date(2026, 12, 4), printed="84680",
         items=[("ELECTRICAL WORKS — October 2026 and November 2026 hours (hrs)", None, "36.5", 2000)]),
    dict(no=915, customer="CARTON EXPERTS LIMITED", date=date(2026, 11, 30), printed="34846.40",
         items=[("Intermediate gear & pin (sets)", "71.030.234 / 71.030.235", 2, 15020)]),
    dict(no=944, customer="MODERNLITHO LIMITED", date=date(2026, 11, 30), printed="133724.80",
         items=[("XL105 printing pressure motor", "F2.105.1231", 1, 115280)]),
    dict(no=945, customer="CHROME PARTNERS LIMITED", date=date(2026, 11, 30), printed="157470",
         items=[("SM52 Main motor encoder", "C2.101.3015", 1, 135750)],
         notes="TERMS: 50% on order, balance on delivery."),
    dict(no=950, customer="DOT PRINTERS LIMITED", date=date(2026, 11, 30), printed="51040",
         items=[("Repairs done on your SM74 printing machine as per attached service reports — S/R Number 1002 (hrs)", None, 16, 2000),
                ("Repairs done on your SM74 printing machine as per attached service reports — S/R Number 0800 (hrs)", None, 6, 2000)]),
    dict(no=951, customer="IPRESS LIMITED", date=date(2026, 10, 30), printed="107590", status=ProformaStatus.DRAFT,
         items=[("Repairs done on your SM74 printing machine as per attached service reports — S/R Number 0791 (hrs)", None, 24, 1750),
                ("Repairs done on your SM74 printing machine as per attached service reports — S/R Number 0794 (hrs)", None, 12, 1750),
                ("Repairs done on your SM74 printing machine as per attached service reports — S/R Number 0795 (hrs)", None, 6, 1750),
                ("Repairs done on your SM74 printing machine as per attached service reports — S/R Number 0797 (hrs)", None, 3, 1750),
                ("Repairs done on your SM74 printing machine as per attached service reports — S/R Number 0798 (hrs)", None, 8, 1750)],
         notes=REVIEW + "two different documents carry invoice number 951 (this one, and PI-000951-B). "
                        "Both are dated 30/10/2026 although the numbers around it are dated 30/11/2026. Keep the right one, delete the other."),
    dict(no="951-B", customer="IPRESS LIMITED", date=date(2026, 10, 30), printed="32480", status=ProformaStatus.DRAFT,
         items=[("Repairs done on your SM74 printing machine as per attached service reports — S/R Number 0799 (hrs)", None, 6, 1750),
                ("Repairs done on your SM74 printing machine as per attached service reports — S/R Number 0953 (hrs)", None, 10, 1750)],
         notes=REVIEW + "this document was also numbered 951 on the source file (see PI-000951). Keep the right one, delete the other."),
    dict(no=952, customer="RAMCO PRINTING WORKS", date=date(2026, 12, 3), printed="12180",
         items=[("Self adhesive trough backing 5x1x5mm (metres)", None, 3, 3500)],
         notes="Revised proforma invoice. Replaces an earlier copy of this quote that was numbered 950 "
                "(5 metres @ 4,200.00 = 21,000.00, 24,360.00 incl. VAT) — number 950 belongs to DOT Printers."),
    dict(no=956, customer="IPRESS LIMITED", date=date(2026, 12, 3), printed="11339", discount=15,
         items=[("Damper water sensor", "M2.198.1563", 1, 11500)]),
    dict(no=957, customer="DOT PRINTERS LIMITED", date=date(2026, 12, 3), printed="10788",
         items=[("Super blue nets (1 box = 6 pcs)", None, 1, 9300)]),
    dict(no=959, customer="CARTON EXPERTS LIMITED", date=date(2026, 12, 4), printed="7540",
         items=[("Cutting sticks 1200mm x 15mm x 15mm", None, 5, 1300)]),
    dict(no=960, customer="CARTON EXPERTS LIMITED", date=date(2026, 12, 4), printed="85608",
         items=[("CD102 Damper adjusting spindle", "C8.030.203F", 4, 18450)]),
    dict(no=962, customer="IPRESS LIMITED", date=date(2026, 12, 5), printed="5800",
         items=[("Rubber suckers 32x13x0.8mm", None, 25, 100),
                ("Rubber suckers 32x13x1.0mm", None, 25, 100)]),
]

# Fuel summary for November 2026 (printed total 160,355.00).
FUEL = [
    ("2026-11-04", "KDC 515L", 12750), ("2026-11-06", "KCL 743Z", 9500),
    ("2026-11-10", "KCL 743Z", 11500), ("2026-11-10", "KDC 515L", 13500),
    ("2026-11-12", "KDC 515L", 12500), ("2026-11-15", "KDC 515L", 18305),
    ("2026-11-17", "KCL 743Z", 10500), ("2026-11-18", "KDC 515L", 12800),
    ("2026-11-21", "KCL 743Z", 10500), ("2026-11-23", "KDC 515L", 13000),
    ("2026-11-27", "KDC 515L", 13000), ("2026-11-28", "KCL 743Z", 10500),
    ("2026-11-30", "KDC 515L", 12000),
]
FUEL_PRINTED_TOTAL = 160355


def _pi_number(no) -> str:
    if isinstance(no, int):
        return f"PI-{no:06d}"
    base, suffix = str(no).split("-")
    return f"PI-{int(base):06d}-{suffix}"


def _at(d: date, hour: int) -> datetime:
    return datetime(d.year, d.month, d.day, hour, 0, tzinfo=timezone.utc)


def _figures(spec):
    """(items, subtotal, discount_pct, discount_kes, tax_kes, total_kes) in cents."""
    items, subtotal = [], 0
    for desc, pn, qty, price in spec["items"]:
        qty_d = Decimal(str(qty))
        cents = int(price) * 100
        line = _money(qty_d * Decimal(cents))
        subtotal += line
        items.append((desc, pn, qty_d, cents, line))
    if "discount_kes" in spec:  # discount printed as an exact amount, not a round %
        pct = Decimal(spec["discount_pct"])
        d_kes = spec["discount_kes"] * 100
        taxable = subtotal - d_kes
        tax = _money(Decimal(taxable) * Decimal("0.16"))
        return items, subtotal, pct, d_kes, tax, taxable + tax
    pct = Decimal(spec.get("discount", 0))
    d_kes, tax, total = _compute_totals(subtotal, pct)
    return items, subtotal, pct, d_kes, tax, total


def verify() -> None:
    """Fail loudly if any recomputed total differs from the printed one."""
    bad = []
    for spec in INVOICES:
        total = _figures(spec)[5]
        printed = int(Decimal(spec["printed"]) * 100)
        if total != printed:
            bad.append(f"{_pi_number(spec['no'])}: computed {total / 100:,.2f}, printed {printed / 100:,.2f}")
    fuel_total = sum(a for _, _, a in FUEL)
    if fuel_total != FUEL_PRINTED_TOTAL:
        bad.append(f"fuel: computed {fuel_total:,}, printed {FUEL_PRINTED_TOTAL:,}")
    if bad:
        raise ValueError("Import aborted, totals do not match the documents:\n  " + "\n  ".join(bad))


async def import_proformas_2026() -> int:
    """Returns how many invoices + expenses were created (0 if already done)."""
    verify()
    async with AsyncSessionLocal() as db:
        await db.execute(text(
            "CREATE TABLE IF NOT EXISTS data_imports ("
            "name VARCHAR(100) PRIMARY KEY, done_at TIMESTAMPTZ NOT NULL DEFAULT now())"))
        if (await db.execute(text("SELECT 1 FROM data_imports WHERE name = :n"), {"n": IMPORT_NAME})).first():
            await db.rollback()
            return 0

        # Owner of the imported records: the secretary who normally raises
        # them, else the super admin.
        user = None
        for role in (UserRole.SECRETARY, UserRole.SUPER_ADMIN, UserRole.DIRECTOR):
            user = (await db.execute(select(User).where(User.role == role).order_by(User.created_at).limit(1))).scalar_one_or_none()
            if user:
                break
        if not user:
            await db.rollback()
            return 0  # empty database — nothing to attach the records to yet; try again next start
        branch = (await db.execute(select(Branch).where(Branch.is_active == True).order_by(Branch.created_at).limit(1))).scalar_one_or_none()
        branch_id = branch.id if branch else None

        existing = set((await db.execute(select(ProformaInvoice.pi_number))).scalars().all())
        created = 0
        for spec in INVOICES:
            number = _pi_number(spec["no"])
            if number in existing:
                continue
            items, subtotal, pct, d_kes, tax, total = _figures(spec)
            db.add(ProformaInvoice(
                id=str(uuid.uuid4()), pi_number=number, customer_name=spec["customer"], branch_id=branch_id,
                status=spec.get("status", ProformaStatus.SENT), notes=spec.get("notes"),
                invoice_date=spec["date"], created_at=_at(spec["date"], 6),
                subtotal_kes=subtotal, discount_pct=pct, discount_kes=d_kes, tax_kes=tax, total_kes=total,
                created_by_id=user.id,
                items=[ProformaInvoiceItem(
                    id=str(uuid.uuid4()), product_id=None, description=desc, part_number=pn,
                    kind=infer_line_kind(desc),
                    quantity=qty, unit_price_kes=cents, line_total_kes=line, created_at=_at(spec["date"], 6),
                ) for desc, pn, qty, cents, line in items],
            ))
            created += 1

        for day, car, amount in FUEL:
            d = date.fromisoformat(day)
            db.add(Expense(
                id=str(uuid.uuid4()), branch_id=branch_id, category=ExpenseCategory.TRANSPORT,
                description=f"Fuel — {car}", amount=Decimal(amount),
                incurred_at=_at(d, 9), created_at=_at(d, 9), created_by_id=user.id,
            ))
            created += 1

        await db.execute(text("INSERT INTO data_imports (name) VALUES (:n)"), {"n": IMPORT_NAME})
        await db.commit()
        return created


if __name__ == "__main__":
    import app.main  # noqa: F401  — registers every model so relationships resolve when run standalone
    verify()
    print(f"All {len(INVOICES)} invoice totals and the fuel total match the source documents.")
    print(f"Created {asyncio.run(import_proformas_2026())} records.")
