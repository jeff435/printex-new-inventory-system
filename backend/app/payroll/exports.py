"""Payroll sheet (PDF / Excel) and a single person's payslip (PDF)."""
import io
from datetime import date

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4, A5, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.payroll.models import DEDUCTIONS, EARNINGS, LABELS

INK = colors.HexColor("#14151a")
GRID = colors.HexColor("#d0d3d8")
SOFT = colors.HexColor("#f5f6f8")
COLUMNS = EARNINGS + ("total",) + DEDUCTIONS + ("amount_due",)


def month_label(period: str) -> str:
    y, m = period.split("-")
    return date(int(y), int(m), 1).strftime("%B %Y")


def _esc(v) -> str:
    return str(v if v is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _n(cents: int, dash: bool = True) -> str:
    if dash and not cents:
        return "-"
    return f"{cents / 100:,.0f}" if cents % 100 == 0 else f"{cents / 100:,.2f}"


def _styles(size=8):
    base = getSampleStyleSheet()["Normal"]
    cell = ParagraphStyle("c", parent=base, fontSize=size, leading=size + 2.5, textColor=INK)
    num = ParagraphStyle("n", parent=cell, alignment=TA_RIGHT)
    hdr = ParagraphStyle("h", parent=cell, fontName="Helvetica-Bold", textColor=colors.white)
    return cell, num, hdr, ParagraphStyle("nh", parent=hdr, alignment=TA_RIGHT)


def render_payroll_pdf(rows: list[dict], totals: dict, period: str) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=8 * mm, rightMargin=8 * mm,
                            topMargin=10 * mm, bottomMargin=10 * mm, title=f"Payroll - {month_label(period)}")
    cell, num, hdr, num_h = _styles(7.5)
    bold = ParagraphStyle("b", parent=cell, fontName="Helvetica-Bold")
    bold_n = ParagraphStyle("bn", parent=num, fontName="Helvetica-Bold")
    head = [Paragraph("Name", hdr), Paragraph("Phone", hdr)] + [Paragraph(LABELS[c], num_h) for c in COLUMNS]
    data = [head]
    for r in rows:
        data.append([Paragraph(_esc(r["name"]), cell), Paragraph(_esc(r["phone"]), cell)]
                    + [Paragraph(_n(r[c]), bold_n if c == "amount_due" else num) for c in COLUMNS])
    data.append([Paragraph("TOTAL", bold), Paragraph("", cell)] + [Paragraph(_n(totals[c]), bold_n) for c in COLUMNS])
    widths = [32, 21] + [17.5] * 3 + [19] + [16] * 6 + [20]
    scale = (doc.width / mm) / sum(widths)
    table = Table(data, colWidths=[w * scale * mm for w in widths], repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), INK), ("GRID", (0, 0), (-1, -1), 0.4, GRID),
        ("ROWBACKGROUNDS", (0, 1), (-1, -2), [colors.white, SOFT]),
        ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#e4f9ef")),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 3), ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    title = ParagraphStyle("t", parent=cell, fontName="Helvetica-Bold", fontSize=15, leading=19)
    doc.build([
        Paragraph("Printex Engineers - Payroll", title),
        Paragraph(f"{month_label(period)} · {len(rows)} people · amounts in KSh", ParagraphStyle("s", parent=cell, fontSize=9)),
        Spacer(1, 8), table,
    ])
    return buf.getvalue()


def render_payslip_pdf(row: dict, period: str) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A5, leftMargin=12 * mm, rightMargin=12 * mm,
                            topMargin=12 * mm, bottomMargin=12 * mm, title=f"Payslip - {row['name']} - {month_label(period)}")
    cell, num, hdr, num_h = _styles(9.5)
    bold = ParagraphStyle("b", parent=cell, fontName="Helvetica-Bold")
    bold_n = ParagraphStyle("bn", parent=num, fontName="Helvetica-Bold")
    title = ParagraphStyle("t", parent=cell, fontName="Helvetica-Bold", fontSize=15, leading=19)

    def block(heading, fields, total_label, total):
        data = [[Paragraph(heading, hdr), Paragraph("KSh", num_h)]]
        data += [[Paragraph(LABELS[f], cell), Paragraph(_n(row[f]), num)] for f in fields]
        data.append([Paragraph(total_label, bold), Paragraph(_n(total, dash=False), bold_n)])
        t = Table(data, colWidths=[doc.width * 0.62, doc.width * 0.38])
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), INK), ("GRID", (0, 0), (-1, -1), 0.4, GRID),
            ("BACKGROUND", (0, -1), (-1, -1), SOFT), ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ]))
        return t

    due = Table([[Paragraph("AMOUNT DUE", hdr), Paragraph(f"KSh {_n(row['amount_due'], dash=False)}", num_h)]],
                colWidths=[doc.width * 0.5, doc.width * 0.5])
    due.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), INK), ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    paid = f"Paid on {row['paid_on']}" if row.get("paid_on") else "Not yet marked as paid"
    doc.build([
        Paragraph("Printex Engineers - Payslip", title),
        Paragraph(f"{_esc(row['name'])} · {_esc(row['phone'] or '')}", bold),
        Paragraph(f"{month_label(period)} · {paid}", cell),
        Spacer(1, 8), block("Earnings", EARNINGS, "Total", row["total"]),
        Spacer(1, 6), block("Deductions", DEDUCTIONS, "Total deductions", row["deductions"]),
        Spacer(1, 8), due,
    ])
    return buf.getvalue()


def render_payroll_excel(rows: list[dict], period: str) -> bytes:
    """Same columns as the business's own sheet, with live formulas for Total,
    Amount due and the TOTAL row so it can be edited in Excel."""
    wb = Workbook()
    ws = wb.active
    ws.title = month_label(period)[:31]
    headers = ["NAME", "Phone No"] + [LABELS[c] for c in COLUMNS]
    ws.append([f"Printex Engineers - Payroll, {month_label(period)} (KSh)"])
    ws["A1"].font = Font(bold=True, size=14)
    ws.append(headers)
    side = Side(style="thin", color="BFBFBF")
    border = Border(left=side, right=side, top=side, bottom=side)
    col = {c: get_column_letter(i) for i, c in enumerate(("name", "phone") + COLUMNS, start=1)}
    first = 3
    for i, r in enumerate(rows):
        n = first + i
        line = [r["name"], r["phone"] or ""]
        for c in COLUMNS:
            if c == "total":
                line.append(f"=SUM({col['et']}{n}:{col['wages']}{n})")
            elif c == "amount_due":
                line.append(f"=IF({col['total']}{n}=0,0,ROUND({col['total']}{n}-SUM({col['housing_levy']}{n}:{col['paye']}{n}),0))")
            else:
                line.append(r[c] / 100)
        ws.append(line)
        # Names and numbers are text even if they begin with "=" or "+".
        ws.cell(row=n, column=1).data_type = ws.cell(row=n, column=2).data_type = "s"
    last = first + len(rows) - 1
    total_row = ["TOTAL", ""] + [f"=SUM({col[c]}{first}:{col[c]}{last})" if rows else 0 for c in COLUMNS]
    ws.append(total_row)
    for row in ws.iter_rows(min_row=2, max_row=ws.max_row, max_col=len(headers)):
        for c in row:
            c.border = border
            if c.column > 2 and c.row > 2:
                c.number_format = '#,##0.00;-#,##0.00;"-"'
    for c in ws[2]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", start_color="14151A", end_color="14151A")
        c.alignment = Alignment(horizontal="left" if c.column <= 2 else "right")
    for c in ws[ws.max_row]:
        c.font = Font(bold=True)
    ws.column_dimensions["A"].width = 24
    ws.column_dimensions["B"].width = 14
    for i in range(3, len(headers) + 1):
        ws.column_dimensions[get_column_letter(i)].width = 14
    ws.freeze_panes = "C3"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
