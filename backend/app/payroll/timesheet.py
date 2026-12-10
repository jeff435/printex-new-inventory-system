"""Daily timesheet: totals, and the sheet as PDF or Excel."""
import io
from calendar import monthrange
from datetime import date

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.payroll.exports import DRAFT, GRID, INK, month_label, _esc, _styles

TOTALS = (("days", "Days"), ("sundays", "Sundays"), ("et_hours", "E.T hrs"), ("leave", "Leave"), ("absent", "Absent"))
SUNDAY = colors.HexColor("#e9eaee")
MARK_FILL = {"P": colors.HexColor("#e4f9ef"), "L": colors.HexColor("#ffeccc"), "A": colors.HexColor("#ffd6d6")}


def days_in(period: str) -> list[date]:
    y, m = (int(x) for x in period.split("-"))
    return [date(y, m, d) for d in range(1, monthrange(y, m)[1] + 1)]


def sheet_totals(sheet: dict, period: str) -> dict:
    """Days are Monday to Saturday present; Sundays worked are counted apart
    because they are paid at double rate."""
    out = {"days": 0, "sundays": 0, "et_hours": 0.0, "leave": 0, "absent": 0}
    for day in days_in(period):
        cell = (sheet or {}).get(str(day.day)) or {}
        mark = cell.get("m")
        if mark == "P":
            out["sundays" if day.weekday() == 6 else "days"] += 1
        elif mark == "L":
            out["leave"] += 1
        elif mark == "A":
            out["absent"] += 1
        out["et_hours"] += float(cell.get("h") or 0)
    out["et_hours"] = round(out["et_hours"], 2)
    return out


def render_pdf(rows: list[dict], period: str, draft: bool = False) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=7 * mm, rightMargin=7 * mm,
                            topMargin=10 * mm, bottomMargin=10 * mm, title=f"Timesheet - {month_label(period)}")
    cell, _, hdr, _ = _styles(7.5)
    mid = ParagraphStyle("m", parent=cell, alignment=TA_CENTER, leading=8)
    mid_h = ParagraphStyle("mh", parent=hdr, alignment=TA_CENTER, fontSize=6.5, leading=8)
    bold = ParagraphStyle("b", parent=mid, fontName="Helvetica-Bold")
    days = days_in(period)

    head = [Paragraph("Name", hdr)] + [Paragraph(f"{d:%a}"[0] + f"<br/>{d.day}", mid_h) for d in days]
    head += [Paragraph(label.replace("Sundays", "Sun").replace(" ", "<br/>"), mid_h) for _, label in TOTALS]
    data = [head]
    styles = []
    for n, r in enumerate(rows, start=1):
        line = [Paragraph(_esc(r["name"]), cell)]
        for i, d in enumerate(days, start=1):
            c = r["timesheet"].get(str(d.day)) or {}
            mark, hours = c.get("m"), c.get("h")
            line.append(Paragraph((mark or "") + (f'<br/><font size="5">+{hours:g}</font>' if hours else ""), mid))
            if mark in MARK_FILL:
                styles.append(("BACKGROUND", (i, n), (i, n), MARK_FILL[mark]))
        totals = r["sheet"]
        line += [Paragraph(f"{totals[k]:g}" if totals[k] else "-", bold) for k, _ in TOTALS]
        data.append(line)

    name_w, total_w = 31 * mm, 10 * mm
    day_w = (doc.width - name_w - total_w * len(TOTALS)) / len(days)
    table = Table(data, colWidths=[name_w] + [day_w] * len(days) + [total_w] * len(TOTALS),
                  rowHeights=[None] + [9 * mm] * len(rows), repeatRows=1)
    sundays = [("BACKGROUND", (i, 1), (i, -1), SUNDAY) for i, d in enumerate(days, start=1) if d.weekday() == 6]
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), INK), ("GRID", (0, 0), (-1, -1), 0.4, GRID),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 1), ("RIGHTPADDING", (0, 0), (-1, -1), 1),
        ("LEFTPADDING", (0, 0), (0, -1), 3),
        *sundays, *styles,
    ]))
    title = ParagraphStyle("t", parent=cell, fontName="Helvetica-Bold", fontSize=15, leading=19)
    note = ParagraphStyle("s", parent=cell, fontSize=9, leading=13)
    doc.build([
        Paragraph("Printex Engineers - Timesheet", title),
        Paragraph(f"{month_label(period)} · {len(rows)} people" + (f" · <b>{DRAFT}</b>" if draft else ""), note),
        Spacer(1, 7), table, Spacer(1, 8),
        Paragraph("P = present · L = on leave · A = absent · +2 = extra hours · shaded columns are Sundays", note),
        Spacer(1, 16),
        Paragraph("Prepared by: ______________________      Approved by: ______________________      Date: ______________", note),
    ])
    return buf.getvalue()


def render_excel(rows: list[dict], period: str, draft: bool = False) -> bytes:
    """Two rows a person (marks, then extra hours). The totals are formulas, so
    the sheet can be filled in or corrected in Excel."""
    days = days_in(period)
    wb = Workbook()
    ws = wb.active
    ws.title = month_label(period)[:31]
    ws.append([f"Printex Engineers - Timesheet, {month_label(period)}" + (f" - {DRAFT}" if draft else "")])
    ws["A1"].font = Font(bold=True, size=14)
    ws.append(["Name"] + [d.day for d in days] + [label for _, label in TOTALS])
    ws.append(["P present, L leave, A absent"] + [f"{d:%a}" for d in days] + [None] * len(TOTALS))
    last_day = get_column_letter(1 + len(days))
    width = 1 + len(days) + len(TOTALS)
    marks = DataValidation(type="list", formula1='"P,L,A"', allow_blank=True)
    ws.add_data_validation(marks)
    for i, r in enumerate(rows):
        top, low = 4 + i * 2, 5 + i * 2
        cells = [r["timesheet"].get(str(d.day)) or {} for d in days]
        span = f"B{top}:{last_day}{top}"
        week = f"$B$3:${last_day}$3"
        ws.append([r["name"]] + [c.get("m") for c in cells] + [
            f'=COUNTIFS({span},"P",{week},"<>Sun")', f'=COUNTIFS({span},"P",{week},"Sun")',
            f"=SUM(B{low}:{last_day}{low})", f'=COUNTIF({span},"L")', f'=COUNTIF({span},"A")'])
        ws.cell(row=top, column=1).data_type = "s"  # a name is text even if it begins with "="
        ws.append(["   extra hours"] + [c.get("h") or None for c in cells])
        marks.add(span)
        for col in [1] + list(range(2 + len(days), width + 1)):
            if col > 1:
                ws.merge_cells(start_row=top, end_row=low, start_column=col, end_column=col)
        ws.cell(row=low, column=1).font = Font(italic=True, size=8, color="6B7078")

    side = Side(style="thin", color="BFBFBF")
    for row in ws.iter_rows(min_row=2, max_row=max(3, ws.max_row), max_col=width):
        for c in row:
            c.border = Border(left=side, right=side, top=side, bottom=side)
            if c.column > 1:
                c.alignment = Alignment(horizontal="center", vertical="center")
    for c in ws[2][:width]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", start_color="14151A", end_color="14151A")
    grey = PatternFill("solid", start_color="E9EAEE", end_color="E9EAEE")
    for i, d in enumerate(days, start=2):
        if d.weekday() == 6:
            for n in range(3, ws.max_row + 1):
                ws.cell(row=n, column=i).fill = grey
    if rows:
        for mark, colour in (("P", "E4F9EF"), ("L", "FFECCC"), ("A", "FFD6D6")):
            ws.conditional_formatting.add(f"B4:{last_day}{ws.max_row}", CellIsRule(
                operator="equal", formula=[f'"{mark}"'], fill=PatternFill("solid", start_color=colour, end_color=colour)))
    ws.column_dimensions["A"].width = 28
    for i in range(2, width + 1):
        ws.column_dimensions[get_column_letter(i)].width = 4.5 if i <= 1 + len(days) else 9
    ws.append([])
    ws.append(["Prepared by:"])
    ws.append(["Approved by:"])
    ws.freeze_panes = "B4"
    ws.print_title_rows = "2:3"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
