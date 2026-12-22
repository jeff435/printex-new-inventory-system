"""
Welfare: the year's loans and savings together. January to December, what was taken
off in each month for loans and for savings, the year's total for each, and a
per-person table for each. Built from the two ledgers (see ledger.py) narrowed to
one year. Money is KSh cents.
"""
import io
from datetime import date

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.units import mm
from reportlab.platypus import CondPageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.payroll.exports import DRAFT, GRID, INK, _esc, _n, _styles


def _months(year: str) -> list[str]:
    return [f"{year}-{m:02d}" for m in range(1, 13)]


def _name(period: str) -> str:
    return date(int(period[:4]), int(period[5:7]), 1).strftime("%B")


def _abbr(period: str) -> str:
    return date(int(period[:4]), int(period[5:7]), 1).strftime("%b")


def monthly(year: str, loan: dict, savings: dict) -> list[dict]:
    """Twelve rows, January to December. status is None for a month with no saved payroll."""
    status = {p["period"]: p["status"] for p in loan["periods"]}
    rows = []
    for per in _months(year):
        l, s = loan["by_month"].get(per, 0), savings["by_month"].get(per, 0)
        rows.append({"period": per, "month": _name(per), "status": status.get(per), "loan": l, "savings": s, "total": l + s})
    return rows


def _pending(rows: list[dict]) -> bool:
    return any(r["status"] == "draft" for r in rows)


def _status(r: dict) -> str:
    return {"final": "Finalised", "draft": "Draft"}.get(r["status"], "No payroll")


# ── PDF ──────────────────────────────────────────────────────────────

def render_pdf(year: str, loan: dict, savings: dict) -> bytes:
    rows = monthly(year, loan, savings)
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=9 * mm, rightMargin=9 * mm, topMargin=9 * mm,
                            bottomMargin=8 * mm, title=f"Welfare - {year}")
    cell, num, hdr, num_h = _styles(8)
    bold = ParagraphStyle("wb", parent=cell, fontName="Helvetica-Bold")
    bold_n = ParagraphStyle("wbn", parent=num, fontName="Helvetica-Bold")
    title = ParagraphStyle("wt", parent=cell, fontName="Helvetica-Bold", fontSize=14, leading=18)
    head2 = ParagraphStyle("wh", parent=title, fontSize=11, leading=14)
    note = ParagraphStyle("wn", parent=cell, fontSize=8.5, leading=12)
    base = [("BACKGROUND", (0, 0), (-1, 0), INK), ("GRID", (0, 0), (-1, -1), 0.4, GRID),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 3),
            ("RIGHTPADDING", (0, 0), (-1, -1), 3), ("TOPPADDING", (0, 0), (-1, -1), 2),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]
    total_fill = ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#e4f9ef"))
    t_loan, t_sav = sum(r["loan"] for r in rows), sum(r["savings"] for r in rows)

    data = [[Paragraph(x, hdr if i < 2 else num_h) for i, x in enumerate(("Month", "Status", "Loans (KSh)", "Savings (KSh)", "Together (KSh)"))]]
    for r in rows:
        data.append([Paragraph(r["month"], cell), Paragraph(_status(r), cell), Paragraph(_n(r["loan"]), num),
                     Paragraph(_n(r["savings"]), num), Paragraph(_n(r["total"]), num)])
    data.append([Paragraph(f"YEAR {year}", bold), "", Paragraph(_n(t_loan), bold_n), Paragraph(_n(t_sav), bold_n),
                 Paragraph(_n(t_loan + t_sav), bold_n)])
    month_table = Table(data, colWidths=[40 * mm, 34 * mm] + [(doc.width - 74 * mm) / 3] * 3, repeatRows=1)
    month_table.setStyle(TableStyle(base + [total_fill, ("ROWBACKGROUNDS", (0, 1), (-1, -2), [colors.white, colors.HexColor("#f5f6f8")])]))

    story = [Paragraph(f"Printex Engineers - Welfare {year}", title),
             Paragraph("Loans and savings taken off each person's pay, month by month. Finalised months are counted as done; "
                       "months still in draft are counted as pending."
                       + (f" <b>{DRAFT}</b>" if _pending(rows) else ""), note),
             Spacer(1, 4),
             Paragraph(f"Loans for the year: <b>KSh {_n(t_loan, dash=False)}</b> · Savings for the year: "
                       f"<b>KSh {_n(t_sav, dash=False)}</b> · Together: <b>KSh {_n(t_loan + t_sav, dash=False)}</b>", note),
             Spacer(1, 6), Paragraph("Month by month", head2), Spacer(1, 3), month_table]

    for label, ledger in (("Loans", loan), ("Savings", savings)):
        pers = _months(year)
        data = [[Paragraph("Name", hdr)] + [Paragraph(_abbr(p), num_h) for p in pers] + [Paragraph("Year", num_h)]]
        for p in ledger["people"]:
            data.append([Paragraph(_esc(p["name"]), cell)] + [Paragraph(_n(p["months"].get(per, 0)), num) for per in pers]
                        + [Paragraph(_n(p["total"]), bold_n)])
        data.append([Paragraph("TOTAL", bold)] + [Paragraph(_n(ledger["by_month"].get(per, 0)), bold_n) for per in pers]
                    + [Paragraph(_n(ledger["totals"]["total"]), bold_n)])
        first = 40 * mm
        table = Table(data, colWidths=[first] + [(doc.width - first) / 13] * 13, repeatRows=1)
        table.setStyle(TableStyle(base + [total_fill]))
        story += [Spacer(1, 10), CondPageBreak((20 + 6 * len(data)) * mm), Paragraph(f"{label}: each person, {year}", head2), Spacer(1, 3)]
        if ledger["people"]:
            story.append(table)
        else:
            story.append(Paragraph(f"Nothing was taken off for {label.lower()} in {year}.", note))
    doc.build(story)
    return buf.getvalue()


# ── Excel ────────────────────────────────────────────────────────────

_SIDE = Side(style="thin", color="BFBFBF")
_BORDER = Border(left=_SIDE, right=_SIDE, top=_SIDE, bottom=_SIDE)
_HEAD = PatternFill("solid", start_color="14151A", end_color="14151A")
_GREEN = PatternFill("solid", start_color="E4F9EF", end_color="E4F9EF")
_MONEY = '#,##0.00;-#,##0.00;"-"'


def _style(ws, header_row: int, last_row: int, ncols: int, money_from: int) -> None:
    for row in ws.iter_rows(min_row=header_row, max_row=last_row, max_col=ncols):
        for c in row:
            c.border = _BORDER
            if c.row > header_row and c.column >= money_from:
                c.number_format = _MONEY
    for c in ws[header_row][:ncols]:
        c.font, c.fill = Font(bold=True, color="FFFFFF"), _HEAD
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for c in ws[last_row][:ncols]:
        c.font, c.fill = Font(bold=True), _GREEN
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True


def render_excel(year: str, loan: dict, savings: dict) -> bytes:
    rows = monthly(year, loan, savings)
    wb = Workbook()
    ws = wb.active
    ws.title = f"Welfare {year}"
    ws["A1"] = f"Printex Engineers - Welfare {year} (KSh)" + (f" - {DRAFT}" if _pending(rows) else "")
    ws["A1"].font = Font(bold=True, size=13)
    ws.append([])
    ws.append(["Month", "Status", "Loans", "Savings", "Together"])
    first = 4
    for n, r in enumerate(rows, start=first):
        ws.append([r["month"], _status(r), r["loan"] / 100, r["savings"] / 100, f"=C{n}+D{n}"])
    last = first + len(rows)
    ws.append([f"YEAR {year}", None] + [f"=SUM({get_column_letter(c)}{first}:{get_column_letter(c)}{last - 1})" for c in (3, 4, 5)])
    _style(ws, 3, last, 5, 3)
    ws.column_dimensions["A"].width = 16
    ws.column_dimensions["B"].width = 14
    for c in "CDE":
        ws.column_dimensions[c].width = 16

    for label, ledger in (("Loans", loan), ("Savings", savings)):
        sheet = wb.create_sheet(f"{label} {year}")
        pers = _months(year)
        sheet["A1"] = f"Printex Engineers - {label}, each person, {year} (KSh)"
        sheet["A1"].font = Font(bold=True, size=13)
        sheet.append([])
        sheet.append(["Name"] + [_abbr(p) for p in pers] + ["Year"])
        top = 4
        for n, p in enumerate(ledger["people"], start=top):
            sheet.append([p["name"]] + [p["months"].get(per, 0) / 100 for per in pers] + [f"=SUM(B{n}:M{n})"])
            sheet.cell(row=n, column=1).data_type = "s"  # a name is text even if it begins with "="
        end = top + len(ledger["people"]) - 1
        if ledger["people"]:
            sheet.append(["TOTAL"] + [f"=SUM({get_column_letter(c)}{top}:{get_column_letter(c)}{end})" for c in range(2, 15)])
        else:
            sheet.append(["TOTAL"] + [0] * 13)
        _style(sheet, 3, sheet.max_row, 14, 2)
        sheet.column_dimensions["A"].width = 26
        for c in range(2, 15):
            sheet.column_dimensions[get_column_letter(c)].width = 11
        sheet.freeze_panes = "B4"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
