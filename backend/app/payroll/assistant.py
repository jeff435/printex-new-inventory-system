"""
Payroll for the staff assistant. Each action calls the same router function the
Payroll page calls, so permissions, the pay calculation and the locking of a
finalised payroll are identical. Money in arguments and replies is whole KSh.
"""
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User, UserRole
from app.payroll import router as payroll
from app.payroll.exports import month_label

NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september",
         "october", "november", "december"]


def _today():
    return datetime.now(timezone(timedelta(hours=3))).date()      # Nairobi


def parse_month(text: Optional[str]) -> Optional[str]:
    """'2026-12', 'December', 'Dec 2026', 'this / last / next month' -> '2026-12'.
    Empty gives None; anything else raises ValueError."""
    t = " ".join((text or "").lower().replace(",", " ").split()).strip(" .")
    if not t:
        return None
    today = _today()
    shift = {"this month": 0, "current month": 0, "last month": -1, "previous month": -1, "next month": 1}.get(t)
    if shift is not None:
        y, m = divmod(today.year * 12 + today.month - 1 + shift, 12)
        return f"{y}-{m + 1:02d}"
    if re.fullmatch(r"20\d{2}-(0[1-9]|1[0-2])", t):
        return t
    match = re.fullmatch(r"([a-z]{3,9})(?: (20\d{2}))?", t)
    if match:
        for number, name in enumerate(NAMES, start=1):
            if name.startswith(match.group(1)):
                year = int(match.group(2)) if match.group(2) else today.year
                return f"{year}-{number:02d}"
    raise ValueError(f"I couldn't tell which month '{text}' means.")


async def _user(db: AsyncSession, user_id: Optional[str]) -> Optional[User]:
    return await db.get(User, user_id) if user_id else None


def _can_edit(user: Optional[User]) -> bool:
    return bool(user and user.role in (UserRole.SUPER_ADMIN, UserRole.DIRECTOR, UserRole.SECRETARY))


NOT_ALLOWED = {"error": "Only a secretary, director or the administrator can create or change a payroll."}


def _link(period: str) -> str:
    return f"/admin/payroll?month={period}"


def _brief(row: dict) -> dict:
    return {"name": row["name"], "days_worked": row["days_worked"], "sundays": row["sundays"], "overtime_hours": row["ot_hours"],
            "leave_days": row["leave_days"], "day_rate": row["daily_rate"] / 100, "gross": row["total"] / 100,
            "advance": row["advance"] / 100, "loan": row["loan"] / 100, "take_home": row["amount_due"] / 100}


async def _data(db: AsyncSession, user: User, period: Optional[str]) -> dict:
    return await payroll.get_payroll(db, user, period)


async def _pick(db: AsyncSession, user: User, month: Optional[str]) -> str:
    """The month asked for, or else the newest saved payroll."""
    period = parse_month(month)
    if period:
        return period
    saved = (await _data(db, user, None))["payrolls"]
    if not saved:
        raise HTTPException(status_code=404, detail="There is no payroll yet. Create one first.")
    return saved[0]["period"]


async def _guard(db: AsyncSession, job) -> dict:
    try:
        return await job
    except HTTPException as exc:
        await db.rollback()
        return {"error": exc.detail}
    except ValueError as exc:
        await db.rollback()
        return {"error": str(exc)}


async def list_payrolls(db: AsyncSession, user_id: str) -> dict:
    user = await _user(db, user_id)
    if not user:
        return {"error": "Not signed in."}
    saved = (await _data(db, user, None))["payrolls"]
    return {"payrolls": [{"month": month_label(s["period"]), "status": s["status"], "people": s["people"],
                          "gross": s["gross"] / 100, "take_home": s["net"] / 100, "on_leave": s["on_leave"],
                          "leave_days": s["leave_days"], "open_in_app": _link(s["period"])} for s in saved]}


async def get_payroll(db: AsyncSession, user_id: str, month: Optional[str] = None) -> dict:
    async def job():
        user = await _user(db, user_id)
        if not user:
            return {"error": "Not signed in."}
        period = await _pick(db, user, month)
        data = await _data(db, user, period)
        if not data["current"]:
            return {"error": f"There is no payroll for {month_label(period)}."}
        c = data["current"]
        return {"month": month_label(period), "status": c["status"], "gross": c["gross"] / 100,
                "take_home": c["net"] / 100, "on_leave": c["on_leave"], "leave_days": c["leave_days"],
                "people": [_brief(r) for r in data["rows"]], "open_in_app": _link(period)}
    return await _guard(db, job())


async def create_payroll(db: AsyncSession, user_id: str, month: Optional[str] = None) -> dict:
    async def job():
        user = await _user(db, user_id)
        if not _can_edit(user):
            return NOT_ALLOWED
        today = _today()
        period = parse_month(month) or f"{today.year}-{today.month:02d}"
        made = await payroll.create_period(payroll.PeriodIn(period=period), db, user)
        data = await _data(db, user, period)
        return {"done": True, "month": month_label(period), "status": "draft", "people": made["people"],
                "no_day_rate_yet": [r["name"] for r in data["rows"] if not r["daily_rate"] and not r["wages"]],
                "next": "Fill in each person's days, leave and advance, check the preview, then finalise.",
                "open_in_app": _link(period)}
    return await _guard(db, job())


async def set_payroll_person(
    db: AsyncSession, user_id: str, person: str, month: Optional[str] = None, days_worked: Optional[float] = None,
    sundays: Optional[float] = None, overtime_hours: Optional[float] = None, extra_hours: Optional[float] = None, fare_days: Optional[float] = None,
    leave_days: Optional[float] = None, advance: Optional[float] = None, loan: Optional[float] = None,
    savings: Optional[float] = None, day_rate: Optional[float] = None, monthly_wage: Optional[float] = None,
    statutory_basic: Optional[float] = None, overtime_rate: Optional[float] = None, bonus: Optional[float] = None,
) -> dict:
    async def job():
        user = await _user(db, user_id)
        if not _can_edit(user):
            return NOT_ALLOWED
        period = await _pick(db, user, month)
        rows = (await _data(db, user, period))["rows"]
        words = (person or "").lower().split()
        found = [r for r in rows if words and all(w in r["name"].lower() for w in words)]
        if len(found) != 1:
            return {"error": f"I need one person: '{person}' matches {len(found)} on {month_label(period)}'s payroll.",
                    "people": [r["name"] for r in (found or rows)]}
        row = found[0]
        if (days_worked or sundays) and not (day_rate or row["daily_rate"]):
            return {"error": f"{row['name']} has no day rate yet. Ask for their day rate."}
        cents = lambda v: int(round(float(v) * 100))
        change: dict[str, Any] = {}
        for field, value in (("days_worked", days_worked), ("sundays", sundays), ("ot_hours", overtime_hours), ("et_hours", extra_hours),
                             ("fare_days", fare_days), ("leave_days", leave_days)):
            if value is not None:
                change[field] = value
        for field, value in (("advance", advance), ("loan", loan), ("savings", savings),
                             ("daily_rate", day_rate), ("statutory_basic", statutory_basic), ("ot_rate", overtime_rate),
                             ("bonus", bonus)):
            if value is not None:
                change[field] = cents(value)
        if monthly_wage is not None:
            change.update(wages=cents(monthly_wage), daily_rate=0, days_worked=None, sundays=None)
        if not change:
            return {"error": "Tell me what to change: days, Sundays, overtime hours, extra hours, fare days, leave days, "
                             "advance, loan, savings, day rate or monthly wage."}
        out = await payroll.update_entry(row["entry_id"], payroll.EntryUpdate(**change), db, user)
        return {"done": True, "month": month_label(period), "person": {**_brief(out), "extra_hours": out["et_hours"],
                "fare_days": out["fare_days"]}, "open_in_app": _link(period),
                "reply_with": "List each figure saved (days, Sundays, overtime hours, extra hours, fare days, leave days, advance, "
                              "loan) and the take-home pay. If one the user gave is missing, call this tool again."}
    return await _guard(db, job())


async def finalise_payroll(db: AsyncSession, user_id: str, month: Optional[str] = None) -> dict:
    async def job():
        user = await _user(db, user_id)
        if not _can_edit(user):
            return NOT_ALLOWED
        period = await _pick(db, user, month)
        await payroll.finalise(period, db, user)
        return {"done": True, "month": month_label(period), "status": "final", "open_in_app": _link(period)}
    return await _guard(db, job())


def _tool(name: str, description: str, properties: dict, required: Optional[list] = None) -> dict:
    return {"type": "function", "function": {"name": name, "description": description,
            "parameters": {"type": "object", "properties": properties, "required": required or []}}}


_MONTH = {"type": "string", "description": "e.g. '2026-12', 'December' or 'this month'. Omit for the newest."}


def _number(description: str) -> dict:
    return {"type": "number", "description": description}

SCHEMAS = [
    _tool("list_payrolls", "Every saved monthly payroll with its status (draft or final) and totals.", {}),
    _tool("get_payroll", "One month's payroll: each person's days, leave days, deductions and take-home pay.",
          {"month": _MONTH}),
    _tool("create_payroll", "Create (produce / prepare / make) a new draft payroll for a month with everyone on the "
          "staff list. Secretaries, directors and the administrator. Do it as soon as the user asks.",
          {"month": {"type": "string", "description": "Month to create. Omit for the current month."}}),
    _tool("set_payroll_person", "Fill in or change one person's line on a draft payroll. Amounts are whole KSh. "
          "Pass EVERY figure the user gave, and nothing they didn't. Example: '22 days, 1 Sunday, 6 overtime hours, 4 extra hours, "
          "2 days leave' -> days_worked 22, sundays 1, overtime_hours 6, extra_hours 4, leave_days 2.",
          {"person": {"type": "string"}, "month": _MONTH,
           "days_worked": _number("Ordinary days worked."),
           "sundays": _number("Number of Sundays worked, e.g. '1 Sunday' -> 1. Sundays are paid double the day rate, as O.T."),
           "overtime_hours": _number("Other overtime hours, e.g. '6 overtime hours' -> 6. Paid at the person's O.T rate, added to O.T."),
           "overtime_rate": _number("No longer used: overtime hours are paid at the day rate / 8 x 1.5."),
           "extra_hours": _number("Extra-time (E.T) hours, paid at the hour rate."),
           "fare_days": _number("Days that fare is paid for."),
           "leave_days": _number("Days on leave."),
           "advance": _number("Salary advance to deduct."), "loan": _number("Loan repayment to deduct."),
           "savings": _number("Savings to deduct."), "bonus": _number("A bonus for the month, added to the pay."), "day_rate": _number("Pay per day."),
           "monthly_wage": _number("Fixed monthly wage, for someone not paid by the day."),
           "statutory_basic": _number("Basic pay the statutory deductions are worked on.")}, ["person"]),
    _tool("finalise_payroll", "Lock a draft payroll once the user says it is checked and correct. Never do this "
          "unless they ask.", {"month": _MONTH}),
]

IMPLEMENTATIONS = {
    "list_payrolls": list_payrolls, "get_payroll": get_payroll, "create_payroll": create_payroll,
    "set_payroll_person": set_payroll_person, "finalise_payroll": finalise_payroll,
}
