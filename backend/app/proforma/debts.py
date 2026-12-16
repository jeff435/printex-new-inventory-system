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
from typing import Optional

from fastapi import APIRouter, Depends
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
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.auth.models import User
from app.core.deps import require_secretary
from app.database import get_db
from app.proforma.models import ProformaInvoice, ProformaStatus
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


async def build_debts(db: AsyncSession) -> dict:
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
                        "id": p.id, "pi_number": inv.pi_number, "customer_name": inv.customer_name,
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
            "parts_kes": sum(i.line_total_kes for i in inv.items if (i.kind or "PART") == "PART"),
            "services_kes": sum(i.line_total_kes for i in inv.items if i.kind == "SERVICE"),
            "days_outstanding": (today - d).days if d else None,
            "due_date": due.isoformat() if due else None,
            "agreed_days": (due - d).days if due and d else None,
            "days_overdue": max((today - due).days, 0) if due else 0,
        })

    for key, c in companies.items():
        # What this company buys: most and least bought part, and the services it has had.
        c["buys"] = summarise_lines(lines_by_company.get(key, []))
    rows = sorted(companies.values(), key=lambda c: -c["outstanding_kes"])
    for c in rows:
        c["invoices"].sort(key=lambda i: (i["date"] or "", i["pi_number"]))
        c["invoice_count"] = len(c["invoices"])
        c["oldest_date"] = next((i["date"] for i in c["invoices"] if i["date"]), None)
    payments.sort(key=lambda p: p["paid_on"])
    return {
        "as_of": today.isoformat(),
        "totals": {
            "outstanding_kes": sum(c["outstanding_kes"] for c in rows),
            "billed_kes": sum(c["billed_kes"] for c in rows),
            "paid_kes": sum(c["paid_kes"] for c in rows),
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
    await db.commit()
    return {"customer_name": new_name, "invoices": changed}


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
    ws["A1"] = "PRINTEX ENGINEERS — OUTSTANDING DEBTS BY COMPANY"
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
        r += 2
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
             Paragraph("<b>OUTSTANDING DEBTS BY COMPANY</b>", st["Heading2"]),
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
    if len(data_rows) == 1:
        data_rows.append([Paragraph("No company has an unpaid balance.", small)] + [""] * 6)
    widths = [58, 34, 24, 24, 30, 30, 30]
    k = (doc.width / mm) / sum(widths)
    tbl = Table(data_rows, colWidths=[w * k * mm for w in widths], repeatRows=1)
    tbl.setStyle(TableStyle(styles))
    story += [tbl, Spacer(1, 8),
              Paragraph(f"<b>GRAND TOTAL NOT PAID: KES {money(t['outstanding_kes'])}</b>", numb)]
    doc.build(story)
    return buf.getvalue()


@router.get("/excel")
async def debts_excel(db: AsyncSession = Depends(get_db), current_user: User = Depends(require_secretary)):
    return Response(
        content=render_debts_excel(await build_debts(db)),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="printex_debts.xlsx"'},
    )


@router.get("/pdf")
async def debts_pdf(db: AsyncSession = Depends(get_db), current_user: User = Depends(require_secretary)):
    return Response(
        content=render_debts_pdf(await build_debts(db)), media_type="application/pdf",
        headers={"Content-Disposition": 'inline; filename="printex_debts.pdf"'},
    )
