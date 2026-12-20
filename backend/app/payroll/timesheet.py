"""
Daily timesheet: time in, time out, regular hours, overtime, total and work
done for each person, as PDF or Excel.

  total    = time out - time in, less the break if more than five hours
  regular  = total, up to a normal day          (none of a Sunday is regular)
  overtime = the rest                           (all of a Sunday)
"""
import io
import re
from calendar import monthrange
from datetime import date, time

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.payroll.exports import DRAFT, GRID, INK, month_label, _esc, _styles

LONG_DAY = 5  # hours: a break is only taken off a day longer than this
STATUS = {"P": "Present", "L": "Leave", "A": "Absent"}
SUNDAY = colors.HexColor("#e9eaee")
AWAY = {"L": colors.HexColor("#ffeccc"), "A": colors.HexColor("#ffd6d6")}
SUMMARY = (("days", "Days"), ("sundays", "Sundays"), ("leave", "Leave"), ("absent", "Absent"),
           ("regular", "Regular hrs"), ("overtime", "Overtime"), ("total", "Total hrs"))


def days_in(period: str) -> list[date]:
    y, m = (int(x) for x in period.split("-"))
    return [date(y, m, d) for d in range(1, monthrange(y, m)[1] + 1)]


def _minutes(clock: str) -> int:
    h, m = clock.split(":")
    return int(h) * 60 + int(m)


def day_hours(cell: dict, sunday: bool, normal: float, rest: float) -> tuple | None:
    """(regular, overtime, total) for one day, or None if there are no hours."""
    if cell.get("in") and cell.get("out"):
        span = ((_minutes(cell["out"]) - _minutes(cell["in"])) % 1440) / 60  # past midnight is fine
        total = max(0.0, span - rest) if span > LONG_DAY else span
        regular = 0.0 if sunday else min(total, normal)
        return round(regular, 2), round(total - regular, 2), round(total, 2)
    if cell.get("h"):  # extra hours typed without times
        return 0.0, float(cell["h"]), float(cell["h"])
    return None


def sheet_totals(sheet: dict, period: str, normal: float, rest: float) -> dict:
    """Days are Monday to Saturday present; a Sunday worked is not a day on the
    pay, its hours are all overtime. Payroll pays the overtime in two parts so
    nothing is paid twice: weekday_overtime is the extra time (E.T) and
    sunday_overtime is the overtime (O.T)."""
    out = {"days": 0, "sundays": 0, "leave": 0, "absent": 0,
           "regular": 0.0, "overtime": 0.0, "total": 0.0, "weekday_overtime": 0.0, "sunday_overtime": 0.0}
    for day in days_in(period):
        cell = (sheet or {}).get(str(day.day)) or {}
        sunday = day.weekday() == 6
        mark = cell.get("m")
        if mark == "P":
            out["sundays" if sunday else "days"] += 1
        elif mark == "L":
            out["leave"] += 1
        elif mark == "A":
            out["absent"] += 1
        hours = day_hours(cell, sunday, normal, rest)
        if hours:
            out["regular"] += hours[0]
            out["overtime"] += hours[1]
            out["total"] += hours[2]
            out["sunday_overtime" if sunday else "weekday_overtime"] += hours[1]
    for key in ("regular", "overtime", "total", "weekday_overtime", "sunday_overtime"):
        out[key] = round(out[key], 2)
    return out


def _rule_text(normal: float, rest: float) -> str:
    return (f"Normal day {normal:g} hrs · {rest:g} hr break on days over {LONG_DAY} hrs · "
            "all Sunday hours are overtime")


# ── PDF ──────────────────────────────────────────────────────────────

def render_pdf(rows: list[dict], period: str, draft: bool, normal: float, rest: float, summary: bool) -> bytes:
    """A page for each person; for the whole month, a summary page first."""
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=9 * mm, rightMargin=9 * mm,
                            topMargin=9 * mm, bottomMargin=8 * mm, title=f"Timesheet - {month_label(period)}")
    cell, _, hdr, _ = _styles(8)
    mid = ParagraphStyle("m", parent=cell, alignment=TA_CENTER)
    mid_h = ParagraphStyle("mh", parent=hdr, alignment=TA_CENTER, fontSize=7.5, leading=9)
    bold = ParagraphStyle("b", parent=mid, fontName="Helvetica-Bold")
    work = ParagraphStyle("w", parent=cell, leading=10)
    title = ParagraphStyle("t", parent=cell, fontName="Helvetica-Bold", fontSize=14, leading=18)
    note = ParagraphStyle("s", parent=cell, fontSize=8.5, leading=12)
    mark_draft = f" · <b>{DRAFT}</b>" if draft else ""
    base = [("BACKGROUND", (0, 0), (-1, 0), INK), ("GRID", (0, 0), (-1, -1), 0.4, GRID),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 3),
            ("RIGHTPADDING", (0, 0), (-1, -1), 3), ("TOPPADDING", (0, 0), (-1, -1), 2),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]
    num = lambda v: f"{v:g}" if v else "-"
    story = []

    if summary:
        data = [[Paragraph("Name", hdr)] + [Paragraph(label, mid_h) for _, label in SUMMARY]]
        for r in rows:
            t = sheet_totals(r["timesheet"], period, normal, rest)
            data.append([Paragraph(_esc(r["name"]), cell)] + [Paragraph(num(t[k]), mid) for k, _ in SUMMARY])
        table = Table(data, colWidths=[46 * mm] + [(doc.width - 46 * mm) / len(SUMMARY)] * len(SUMMARY),
                      rowHeights=[None] + [8 * mm] * len(rows), repeatRows=1)
        table.setStyle(TableStyle(base))
        story += [Paragraph("Printex Engineers - Timesheet summary", title),
                  Paragraph(f"{month_label(period)} · {len(rows)} people{mark_draft}", note),
                  Paragraph(_rule_text(normal, rest), note), Spacer(1, 8), table, PageBreak()]

    widths = [11, 11, 16, 16, 16, 17, 14]
    widths = [w * mm for w in widths] + [doc.width - sum(widths) * mm]
    for i, r in enumerate(rows):
        t = sheet_totals(r["timesheet"], period, normal, rest)
        data = [[Paragraph(x, mid_h) for x in ("Date", "Day", "Time in", "Time out", "Regular hrs", "Overtime", "Total")]
                + [Paragraph("Work done", hdr)]]
        styles, heights = list(base), [9 * mm]
        for n, d in enumerate(days_in(period), start=1):
            c = r["timesheet"].get(str(d.day)) or {}
            mark = c.get("m")
            line = [Paragraph(str(d.day), mid), Paragraph(f"{d:%a}", mid)]
            if mark in AWAY:
                line += [Paragraph("ON LEAVE" if mark == "L" else "ABSENT", bold), "", "", "", ""]
                styles += [("SPAN", (2, n), (6, n)), ("BACKGROUND", (2, n), (6, n), AWAY[mark])]
            else:
                hours = day_hours(c, d.weekday() == 6, normal, rest)
                line += [Paragraph(c.get("in") or "", mid), Paragraph(c.get("out") or "", mid)]
                if hours:
                    line += [Paragraph(num(hours[0]), mid), Paragraph(num(hours[1]), mid), Paragraph(f"{hours[2]:g}", bold)]
                else:  # marked present without times
                    line += ["", "", Paragraph("present" if mark == "P" else "", mid)]
            if d.weekday() == 6:
                styles.append(("BACKGROUND", (0, n), (1, n), SUNDAY))
                if mark not in AWAY:
                    styles.append(("BACKGROUND", (2, n), (-1, n), SUNDAY))
            text = c.get("w") or ""
            line.append(Paragraph(_esc(text), work))
            data.append(line)
            heights.append(None if len(text) > 50 else 6.5 * mm)  # long notes wrap onto more lines
        data.append([Paragraph("TOTAL", bold), "", "", "", Paragraph(f"{t['regular']:g}", bold),
                     Paragraph(f"{t['overtime']:g}", bold), Paragraph(f"{t['total']:g}", bold), ""])
        heights.append(7.5 * mm)
        styles += [("SPAN", (0, -1), (3, -1)), ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#e4f9ef"))]
        table = Table(data, colWidths=widths, rowHeights=heights, repeatRows=1)
        table.setStyle(TableStyle(styles))
        if i:
            story.append(PageBreak())
        phone = f" · {_esc(r['phone'])}" if r.get("phone") else ""
        story += [
            Paragraph("Printex Engineers - Timesheet", title),
            Paragraph(f"<b>{_esc(r['name'])}</b>{phone} · {month_label(period)}{mark_draft}", note),
            Paragraph(_rule_text(normal, rest), note), Spacer(1, 5), table, Spacer(1, 5),
            Paragraph(f"Days worked: <b>{t['days']}</b> · Sundays: <b>{t['sundays']}</b> · "
                      f"Leave: <b>{t['leave']}</b> · Absent: <b>{t['absent']}</b>", note),
            Spacer(1, 9),
            Paragraph("Employee: ______________________      Supervisor: ______________________      Date: ______________", note),
        ]
    doc.build(story)
    return buf.getvalue()


# ── Excel ────────────────────────────────────────────────────────────

_SIDE = Side(style="thin", color="BFBFBF")
_BORDER = Border(left=_SIDE, right=_SIDE, top=_SIDE, bottom=_SIDE)
_HEAD = PatternFill("solid", start_color="14151A", end_color="14151A")
_GREY = PatternFill("solid", start_color="E9EAEE", end_color="E9EAEE")
_GREEN = PatternFill("solid", start_color="E4F9EF", end_color="E4F9EF")


def _tab(name: str, used: set) -> str:
    clean = re.sub(r"[\[\]:*?/\\']", " ", name).strip()[:28] or "Person"
    tab, n = clean, 2
    while tab.lower() in used:
        tab, n = f"{clean} {n}", n + 1
    used.add(tab.lower())
    return tab


def _head(ws, row: int, labels: list[str]) -> None:
    for col, label in enumerate(labels, start=1):
        c = ws.cell(row=row, column=col, value=label)
        c.font, c.fill, c.border = Font(bold=True, color="FFFFFF"), _HEAD, _BORDER
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)


def _page(ws, rows_to_repeat: str) -> None:
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = "portrait"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_margins.left = ws.page_margins.right = 0.35
    ws.print_title_rows = rows_to_repeat


def _person_sheet(ws, r: dict, period: str, draft: bool, normal: float, rest: float) -> int:
    """One person's month with live formulas. Returns the row of the totals."""
    ws["A1"] = f"Printex Engineers - Timesheet, {month_label(period)}" + (f" - {DRAFT}" if draft else "")
    ws["A1"].font = Font(bold=True, size=13)
    ws["A2"] = r["name"]
    ws["A2"].data_type = "s"  # a name is text even if it begins with "="
    ws["A2"].font = Font(bold=True, size=12)
    ws["A3"], ws["C3"], ws["D3"], ws["F3"] = "Normal day (hrs)", normal, "Break (hrs)", rest
    ws["C3"].font = ws["F3"].font = Font(bold=True)
    _head(ws, 4, ["Date", "Day", "Status", "Time in", "Time out", "Regular hrs", "Overtime", "Total hrs", "Work done"])
    status = DataValidation(type="list", formula1='"Present,Leave,Absent"', allow_blank=True)
    ws.add_data_validation(status)
    days = days_in(period)
    first, last = 5, 4 + len(days)
    for n, d in enumerate(days, start=first):
        c = r["timesheet"].get(str(d.day)) or {}
        clock = lambda key: time(*map(int, c[key].split(":"))) if c.get(key) else None
        span = f"MOD(E{n}-D{n},1)*24"
        extra = c.get("h") if not (c.get("in") and c.get("out")) else None
        total = (f"=IF(AND(ISNUMBER(D{n}),ISNUMBER(E{n})),ROUND(IF({span}>{LONG_DAY},MAX(0,{span}-$F$3),{span}),2),"
                 + (f"{extra:g})" if extra else '"")'))
        regular = f'=IF(ISNUMBER(H{n}),IF(OR(B{n}="Sun",NOT(ISNUMBER(D{n}))),0,MIN(H{n},$C$3)),"")'
        values = [d, f"{d:%a}", STATUS.get(c.get("m")), clock("in"), clock("out"), regular,
                  f'=IF(ISNUMBER(H{n}),H{n}-F{n},"")', total, c.get("w")]
        for col, value in enumerate(values, start=1):
            cell = ws.cell(row=n, column=col, value=value)
            cell.border = _BORDER
            cell.alignment = Alignment(horizontal="left" if col == 9 else "center", vertical="center",
                                       wrap_text=col == 9, indent=1 if col == 9 else 0)
            if d.weekday() == 6:
                cell.fill = _GREY
        ws.cell(row=n, column=9).data_type = "s" if c.get("w") else "n"
        ws.cell(row=n, column=1).number_format = "d mmm"
        for col in (4, 5):
            ws.cell(row=n, column=col).number_format = "hh:mm"
        ws.row_dimensions[n].height = 20 if len(c.get("w") or "") <= 60 else 34
    status.add(f"C{first}:C{last}")
    for word, colour in (("Leave", "FFECCC"), ("Absent", "FFD6D6")):
        ws.conditional_formatting.add(f"C{first}:C{last}", FormulaRule(
            formula=[f'C{first}="{word}"'], fill=PatternFill("solid", start_color=colour, end_color=colour)))
    total_row = last + 1
    ws.cell(row=total_row, column=1, value="TOTAL")
    for col, letter in ((6, "F"), (7, "G"), (8, "H")):
        ws.cell(row=total_row, column=col, value=f"=SUM({letter}{first}:{letter}{last})")
    for col in range(1, 10):
        c = ws.cell(row=total_row, column=col)
        c.font, c.fill, c.border = Font(bold=True), _GREEN, _BORDER
        c.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[total_row].height = 22
    cols = f"C{first}:C{last}", f"B{first}:B{last}"
    counts = (("Days worked", f'=COUNTIFS({cols[0]},"Present",{cols[1]},"<>Sun")'),
              ("Sundays worked", f'=COUNTIFS({cols[0]},"Present",{cols[1]},"Sun")'),
              ("Days on leave", f'=COUNTIF({cols[0]},"Leave")'), ("Days absent", f'=COUNTIF({cols[0]},"Absent")'))
    for i, (label, formula) in enumerate(counts, start=total_row + 2):
        ws.cell(row=i, column=1, value=label)
        ws.cell(row=i, column=4, value=formula).font = Font(bold=True)
    ws.cell(row=total_row + 7, column=1, value="Employee signature:")
    ws.cell(row=total_row + 8, column=1, value="Supervisor signature:")
    for letter, width in zip("ABCDEFGHI", (9, 6, 10, 10, 10, 11, 11, 10, 62)):
        ws.column_dimensions[letter].width = width
    ws.freeze_panes = "D5"
    _page(ws, "4:4")
    return total_row


def render_excel(rows: list[dict], period: str, draft: bool, normal: float, rest: float, summary: bool) -> bytes:
    wb = Workbook()
    used: set = {"summary"}
    first_sheet = wb.active
    made = []
    for i, r in enumerate(rows):
        ws = first_sheet if i == 0 and not summary else wb.create_sheet()
        ws.title = _tab(r["name"], used)
        made.append((r, ws.title, _person_sheet(ws, r, period, draft, normal, rest)))
    if summary:
        ws = first_sheet
        ws.title = "Summary"
        ws["A1"] = f"Printex Engineers - Timesheet summary, {month_label(period)}" + (f" - {DRAFT}" if draft else "")
        ws["A1"].font = Font(bold=True, size=13)
        _head(ws, 3, ["Name"] + [label for _, label in SUMMARY])
        for n, (r, tab, total_row) in enumerate(made, start=4):
            ref = f"'{tab}'!"
            values = [r["name"]] + [f"={ref}D{total_row + k}" for k in (2, 3, 4, 5)] + [f"={ref}{c}{total_row}" for c in "FGH"]
            for col, value in enumerate(values, start=1):
                cell = ws.cell(row=n, column=col, value=value)
                cell.border = _BORDER
                cell.alignment = Alignment(horizontal="left" if col == 1 else "center", vertical="center")
            ws.cell(row=n, column=1).data_type = "s"
            ws.row_dimensions[n].height = 20
        ws.column_dimensions["A"].width = 28
        for letter in "BCDEFGH":
            ws.column_dimensions[letter].width = 13
        _page(ws, "3:3")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
