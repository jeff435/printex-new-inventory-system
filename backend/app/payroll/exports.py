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
from reportlab.platypus import CondPageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.payroll.models import (AFTER, DEDUCTIONS, EARNINGS, LABELS, NSSF_CEILING, PAYE_BANDS, PAYE_RELIEF,
                                SHIF_MINIMUM)

INK = colors.HexColor("#14151a")
GRID = colors.HexColor("#d0d3d8")
SOFT = colors.HexColor("#f5f6f8")
COLUMNS = EARNINGS + ("total",) + DEDUCTIONS + AFTER + ("amount_due",)


DRAFT = "DRAFT - not yet finalised"
# The timesheet's totals, shown beside the pay when a timesheet has been filled in.
HOURS = (("days", "Days"), ("sundays", "Sundays"), ("leave", "Leave"), ("absent", "Absent"),
         ("regular", "Regular hrs"), ("overtime", "Overtime"), ("total", "Total hrs"))


def _count(value) -> str:
    return f"{value:g}" if value else "-"


def month_label(period: str) -> str:
    y, m = period.split("-")
    return date(int(y), int(m), 1).strftime("%B %Y")


def _esc(v) -> str:
    return str(v if v is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _n(cents: int, dash: bool = True) -> str:
    if dash and not cents:
        return "-"
    return f"{cents / 100:,.0f}" if cents % 100 == 0 else f"{cents / 100:,.2f}"


def _et_detail(row: dict) -> str:
    """Each E.T line as written on the sheet: company, hours x rate."""
    parts = [f"{(x['company'] + ' ') if x['company'] else ''}{x['hours']:g} hrs × {_n(x['rate'], dash=False)}"
             for x in row.get("et_lines") or []]
    if row.get("et_hours") is not None:
        parts.append(f"{row['et_hours']:g} hrs × {_n(row['hour_rate'], dash=False)}")
    return " + ".join(parts)


def _working(row: dict) -> dict:
    """The sum behind each worked-out amount, written as on the pay slip."""
    out = {}
    if row["daily_rate"] and row["days_worked"] is not None:
        out["wages"] = f"{row['days_worked']:g} days × {_n(row['daily_rate'], dash=False)}"
    if row["daily_rate"] and row["holiday_days"] is not None:
        out["holiday"] = f"{row['holiday_days']:g} days × {_n(row['daily_rate'], dash=False)} × 2"
    ot = []
    if row["daily_rate"] and row["sundays"] is not None:
        ot.append(f"{row['sundays']:g} Sun × {_n(row['daily_rate'], dash=False)} × 2")
    if row["daily_rate"] and row["ot_hours"] is not None:
        ot.append(f"{row['ot_hours']:g} hrs × {_n(row['daily_rate'], dash=False)} ÷ 8 × 1.5")
    if ot:
        out["ot"] = " + ".join(ot)
    et = _et_detail(row)
    if et:
        out["et"] = et
    if row["fare_days"] is not None:
        out["fare"] = f"{row['fare_days']:g} days × {_n(row['fare_rate'], dash=False)}"
    if row["rural_days"] is not None:
        out["rural"] = f"{row['rural_days']:g} days × {_n(row['rural_rate'], dash=False)}"
    if row["statutory_basic"]:
        basic = _n(row["statutory_basic"])
        out.update(housing_levy=f"1.5% of {basic}", nssf=f"6% of {basic}", shif=f"2.75% of {basic}",
                   paye=f"on {basic}, less 2,400 relief")
    return out


def _styles(size=8):
    base = getSampleStyleSheet()["Normal"]
    cell = ParagraphStyle("c", parent=base, fontSize=size, leading=size + 2.5, textColor=INK)
    num = ParagraphStyle("n", parent=cell, alignment=TA_RIGHT)
    hdr = ParagraphStyle("h", parent=cell, fontName="Helvetica-Bold", textColor=colors.white)
    return cell, num, hdr, ParagraphStyle("nh", parent=hdr, alignment=TA_RIGHT)


def render_payroll_pdf(rows: list[dict], totals: dict, period: str, draft: bool = False,
                       hours: list | None = None) -> bytes:
    """hours: (name, timesheet totals) for each person, or None if nothing is filled in."""
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=8 * mm, rightMargin=8 * mm,
                            topMargin=10 * mm, bottomMargin=10 * mm, title=f"Payroll - {month_label(period)}")
    cell, num, hdr, num_h = _styles(7.5)
    bold = ParagraphStyle("b", parent=cell, fontName="Helvetica-Bold")
    bold_n = ParagraphStyle("bn", parent=num, fontName="Helvetica-Bold")
    head = ([Paragraph("Name", hdr), Paragraph("Phone", hdr), Paragraph("Leave days", num_h)]
            + [Paragraph(LABELS[c], num_h) for c in COLUMNS])
    data = [head]
    def amount(r, c, working):
        small = f'<br/><font size="5.5" color="#6b7078">{working[c]}</font>' if c in working and c in EARNINGS and r[c] else ""
        return Paragraph(_n(r[c]) + small, bold_n if c == "amount_due" else num)

    for r in rows:
        working = _working(r)
        data.append([Paragraph(_esc(r["name"]), cell), Paragraph(_esc(r["phone"]), cell),
                     Paragraph(f"{r['leave_days']:g}" if r["leave_days"] else "-", num)]
                    + [amount(r, c, working) for c in COLUMNS])
    data.append([Paragraph("TOTAL", bold), Paragraph("", cell),
                 Paragraph(f"{totals['leave_days']:g}" if totals["leave_days"] else "-", bold_n)]
                + [Paragraph(_n(totals[c]), bold_n) for c in COLUMNS])
    widths = [30, 20, 13] + [19] * len(EARNINGS) + [19] + [16] * len(DEDUCTIONS) + [19] * len(AFTER) + [20]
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
    story = [
        Paragraph("Printex Engineers - Payroll", title),
        Paragraph(f"{month_label(period)} · {len(rows)} people · amounts in KSh" + (f" · <b>{DRAFT}</b>" if draft else ""),
                  ParagraphStyle("s", parent=cell, fontSize=9)),
        Spacer(1, 8), table,
    ]
    if hours:
        data = [[Paragraph("Name", hdr)] + [Paragraph(label, num_h) for _, label in HOURS]]
        data += [[Paragraph(_esc(name), cell)] + [Paragraph(_count(t[k]), num) for k, _ in HOURS] for name, t in hours]
        data.append([Paragraph("TOTAL", bold)] + [Paragraph(_count(round(sum(t[k] for _, t in hours), 2)), bold_n)
                                                  for k, _ in HOURS])
        worked = Table(data, colWidths=[55 * mm] + [24 * mm] * len(HOURS), repeatRows=1, hAlign="LEFT")
        worked.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), INK), ("GRID", (0, 0), (-1, -1), 0.4, GRID),
            ("ROWBACKGROUNDS", (0, 1), (-1, -2), [colors.white, SOFT]),
            ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#e4f9ef")), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ]))
        heading = ParagraphStyle("h2", parent=title, fontSize=12, leading=16)
        # Keep the heading with its table: start a new page if there isn't room.
        story += [Spacer(1, 12), CondPageBreak((18 + 6 * len(data)) * mm),
                  Paragraph("Hours worked (from the timesheet)", heading), Spacer(1, 5), worked]
    doc.build(story)
    return buf.getvalue()


def render_payslip_pdf(row: dict, period: str, draft: bool = False, hours: dict | None = None) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A5, leftMargin=12 * mm, rightMargin=12 * mm,
                            topMargin=12 * mm, bottomMargin=12 * mm, title=f"Payslip - {row['name']} - {month_label(period)}")
    cell, num, hdr, num_h = _styles(9.5)
    bold = ParagraphStyle("b", parent=cell, fontName="Helvetica-Bold")
    bold_n = ParagraphStyle("bn", parent=num, fontName="Helvetica-Bold")
    title = ParagraphStyle("t", parent=cell, fontName="Helvetica-Bold", fontSize=15, leading=19)

    working = _working(row)
    small = ParagraphStyle("w", parent=cell, fontSize=8, textColor=colors.HexColor("#6b7078"))

    def block(heading, fields, total_label, total):
        data = [[Paragraph(heading, hdr), Paragraph("Worked out", hdr), Paragraph("KSh", num_h)]]
        data += [[Paragraph(LABELS[f], cell), Paragraph(working.get(f, ""), small), Paragraph(_n(row[f]), num)]
                 for f in fields]
        data.append([Paragraph(total_label, bold), "", Paragraph(_n(total, dash=False), bold_n)])
        t = Table(data, colWidths=[doc.width * 0.30, doc.width * 0.47, doc.width * 0.23])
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
        Paragraph(f"{month_label(period)} · {paid}" + (f" · <b>{DRAFT}</b>" if draft else ""), cell),
        Paragraph(f"<b>Days on leave this month: {row['leave_days']:g}</b>", cell),
        *([Paragraph(f"Hours: regular {hours['regular']:g} · overtime {hours['overtime']:g} · total {hours['total']:g}", cell)]
          if hours else []),
        Spacer(1, 8), block("Earnings", EARNINGS, "Total", row["total"]),
        Spacer(1, 6), block("Deductions", DEDUCTIONS, "Total deductions", row["deductions"]),
        Spacer(1, 6), block("Added after the deductions", AFTER, "Total added", row["after"]),
        Spacer(1, 8), due,
    ])
    return buf.getvalue()


def _paye_formula(taxable: str) -> str:
    parts, floor = [], 0
    for top, rate in PAYE_BANDS:
        upper = taxable if top is None else f"MIN({taxable},{top / 100:g})"
        parts.append(f"MAX(0,{upper}-{floor / 100:g})*{rate}")
        floor = top
    return f"=ROUND(MAX(0,{'+'.join(parts)}-{PAYE_RELIEF / 100:g}),2)"


def render_payroll_excel(rows: list[dict], period: str, draft: bool = False, hours: list | None = None) -> bytes:
    """The business's sheet with the inputs behind it and live formulas, so
    changing the days or a rate in Excel works the pay out again."""
    layout = (("name", "NAME"), ("phone", "Phone No"), ("leave_days", "Leave days"), ("days_worked", "Days"), ("daily_rate", "Day rate"),
              ("holiday_days", "Holiday days"), ("sundays", "Sundays"), ("ot_hours", "O.T hours"), ("et_detail", "E.T lines"),
              ("fare_days", "Fare days"), ("fare_rate", "Fare rate"), ("rural_days", "Rural days"), ("rural_rate", "Rural rate"),
              *((c, LABELS[c]) for c in EARNINGS),
              ("total", LABELS["total"]), ("statutory_basic", "Taxable pay"),
              *((c, LABELS[c]) for c in DEDUCTIONS), *((c, LABELS[c]) for c in AFTER), ("amount_due", LABELS["amount_due"]))
    keys = [k for k, _ in layout]
    col = {k: get_column_letter(i) for i, k in enumerate(keys, start=1)}
    money = set(EARNINGS + AFTER + DEDUCTIONS) | {"daily_rate", "fare_rate", "rural_rate", "statutory_basic",
                                                  "total", "amount_due"}
    wb = Workbook()
    ws = wb.active
    ws.title = month_label(period)[:31]
    ws.append([f"Printex Engineers - Payroll, {month_label(period)} (KSh)" + (f" - {DRAFT}" if draft else "")])
    ws["A1"].font = Font(bold=True, size=14)
    ws.append([label for _, label in layout])
    first = 3
    for i, r in enumerate(rows):
        n = first + i
        at = {k: f"{col[k]}{n}" for k in keys}
        r = {**r, "et_detail": _et_detail(r)}
        line = {k: (r[k] / 100 if k in money else r[k]) for k in keys if k not in ("total", "amount_due")}
        line["phone"] = r["phone"] or ""
        line["total"] = f"=SUM({at[EARNINGS[0]]}:{at[EARNINGS[-1]]})"
        added = f"SUM({at[AFTER[0]]}:{at[AFTER[-1]]})"
        line["amount_due"] = (f"=IF({at['total']}+{added}=0,0,ROUND({at['total']}"
                              f"-SUM({at[DEDUCTIONS[0]]}:{at[DEDUCTIONS[-1]]})+{added},0))")
        if r["daily_rate"] and r["days_worked"] is not None:
            line["wages"] = f"={at['days_worked']}*{at['daily_rate']}"
        if r["daily_rate"] and r["holiday_days"] is not None:
            line["holiday"] = f"={at['holiday_days']}*{at['daily_rate']}*2"
        ot = []
        if r["daily_rate"] and r["sundays"] is not None:
            ot.append(f"{at['sundays']}*{at['daily_rate']}*2")
        if r["daily_rate"] and r["ot_hours"] is not None:
            ot.append(f"{at['ot_hours']}*{at['daily_rate']}/8*1.5")
        if ot:
            line["ot"] = "=" + "+".join(ot)
        if r["fare_days"] is not None:
            line["fare"] = f"={at['fare_days']}*{at['fare_rate']}"
        if r["rural_days"] is not None:
            line["rural"] = f"={at['rural_days']}*{at['rural_rate']}"
        if r["statutory_basic"]:
            basic = at["statutory_basic"]
            line["housing_levy"] = f"=ROUND({basic}*0.015,2)"
            line["nssf"] = f"=ROUND(MIN({basic},{NSSF_CEILING / 100:g})*0.06,2)"
            line["shif"] = f"=ROUND(MAX({basic}*0.0275,{SHIF_MINIMUM / 100:g}),2)"
            line["paye"] = _paye_formula(f"({basic}-{at['housing_levy']}-{at['nssf']}-{at['shif']})")
        ws.append([line[k] for k in keys])
        # Names and numbers are text even if they begin with "=" or "+".
        ws.cell(row=n, column=1).data_type = ws.cell(row=n, column=2).data_type = "s"
    last = first + len(rows) - 1
    summed = set(EARNINGS + AFTER + DEDUCTIONS) | {"total", "amount_due", "leave_days"}
    ws.append(["TOTAL" if k == "name" else (f"=SUM({col[k]}{first}:{col[k]}{last})" if k in summed else None)
               for k in keys])
    side = Side(style="thin", color="BFBFBF")
    border = Border(left=side, right=side, top=side, bottom=side)
    for row in ws.iter_rows(min_row=2, max_row=ws.max_row, max_col=len(keys)):
        for c, key in zip(row, keys):
            c.border = border
            if key in money and c.row > 2:
                c.number_format = '#,##0.00;-#,##0.00;"-"'
    for c, key in zip(ws[2], keys):
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", start_color="14151A", end_color="14151A")
        c.alignment = Alignment(horizontal="left" if key in ("name", "phone") else "right")
    for c in ws[ws.max_row]:
        c.font = Font(bold=True)
    for i, key in enumerate(keys, start=1):
        ws.column_dimensions[get_column_letter(i)].width = 24 if key == "name" else 14 if key == "phone" else 12
    ws.freeze_panes = "C3"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    if hours:
        sheet = wb.create_sheet("Hours worked")
        sheet.append([f"Printex Engineers - Hours worked, {month_label(period)}" + (f" - {DRAFT}" if draft else "")])
        sheet["A1"].font = Font(bold=True, size=14)
        sheet.append(["Name"] + [label for _, label in HOURS])
        for name, t in hours:
            sheet.append([name] + [t[k] for k, _ in HOURS])
            sheet.cell(row=sheet.max_row, column=1).data_type = "s"
        end = sheet.max_row
        sheet.append(["TOTAL"] + [f"=SUM({get_column_letter(i)}3:{get_column_letter(i)}{end})" for i in range(2, len(HOURS) + 2)])
        for row in sheet.iter_rows(min_row=2, max_row=sheet.max_row, max_col=len(HOURS) + 1):
            for c in row:
                c.border = border
        for c in sheet[2]:
            c.font, c.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", start_color="14151A", end_color="14151A")
        for c in sheet[sheet.max_row]:
            c.font = Font(bold=True)
        sheet.column_dimensions["A"].width = 28
        for i in range(2, len(HOURS) + 2):
            sheet.column_dimensions[get_column_letter(i)].width = 13
        sheet.page_setup.fitToWidth, sheet.page_setup.fitToHeight = 1, 0
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
