"""Payroll tables (created by migrations/024_payroll.sql). Money in KSh cents."""
import uuid

from sqlalchemy import BigInteger, Column, Date, ForeignKey, Integer, String, UniqueConstraint, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import relationship

from app.database import Base

EARNINGS = ("et", "ot", "wages")
DEDUCTIONS = ("housing_levy", "nssf", "shif", "advance", "savings", "paye")
MONEY_FIELDS = EARNINGS + DEDUCTIONS

# The business's own column headings, in the order of its pay sheet.
LABELS = {
    "et": "E.T", "ot": "O.T", "wages": "Wages", "total": "Total", "housing_levy": "Housing levy",
    "nssf": "NSSF", "shif": "SHIF", "advance": "Advance", "savings": "Savings", "paye": "PAYE",
    "amount_due": "Amount due",
}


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


class PayrollEntry(Base):
    __tablename__ = "payroll_entries"
    __table_args__ = (UniqueConstraint("employee_id", "period"),)

    id = _id()
    employee_id = Column(UUID(as_uuid=False), ForeignKey("payroll_employees.id", ondelete="CASCADE"), nullable=False)
    period = Column(String(7), nullable=False, index=True)
    et = _money()
    ot = _money()
    wages = _money()
    housing_levy = _money()
    nssf = _money()
    shif = _money()
    advance = _money()
    savings = _money()
    paye = _money()
    paid_on = Column(Date, nullable=True)
    note = Column(String(300), nullable=True)

    employee = relationship("PayrollEmployee", lazy="joined")


def figures(entry: PayrollEntry) -> dict:
    """Cents for every column, plus the two the sheet derives:
    total = E.T + O.T + wages; amount due = total less all deductions, to the
    whole shilling. Someone with no pay this month is due nothing (not a
    negative amount), which is how the business's sheet shows it."""
    out = {f: int(getattr(entry, f) or 0) for f in MONEY_FIELDS}
    out["total"] = sum(out[f] for f in EARNINGS)
    out["deductions"] = sum(out[f] for f in DEDUCTIONS)
    net = out["total"] - out["deductions"]
    shillings = (abs(net) + 50) // 100          # half a shilling rounds up
    out["amount_due"] = 0 if out["total"] == 0 else (shillings if net >= 0 else -shillings) * 100
    return out
