"""
Payroll tables (migrations 024 to 026) and the pay calculation. Money in KSh cents.

A pay line follows the business's own pay slip:
  wages = days worked x day rate          O.T  = Sundays x day rate x 2, plus
                                                 overtime hours x O.T rate
  E.T   = extra-time hours x hour rate    fare = fare days x fare rate
  bonus = an amount typed for the month (not carried to the next month)
then less advance, loan, savings and the statutory deductions.
"""
import uuid
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import BigInteger, Column, Date, DateTime, ForeignKey, Integer, Numeric, String, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import relationship

from app.database import Base

EARNINGS = ("et", "ot", "wages", "fare", "bonus")
DEDUCTIONS = ("housing_levy", "nssf", "shif", "advance", "loan", "savings", "paye")
MONEY_FIELDS = EARNINGS + DEDUCTIONS
QUANTITIES = ("days_worked", "sundays", "ot_hours", "et_hours", "fare_days")
RATES = ("daily_rate", "hour_rate", "ot_rate", "fare_rate", "statutory_basic")
HOUR_RATE = 15_000   # KSh 150
OT_RATE = 15_000     # KSh 150 an overtime hour until it is changed
FARE_RATE = 20_000   # KSh 200

# The business's own column headings, in the order of its pay sheet.
LABELS = {
    "et": "E.T", "ot": "O.T", "wages": "Wages", "fare": "Fare", "bonus": "Bonus", "total": "Total",
    "housing_levy": "Housing levy", "nssf": "NSSF", "shif": "SHIF", "advance": "Advance",
    "loan": "Loan", "savings": "Savings", "paye": "PAYE", "amount_due": "Amount due",
}

# Statutory rates (monthly). PAYE bands are (upper limit in cents, rate).
HOUSING_RATE = Decimal("0.015")
NSSF_RATE = Decimal("0.06")
NSSF_CEILING = 10_800_000        # KSh 108,000, the upper earnings limit from Feb 2026
SHIF_RATE = Decimal("0.0275")
SHIF_MINIMUM = 30_000            # KSh 300
PAYE_RELIEF = 240_000            # KSh 2,400
PAYE_BANDS = ((2_400_000, Decimal("0.10")), (3_233_300, Decimal("0.25")), (50_000_000, Decimal("0.30")),
              (80_000_000, Decimal("0.325")), (None, Decimal("0.35")))


def _cents(value: Decimal) -> int:
    return int(value.quantize(Decimal("1"), ROUND_HALF_UP))


def statutory(basic: int) -> dict:
    """Housing levy, NSSF, SHIF and PAYE on a monthly basic figure. PAYE is on
    the basic after the other three, less personal relief."""
    b = Decimal(basic)
    housing = _cents(b * HOUSING_RATE)
    nssf = _cents(min(b, Decimal(NSSF_CEILING)) * NSSF_RATE)
    shif = max(_cents(b * SHIF_RATE), SHIF_MINIMUM)
    taxable = b - housing - nssf - shif
    tax, floor = Decimal(0), Decimal(0)
    for top, rate in PAYE_BANDS:
        ceiling = taxable if top is None else min(taxable, Decimal(top))
        if ceiling > floor:
            tax += (ceiling - floor) * rate
        floor = ceiling if top is None else Decimal(top)
    return {"housing_levy": housing, "nssf": nssf, "shif": shif, "paye": max(0, _cents(tax - PAYE_RELIEF))}


def calculate(entry) -> None:
    """Writes the worked-out amounts onto a line. A quantity of None leaves that
    amount as typed; so does a day rate or statutory basic of zero."""
    def times(quantity, rate):
        return _cents(Decimal(str(quantity)) * Decimal(rate))

    if entry.daily_rate and entry.days_worked is not None:
        entry.wages = times(entry.days_worked, entry.daily_rate)
    # O.T is the Sunday pay plus the overtime hours. With neither filled in, it stays as typed.
    ot = []
    if entry.daily_rate and entry.sundays is not None:
        ot.append(times(entry.sundays, entry.daily_rate * 2))
    if entry.ot_hours is not None:
        ot.append(times(entry.ot_hours, OT_RATE if entry.ot_rate is None else entry.ot_rate))
    if ot:
        entry.ot = sum(ot)
    if entry.et_hours is not None:
        entry.et = times(entry.et_hours, entry.hour_rate)
    if entry.fare_days is not None:
        entry.fare = times(entry.fare_days, entry.fare_rate)
    if entry.statutory_basic:
        for field, value in statutory(entry.statutory_basic).items():
            setattr(entry, field, value)


def _id():
    return Column(UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid.uuid4()),
                  server_default=text("gen_random_uuid()"))


def _money():
    return Column(BigInteger, nullable=False, default=0, server_default="0")


class PayrollEmployee(Base):
    __tablename__ = "payroll_employees"

    id = _id()
    name = Column(String(120), nullable=False)
    phone = Column(String(30), nullable=True)
    status = Column(String(10), nullable=False, default="active", server_default="active")
    sort_order = Column(Integer, nullable=False, default=0, server_default="0")
    # Standing pay settings: copied onto each new payroll.
    daily_rate = _money()
    hour_rate = Column(BigInteger, nullable=False, default=HOUR_RATE, server_default=str(HOUR_RATE))
    fare_rate = Column(BigInteger, nullable=False, default=FARE_RATE, server_default=str(FARE_RATE))
    ot_rate = Column(BigInteger, nullable=False, default=OT_RATE, server_default=str(OT_RATE))
    fixed_wage = _money()
    statutory_basic = _money()
    savings = _money()
    loan = _money()


class PayrollRun(Base):
    """One month's saved payroll."""
    __tablename__ = "payroll_runs"

    period = Column(String(7), primary_key=True)
    status = Column(String(10), nullable=False, default="draft", server_default="draft")
    finalised_at = Column(DateTime(timezone=True), nullable=True)
    finalised_by = Column(String(120), nullable=True)
    # The timesheet's hours rule (migration 028).
    day_hours = Column(Numeric(4, 2), nullable=False, default=8, server_default="8")
    break_hours = Column(Numeric(4, 2), nullable=False, default=1, server_default="1")


class PayrollEntry(Base):
    __tablename__ = "payroll_entries"
    __table_args__ = (UniqueConstraint("employee_id", "period"),)

    id = _id()
    employee_id = Column(UUID(as_uuid=False), ForeignKey("payroll_employees.id", ondelete="CASCADE"), nullable=False)
    period = Column(String(7), nullable=False, index=True)
    et = _money()
    ot = _money()
    wages = _money()
    fare = _money()
    bonus = _money()
    housing_levy = _money()
    nssf = _money()
    shif = _money()
    advance = _money()
    loan = _money()
    savings = _money()
    paye = _money()
    days_worked = Column(Numeric(5, 2), nullable=True)
    daily_rate = _money()
    sundays = Column(Numeric(4, 2), nullable=True)
    ot_hours = Column(Numeric(6, 2), nullable=True)
    ot_rate = Column(BigInteger, nullable=False, default=OT_RATE, server_default=str(OT_RATE))
    et_hours = Column(Numeric(6, 2), nullable=True)
    hour_rate = Column(BigInteger, nullable=False, default=HOUR_RATE, server_default=str(HOUR_RATE))
    fare_days = Column(Numeric(5, 2), nullable=True)
    fare_rate = Column(BigInteger, nullable=False, default=FARE_RATE, server_default=str(FARE_RATE))
    statutory_basic = _money()
    paid_on = Column(Date, nullable=True)
    note = Column(String(300), nullable=True)
    leave_days = Column(Numeric(4, 1), nullable=False, default=0, server_default="0")
    # Daily marks, {"3": {"m": "P", "h": 2}} (migration 027).
    timesheet = Column(JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb"))

    employee = relationship("PayrollEmployee", lazy="joined")


def figures(entry: PayrollEntry) -> dict:
    """Every amount in cents and the inputs behind it, plus what the sheet
    derives: total = earnings; amount due = total less all deductions, to the
    whole shilling. Someone with no pay this month is due nothing (not a
    negative amount), which is how the business's sheet shows it."""
    out = {f: int(getattr(entry, f) or 0) for f in MONEY_FIELDS + RATES}
    for f in QUANTITIES:
        value = getattr(entry, f)
        out[f] = None if value is None else float(value)
    out["leave_days"] = float(entry.leave_days or 0)
    out["total"] = sum(out[f] for f in EARNINGS)
    out["deductions"] = sum(out[f] for f in DEDUCTIONS)
    net = out["total"] - out["deductions"]
    shillings = (abs(net) + 50) // 100          # half a shilling rounds up
    out["amount_due"] = 0 if out["total"] == 0 else (shillings if net >= 0 else -shillings) * 100
    return out
