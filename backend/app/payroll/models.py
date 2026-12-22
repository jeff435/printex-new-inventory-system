"""
Payroll tables (migrations 024 to 026) and the pay calculation. Money in KSh cents.

A pay line follows the business's own pay slip:
  wages   = days worked x day rate        holiday = holiday days x day rate x 2
  O.T     = Sundays x day rate x 2, plus overtime hours x day rate / 8 x 1.5
  E.T     = extra-time lines (company, hours x rate), added together
  fare    = fare days x fare rate         rural fare = rural days x rural rate
less advance, loan, savings and the statutory deductions (worked out on the
taxable pay typed for the person), then plus what is added after them:
  bonus and spare parts, typed for the month (not taxed, not carried over).
"""
import uuid
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import BigInteger, Column, Date, DateTime, ForeignKey, Integer, Numeric, String, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import relationship

from app.database import Base

EARNINGS = ("et", "ot", "wages", "holiday", "fare", "rural")   # the pay the taxes are worked out on
AFTER = ("bonus", "spare")                                      # added after the deductions, never taxed
DEDUCTIONS = ("housing_levy", "nssf", "shif", "advance", "loan", "savings", "paye")
MONEY_FIELDS = EARNINGS + AFTER + DEDUCTIONS
QUANTITIES = ("days_worked", "holiday_days", "sundays", "ot_hours", "et_hours", "fare_days", "rural_days")
RATES = ("daily_rate", "hour_rate", "ot_rate", "fare_rate", "rural_rate", "statutory_basic")
HOUR_RATE = 15_000   # KSh 150
OT_RATE = 15_000     # KSh 150 (older months only; overtime hours are now paid from the day rate)
FARE_RATE = 20_000   # KSh 200
RURAL_RATE = 50_000  # KSh 500

# The business's own column headings, in the order of its pay sheet.
LABELS = {
    "et": "E.T", "ot": "O.T", "wages": "Wages", "holiday": "Holiday", "fare": "Fare", "rural": "Rural fare",
    "bonus": "Bonus", "spare": "Spare parts", "total": "Total",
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
    # A day worked on a holiday is paid double the day rate.
    if entry.daily_rate and entry.holiday_days is not None:
        entry.holiday = times(entry.holiday_days, entry.daily_rate * 2)
    # O.T is the Sunday pay (double the day rate) plus the overtime hours, each paid at
    # day rate / 8 x 1.5. With neither filled in, it stays as typed.
    ot = []
    if entry.daily_rate and entry.sundays is not None:
        ot.append(times(entry.sundays, entry.daily_rate * 2))
    if entry.daily_rate and entry.ot_hours is not None:
        ot.append(_cents(Decimal(str(entry.ot_hours)) * Decimal(entry.daily_rate) * Decimal("1.5") / Decimal(8)))
    if ot:
        entry.ot = sum(ot)
    # E.T: one line per company (hours x rate), plus any older single hours figure.
    et = [times(line.get("hours") or 0, line.get("rate") or 0) for line in (entry.et_lines or [])]
    if entry.et_hours is not None:
        et.append(times(entry.et_hours, entry.hour_rate))
    if et:
        entry.et = sum(et)
    if entry.fare_days is not None:
        entry.fare = times(entry.fare_days, entry.fare_rate)
    if entry.rural_days is not None:
        entry.rural = times(entry.rural_days, entry.rural_rate)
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
    rural_rate = Column(BigInteger, nullable=False, default=RURAL_RATE, server_default=str(RURAL_RATE))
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
    holiday = _money()
    rural = _money()
    bonus = _money()
    spare = _money()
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
    holiday_days = Column(Numeric(5, 2), nullable=True)
    rural_days = Column(Numeric(5, 2), nullable=True)
    rural_rate = Column(BigInteger, nullable=False, default=RURAL_RATE, server_default=str(RURAL_RATE))
    # E.T for other companies, one line each: [{"company": "Smart", "hours": 20, "rate": 38000}] (migration 037).
    et_lines = Column(JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb"))
    statutory_basic = _money()
    paid_on = Column(Date, nullable=True)
    note = Column(String(300), nullable=True)
    leave_days = Column(Numeric(4, 1), nullable=False, default=0, server_default="0")
    # Daily marks, {"3": {"m": "P", "h": 2}} (migration 027).
    timesheet = Column(JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb"))

    employee = relationship("PayrollEmployee", lazy="joined")


def figures(entry: PayrollEntry) -> dict:
    """Every amount in cents and the inputs behind it, plus what the sheet
    derives: total = earnings; amount due = total less all deductions, plus what is
    added after them (bonus, spare parts), to the whole shilling. Someone with no
    pay this month is due nothing (not a negative amount), which is how the
    business's sheet shows it."""
    out = {f: int(getattr(entry, f) or 0) for f in MONEY_FIELDS + RATES}
    for f in QUANTITIES:
        value = getattr(entry, f)
        out[f] = None if value is None else float(value)
    out["et_lines"] = [{"company": str(x.get("company") or ""), "hours": float(x.get("hours") or 0),
                        "rate": int(x.get("rate") or 0)} for x in (entry.et_lines or [])]
    out["leave_days"] = float(entry.leave_days or 0)
    out["total"] = sum(out[f] for f in EARNINGS)
    out["after"] = sum(out[f] for f in AFTER)
    out["deductions"] = sum(out[f] for f in DEDUCTIONS)
    net = out["total"] - out["deductions"] + out["after"]
    shillings = (abs(net) + 50) // 100          # half a shilling rounds up
    out["amount_due"] = 0 if out["total"] + out["after"] == 0 else (shillings if net >= 0 else -shillings) * 100
    return out
