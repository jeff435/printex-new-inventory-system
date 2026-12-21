"""Debts - which companies still owe money on their proforma invoices.

An invoice is a debt while it has gone to the customer (sent / accepted) and
its payments do not yet add up to its total. Drafts have not been issued, and
void / expired invoices are not owed, so neither counts. Paid invoices owe
nothing but their payments still appear on the calendar.

Everyone on staff (secretary, director, administrator) sees every company's
debts, not only the invoices they raised themselves.
"""
import io
import re
from datetime import date, datetime, timedelta
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.auth.models import User
from app.core.deps import require_secretary
from app.database import get_db
from app.proforma import statement_reader
from app.proforma.models import ProformaInvoice, ProformaInvoiceItem, ProformaStatus
from app.analytics.demand import summarise_lines
from app.core.exceptions import ForbiddenError, NotFoundError, ValidationError
from app.proforma.router import _FULL_VISIBILITY_ROLES, _restore_stock_for_pi, paid_and_balance

router = APIRouter(prefix="/debts", tags=["Debts"])

OWING = (ProformaStatus.SENT, ProformaStatus.ACCEPTED)


def _company_key(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "").strip()).casefold()


def _inv_date(inv) -> Optional[date]:
    if getattr(inv, "invoice_date", None):
        return inv.invoice_date
    created = getattr(inv, "created_at", None)
    return created.date() if created else None


DEFAULT_TERM_DAYS = 30


def _due_date(inv, d: Optional[date]) -> Optional[date]:
    """When payment is expected: the invoice's own 'valid until' date when it has
    one (and it is not before the invoice date), otherwise 30 days after the
    invoice date."""
    raw = (getattr(inv, "valid_until", None) or "").strip()
    if raw and d:
        try:
            v = date.fromisoformat(raw[:10])
            if v >= d:
                return v
        except ValueError:
            pass
    return d + timedelta(days=DEFAULT_TERM_DAYS) if d else None


APPLIES_LABEL = {"PARTS": "parts", "SERVICES": "services", "UNKNOWN": "parts or services (not sure which)"}


async def _load_cheques(db: AsyncSession) -> list[dict]:
    """Money paid by a company that is not matched to an invoice yet (see
    migration 030). Read BEFORE anything else so a missing table can be rolled
    back without expiring loaded invoices; the page then simply has no cheques."""
    try:
        rows = (await db.execute(text(
            "SELECT CAST(id AS text) AS id, customer_key, customer_name, amount_kes, "
            "to_char(paid_on, 'YYYY-MM-DD') AS paid_on, method, applies_to, reference, note "
            "FROM company_payments ORDER BY paid_on, created_at"))).mappings().all()
    except Exception:
        await db.rollback()
        return []
    return [{**dict(r), "amount_kes": int(r["amount_kes"])} for r in rows]


async def build_debts(db: AsyncSession) -> dict:
    cheques = await _load_cheques(db)
    cheques_by_key: dict[str, list[dict]] = {}
    for ch in cheques:
        cheques_by_key.setdefault(ch["customer_key"], []).append(ch)
    paid_all: dict[str, int] = {}   # everything each company has paid on its invoices, paid-off ones included
    result = await db.execute(
        select(ProformaInvoice)
        .options(selectinload(ProformaInvoice.items), selectinload(ProformaInvoice.payments))
        .order_by(ProformaInvoice.created_at)
    )
    invoices = result.scalars().all()
    today = date.today()

    companies: dict[str, dict] = {}
    payments: list[dict] = []
    settled: list[dict] = []   # invoices already paid in full, for payment-reliability figures
    lines_by_company: dict[str, list] = {}
    for inv in invoices:
        status = inv.status.value if hasattr(inv.status, "value") else str(inv.status)
        status = status.lower()
        paid, balance = paid_and_balance(inv)
        if status not in ("draft", "void", "expired"):
            lines_by_company.setdefault(_company_key(inv.customer_name), []).extend(
                (i.kind, i.description, getattr(i, "part_number", None), i.quantity, i.line_total_kes) for i in inv.items)
            paid_all[_company_key(inv.customer_name)] = paid_all.get(_company_key(inv.customer_name), 0) + paid

        if status in ("paid", "converted"):
            d0 = _inv_date(inv)
            paid_on = inv.paid_on or (max((p.paid_on for p in inv.payments), default=None))
            if d0 and paid_on:
                due0 = _due_date(inv, d0)
                settled.append({
                    "id": inv.id, "customer_name": (inv.customer_name or "").strip(), "pi_number": inv.pi_number,
                    "date": d0.isoformat(), "due_date": due0.isoformat(), "agreed_days": (due0 - d0).days,
                    "paid_on": paid_on.isoformat(), "days_to_pay": (paid_on - d0).days, "total_kes": inv.total_kes,
                })

        # Every received payment, for the calendar (void / expired excluded).
        if status not in ("void", "expired", "draft"):
            if inv.payments:
                for p in inv.payments:
                    payments.append({
                        "id": p.id, "invoice_id": inv.id, "pi_number": inv.pi_number, "customer_name": inv.customer_name,
                        "paid_on": p.paid_on.isoformat(), "amount_kes": p.amount_kes,
                        "method": p.method, "reference": p.reference, "note": p.note,
                    })
            elif status in ("paid", "converted") and inv.paid_on:
                # Paid in full before part payments existed.
                payments.append({
                    "id": f"legacy-{inv.id}", "pi_number": inv.pi_number, "customer_name": inv.customer_name,
                    "paid_on": inv.paid_on.isoformat(), "amount_kes": inv.total_kes,
                    "method": inv.payment_method, "reference": inv.payment_reference, "note": None,
                })

        if inv.status not in OWING or balance <= 0:
            continue
        d = _inv_date(inv)
        due = _due_date(inv, d)
        entry = companies.setdefault(_company_key(inv.customer_name), {
            "customer_name": (inv.customer_name or "").strip() or "Unnamed customer",
            "customer_phone": inv.customer_phone, "outstanding_kes": 0, "billed_kes": 0, "paid_kes": 0,
            "invoices": [],
        })
        entry["outstanding_kes"] += balance
        entry["billed_kes"] += inv.total_kes
        entry["paid_kes"] += paid
        entry["invoices"].append({
            "id": inv.id, "pi_number": inv.pi_number, "date": d.isoformat() if d else None,
            "status": status, "total_kes": inv.total_kes, "paid_kes": paid, "balance_kes": balance,
            # The payments actually recorded on this invoice (so a wrong amount can be corrected).
            "payments": [{"id": p.id, "amount_kes": p.amount_kes, "paid_on": p.paid_on.isoformat(), "method": p.method,
                          "reference": p.reference, "note": p.note} for p in inv.payments],
            "parts_kes": sum(i.line_total_kes for i in inv.items if (i.kind or "PART") == "PART"),
            "services_kes": sum(i.line_total_kes for i in inv.items if i.kind == "SERVICE"),
            "days_outstanding": (today - d).days if d else None,
            "due_date": due.isoformat() if due else None,
            "agreed_days": (due - d).days if due and d else None,
            "days_overdue": max((today - due).days, 0) if due else 0,
        })

    # Cheques also show on the payments calendar: the money did come in.
    for ch in cheques:
        payments.append({
            "id": f"cheque-{ch['id']}", "pi_number": f"cheque for {APPLIES_LABEL.get(ch['applies_to'], 'parts or services')}",
            "customer_name": ch["customer_name"], "paid_on": ch["paid_on"], "amount_kes": ch["amount_kes"],
            "method": ch["method"], "reference": ch["reference"], "note": ch["note"],
        })

    for key, c in companies.items():
        # What this company buys: most and least bought part, and the services it has had.
        c["buys"] = summarise_lines(lines_by_company.get(key, []))
        c["invoices"].sort(key=lambda i: (i["date"] or "", i["pi_number"]))

        # Cheques not matched to an invoice are credit: they come off the company's
        # OLDEST unpaid invoices first. No invoice and no stock is changed; the invoice
        # only shows how much of it a cheque covers. Whatever is left over is "credit".
        mine = cheques_by_key.get(key, [])
        total = sum(x["amount_kes"] for x in mine)
        credit = total
        for inv in c["invoices"]:
            used = min(credit, inv["balance_kes"])
            inv["cheque_kes"] = used
            inv["paid_kes"] += used
            inv["balance_kes"] -= used
            inv["covered"] = inv["balance_kes"] <= 0
            credit -= used
        c["cheques"] = mine
        c["cheque_kes"] = total
        c["cheque_parts_kes"] = sum(x["amount_kes"] for x in mine if x["applies_to"] == "PARTS")
        c["cheque_services_kes"] = sum(x["amount_kes"] for x in mine if x["applies_to"] == "SERVICES")
        c["cheque_unsure_kes"] = sum(x["amount_kes"] for x in mine if x["applies_to"] not in ("PARTS", "SERVICES"))
        c["credit_kes"] = credit
        c["outstanding_kes"] = sum(i["balance_kes"] for i in c["invoices"])
        c["paid_kes"] += total - credit
        # Everything this company has ever paid: every invoice (paid off ones too) plus every cheque.
        c["invoice_paid_total_kes"] = paid_all.get(key, 0)
        c["paid_total_kes"] = paid_all.get(key, 0) + total
    rows = sorted(companies.values(), key=lambda c: -c["outstanding_kes"])
    for c in rows:
        open_invoices = [i for i in c["invoices"] if not i["covered"]]
        c["invoice_count"] = len(open_invoices)
        c["oldest_date"] = next((i["date"] for i in open_invoices if i["date"]), None)
    payments.sort(key=lambda p: p["paid_on"])
    return {
        "as_of": today.isoformat(),
        "totals": {
            "outstanding_kes": sum(c["outstanding_kes"] for c in rows),
            "billed_kes": sum(c["billed_kes"] for c in rows),
            "paid_kes": sum(c["paid_kes"] for c in rows),
            "paid_total_kes": sum(c["paid_total_kes"] for c in rows),
            "cheque_kes": sum(c["cheque_kes"] for c in rows),
            "credit_kes": sum(c["credit_kes"] for c in rows),
            "companies": len(rows),
            "invoices": sum(c["invoice_count"] for c in rows),
        },
        "companies": rows,
        "payments": payments,
        "settled": settled,
    }


@router.get("")
async def get_debts(db: AsyncSession = Depends(get_db), current_user: User = Depends(require_secretary)):
    return await build_debts(db)


class RenameCompany(BaseModel):
    old_name: str = Field(min_length=1, max_length=200)
    new_name: str = Field(min_length=1, max_length=200)


@router.post("/rename-company")
async def rename_company(body: RenameCompany, db: AsyncSession = Depends(get_db),
                         current_user: User = Depends(require_secretary)):
    """Corrects a company's name on every one of its proforma invoices (any
    status), so the PI page and the Debts page agree."""
    new_name = re.sub(r"\s+", " ", body.new_name.strip())
    if not new_name:
        raise ValidationError("Type the company's new name")
    key = _company_key(body.old_name)
    result = await db.execute(select(ProformaInvoice))
    changed = 0
    for inv in result.scalars().all():
        if _company_key(inv.customer_name) == key:
            inv.customer_name = new_name
            changed += 1
    if not changed:
        raise NotFoundError("Company")
    # Cheques are kept under the company's name, so they follow the rename.
    await db.execute(text("UPDATE company_payments SET customer_name = :n, customer_key = :nk, updated_at = now() "
                          "WHERE customer_key = :k"), {"n": new_name, "nk": _company_key(new_name), "k": key})
    await db.commit()
    return {"customer_name": new_name, "invoices": changed}


class ChequeIn(BaseModel):
    customer_name: str = Field(min_length=1, max_length=200)
    amount_kes: int = Field(gt=0, le=10**12)                     # KES cents
    applies_to: Literal["PARTS", "SERVICES", "UNKNOWN"]
    paid_on: Optional[date] = None
    reference: Optional[str] = Field(default=None, max_length=100)
    note: Optional[str] = Field(default=None, max_length=300)


@router.post("/cheques", status_code=201)
async def record_cheque(body: ChequeIn, db: AsyncSession = Depends(get_db),
                        current_user: User = Depends(require_secretary)):
    """Records money a company paid (usually a cheque) when it is not known which
    invoice it is for - only whether it was for parts or services. It counts as paid
    by that company and comes off what they owe, oldest invoice first. No invoice and
    no stock changes. Delete it again here if it was entered by mistake."""
    key = _company_key(body.customer_name)
    result = await db.execute(select(ProformaInvoice.customer_name))
    names = [n for (n,) in result.all() if _company_key(n) == key]
    if not names:
        raise NotFoundError("Company")
    paid_on = body.paid_on or date.today()
    if paid_on > date.today():
        raise ValidationError("The date on the cheque cannot be in the future")
    row = (await db.execute(text(
        "INSERT INTO company_payments (customer_key, customer_name, amount_kes, paid_on, method, applies_to, "
        "reference, note, recorded_by_id) VALUES (:k, :n, :a, :d, 'CHEQUE', :t, :r, :note, CAST(:u AS uuid)) "
        "RETURNING CAST(id AS text)"),
        {"k": key, "n": names[0].strip(), "a": body.amount_kes, "d": paid_on, "t": body.applies_to,
         "r": (body.reference or "").strip() or None, "note": (body.note or "").strip() or None,
         "u": str(current_user.id)})).first()
    await db.commit()
    return {"id": row[0], "customer_name": names[0].strip(), "amount_kes": body.amount_kes,
            "applies_to": body.applies_to, "paid_on": paid_on.isoformat()}


@router.delete("/cheques/{cheque_id}", status_code=204)
async def delete_cheque(cheque_id: str, db: AsyncSession = Depends(get_db),
                        current_user: User = Depends(require_secretary)):
    """Removes a cheque entered by mistake, or one that has since been matched to an
    invoice with Record payment (so it is not counted twice)."""
    try:
        uuid.UUID(cheque_id)
    except ValueError:
        raise NotFoundError("Cheque")
    res = await db.execute(text("DELETE FROM company_payments WHERE id = CAST(:i AS uuid)"), {"i": cheque_id})
    if not res.rowcount:
        raise NotFoundError("Cheque")
    await db.commit()


def only_company(data: dict, name: str) -> dict:
    """The same report limited to one company, with its own totals."""
    key = _company_key(name)
    rows = [c for c in data["companies"] if _company_key(c["customer_name"]) == key]
    if not rows:
        raise NotFoundError("Company")
    t = data["totals"]
    return {
        **data, "scope": rows[0]["customer_name"], "companies": rows,
        "payments": [p for p in data["payments"] if _company_key(p["customer_name"]) == key],
        "totals": {
            **t,
            **{k: sum(c[k] for c in rows) for k in ("outstanding_kes", "billed_kes", "paid_kes", "paid_total_kes", "cheque_kes", "credit_kes")},
            "companies": 1, "invoices": sum(c["invoice_count"] for c in rows),
        },
    }


class StatementLine(BaseModel):
    customer_name: str = Field(min_length=1, max_length=200)
    pi_number: str = Field(min_length=1, max_length=20)
    invoice_date: date
    total_kes: int = Field(gt=0, le=2_000_000_000)        # KES cents, VAT included (the statement balance)


class StatementLoad(BaseModel):
    invoices: list[StatementLine] = Field(min_length=1, max_length=400)
    clear_old: bool = False


@router.post("/statement-read")
async def read_statement(files: list[UploadFile] = File(default=[]), text: str = Form(""), company: str = Form(""),
                         db: AsyncSession = Depends(get_db), current_user: User = Depends(require_secretary)):
    """Reads a statement of account (Word, Excel, PDF, WPS, a photo, or pasted text) and returns the
    invoices found, for the person to check. Saves NOTHING: statement-load below is the only writer.
    Invoice numbers already in the system come back separately so they are not loaded twice."""
    if len(files) > statement_reader.MAX_FILES:
        raise HTTPException(status_code=400, detail=f"Add up to {statement_reader.MAX_FILES} files at a time.")
    raw = [(f.filename or "file", await f.read(statement_reader.MAX_FILE_BYTES + 1)) for f in files]
    existing: dict[str, str] = {}
    for no, name in (await db.execute(select(ProformaInvoice.pi_number, ProformaInvoice.customer_name))).all():
        if no:
            existing[no.casefold()] = (name or "").strip()
    try:
        return await statement_reader.read_statements(raw, text, company, existing)
    except statement_reader.ReadError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message)


@router.post("/statement-load", status_code=201)
async def load_statement(body: StatementLoad, db: AsyncSession = Depends(get_db),
                         current_user: User = Depends(require_secretary)):
    """Puts the invoices from companies' statements of account onto the Debts page.

    Each line becomes a SENT proforma invoice with the statement's own invoice
    number, one line, VAT (16%) split out of the amount. No stock is touched.
    With clear_old, every invoice that is owed right now (sent / accepted) first
    goes back to DRAFT so the page shows only the new records; nothing is deleted.
    All or nothing: if any line is wrong, nothing is changed.
    Any signed-in staff member (secretary, director, administrator) may do this."""
    rows = []
    seen: set[str] = set()
    for n, ln in enumerate(body.invoices, start=1):
        no = re.sub(r"\s+", " ", ln.pi_number.strip())
        name = re.sub(r"\s+", " ", ln.customer_name.strip())
        if not no or not name:
            raise ValidationError(f"Line {n}: the company and the invoice number cannot be empty")
        if no.casefold() in seen:
            raise ValidationError(f"Invoice number {no} is in the list twice. Remove one of them.")
        seen.add(no.casefold())
        rows.append((name, no, ln))

    existing = {(x or "").casefold() for (x,) in (await db.execute(select(ProformaInvoice.pi_number))).all()}
    clash = sorted(no for _, no, _ in rows if no.casefold() in existing)
    if clash:
        shown = ", ".join(clash[:10]) + (f" and {len(clash) - 10} more" if len(clash) > 10 else "")
        raise ValidationError(
            f"These invoice numbers already exist in the system: {shown}. "
            "Change them, or remove the lines that were loaded before.")

    drafted = 0
    if body.clear_old:
        owed = (await db.execute(select(ProformaInvoice).where(ProformaInvoice.status.in_(OWING)))).scalars().all()
        for inv in owed:
            inv.status = ProformaStatus.DRAFT
        drafted = len(owed)

    total = 0
    for name, no, ln in rows:
        gross = ln.total_kes
        subtotal = (gross * 100 + 58) // 116          # gross / 1.16, rounded half-up
        inv = ProformaInvoice(
            pi_number=no, customer_name=name, status=ProformaStatus.SENT, invoice_date=ln.invoice_date,
            notes="Loaded from the company's statement of account", subtotal_kes=subtotal, discount_pct=0,
            discount_kes=0, tax_kes=gross - subtotal, total_kes=gross, created_by_id=current_user.id)
        inv.items.append(ProformaInvoiceItem(
            description=f"Invoice {no} (statement balance)", kind="PART", quantity=1,
            unit_price_kes=subtotal, line_total_kes=subtotal))
        db.add(inv)
        total += gross
    await db.commit()
    return {"created": len(rows), "drafted": drafted, "total_kes": total}


@router.delete("/invoices/{pi_id}", status_code=204)
async def delete_wrong_invoice(pi_id: str, db: AsyncSession = Depends(get_db),
                               current_user: User = Depends(require_secretary)):
    """Deletes a proforma invoice entered by mistake, whatever its status. Its
    payments go with it and any stock it took off the shelf is put back.
    Directors and the administrator only."""
    if current_user.role not in _FULL_VISIBILITY_ROLES:
        raise ForbiddenError("Only a director or the administrator can delete an issued proforma invoice")
    result = await db.execute(select(ProformaInvoice).where(ProformaInvoice.id == pi_id))
    inv = result.scalar_one_or_none()
    if not inv:
        raise NotFoundError("Proforma invoice")
    if inv.status == ProformaStatus.CONVERTED:
        raise ValidationError("This invoice was converted to a sale and cannot be deleted")
    await _restore_stock_for_pi(db, inv.pi_number, current_user.id, "deleted")
    await db.delete(inv)
    await db.commit()


# ── Excel / PDF ──────────────────────────────────────────────────────────────

def _kes(cents) -> float:
    return (cents or 0) / 100


def _fmt_date(iso: Optional[str]) -> str:
    return datetime.strptime(iso, "%Y-%m-%d").strftime("%a %d %b %Y") if iso else "-"


def buys_text(co: dict) -> str:
    """One line: what the company buys most and least, and the services it has had."""
    b = co.get("buys") or {}
    bits = []
    if b.get("most"):
        bits.append(f"Buys most: {b['most']['label']} ({b['most']['units']:,.0f} units)")
    if b.get("least"):
        bits.append(f"Buys least: {b['least']['label']} ({b['least']['units']:,.0f} units)")
    if b.get("services"):
        bits.append("Services: " + ", ".join(f"{s['label']} ({s['hours']:,.1f} h)" for s in b["services"][:5]))
    return " · ".join(bits)


def render_debts_excel(data: dict) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Debts"
    ws["A1"] = (f"PRINTEX ENGINEERS — DEBT STATEMENT: {data['scope']}" if data.get("scope")
                else "PRINTEX ENGINEERS — OUTSTANDING DEBTS BY COMPANY")
    ws["A1"].font = Font(bold=True, size=14, color="14151a")
    ws["A2"] = f"As at {datetime.now().strftime('%d/%m/%Y %H:%M')} · {data['totals']['companies']} company(ies), {data['totals']['invoices']} invoice(s)"
    for i, h in enumerate(["Company / Invoice no.", "Invoice date", "Parts (KES, before VAT)", "Services (KES, before VAT)",
                           "Invoice total (KES)", "Paid so far (KES)", "Not paid (KES)", "Days outstanding"], start=1):
        c = ws.cell(row=4, column=i, value=h)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="14151a")
    r = 5
    for co in data["companies"]:
        for i in range(1, 9):
            ws.cell(row=r, column=i).fill = PatternFill("solid", fgColor="FEE2E2")
        ws.cell(row=r, column=1, value=co["customer_name"]).font = Font(bold=True)
        r += 1
        if buys_text(co):
            ws.cell(row=r, column=1, value=buys_text(co)).font = Font(italic=True, color="6B7078")
            r += 1
        for inv in co["invoices"]:
            for i, v in enumerate([inv["pi_number"], _fmt_date(inv["date"]), _kes(inv["parts_kes"]), _kes(inv["services_kes"]),
                                   _kes(inv["total_kes"]), _kes(inv["paid_kes"]), _kes(inv["balance_kes"]), inv["days_outstanding"]], start=1):
                ws.cell(row=r, column=i, value=v)
            r += 1
        ws.cell(row=r, column=1, value=f"Total not paid by {co['customer_name']}").font = Font(bold=True)
        ws.cell(row=r, column=5, value=_kes(co["billed_kes"])).font = Font(bold=True)
        ws.cell(row=r, column=6, value=_kes(co["paid_kes"])).font = Font(bold=True)
        ws.cell(row=r, column=7, value=_kes(co["outstanding_kes"])).font = Font(bold=True, color="B42318")
        r += 1
        for ch in co.get("cheques", []):
            ref = f" no. {ch['reference']}" if ch.get("reference") else ""
            ws.cell(row=r, column=1, value=(
                f"Cheque{ref}, {_fmt_date(ch['paid_on'])}, for {APPLIES_LABEL.get(ch['applies_to'], 'parts or services')}: "
                f"KES {_kes(ch['amount_kes']):,.2f} (not matched to an invoice; taken off the oldest invoices above)"
            )).font = Font(italic=True, color="6B7078")
            r += 1
        green = PatternFill("solid", fgColor="DCFCE7")
        for i in range(1, 9):
            ws.cell(row=r, column=i).fill = green
        ws.cell(row=r, column=1, value=f"PAID IN TOTAL by {co['customer_name']} (all invoices + cheques)").font = Font(bold=True, color="0B6B3A")
        ws.cell(row=r, column=7, value=_kes(co["paid_total_kes"])).font = Font(bold=True, color="0B6B3A")
        r += 1
        if co.get("cheque_kes"):
            ws.cell(row=r, column=1, value=(
                f"   of which cheques: KES {_kes(co['cheque_kes']):,.2f} "
                f"(parts {_kes(co['cheque_parts_kes']):,.2f}, services {_kes(co['cheque_services_kes']):,.2f}, "
                f"not sure {_kes(co['cheque_unsure_kes']):,.2f})")).font = Font(color="6B7078")
            r += 1
        if co.get("credit_kes"):
            ws.cell(row=r, column=1, value=f"   Credit left over (cheques are more than is owed): KES {_kes(co['credit_kes']):,.2f}").font = Font(bold=True, color="0B6B3A")
            r += 1
        r += 1
    ws.cell(row=r, column=1, value="GRAND TOTAL PAID").font = Font(bold=True, size=12, color="0B6B3A")
    ws.cell(row=r, column=7, value=_kes(data["totals"]["paid_total_kes"])).font = Font(bold=True, size=12, color="0B6B3A")
    r += 1
    ws.cell(row=r, column=1, value="GRAND TOTAL NOT PAID").font = Font(bold=True, size=12)
    ws.cell(row=r, column=7, value=_kes(data["totals"]["outstanding_kes"])).font = Font(bold=True, size=12, color="B42318")
    for i, w in enumerate([34, 18, 22, 24, 20, 18, 18, 16], start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def render_debts_pdf(data: dict) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=14 * mm, rightMargin=14 * mm,
                            topMargin=14 * mm, bottomMargin=14 * mm, title="Outstanding debts")
    st = getSampleStyleSheet()
    small = ParagraphStyle("s", parent=st["Normal"], fontSize=8.5, leading=11)
    bold = ParagraphStyle("b", parent=small, fontName="Helvetica-Bold")
    hdr = ParagraphStyle("h", parent=small, textColor=colors.white, fontName="Helvetica-Bold")
    num = ParagraphStyle("n", parent=small, alignment=TA_RIGHT)
    numb = ParagraphStyle("nb", parent=bold, alignment=TA_RIGHT)
    numh = ParagraphStyle("nh", parent=hdr, alignment=TA_RIGHT)
    esc = lambda v: str(v or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    money = lambda c: f"{_kes(c):,.2f}"

    t = data["totals"]
    story = [Paragraph("<b>PRINTEX ENGINEERS LIMITED</b>", st["Title"]),
             Paragraph(f"<b>DEBT STATEMENT - {esc(data['scope'])}</b>" if data.get("scope")
                       else "<b>OUTSTANDING DEBTS BY COMPANY</b>", st["Heading2"]),
             Paragraph(f"As at {datetime.now().strftime('%d/%m/%Y %H:%M')} · {t['companies']} company(ies) · "
                       f"{t['invoices']} unpaid invoice(s) · amounts in KES", small),
             Spacer(1, 8)]
    head = [Paragraph(h, hdr) for h in ("Company / Invoice no.", "Invoice date")] + \
           [Paragraph(h, numh) for h in ("Parts", "Services", "Invoice total", "Paid so far", "Not paid")]
    data_rows = [head]
    styles = [
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#14151a")),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#e6e8eb")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]
    for co in data["companies"]:
        n = len(data_rows)
        data_rows.append([Paragraph(esc(co["customer_name"]), bold), "", "", "", "", "", ""])
        styles += [("BACKGROUND", (0, n), (-1, n), colors.HexColor("#FEE2E2")), ("SPAN", (0, n), (-1, n))]
        for inv in co["invoices"]:
            data_rows.append([Paragraph(esc(inv["pi_number"]), small), Paragraph(_fmt_date(inv["date"]), small),
                              Paragraph(money(inv["parts_kes"]), num), Paragraph(money(inv["services_kes"]), num),
                              Paragraph(money(inv["total_kes"]), num), Paragraph(money(inv["paid_kes"]), num),
                              Paragraph(money(inv["balance_kes"]), num)])
        if buys_text(co):
            n = len(data_rows)
            data_rows.append([Paragraph(esc(buys_text(co)), small), "", "", "", "", "", ""])
            styles += [("SPAN", (0, n), (-1, n)), ("BACKGROUND", (0, n), (-1, n), colors.HexColor("#fff7f3"))]
        n = len(data_rows)
        data_rows.append([Paragraph(f"Total not paid by {esc(co['customer_name'])}", bold), "", "", "",
                          Paragraph(money(co["billed_kes"]), numb), Paragraph(money(co["paid_kes"]), numb),
                          Paragraph(f"<font color='#b42318'>{money(co['outstanding_kes'])}</font>", numb)])
        styles += [("SPAN", (0, n), (3, n)), ("BACKGROUND", (0, n), (-1, n), colors.HexColor("#f5f6f8"))]
        for ch in co.get("cheques", []):
            ref = f" no. {esc(ch['reference'])}" if ch.get("reference") else ""
            n = len(data_rows)
            data_rows.append([Paragraph(
                f"Cheque{ref}, {_fmt_date(ch['paid_on'])}, for {APPLIES_LABEL.get(ch['applies_to'], 'parts or services')}: "
                f"KES {money(ch['amount_kes'])} (not matched to an invoice yet; taken off the oldest invoices above)", small),
                "", "", "", "", "", ""])
            styles += [("SPAN", (0, n), (-1, n))]
        n = len(data_rows)
        data_rows.append([Paragraph(f"<font color='#0b6b3a'>PAID IN TOTAL by {esc(co['customer_name'])} (all invoices + cheques)</font>", bold),
                          "", "", "", "", "",
                          Paragraph(f"<font color='#0b6b3a'>{money(co['paid_total_kes'])}</font>", numb)])
        styles += [("SPAN", (0, n), (5, n)), ("BACKGROUND", (0, n), (-1, n), colors.HexColor("#dcfce7"))]
        if co.get("cheque_kes"):
            n = len(data_rows)
            data_rows.append([Paragraph(
                f"of which cheques: KES {money(co['cheque_kes'])} (parts {money(co['cheque_parts_kes'])}, "
                f"services {money(co['cheque_services_kes'])}, not sure {money(co['cheque_unsure_kes'])})"
                + (f" - credit left over: KES {money(co['credit_kes'])}" if co.get("credit_kes") else ""), small),
                "", "", "", "", "", ""])
            styles += [("SPAN", (0, n), (-1, n))]
    if len(data_rows) == 1:
        data_rows.append([Paragraph("No company has an unpaid balance.", small)] + [""] * 6)
    widths = [58, 34, 24, 24, 30, 30, 30]
    k = (doc.width / mm) / sum(widths)
    tbl = Table(data_rows, colWidths=[w * k * mm for w in widths], repeatRows=1)
    tbl.setStyle(TableStyle(styles))
    story += [tbl, Spacer(1, 8),
              Paragraph(f"<b><font color='#0b6b3a'>GRAND TOTAL PAID: KES {money(t['paid_total_kes'])}</font></b>", numb),
              Paragraph(f"<b>GRAND TOTAL NOT PAID: KES {money(t['outstanding_kes'])}</b>", numb)]
    doc.build(story)
    return buf.getvalue()


async def _report_data(db: AsyncSession, company: Optional[str]) -> dict:
    data = await build_debts(db)
    return only_company(data, company) if company and company.strip() else data


@router.get("/excel")
async def debts_excel(company: Optional[str] = None, db: AsyncSession = Depends(get_db),
                      current_user: User = Depends(require_secretary)):
    """Every company, or just `company` (its own statement)."""
    return Response(
        content=render_debts_excel(await _report_data(db, company)),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="printex_debts.xlsx"'},
    )


@router.get("/pdf")
async def debts_pdf(company: Optional[str] = None, db: AsyncSession = Depends(get_db),
                    current_user: User = Depends(require_secretary)):
    """Every company, or just `company` (its own statement)."""
    return Response(
        content=render_debts_pdf(await _report_data(db, company)), media_type="application/pdf",
        headers={"Content-Disposition": 'inline; filename="printex_debts.pdf"'},
    )
