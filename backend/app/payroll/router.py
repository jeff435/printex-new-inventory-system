"""
Payroll API. A month's payroll is a saved record: draft (can be filled in,
changed, reset, moved or deleted) until it is finalised, then locked until it is
reopened. Everyone who signs in as staff can view and export; only a director or
the super admin can change anything. Money is KSh cents.
"""
import re
from datetime import date, datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.core.deps import require_secretary
from app.database import get_db
from app.payroll import exports, ledger, timesheet, welfare
from app.payroll.models import (FARE_RATE, HOUR_RATE, MONEY_FIELDS, OT_RATE, QUANTITIES, RATES, RURAL_RATE,
                                PayrollEmployee, PayrollEntry, PayrollRun, calculate, figures)

router = APIRouter(prefix="/payroll", tags=["Payroll"])

PERIOD = r"^20\d{2}-(0[1-9]|1[0-2])$"
STATUS = r"^(active|left)$"
MAX_CENTS = 10_000_000_000  # KSh 100 million: anything above is a typing mistake
SUMMED = MONEY_FIELDS + ("total", "after", "deductions", "amount_due", "leave_days")
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


async def _entries(db: AsyncSession, period: Optional[str] = None) -> list[PayrollEntry]:
    q = select(PayrollEntry).join(PayrollEmployee, PayrollEmployee.id == PayrollEntry.employee_id)
    if period:
        q = q.where(PayrollEntry.period == period)
    q = q.order_by(PayrollEmployee.sort_order, PayrollEmployee.name)
    return list((await db.execute(q)).scalars().all())


def _row(e: PayrollEntry) -> dict:
    return {
        "entry_id": e.id, "employee_id": e.employee_id, "period": e.period,
        "name": e.employee.name, "phone": e.employee.phone,
        "paid_on": e.paid_on.isoformat() if e.paid_on else None, "note": e.note,
        "timesheet": e.timesheet or {},
        **figures(e),
    }


def _totals(rows: list[dict]) -> dict:
    return {f: sum(r[f] for r in rows) for f in SUMMED}


def _summary(run: PayrollRun, rows: list[dict]) -> dict:
    t = _totals(rows)
    # Where gross pay went, counting only people with pay, so the parts add up.
    # Statutory is the remainder, which keeps them exact to the shilling.
    paid = [r for r in rows if r["total"] + r["after"] > 0]
    gross = t["total"] + t["after"]
    advance = sum(r["advance"] + r["loan"] for r in paid)
    savings = sum(r["savings"] for r in paid)
    return {
        "period": run.period, "status": run.status, "finalised_by": run.finalised_by,
        "finalised_at": run.finalised_at.isoformat() if run.finalised_at else None,
        "people": len(rows), "gross": gross, "net": t["amount_due"],
        "deducted": gross - t["amount_due"],
        "advance": advance, "savings": savings,
        "statutory": gross - t["amount_due"] - advance - savings,
        "created_at": run.created_at.isoformat() if run.created_at else None,
        "day_hours": float(run.day_hours), "break_hours": float(run.break_hours),
        "on_leave": sum(1 for r in rows if r["leave_days"] > 0), "leave_days": t["leave_days"],
        "unpaid": sum(1 for r in rows if r["total"] + r["after"] > 0 and not r["paid_on"]),
    }


async def _run(db: AsyncSession, period: str) -> PayrollRun:
    run = await db.get(PayrollRun, period)
    if not run:
        raise HTTPException(status_code=404, detail="There is no payroll for that month.")
    return run


async def _draft(db: AsyncSession, period: str) -> PayrollRun:
    run = await _run(db, period)
    if run.status == "final":
        raise HTTPException(status_code=409, detail="This payroll is finalised. Reopen it to make changes.")
    return run


async def _entry_or_404(db: AsyncSession, entry_id: str) -> PayrollEntry:
    e = (await db.execute(select(PayrollEntry).where(PayrollEntry.id == entry_id))).scalar_one_or_none()
    if not e:
        raise HTTPException(status_code=404, detail="That payroll line no longer exists.")
    return e


def _new_line(person: PayrollEmployee, period: str) -> PayrollEntry:
    """A blank month for one person, carrying their standing pay settings."""
    line = PayrollEntry(
        employee_id=person.id, period=period,
        daily_rate=person.daily_rate or 0, hour_rate=person.hour_rate, fare_rate=person.fare_rate,
        rural_rate=RURAL_RATE if person.rural_rate is None else person.rural_rate,
        ot_rate=OT_RATE if person.ot_rate is None else person.ot_rate,
        days_worked=None, sundays=None, ot_hours=None, holiday_days=None, rural_days=None, et_lines=[],   # nothing is worked out until days or hours are typed
        wages=person.fixed_wage or 0,
        statutory_basic=person.statutory_basic or 0, loan=person.loan or 0, savings=person.savings or 0,
        leave_days=0)
    calculate(line)
    return line


async def _remember(db: AsyncSession, e: PayrollEntry, person: PayrollEmployee) -> None:
    """Keeps the person's latest rates for the next payroll. Editing an older
    month doesn't overwrite newer settings."""
    later = (await db.execute(select(func.count()).select_from(PayrollEntry).where(
        PayrollEntry.employee_id == person.id, PayrollEntry.period > e.period))).scalar_one()
    if later:
        return
    person.daily_rate = e.daily_rate or 0
    person.hour_rate = HOUR_RATE if e.hour_rate is None else e.hour_rate
    person.fare_rate = FARE_RATE if e.fare_rate is None else e.fare_rate
    person.ot_rate = OT_RATE if e.ot_rate is None else e.ot_rate
    person.rural_rate = RURAL_RATE if e.rural_rate is None else e.rural_rate
    person.fixed_wage = 0 if e.daily_rate else (e.wages or 0)
    person.statutory_basic = e.statutory_basic or 0
    person.savings = e.savings or 0
    person.loan = e.loan or 0


@router.get("")
async def get_payroll(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_secretary),
    period: Optional[str] = Query(None, pattern=PERIOD),
):
    """Every saved payroll in brief, and the lines of the one asked for."""
    by_month: dict[str, list[dict]] = {}
    for e in await _entries(db):
        by_month.setdefault(e.period, []).append(_row(e))
    runs = (await db.execute(select(PayrollRun).order_by(PayrollRun.period.desc()))).scalars().all()
    saved = [_summary(r, by_month.get(r.period, [])) for r in runs]
    chosen = next((s for s in saved if s["period"] == period), None)
    rows = by_month.get(period, []) if chosen else []
    return {"payrolls": saved, "current": chosen, "rows": rows, "totals": _totals(rows)}


class PeriodIn(BaseModel):
    period: str = Field(pattern=PERIOD)


async def _fill(db: AsyncSession, period: str) -> int:
    people = (await db.execute(select(PayrollEmployee).where(PayrollEmployee.status != "left")
                               .order_by(PayrollEmployee.sort_order))).scalars().all()
    if not people:
        raise HTTPException(status_code=400, detail="There is nobody on the staff list. Add a person first.")
    for person in people:
        db.add(_new_line(person, period))
    return len(people)


@router.post("/periods", status_code=201)
async def create_period(body: PeriodIn, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    """A new draft with everyone on the staff list. Rates, loan repayment,
    savings and statutory basic carry over; days and advance start empty."""
    if await db.get(PayrollRun, body.period):
        raise HTTPException(status_code=409, detail="That month already has a payroll. Open it from the list.")
    db.add(PayrollRun(period=body.period))
    made = await _fill(db, body.period)
    await db.commit()
    return {"period": body.period, "people": made}


@router.patch("/periods/{period}")
async def move_period(period: str, body: PeriodIn, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    """File a draft under a different month."""
    run = await _draft(db, period)
    if await db.get(PayrollRun, body.period):
        raise HTTPException(status_code=409, detail="That month already has a payroll.")
    await db.execute(update(PayrollEntry).where(PayrollEntry.period == period).values(period=body.period))
    run.period = body.period
    await db.commit()
    return {"period": body.period}


@router.delete("/periods/{period}", status_code=204)
async def delete_period(period: str, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    """Deletes the month's payroll. The staff list is not touched."""
    run = await _run(db, period)
    await db.execute(delete(PayrollEntry).where(PayrollEntry.period == period))
    await db.delete(run)
    await db.commit()
    return Response(status_code=204)


@router.post("/periods/{period}/reset")
async def reset_period(period: str, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    """Start a draft again: what was typed for the month is thrown away."""
    await _draft(db, period)
    await db.execute(delete(PayrollEntry).where(PayrollEntry.period == period))
    made = await _fill(db, period)
    await db.commit()
    return {"period": period, "people": made}


@router.post("/periods/{period}/finalise")
async def finalise(period: str, db: AsyncSession = Depends(get_db), user: User = Depends(require_secretary)):
    run = await _draft(db, period)
    run.status, run.finalised_at, run.finalised_by = "final", datetime.now(timezone.utc), user.full_name
    await db.commit()
    return {"period": period, "status": "final"}


@router.post("/periods/{period}/reopen")
async def reopen(period: str, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    run = await _run(db, period)
    run.status, run.finalised_at, run.finalised_by = "draft", None, None
    await db.commit()
    return {"period": period, "status": "draft"}


@router.post("/periods/{period}/paid")
async def mark_all_paid(period: str, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    run = await _run(db, period)
    if run.status != "final":
        raise HTTPException(status_code=409, detail="Finalise the payroll before marking people as paid.")
    ids = [e.id for e in await _entries(db, period) if (figures(e)["total"] + figures(e)["after"]) > 0 and not e.paid_on]
    if ids:
        await db.execute(update(PayrollEntry).where(PayrollEntry.id.in_(ids)).values(paid_on=date.today()))
        await db.commit()
    return {"marked": len(ids)}


CLOCK = r"^([01]\d|2[0-3]):[0-5]\d$"


class DayMark(BaseModel):
    """One day, as it should now read. Everything empty clears the day."""
    entry_id: str
    day: int = Field(ge=1, le=31)
    mark: Optional[Literal["P", "L", "A"]] = None
    hours: Optional[float] = Field(None, ge=0, le=24)
    time_in: Optional[str] = Field(None, pattern=CLOCK)
    time_out: Optional[str] = Field(None, pattern=CLOCK)
    work: Optional[str] = Field(None, max_length=300)


class TimesheetIn(BaseModel):
    changes: list[DayMark] = Field(min_length=1, max_length=3000)


def _cell(c: DayMark) -> dict:
    mark, work = c.mark, " ".join((c.work or "").split())
    # Times mean they were there; someone on leave or absent has no hours.
    if not mark and (c.time_in or c.time_out or c.hours):
        mark = "P"
    here = mark == "P"
    pairs = (("m", mark), ("in", here and c.time_in), ("out", here and c.time_out), ("h", here and c.hours), ("w", work))
    return {key: value for key, value in pairs if value}


@router.patch("/periods/{period}/timesheet")
async def mark_timesheet(period: str, body: TimesheetIn, db: AsyncSession = Depends(get_db),
                         _: User = Depends(require_secretary)):
    await _draft(db, period)
    last = len(timesheet.days_in(period))
    # Locked while merging, so two quick saves can't overwrite each other.
    found = (await db.execute(select(PayrollEntry).where(PayrollEntry.period == period)
                              .with_for_update(of=PayrollEntry))).scalars().all()
    entries = {e.id: e for e in found}
    sheets: dict[str, dict] = {}
    for c in body.changes:
        if c.entry_id not in entries:
            raise HTTPException(status_code=404, detail="That payroll line no longer exists.")
        if c.day > last:
            raise HTTPException(status_code=422, detail="That day is not in this month.")
        sheet = sheets.setdefault(c.entry_id, dict(entries[c.entry_id].timesheet or {}))
        cell = _cell(c)
        if cell:
            sheet[str(c.day)] = cell
        else:
            sheet.pop(str(c.day), None)
    for entry_id, sheet in sheets.items():
        entries[entry_id].timesheet = sheet
    await db.commit()
    return {"changed": len(body.changes)}


@router.delete("/periods/{period}/timesheet")
async def clear_timesheet(period: str, entry_id: Optional[str] = Query(None, max_length=40),
                          db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    """Wipes the timesheet (everyone's, or one person's when entry_id is given) so it
    can be filled in again. The pay itself - days, rates, deductions - is not touched."""
    await _draft(db, period)
    found = (await db.execute(select(PayrollEntry).where(PayrollEntry.period == period)
                              .with_for_update(of=PayrollEntry))).scalars().all()
    if entry_id is not None and entry_id not in {e.id for e in found}:
        raise HTTPException(status_code=404, detail="That payroll line no longer exists.")
    cleared = 0
    for e in found:
        if entry_id is not None and e.id != entry_id:
            continue
        if e.timesheet:
            e.timesheet = {}
            cleared += 1
    await db.commit()
    return {"cleared": cleared}


class HoursRule(BaseModel):
    day_hours: float = Field(ge=1, le=24)
    break_hours: float = Field(ge=0, le=5)


@router.patch("/periods/{period}/timesheet/rules")
async def set_hours_rule(period: str, body: HoursRule, db: AsyncSession = Depends(get_db),
                         _: User = Depends(require_secretary)):
    run = await _draft(db, period)
    run.day_hours, run.break_hours = body.day_hours, body.break_hours
    await db.commit()
    return {"day_hours": body.day_hours, "break_hours": body.break_hours}


@router.post("/periods/{period}/timesheet/apply")
async def apply_timesheet(period: str, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    """Works out the pay from the timesheet: days, Sundays, extra hours (weekday
    overtime) and leave are taken from it for everyone who has anything marked.
    Overtime hours are typed on the person's pay, so Sunday hours aren't paid twice."""
    run = await _draft(db, period)
    updated, no_rate = 0, []
    for e in await _entries(db, period):
        if not any(c.get("m") for c in (e.timesheet or {}).values()):
            continue
        t = timesheet.sheet_totals(e.timesheet, period, float(run.day_hours), float(run.break_hours))
        e.days_worked, e.sundays, e.leave_days = t["days"], t["sundays"], t["leave"]
        timed = any(c.get("out") or c.get("h") for c in e.timesheet.values())
        if timed or e.et_hours is not None:
            e.et_hours = t["weekday_overtime"]
        calculate(e)
        updated += 1
        if not e.daily_rate and (t["days"] or t["sundays"]):
            no_rate.append(e.employee.name)
    if not updated:
        raise HTTPException(status_code=400, detail="Nothing is marked on the timesheet yet.")
    await db.commit()
    return {"updated": updated, "no_rate": no_rate}


async def _timesheet_file(db: AsyncSession, period: str, entry_id: Optional[str], kind: str) -> Response:
    """The whole month, or one person's sheet when entry_id is given."""
    run, rows = await _export(db, period)
    name = f"printex-timesheet-{period}"
    if entry_id:
        rows = [r for r in rows if r["entry_id"] == entry_id]
        if not rows:
            raise HTTPException(status_code=404, detail="That person is not on this payroll.")
        name += "-" + (re.sub(r"[^A-Za-z0-9]+", "-", rows[0]["name"]).strip("-") or "person")
    args = (rows, period, run.status != "final", float(run.day_hours), float(run.break_hours), not entry_id)
    if kind == "pdf":
        return _file(timesheet.render_pdf(*args), "application/pdf", f"{name}.pdf")
    return _file(timesheet.render_excel(*args), XLSX, f"{name}.xlsx")


@router.get("/timesheet/pdf")
async def timesheet_pdf(period: str = Query(..., pattern=PERIOD), entry_id: Optional[str] = Query(None, max_length=40),
                        db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    return await _timesheet_file(db, period, entry_id, "pdf")


@router.get("/timesheet/excel")
async def timesheet_excel(period: str = Query(..., pattern=PERIOD), entry_id: Optional[str] = Query(None, max_length=40),
                          db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    return await _timesheet_file(db, period, entry_id, "excel")


KIND = r"^(loan|savings|advance)$"


YEAR = r"^20\d{2}$"


async def _ledger(db: AsyncSession, kind: str, period: Optional[str] = None, year: Optional[str] = None) -> dict:
    """What was deducted for loans, savings or advances, per person and per saved month.
    Give a month (period) or a year to look at just that part of the record."""
    status = {r.period: r.status for r in (await db.execute(select(PayrollRun))).scalars().all()}
    scope = None
    if period:
        status, scope = {p: s for p, s in status.items() if p == period}, exports.month_label(period)
    elif year:
        status, scope = {p: s for p, s in status.items() if p.startswith(year + "-")}, f"Year {year}"
    rows = [{"employee_id": e.employee_id, "name": e.employee.name, "phone": e.employee.phone,
             "period": e.period, "amount": int(getattr(e, kind) or 0)}
            for e in await _entries(db) if e.period in status]
    data = ledger.build_ledger(kind, rows, status)
    data["scope"] = scope
    return data


@router.get("/ledger")
async def get_ledger(kind: str = Query(..., pattern=KIND), period: Optional[str] = Query(None, pattern=PERIOD),
                     year: Optional[str] = Query(None, pattern=YEAR), db: AsyncSession = Depends(get_db),
                     _: User = Depends(require_secretary)):
    return await _ledger(db, kind, period, year)


async def _ledger_file(db: AsyncSession, kind: str, employee_id: Optional[str], as_pdf: bool,
                       period: Optional[str] = None, year: Optional[str] = None) -> Response:
    """Everyone's sheet, or one person's statement when employee_id is given. A month or a year narrows it."""
    data = await _ledger(db, kind, period, year)
    who = None
    name = f"printex-{ledger.KINDS[kind].lower()}" + (f"-{period}" if period else f"-{year}" if year else "")
    if employee_id:
        who = next((p for p in data["people"] if p["employee_id"] == employee_id), None)
        if not who:
            raise HTTPException(status_code=404, detail=f"That person has no {ledger.KINDS[kind].lower()} on record.")
        name += "-" + (re.sub(r"[^A-Za-z0-9]+", "-", who["name"]).strip("-") or "person")
    if as_pdf:
        return _file(ledger.render_pdf(data, who), "application/pdf", f"{name}.pdf")
    return _file(ledger.render_excel(data, who), XLSX, f"{name}.xlsx")


@router.get("/ledger/pdf")
async def ledger_pdf(kind: str = Query(..., pattern=KIND), employee_id: Optional[str] = Query(None, max_length=40),
                     period: Optional[str] = Query(None, pattern=PERIOD), year: Optional[str] = Query(None, pattern=YEAR),
                     db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    return await _ledger_file(db, kind, employee_id, True, period, year)


@router.get("/ledger/excel")
async def ledger_excel(kind: str = Query(..., pattern=KIND), employee_id: Optional[str] = Query(None, max_length=40),
                       period: Optional[str] = Query(None, pattern=PERIOD), year: Optional[str] = Query(None, pattern=YEAR),
                       db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    return await _ledger_file(db, kind, employee_id, False, period, year)


@router.get("/welfare/pdf")
async def welfare_pdf(year: str = Query(..., pattern=YEAR), db: AsyncSession = Depends(get_db),
                      _: User = Depends(require_secretary)):
    """The year's loans and savings, January to December, with each person."""
    data = await _ledger(db, "loan", None, year), await _ledger(db, "savings", None, year)
    return _file(welfare.render_pdf(year, *data), "application/pdf", f"printex-welfare-{year}.pdf")


@router.get("/welfare/excel")
async def welfare_excel(year: str = Query(..., pattern=YEAR), db: AsyncSession = Depends(get_db),
                        _: User = Depends(require_secretary)):
    data = await _ledger(db, "loan", None, year), await _ledger(db, "savings", None, year)
    return _file(welfare.render_excel(year, *data), XLSX, f"printex-welfare-{year}.xlsx")


class EtLine(BaseModel):
    """Extra time done for one company: hours x rate (cents an hour)."""
    company: str = Field("", max_length=60)
    hours: float = Field(ge=0, le=744)
    rate: int = Field(ge=0, le=MAX_CENTS)


class Figures(BaseModel):
    et: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    ot: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    wages: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    fare: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    holiday: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    rural: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    bonus: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    spare: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    housing_levy: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    nssf: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    shif: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    advance: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    loan: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    savings: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    paye: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    days_worked: Optional[float] = Field(None, ge=0, le=31)
    sundays: Optional[float] = Field(None, ge=0, le=5)
    ot_hours: Optional[float] = Field(None, ge=0, le=744)
    et_hours: Optional[float] = Field(None, ge=0, le=744)
    fare_days: Optional[float] = Field(None, ge=0, le=31)
    holiday_days: Optional[float] = Field(None, ge=0, le=31)
    rural_days: Optional[float] = Field(None, ge=0, le=31)
    et_lines: Optional[list[EtLine]] = Field(None, max_length=20)
    rural_rate: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    daily_rate: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    hour_rate: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    ot_rate: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    fare_rate: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    statutory_basic: Optional[int] = Field(None, ge=0, le=MAX_CENTS)
    leave_days: Optional[float] = Field(None, ge=0, le=31)


class EntryUpdate(Figures):
    paid: Optional[bool] = None
    note: Optional[str] = Field(None, max_length=300)
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    phone: Optional[str] = Field(None, max_length=30)


@router.patch("/entries/{entry_id}")
async def update_entry(entry_id: str, body: EntryUpdate, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    e = await _entry_or_404(db, entry_id)
    sent = body.model_dump(exclude_unset=True)
    # A finalised payroll is locked; recording that someone was paid is not a change to it.
    if set(sent) - {"paid"}:
        await _draft(db, e.period)
        for f in MONEY_FIELDS + RATES:
            if sent.get(f) is not None:
                setattr(e, f, sent[f])
        for f in QUANTITIES:        # null is meaningful: the amount is typed by hand
            if f in sent:
                setattr(e, f, sent[f])
        if sent.get("et_lines") is not None:
            e.et_lines = [{"company": " ".join(x["company"].split()), "hours": x["hours"], "rate": x["rate"]}
                          for x in sent["et_lines"]]
        if sent.get("leave_days") is not None:
            e.leave_days = sent["leave_days"]
        calculate(e)
        if "note" in sent:
            e.note = (sent["note"] or "").strip() or None
        if sent.get("name"):
            e.employee.name = " ".join(sent["name"].split())
        if "phone" in sent:
            e.employee.phone = (sent["phone"] or "").strip() or None
        await _remember(db, e, e.employee)
    if sent.get("paid") is not None:
        e.paid_on = (e.paid_on or date.today()) if sent["paid"] else None
    row = _row(e)
    await db.commit()
    return row


class NewPerson(Figures):
    period: str = Field(pattern=PERIOD)
    name: str = Field(min_length=1, max_length=120)
    phone: Optional[str] = Field(None, max_length=30)


@router.post("/employees", status_code=201)
async def add_person(body: NewPerson, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    """Adds someone to a draft. A name already on the staff list is reused, so
    putting a removed person back doesn't create a second one."""
    await _draft(db, body.period)
    name = " ".join(body.name.split())
    if not name:
        raise HTTPException(status_code=422, detail="Type the person's name.")
    person = (await db.execute(select(PayrollEmployee).where(func.lower(PayrollEmployee.name) == name.lower())
                               .limit(1))).scalar_one_or_none()
    if person:
        there = (await db.execute(select(func.count()).select_from(PayrollEntry).where(
            PayrollEntry.employee_id == person.id, PayrollEntry.period == body.period))).scalar_one()
        if there:
            raise HTTPException(status_code=409, detail=f"{person.name} is already on this payroll.")
        person.status = "active"
    else:
        last = (await db.execute(select(func.coalesce(func.max(PayrollEmployee.sort_order), 0)))).scalar_one()
        person = PayrollEmployee(name=name, sort_order=last + 1, status="active",
                                 hour_rate=HOUR_RATE, fare_rate=FARE_RATE, ot_rate=OT_RATE)
        db.add(person)
    if body.phone and body.phone.strip():
        person.phone = body.phone.strip()
    await db.flush()
    line = _new_line(person, body.period)
    for f, value in body.model_dump(exclude_unset=True, exclude={"period", "name", "phone"}).items():
        if value is not None:
            setattr(line, f, value)
    calculate(line)
    db.add(line)
    await _remember(db, line, person)
    await db.commit()
    return {"employee_id": person.id, "entry_id": line.id}


@router.delete("/entries/{entry_id}", status_code=204)
async def remove_from_month(entry_id: str, leaver: bool = Query(False), db: AsyncSession = Depends(get_db),
                            _: User = Depends(require_secretary)):
    """Takes one person off a draft. With leaver=true they have also left the
    company, so later payrolls don't include them. Their history stays."""
    e = await _entry_or_404(db, entry_id)
    await _draft(db, e.period)
    if leaver:
        e.employee.status = "left"
    await db.execute(delete(PayrollEntry).where(PayrollEntry.id == entry_id))
    await db.commit()
    return Response(status_code=204)


def _file(data: bytes, media: str, name: str) -> Response:
    return Response(content=data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{name}"'})


async def _export(db: AsyncSession, period: str) -> tuple[PayrollRun, list[dict]]:
    run = await _run(db, period)
    return run, [_row(e) for e in await _entries(db, period)]


def _hours(run: PayrollRun, rows: list[dict]) -> Optional[list]:
    """(name, timesheet totals) for everyone, or None while nothing is filled in."""
    if not any(r["timesheet"] for r in rows):
        return None
    rules = float(run.day_hours), float(run.break_hours)
    return [(r["name"], timesheet.sheet_totals(r["timesheet"], run.period, *rules)) for r in rows]


@router.get("/export/pdf")
async def export_pdf(period: str = Query(..., pattern=PERIOD), db: AsyncSession = Depends(get_db),
                     _: User = Depends(require_secretary)):
    run, rows = await _export(db, period)
    data = exports.render_payroll_pdf(rows, _totals(rows), period, run.status != "final", _hours(run, rows))
    return _file(data, "application/pdf", f"printex-payroll-{period}.pdf")


@router.get("/export/excel")
async def export_excel(period: str = Query(..., pattern=PERIOD), db: AsyncSession = Depends(get_db),
                       _: User = Depends(require_secretary)):
    run, rows = await _export(db, period)
    data = exports.render_payroll_excel(rows, period, run.status != "final", _hours(run, rows))
    return _file(data, XLSX, f"printex-payroll-{period}.xlsx")


@router.get("/entries/{entry_id}/payslip")
async def payslip(entry_id: str, db: AsyncSession = Depends(get_db), _: User = Depends(require_secretary)):
    e = await _entry_or_404(db, entry_id)
    run = await _run(db, e.period)
    row = _row(e)
    hours = _hours(run, [row])
    data = exports.render_payslip_pdf(row, e.period, run.status != "final", hours[0][1] if hours else None)
    return _file(data, "application/pdf", f"printex-payslip-{e.period}.pdf")
