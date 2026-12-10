"""
Payroll API. Everyone who signs in as staff (secretary, director, super admin)
can view and export it; only a director or the super admin can change it.
Money is KSh cents on the way in and out - the screen formats it.
"""
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.core.deps import require_director, require_secretary
from app.database import get_db
from app.payroll import exports
from app.payroll.models import (DEDUCTIONS, EARNINGS, MONEY_FIELDS, PayrollEmployee, PayrollEntry,
                                figures)

router = APIRouter(prefix="/payroll", tags=["Payroll"])

PERIOD = r"^20\d{2}-(0[1-9]|1[0-2])$"
STATUS = r"^(active|on_leave|left)$"
MAX_CENTS = 10_000_000_000  # KSh 100 million: anything above is a typing mistake
SUMMED = MONEY_FIELDS + ("total", "deductions", "amount_due")
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


async def _periods(db: AsyncSession) -> list[str]:
    q = select(PayrollEntry.period).group_by(PayrollEntry.period).order_by(PayrollEntry.period.desc())
    return [p for (p,) in (await db.execute(q)).all()]


async def _entries(db: AsyncSession, period: Optional[str] = None) -> list[PayrollEntry]:
    q = select(PayrollEntry).join(PayrollEmployee, PayrollEmployee.id == PayrollEntry.employee_id)
    if period:
        q = q.where(PayrollEntry.period == period)
    q = q.order_by(PayrollEmployee.sort_order, PayrollEmployee.name)
    return list((await db.execute(q)).scalars().all())


def _row(e: PayrollEntry) -> dict:
    return {
        "entry_id": e.id, "employee_id": e.employee_id, "period": e.period,
        "name": e.employee.name, "phone": e.employee.phone, "status": e.employee.status,
        "paid_on": e.paid_on.isoformat() if e.paid_on else None, "note": e.note,
        **figures(e),
    }


def _totals(rows: list[dict]) -> dict:
    return {f: sum(r[f] for r in rows) for f in SUMMED}


async def _rows_or_404(db: AsyncSession, period: str) -> list[dict]:
    rows = [_row(e) for e in await _entries(db, period)]
    if not rows:
        raise HTTPException(status_code=404, detail="There is no payroll for that month.")
    return rows


@router.get("")
async def get_payroll(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_secretary),
    period: Optional[str] = Query(None, pattern=PERIOD),
):
    """One month's pay sheet plus a month-by-month summary for the chart."""
    periods = await _periods(db)
    chosen = period if period in periods else (periods[0] if periods else None)
    by_month: dict[str, list[dict]] = {}
    for e in await _entries(db):
        by_month.setdefault(e.period, []).append(_row(e))
    history = []
    for p in sorted(by_month):
        month = by_month[p]
        t = _totals(month)
        paid_rows = [r for r in month if r["total"] > 0]
        # Net + advance + savings + statutory = gross, so only people with pay count.
        advance = sum(r["advance"] for r in paid_rows)
        savings = sum(r["savings"] for r in paid_rows)
        history.append({
            "period": p, "people": len(month), "gross": t["total"], "net": t["amount_due"],
            "advance": advance, "savings": savings,
            # Taken as the remainder so the four parts add to gross to the shilling.
            "statutory": t["total"] - t["amount_due"] - advance - savings,
        })
    rows = by_month.get(chosen, [])
    return {"period": chosen, "periods": periods, "rows": rows, "totals": _totals(rows), "history": history}


class PeriodIn(BaseModel):
    period: str = Field(pattern=PERIOD)


@router.post("/periods", status_code=201)
async def create_period(body: PeriodIn, db: AsyncSession = Depends(get_db), _: User = Depends(require_director)):
    """Start a month from the latest one: regular figures are carried over,
    this month's extras (E.T, O.T, advance) start at zero."""
    periods = await _periods(db)
    if body.period in periods:
        raise HTTPException(status_code=409, detail="That month already has a payroll.")
    if not periods:
        raise HTTPException(status_code=400, detail="Add employees to a month first.")
    earlier = [p for p in periods if p < body.period]
    source = earlier[0] if earlier else periods[-1]
    made = 0
    for e in await _entries(db, source):
        if e.employee.status == "left":
            continue
        db.add(PayrollEntry(employee_id=e.employee_id, period=body.period, wages=e.wages, housing_levy=e.housing_levy,
                            nssf=e.nssf, shif=e.shif, savings=e.savings, paye=e.paye))
        made += 1
    await db.commit()
    return {"period": body.period, "people": made, "copied_from": source}


@router.patch("/periods/{period}")
async def move_period(period: str, body: PeriodIn, db: AsyncSession = Depends(get_db), _: User = Depends(require_director)):
    """File a whole month's payroll under a different month."""
    periods = await _periods(db)
    if period not in periods:
        raise HTTPException(status_code=404, detail="There is no payroll for that month.")
    if body.period in periods:
        raise HTTPException(status_code=409, detail="That month already has a payroll.")
    await db.execute(update(PayrollEntry).where(PayrollEntry.period == period).values(period=body.period))
    await db.commit()
    return {"period": body.period}


@router.post("/periods/{period}/paid")
async def mark_all_paid(period: str, db: AsyncSession = Depends(get_db), _: User = Depends(require_director)):
    ids = [r["entry_id"] for r in await _rows_or_404(db, period) if r["total"] > 0 and not r["paid_on"]]
    if ids:
        await db.execute(update(PayrollEntry).where(PayrollEntry.id.in_(ids)).values(paid_on=date.today()))
        await db.commit()
    return {"marked": len(ids)}


class Figures(BaseModel):
    et: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    ot: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    wages: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    housing_levy: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    nssf: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    shif: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    advance: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    savings: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    paye: Optional[int] = Field(None, ge=0, le=MAX_CENTS)


class EntryUpdate(Figures):
    paid: Optional[bool] = None
    note: Optional[str] = Field(None, max_length=300)
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    phone: Optional[str] = Field(None, max_length=30)
    status: Optional[str] = Field(None, pattern=STATUS)


async def _entry_or_404(db: AsyncSession, entry_id: str) -> PayrollEntry:
    e = (await db.execute(select(PayrollEntry).where(PayrollEntry.id == entry_id))).scalar_one_or_none()
    if not e:
        raise HTTPException(status_code=404, detail="That payroll line no longer exists.")
    return e


@router.patch("/entries/{entry_id}")
async def update_entry(entry_id: str, body: EntryUpdate, db: AsyncSession = Depends(get_db), _: User = Depends(require_director)):
    e = await _entry_or_404(db, entry_id)
    sent = body.model_dump(exclude_unset=True)
    for f in MONEY_FIELDS:
        if sent.get(f) is not None:
            setattr(e, f, sent[f])
    if sent.get("paid") is not None:
        e.paid_on = (e.paid_on or date.today()) if sent["paid"] else None
    if "note" in sent:
        e.note = (sent["note"] or "").strip() or None
    if sent.get("name"):
        e.employee.name = sent["name"].strip()
    if "phone" in sent:
        e.employee.phone = (sent["phone"] or "").strip() or None
    if sent.get("status"):
        e.employee.status = sent["status"]
    row = _row(e)
    await db.commit()
    return row


class NewPerson(Figures):
    period: str = Field(pattern=PERIOD)
    name: str = Field(min_length=1, max_length=120)
    phone: Optional[str] = Field(None, max_length=30)


@router.post("/employees", status_code=201)
async def add_person(body: NewPerson, db: AsyncSession = Depends(get_db), _: User = Depends(require_director)):
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(status_code=422, detail="Type the person's name.")
    last = (await db.execute(select(func.coalesce(func.max(PayrollEmployee.sort_order), 0)))).scalar_one()
    person = PayrollEmployee(name=name, phone=(body.phone or "").strip() or None, sort_order=last + 1)
    db.add(person)
    await db.flush()
    db.add(PayrollEntry(employee_id=person.id, period=body.period,
                        **{f: getattr(body, f) or 0 for f in MONEY_FIELDS}))
    await db.commit()
    return {"employee_id": person.id}


@router.delete("/entries/{entry_id}", status_code=204)
async def remove_from_month(entry_id: str, db: AsyncSession = Depends(get_db), _: User = Depends(require_director)):
    """Takes one person off one month. Their other months are untouched."""
    e = await _entry_or_404(db, entry_id)
    employee_id = e.employee_id
    await db.execute(delete(PayrollEntry).where(PayrollEntry.id == entry_id))
    left = (await db.execute(select(func.count()).select_from(PayrollEntry)
                             .where(PayrollEntry.employee_id == employee_id))).scalar_one()
    if not left:
        await db.execute(delete(PayrollEmployee).where(PayrollEmployee.id == employee_id))
    await db.commit()
    return Response(status_code=204)


def _file(data: bytes, media: str, name: str) -> Response:
    return Response(content=data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"'})


@router.get("/export/pdf")
async def export_pdf(period: str = Query(..., pattern=PERIOD), db: AsyncSession = Depends(get_db),
                     _: User = Depends(require_secretary)):
    rows = await _rows_or_404(db, period)
    return _file(exports.render_payroll_pdf(rows, _totals(rows), period), "application/pdf", f"printex-payroll-{period}.pdf")


@router.get("/export/excel")
async def export_excel(period: str = Query(..., pattern=PERIOD), db: AsyncSession = Depends(get_db),
                       _: User = Depends(require_secretary)):
    rows = await _rows_or_404(db, period)
    return _file(exports.render_payroll_excel(rows, period), XLSX, f"printex-payroll-{period}.xlsx")


@router.get("/entries/{entry_id}/payslip")
async def payslip(entry_id: str, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    e = await _entry_or_404(db, entry_id)
    return _file(exports.render_payslip_pdf(_row(e), e.period), "application/pdf", f"printex-payslip-{e.period}.pdf")
