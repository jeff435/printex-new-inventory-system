"""
Downloadable / printable versions of the Customer Demand analysis.

Both follow the screen: the same sections in the same order, with the highest
sellers highlighted. Unlike the screen (top 10-15), the reports carry the FULL
list of parts, companies and part families.

  render_demand_excel(data, meta) -> .xlsx   (real numbers, filters, totals as formulas)
  render_demand_pdf(data, meta)   -> PDF     (landscape A4, charts + full tables)
"""
import io
from datetime import datetime, timezone

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.formatting.rule import ColorScaleRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

INK = "14151A"
ORANGE = "FF3D00"
TINT = "FFE3D9"        # top sellers
TINT2 = "FFF3EE"
BLUE_TINT = "E3ECFE"   # parts several companies buy
GREY = "F5F6F8"
_THIN = Side(style="thin", color="E6E8EB")
BORDER = Border(left=_THIN, right=_THIN, top=_THIN, bottom=_THIN)
HDR_FILL = PatternFill("solid", start_color=INK, end_color=INK)
HDR_FONT = Font(bold=True, color="FFFFFF", size=10)
KES = '#,##0'
KES2 = '#,##0.00'


def _stamp() -> str:
    return datetime.now(timezone.utc).strftime("%d %b %Y %H:%M UTC")


def _title(ws, title: str, meta: dict, width: int):
    ws["A1"] = "PRINTEX ENGINEERS"
    ws["A1"].font = Font(bold=True, size=16, color=INK)
    ws["A2"] = title
    ws["A2"].font = Font(bold=True, size=12, color=ORANGE)
    ws["A3"] = f"{meta['scope_label']} · {meta['period_label']} · generated {_stamp()}"
    ws["A3"].font = Font(size=9, color="6B7078")
    for r in (1, 2, 3):
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=max(2, width))


def _header(ws, row: int, labels: list, widths: list | None = None):
    for i, text in enumerate(labels, 1):
        c = ws.cell(row=row, column=i, value=text)
        c.fill, c.font, c.border = HDR_FILL, HDR_FONT, BORDER
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[row].height = 30
    if widths:
        for i, w in enumerate(widths, 1):
            ws.column_dimensions[get_column_letter(i)].width = w


def _fill_row(ws, row: int, ncols: int, color: str | None, bold: bool = False):
    for c in range(1, ncols + 1):
        cell = ws.cell(row=row, column=c)
        cell.border = BORDER
        cell.alignment = Alignment(vertical="top", wrap_text=True,
                                   horizontal=cell.alignment.horizontal)
        if color:
            cell.fill = PatternFill("solid", start_color=color, end_color=color)
        if bold:
            cell.font = Font(bold=True, color=INK)


def render_demand_excel(data: dict, meta: dict) -> bytes:
    wb = Workbook()
    allp, allc, allf, grid = data["all"]["parts"], data["all"]["customers"], data["all"]["families"], data["all"]["grid"]
    t = data["totals"]

    # ── 1. Summary ───────────────────────────────────────────────────────────
    ws = wb.active
    ws.title = "Summary"
    _title(ws, "Customer demand — who buys what", meta, 4)
    ws.column_dimensions["A"].width = 34
    ws.column_dimensions["B"].width = 26
    ws.column_dimensions["C"].width = 14
    ws.column_dimensions["D"].width = 60
    rows = [
        ("Companies", t["customers"], None), ("Invoices counted", t["invoices"], None),
        ("Part units quoted", t["part_units"], None), ("Different parts", t["distinct_parts"], None),
        ("Part families", t["families"], None), ("Parts value (KSh)", t["parts_value"], KES2),
        ("Services value (KSh)", t["services_value"], KES2), ("Service hours", t["service_hours"], None),
        ("Total quoted (KSh)", t["total_value"], KES2),
    ]
    _header(ws, 5, ["Measure", "Value"])
    for i, (label, value, fmt) in enumerate(rows, 6):
        ws.cell(row=i, column=1, value=label)
        c = ws.cell(row=i, column=2, value=value)
        if fmt:
            c.number_format = fmt
        c.alignment = Alignment(horizontal="right")
        _fill_row(ws, i, 2, GREY if i % 2 == 0 else None)
        ws.cell(row=i, column=2).alignment = Alignment(horizontal="right")
    r = 6 + len(rows) + 1
    ws.cell(row=r, column=1, value="What stands out").font = Font(bold=True, size=12, color=INK)
    for j, line in enumerate(data.get("insights", []), r + 1):
        ws.cell(row=j, column=1, value="• " + line).alignment = Alignment(wrap_text=True, vertical="top")
        ws.merge_cells(start_row=j, start_column=1, end_row=j, end_column=4)
        ws.row_dimensions[j].height = 30
    note = r + len(data.get("insights", [])) + 2
    ws.cell(row=note, column=1, value="Sheets: Part families · All parts (full list) · Companies · Company × family · Company by company · Invoices by company · By month · Machines").font = Font(italic=True, color="6B7078", size=9)
    ws.merge_cells(start_row=note, start_column=1, end_row=note, end_column=4)

    # ── 2. Part families ─────────────────────────────────────────────────────
    ws = wb.create_sheet("Part families")
    _title(ws, "Which kind of part sells most", meta, 7)
    heads = ["Rank", "Part family", "Units", "Value (KSh)", "Companies", "Different parts", "Biggest buyer"]
    _header(ws, 5, heads, [7, 38, 12, 16, 12, 14, 34])
    for i, f in enumerate(allf, 6):
        vals = [i - 5, f["family"], f["units"], f["value"], f["customers"], f["parts"], (f["top_buyer"] or "")]
        for c, v in enumerate(vals, 1):
            ws.cell(row=i, column=c, value=v)
        ws.cell(row=i, column=3).number_format = '#,##0.##'
        ws.cell(row=i, column=4).number_format = KES
        _fill_row(ws, i, 7, TINT if i - 5 <= 3 else (GREY if i % 2 == 0 else None), bold=i - 5 <= 3)
    last = 5 + len(allf)
    tot = last + 1
    ws.cell(row=tot, column=2, value="Total")
    for col in (3, 4, 6):
        L = get_column_letter(col)
        ws.cell(row=tot, column=col, value=f"=SUM({L}6:{L}{last})")
    ws.cell(row=tot, column=3).number_format = '#,##0.##'
    ws.cell(row=tot, column=4).number_format = KES
    _fill_row(ws, tot, 7, "E5E7EB", bold=True)
    ws.freeze_panes = "A6"
    ws.auto_filter.ref = f"A5:G{last}"
    if allf:
        ch = BarChart()
        ch.type, ch.style, ch.title = "bar", 10, "Value by part family (KSh)"
        ch.add_data(Reference(ws, min_col=4, min_row=5, max_row=min(last, 15)), titles_from_data=True)
        ch.set_categories(Reference(ws, min_col=2, min_row=6, max_row=min(last, 15)))
        ch.legend = None
        ch.y_axis.delete = False
        ch.x_axis.delete = False
        ch.height, ch.width = 9, 20
        ch.x_axis.scaling.orientation = "maxMin"
        ws.add_chart(ch, f"I5")

    # ── 3. All parts (full list) ─────────────────────────────────────────────
    ws = wb.create_sheet("All parts")
    _title(ws, f"Every part quoted — {len(allp)} parts, highest value first", meta, 10)
    ws["A4"] = "Highlighted orange = top 10 by value · blue = bought by 2 or more companies"
    ws["A4"].font = Font(italic=True, size=9, color="6B7078")
    heads = ["Rank", "Part number", "Part / description", "Part family", "Machine", "Units", "Value (KSh)", "Companies", "Invoices", "Bought by"]
    _header(ws, 5, heads, [7, 20, 52, 28, 14, 10, 15, 11, 10, 60])
    for i, p in enumerate(allp, 6):
        vals = [i - 5, p["part_number"] or "", p["label"], p["family"], p["machine"] or "", p["units"], p["value"],
                p["customers"], p["invoices"], ", ".join(p.get("all_buyers") or p["buyers"])]
        for c, v in enumerate(vals, 1):
            ws.cell(row=i, column=c, value=v)
        ws.cell(row=i, column=6).number_format = '#,##0.##'
        ws.cell(row=i, column=7).number_format = KES
        color = TINT if i - 5 <= 10 else (BLUE_TINT if p["customers"] >= 2 else (GREY if i % 2 == 0 else None))
        _fill_row(ws, i, 10, color, bold=i - 5 <= 3)
    last = 5 + len(allp)
    ws.cell(row=last + 1, column=3, value="Total")
    for col in (6, 7):
        L = get_column_letter(col)
        ws.cell(row=last + 1, column=col, value=f"=SUM({L}6:{L}{last})")
    ws.cell(row=last + 1, column=6).number_format = '#,##0.##'
    ws.cell(row=last + 1, column=7).number_format = KES
    _fill_row(ws, last + 1, 10, "E5E7EB", bold=True)
    ws.freeze_panes = "A6"
    ws.auto_filter.ref = f"A5:J{last}"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = "5:5"

    # ── 4. Companies ─────────────────────────────────────────────────────────
    ws = wb.create_sheet("Companies")
    _title(ws, "Which companies buy the most", meta, 11)
    heads = ["Rank", "Company", "Invoices", "Part units", "Parts (KSh)", "Services (KSh)", "Total (KSh)", "Share %", "Last invoice", "Buys mostly", "Could offer"]
    _header(ws, 5, heads, [7, 34, 10, 11, 15, 15, 16, 10, 13, 52, 52])
    for i, c in enumerate(allc, 6):
        vals = [i - 5, c["customer"], c["invoices"], c["units"], c["parts_value"], c["services_value"], c["total_value"],
                c["share_pct"] / 100, c["last_invoice"] or "",
                ", ".join(f["family"] for f in c["top_families"]) or "services only", ", ".join(c["could_offer"])]
        for k, v in enumerate(vals, 1):
            ws.cell(row=i, column=k, value=v)
        for col in (5, 6, 7):
            ws.cell(row=i, column=col).number_format = KES
        ws.cell(row=i, column=4).number_format = '#,##0.##'
        ws.cell(row=i, column=8).number_format = "0.0%"
        _fill_row(ws, i, 11, TINT if i - 5 <= 3 else (GREY if i % 2 == 0 else None), bold=i - 5 <= 3)
    last = 5 + len(allc)
    ws.cell(row=last + 1, column=2, value="Total")
    for col in (3, 4, 5, 6, 7):
        L = get_column_letter(col)
        ws.cell(row=last + 1, column=col, value=f"=SUM({L}6:{L}{last})")
        ws.cell(row=last + 1, column=col).number_format = KES if col >= 5 else '#,##0.##'
    _fill_row(ws, last + 1, 11, "E5E7EB", bold=True)
    ws.freeze_panes = "C6"
    ws.auto_filter.ref = f"A5:K{last}"
    if allc:
        ch = BarChart()
        ch.type, ch.style, ch.grouping, ch.overlap = "bar", 10, "stacked", 100
        ch.title = "Top companies — parts and services (KSh)"
        n = min(last, 15)
        ch.add_data(Reference(ws, min_col=5, max_col=6, min_row=5, max_row=n), titles_from_data=True)
        ch.set_categories(Reference(ws, min_col=2, min_row=6, max_row=n))
        ch.y_axis.delete = False
        ch.x_axis.delete = False
        ch.x_axis.scaling.orientation = "maxMin"
        ch.height, ch.width = 10, 22
        ws.add_chart(ch, f"A{last + 4}")

    # ── 5. Company x family ──────────────────────────────────────────────────
    ws = wb.create_sheet("Company × family")
    fams = grid["families"]
    _title(ws, "Who buys which kind of part (value quoted, KSh)", meta, len(fams) + 1)
    _header(ws, 5, ["Company"] + fams, [34] + [16] * len(fams))
    ws.row_dimensions[5].height = 44
    for i, row in enumerate(grid["rows"], 6):
        ws.cell(row=i, column=1, value=row["customer"]).font = Font(bold=True, color=INK)
        for j, cell in enumerate(row["cells"], 2):
            c = ws.cell(row=i, column=j, value=cell["value"] or None)
            c.number_format = KES
            c.border = BORDER
        ws.cell(row=i, column=1).border = BORDER
    if grid["rows"] and fams:
        rng = f"B6:{get_column_letter(len(fams) + 1)}{5 + len(grid['rows'])}"
        ws.conditional_formatting.add(rng, ColorScaleRule(start_type="num", start_value=0, start_color="FFFFFF",
                                                          end_type="max", end_color="FF3D00"))
    ws.freeze_panes = "B6"

    # ── 5b. Company by company: every part and service each one bought ───────
    buying = data.get("company_buying", [])
    ws = wb.create_sheet("Company by company")
    _title(ws, "What each company buys — most to least", meta, 10)
    _header(ws, 5, ["Company", "Type", "Item", "Part number", "Part family", "Units / hours", "Value (KSh)",
                    "Times quoted", "Last quoted", "Buys"], [30, 10, 46, 16, 28, 12, 15, 11, 13, 14])
    r = 6
    for co in buying:
        name = co["customer"].title() + ("  (no company name on the invoice)" if co["unnamed"] else "")
        ws.cell(row=r, column=1, value=name)
        ws.cell(row=r, column=3, value=f"{co['invoices']} invoice(s), {co['first_date'] or '-'} to {co['last_date'] or '-'}")
        ws.cell(row=r, column=7, value=co["total_value"]).number_format = KES
        _fill_row(ws, r, 10, TINT, bold=True)
        r += 1
        n = len(co["parts"])
        for i, p in enumerate(co["parts"]):
            tag = "MOST" if i == 0 and n > 1 else ("LEAST" if i == n - 1 and n > 1 else "")
            vals = [co["customer"].title(), "Part", p["label"], p["part_number"] or "", p["family"], p["units"], p["value"],
                    p["times"], p["last"] or "", tag]
            for c, v in enumerate(vals, 1):
                ws.cell(row=r, column=c, value=v)
            ws.cell(row=r, column=6).number_format = '#,##0.##'
            ws.cell(row=r, column=7).number_format = KES
            _fill_row(ws, r, 10, TINT2 if tag == "MOST" else (BLUE_TINT if tag == "LEAST" else None), bold=bool(tag))
            r += 1
        for s in co["services"]:
            vals = [co["customer"].title(), "Service", s["label"], "", "", s["hours"], s["value"], s["times"], s["last"] or "", ""]
            for c, v in enumerate(vals, 1):
                ws.cell(row=r, column=c, value=v)
            ws.cell(row=r, column=6).number_format = '#,##0.##'
            ws.cell(row=r, column=7).number_format = KES
            _fill_row(ws, r, 10, GREY)
            r += 1
    ws.freeze_panes = "A6"
    ws.auto_filter.ref = f"A5:J{max(r - 1, 6)}"

    ws = wb.create_sheet("Invoices by company")
    _title(ws, "Proforma invoices and dates, by company", meta, 5)
    _header(ws, 5, ["Company", "Invoice no.", "Date", "Status", "Invoices (company)"], [34, 18, 14, 14, 18])
    r = 6
    for co in buying:
        for inv in co["invoice_list"]:
            for c, v in enumerate([co["customer"].title(), inv["pi_number"] or "", inv["date"] or "", (inv["status"] or "").title(), co["invoices"]], 1):
                ws.cell(row=r, column=c, value=v)
            _fill_row(ws, r, 5, GREY if r % 2 == 0 else None)
            r += 1
    ws.freeze_panes = "A6"
    ws.auto_filter.ref = f"A5:E{max(r - 1, 6)}"

    # ── 6. By month ──────────────────────────────────────────────────────────
    ws = wb.create_sheet("By month")
    _title(ws, "Quoted value over time", meta, 5)
    _header(ws, 5, ["Month", "Parts (KSh)", "Services (KSh)", "Total (KSh)", "Invoices"], [14, 16, 16, 16, 10])
    for i, m in enumerate(data["monthly"], 6):
        ws.cell(row=i, column=1, value=m["month"])
        ws.cell(row=i, column=2, value=m["parts_value"]).number_format = KES
        ws.cell(row=i, column=3, value=m["services_value"]).number_format = KES
        ws.cell(row=i, column=4, value=f"=B{i}+C{i}").number_format = KES
        ws.cell(row=i, column=5, value=m["invoices"])
        _fill_row(ws, i, 5, GREY if i % 2 == 0 else None)
    last = 5 + len(data["monthly"])
    if last >= 6:
        ch = LineChart()
        ch.title, ch.style, ch.height, ch.width = "Quoted value by month (KSh)", 12, 9, 20
        ch.add_data(Reference(ws, min_col=2, max_col=3, min_row=5, max_row=last), titles_from_data=True)
        ch.set_categories(Reference(ws, min_col=1, min_row=6, max_row=last))
        ch.y_axis.delete = False
        ch.x_axis.delete = False
        ws.add_chart(ch, "G5")

    # ── 7. Machines ──────────────────────────────────────────────────────────
    ws = wb.create_sheet("Machines")
    _title(ws, "Which machines need parts", meta, 4)
    _header(ws, 5, ["Machine", "Units", "Value (KSh)", "Companies"], [18, 12, 16, 12])
    for i, m in enumerate(data["machines"], 6):
        for c, v in enumerate([m["machine"], m["units"], m["value"], m["customers"]], 1):
            ws.cell(row=i, column=c, value=v)
        ws.cell(row=i, column=3).number_format = KES
        _fill_row(ws, i, 4, TINT if i == 6 else (GREY if i % 2 == 0 else None), bold=i == 6)

    for sheet in wb.worksheets:
        sheet.sheet_view.showGridLines = False
        sheet.sheet_properties.tabColor = ORANGE if sheet.title in ("All parts", "Summary") else INK

    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


# ─────────────────────────────────────────────────────────────────────────────
# One company: what it buys most and least (Excel + PDF)
# ─────────────────────────────────────────────────────────────────────────────
def _tag(i: int, n: int) -> str:
    return "MOST" if n > 1 and i == 0 else ("LEAST" if n > 1 and i == n - 1 else "")


def render_company_excel(co: dict, meta: dict) -> bytes:
    wb = Workbook()
    name = co["customer"].title()
    ws = wb.active
    ws.title = "Parts bought"
    _title(ws, f"{name} — what it buys, most to least", meta, 8)
    top, low = co["most_bought"], co["least_bought"]
    ws["A4"] = (f"Buys most: {top['label']} ({top['units']:,.0f} units)" if top else "Services only")
    if low:
        ws["A4"] = ws["A4"].value + f"   ·   Buys least: {low['label']} ({low['units']:,.0f} units)"
    ws["A4"].font = Font(bold=True, color=INK)
    ws.merge_cells(start_row=4, start_column=1, end_row=4, end_column=8)
    _header(ws, 5, ["Rank", "Part bought", "Part number", "Part family", "Units", "Value (KSh)", "Times quoted", "Last quoted", "Buys"],
            [7, 46, 16, 28, 10, 15, 12, 14, 12])
    n = len(co["parts"])
    for i, p in enumerate(co["parts"]):
        tag = _tag(i, n)
        for c, v in enumerate([i + 1, p["label"], p["part_number"] or "", p["family"], p["units"], p["value"], p["times"], p["last"] or "", tag], 1):
            ws.cell(row=6 + i, column=c, value=v)
        ws.cell(row=6 + i, column=5).number_format = '#,##0.##'
        ws.cell(row=6 + i, column=6).number_format = KES
        _fill_row(ws, 6 + i, 9, TINT2 if tag == "MOST" else (BLUE_TINT if tag == "LEAST" else None), bold=bool(tag))
    if n:
        end = 5 + n
        ws.cell(row=end + 1, column=2, value="Total").font = Font(bold=True)
        ws.cell(row=end + 1, column=5, value=f"=SUM(E6:E{end})").number_format = '#,##0.##'
        ws.cell(row=end + 1, column=6, value=f"=SUM(F6:F{end})").number_format = KES
        ws.auto_filter.ref = f"A5:I{end}"
    ws.freeze_panes = "A6"

    ws = wb.create_sheet("Services")
    _title(ws, f"{name} — services", meta, 6)
    _header(ws, 5, ["Service", "Hours", "Value (KSh)", "Times", "Last"], [46, 10, 15, 10, 14])
    for i, s in enumerate(co["services"]):
        for c, v in enumerate([s["label"], s["hours"], s["value"], s["times"], s["last"] or ""], 1):
            ws.cell(row=6 + i, column=c, value=v)
        ws.cell(row=6 + i, column=3).number_format = KES
        _fill_row(ws, 6 + i, 5, GREY if i % 2 == 0 else None)

    ws = wb.create_sheet("Invoices")
    _title(ws, f"{name} — proforma invoices", meta, 3)
    _header(ws, 5, ["Invoice no.", "Date", "Status"], [18, 14, 14])
    for i, inv in enumerate(co["invoice_list"]):
        for c, v in enumerate([inv["pi_number"] or "", inv["date"] or "", (inv["status"] or "").title()], 1):
            ws.cell(row=6 + i, column=c, value=v)
        _fill_row(ws, 6 + i, 3, GREY if i % 2 == 0 else None)

    for sheet in wb.worksheets:
        sheet.sheet_view.showGridLines = False
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def render_company_pdf(co: dict, meta: dict) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_RIGHT
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import HRFlowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    from app.analytics.pdf import _esc

    ink, orange = colors.HexColor("#14151a"), colors.HexColor("#ff3d00")
    tint, btint, grey = colors.HexColor("#ffe3d9"), colors.HexColor("#e3ecfe"), colors.HexColor("#f5f6f8")
    line = colors.HexColor("#e6e8eb")
    styles = getSampleStyleSheet()
    cell = ParagraphStyle("c", parent=styles["Normal"], fontSize=8, leading=10.5, textColor=ink, wordWrap="CJK")
    bold = ParagraphStyle("cb", parent=cell, fontName="Helvetica-Bold")
    hdr = ParagraphStyle("h", parent=cell, fontName="Helvetica-Bold", textColor=colors.white)
    num = ParagraphStyle("n", parent=cell, alignment=TA_RIGHT)
    numh = ParagraphStyle("nh", parent=hdr, alignment=TA_RIGHT)
    h2 = ParagraphStyle("h2", parent=styles["Heading2"], fontSize=12, textColor=ink, spaceBefore=10, spaceAfter=3)
    muted = ParagraphStyle("m", parent=styles["Normal"], fontSize=8.5, textColor=colors.HexColor("#6b7078"))

    buf = io.BytesIO()
    name = co["customer"].title()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), topMargin=14 * mm, bottomMargin=14 * mm,
                            leftMargin=13 * mm, rightMargin=13 * mm, title=f"{name} - what it buys")
    W = landscape(A4)[0] - 26 * mm

    def footer(canvas, d):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(colors.HexColor("#8b8f97"))
        canvas.drawString(13 * mm, 8 * mm, f"Printex Engineers · {name} · {meta['scope_label']} · {meta['period_label']}")
        canvas.drawRightString(landscape(A4)[0] - 13 * mm, 8 * mm, f"Page {d.page}")
        canvas.restoreState()

    def table(rows, widths, extra=None):
        t = Table(rows, colWidths=widths, repeatRows=1)
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), ink), ("GRID", (0, 0), (-1, -1), 0.4, line),
                               ("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 3),
                               ("BOTTOMPADDING", (0, 0), (-1, -1), 3)] + (extra or [])))
        return t

    top, low = co["most_bought"], co["least_bought"]
    story = [Paragraph("PRINTEX ENGINEERS", ParagraphStyle("t", parent=styles["Heading1"], fontSize=17, textColor=ink, spaceAfter=0)),
             Paragraph(f"{_esc(name)} — what it buys, most to least",
                       ParagraphStyle("s", parent=styles["Normal"], fontSize=12, textColor=orange, spaceAfter=2)),
             Paragraph(f"{_esc(meta['scope_label'])} · {_esc(meta['period_label'])} · {co['invoices']} invoice(s), "
                       f"{co['first_date'] or '-'} to {co['last_date'] or '-'} · total KSh {co['total_value']:,.0f} "
                       f"(parts {co['parts_value']:,.0f}, services {co['services_value']:,.0f})", muted),
             Spacer(1, 5), HRFlowable(width="100%", thickness=1.2, color=orange), Spacer(1, 6)]
    if top:
        text = f"<b>Buys most:</b> {_esc(top['label'])} ({top['units']:,.0f} units)"
        if low:
            text += f" &nbsp;·&nbsp; <b>Buys least:</b> {_esc(low['label'])} ({low['units']:,.0f} units)"
    else:
        text = "No parts bought, services only."
    story.append(Paragraph(text, ParagraphStyle("k", parent=cell, fontSize=10, leading=14)))

    n = len(co["parts"])
    if n:
        story.append(Paragraph("Parts bought, most to least (by units)", h2))
        rows = [[Paragraph(h, hdr) for h in ("#", "Part bought", "Part number", "Family")] +
                [Paragraph(h, numh) for h in ("Units", "Value (KSh)", "Times")] + [Paragraph("Last quoted", hdr), Paragraph("", hdr)]]
        extra = []
        for i, p in enumerate(co["parts"]):
            tag = _tag(i, n)
            rows.append([Paragraph(str(i + 1), cell), Paragraph(_esc(p["label"]), bold if tag else cell), Paragraph(_esc(p["part_number"] or "—"), cell),
                         Paragraph(_esc(p["family"]), cell), Paragraph(f"{p['units']:,.0f}", num), Paragraph(f"{p['value']:,.0f}", num),
                         Paragraph(str(p["times"]), num), Paragraph(p["last"] or "—", cell), Paragraph(tag, bold)])
            if tag:
                extra.append(("BACKGROUND", (0, i + 1), (-1, i + 1), tint if tag == "MOST" else btint))
        story.append(table(rows, [8 * mm, 80 * mm, 32 * mm, 48 * mm, 18 * mm, 28 * mm, 14 * mm, 24 * mm, W - 252 * mm], extra))
    if co["services"]:
        story.append(Paragraph("Services", h2))
        rows = [[Paragraph("Service", hdr), Paragraph("Hours", numh), Paragraph("Value (KSh)", numh), Paragraph("Times", numh), Paragraph("Last", hdr)]]
        for s in co["services"]:
            rows.append([Paragraph(_esc(s["label"]), cell), Paragraph(f"{s['hours']:,.1f}", num), Paragraph(f"{s['value']:,.0f}", num),
                         Paragraph(str(s["times"]), num), Paragraph(s["last"] or "—", cell)])
        story.append(table(rows, [110 * mm, 22 * mm, 32 * mm, 16 * mm, W - 180 * mm], [("BACKGROUND", (0, 1), (-1, -1), grey)]))
    story.append(Paragraph("Proforma invoices", h2))
    rows = [[Paragraph("Invoice no.", hdr), Paragraph("Date", hdr), Paragraph("Status", hdr)]]
    for inv in co["invoice_list"]:
        rows.append([Paragraph(_esc(inv["pi_number"] or "?"), cell), Paragraph(inv["date"] or "—", cell), Paragraph((inv["status"] or "").title(), cell)])
    story.append(table(rows, [50 * mm, 40 * mm, 40 * mm]))
    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()


# ─────────────────────────────────────────────────────────────────────────────
# PDF
# ─────────────────────────────────────────────────────────────────────────────
def render_demand_pdf(data: dict, meta: dict) -> bytes:
    from reportlab.graphics.charts.barcharts import HorizontalBarChart
    from reportlab.graphics.charts.lineplots import LinePlot
    from reportlab.graphics.shapes import Drawing, String
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_RIGHT
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import (
        HRFlowable, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
    )
    from app.analytics.pdf import _esc

    ink = colors.HexColor("#14151a")
    orange = colors.HexColor("#ff3d00")
    soft = colors.HexColor("#ff9b7a")
    blue = colors.HexColor("#2563eb")
    tint = colors.HexColor("#ffe3d9")
    btint = colors.HexColor("#e3ecfe")
    tint2 = colors.HexColor("#fff3ee")
    grey = colors.HexColor("#f5f6f8")
    line = colors.HexColor("#e6e8eb")

    styles = getSampleStyleSheet()
    cell = ParagraphStyle("c", parent=styles["Normal"], fontSize=7.8, leading=10, textColor=ink, wordWrap="CJK")
    bold = ParagraphStyle("cb", parent=cell, fontName="Helvetica-Bold")
    hdr = ParagraphStyle("h", parent=cell, fontName="Helvetica-Bold", textColor=colors.white)
    num = ParagraphStyle("n", parent=cell, alignment=TA_RIGHT)
    numb = ParagraphStyle("nb", parent=num, fontName="Helvetica-Bold")
    numh = ParagraphStyle("nh", parent=hdr, alignment=TA_RIGHT)
    h1 = ParagraphStyle("h1", parent=styles["Heading1"], fontSize=17, textColor=ink, spaceAfter=0)
    h2 = ParagraphStyle("h2", parent=styles["Heading2"], fontSize=12, textColor=ink, spaceBefore=10, spaceAfter=2)
    muted = ParagraphStyle("m", parent=styles["Normal"], fontSize=8.5, textColor=colors.HexColor("#6b7078"))

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), topMargin=14 * mm, bottomMargin=14 * mm,
                            leftMargin=13 * mm, rightMargin=13 * mm, title="Customer demand report")
    W = landscape(A4)[0] - 26 * mm

    def footer(canvas, d):
        canvas.saveState()
        canvas.setFont("Helvetica", 7.5)
        canvas.setFillColor(colors.HexColor("#8b8f97"))
        canvas.drawString(13 * mm, 8 * mm, f"Printex Engineers · Customer demand · {meta['scope_label']} · {meta['period_label']}")
        canvas.drawRightString(landscape(A4)[0] - 13 * mm, 8 * mm, f"Page {d.page}")
        canvas.restoreState()

    def table(rows, widths, head_rows=1, extra=None):
        t = Table(rows, colWidths=widths, repeatRows=head_rows)
        st = [("BACKGROUND", (0, 0), (-1, head_rows - 1), ink), ("GRID", (0, 0), (-1, -1), 0.4, line),
              ("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
              ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4)]
        st += extra or []
        t.setStyle(TableStyle(st))
        return t

    def bar_chart(labels, series, colors_, width, height, legend=None):
        d = Drawing(width, height)
        c = HorizontalBarChart()
        c.x, c.y, c.width, c.height = 118, 14, width - 150, height - 26
        c.data = series
        c.categoryAxis.categoryNames = [l[:28] for l in labels]
        c.categoryAxis.labels.fontSize = 6.8
        c.categoryAxis.labels.fontName = "Helvetica"
        c.valueAxis.labels.fontName = "Helvetica"
        if len(series) > 1:
            c.categoryAxis.style = "stacked"
        c.categoryAxis.labels.boxAnchor = "e"
        c.categoryAxis.reverseDirection = 1
        c.categoryAxis.strokeColor = line
        c.valueAxis.labels.fontSize = 6.5
        c.valueAxis.labelTextFormat = lambda v: (f"{v/1_000_000:.1f}M" if v >= 1_000_000 else f"{v/1000:.0f}K" if v >= 1000 else f"{v:.0f}")
        c.valueAxis.strokeColor = line
        c.valueAxis.gridStrokeColor = line
        c.valueAxis.visibleGrid = 1
        c.valueAxis.valueMin = 0
        c.barWidth = 7
        c.groupSpacing = 4
        for i, col in enumerate(colors_):
            c.bars[i].fillColor = col
            c.bars[i].strokeColor = None
        if len(series) > 1:
            c.barLabels.fontSize = 0
        d.add(c)
        if legend:
            x = width - 140
            for name, col in legend:
                d.add(String(x, height - 8, "■", fillColor=col, fontSize=8))
                d.add(String(x + 9, height - 8, name, fontSize=7, fillColor=ink))
                x += 55
        return d

    story = []
    t = data["totals"]
    story += [Paragraph("PRINTEX ENGINEERS", h1),
              Paragraph("Customer demand — who buys what", ParagraphStyle("s", parent=styles["Normal"], fontSize=12, textColor=orange, spaceAfter=2)),
              Paragraph(f"{_esc(meta['scope_label'])} · {_esc(meta['period_label'])} · generated {_stamp()} · built from the proforma invoices in the system", muted),
              Spacer(1, 5), HRFlowable(width="100%", thickness=1.2, color=orange), Spacer(1, 8)]

    kpis = [("Companies", f"{t['customers']:,}", f"{t['invoices']:,} invoices"),
            ("Part units quoted", f"{t['part_units']:,.0f}", f"{t['distinct_parts']:,} parts · {t['families']} families"),
            ("Parts value", f"KSh {t['parts_value']:,.0f}", ""), ("Services value", f"KSh {t['services_value']:,.0f}", f"{t['service_hours']:,.0f} hours"),
            ("Total quoted", f"KSh {t['total_value']:,.0f}", "")]
    kp = ParagraphStyle("kp", parent=cell, fontSize=13, leading=16, fontName="Helvetica-Bold")
    kt = Table([[Paragraph(f"<font size=7.5 color='#6b7078'>{a}</font><br/>{_esc(b)}<br/><font size=7 color='#8b8f97'>{_esc(c)}</font>", kp) for a, b, c in kpis]],
               colWidths=[W / 5] * 5)
    kt.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), grey), ("BOX", (0, 0), (-1, -1), 0.4, line),
                            ("INNERGRID", (0, 0), (-1, -1), 2, colors.white), ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    story += [kt, Spacer(1, 6)]

    if data.get("insights"):
        story.append(Paragraph("What stands out", h2))
        for s in data["insights"]:
            story.append(Paragraph("• " + _esc(s), ParagraphStyle("b", parent=cell, fontSize=9, leading=12)))

    fams, comps = data["all"]["families"], data["all"]["customers"]
    story.append(KeepTogether([
        Paragraph("Which kind of part sells most (value quoted)", h2),
        bar_chart([f["family"] for f in fams[:10]], [[f["value"] for f in fams[:10]]], [orange], W - 10, 150)]))
    story.append(PageBreak())
    story.append(KeepTogether([
        Paragraph("Which companies buy the most (parts + services)", h2),
        bar_chart([c["customer"].title() for c in comps[:10]], [[c["parts_value"] for c in comps[:10]], [c["services_value"] for c in comps[:10]]],
                  [orange, blue], W - 10, 170, legend=[("Parts", orange), ("Services", blue)])]))

    months = data["monthly"]
    if len(months) >= 2:
        d = Drawing(W - 10, 130)
        lp = LinePlot()
        lp.x, lp.y, lp.width, lp.height = 44, 22, W - 110, 92
        lp.data = [[(i, m["parts_value"]) for i, m in enumerate(months)], [(i, m["services_value"]) for i, m in enumerate(months)]]
        lp.lines[0].strokeColor, lp.lines[1].strokeColor = orange, blue
        lp.lines[0].strokeWidth = lp.lines[1].strokeWidth = 1.6
        lp.xValueAxis.valueMin, lp.xValueAxis.valueMax, lp.xValueAxis.valueStep = 0, len(months) - 1, 1
        lp.xValueAxis.labelTextFormat = lambda v: months[int(round(v))]["month"] if 0 <= int(round(v)) < len(months) and abs(v - round(v)) < 0.01 else ""
        lp.xValueAxis.labels.fontSize = 6.8
        lp.xValueAxis.labels.fontName = "Helvetica"
        lp.yValueAxis.labels.fontName = "Helvetica"
        lp.yValueAxis.labels.fontSize = 6.5
        lp.yValueAxis.labelTextFormat = lambda v: (f"{v/1_000_000:.1f}M" if v >= 1_000_000 else f"{v/1000:.0f}K" if v >= 1000 else f"{v:.0f}")
        lp.yValueAxis.valueMin = 0
        lp.yValueAxis.visibleGrid = 1
        lp.yValueAxis.gridStrokeColor = line
        d.add(lp)
        d.add(String(W - 150, 118, "■ Parts", fillColor=orange, fontSize=7))
        d.add(String(W - 100, 118, "■ Services", fillColor=blue, fontSize=7))
        story.append(KeepTogether([Paragraph("Quoted value over time", h2), d]))

    # part families table
    story.append(PageBreak())
    story.append(Paragraph("Part families", h2))
    rows = [[Paragraph("#", hdr), Paragraph("Part family", hdr), Paragraph("Units", numh), Paragraph("Value (KSh)", numh),
             Paragraph("Companies", numh), Paragraph("Different parts", numh), Paragraph("Biggest buyer", hdr)]]
    for i, f in enumerate(fams, 1):
        st = bold if i <= 3 else cell
        rows.append([Paragraph(str(i), st), Paragraph(_esc(f["family"]), st), Paragraph(f"{f['units']:,.0f}", num), Paragraph(f"{f['value']:,.0f}", numb if i <= 3 else num),
                     Paragraph(str(f["customers"]), num), Paragraph(str(f["parts"]), num), Paragraph(_esc((f["top_buyer"] or "").title()), cell)])
    story.append(table(rows, [10 * mm, 70 * mm, 22 * mm, 32 * mm, 24 * mm, 28 * mm, W - 186 * mm],
                       extra=[("BACKGROUND", (0, 1), (-1, min(3, len(rows) - 1)), tint)]))

    # full parts list
    allp = data["all"]["parts"]
    story.append(PageBreak())
    story.append(Paragraph(f"Every part quoted — {len(allp)} parts, highest value first", h2))
    story.append(Paragraph("Orange rows: top 10 by value · blue rows: bought by 2 or more companies", muted))
    story.append(Spacer(1, 4))
    rows = [[Paragraph("#", hdr), Paragraph("Part number", hdr), Paragraph("Part / description", hdr), Paragraph("Family", hdr), Paragraph("Machine", hdr),
             Paragraph("Units", numh), Paragraph("Value (KSh)", numh), Paragraph("Cos.", numh), Paragraph("Bought by", hdr)]]
    extra = []
    for i, p in enumerate(allp, 1):
        st = bold if i <= 3 else cell
        rows.append([Paragraph(str(i), st), Paragraph(_esc(p["part_number"] or "—"), cell), Paragraph(_esc(p["label"]), st), Paragraph(_esc(p["family"]), cell),
                     Paragraph(_esc(p["machine"] or "—"), cell), Paragraph(f"{p['units']:,.0f}", num), Paragraph(f"{p['value']:,.0f}", numb if i <= 3 else num),
                     Paragraph(str(p["customers"]), num), Paragraph(_esc(", ".join(b.title() for b in (p.get("all_buyers") or p["buyers"]))), cell)])
        if i <= 10:
            extra.append(("BACKGROUND", (0, i), (-1, i), tint))
        elif p["customers"] >= 2:
            extra.append(("BACKGROUND", (0, i), (-1, i), btint))
    story.append(table(rows, [8 * mm, 27 * mm, 66 * mm, 36 * mm, 17 * mm, 14 * mm, 23 * mm, 10 * mm, W - 201 * mm], extra=extra))

    # companies
    story.append(PageBreak())
    story.append(Paragraph("Companies — what each buys and what to offer next", h2))
    rows = [[Paragraph("#", hdr), Paragraph("Company", hdr), Paragraph("Invoices", numh), Paragraph("Total (KSh)", numh), Paragraph("Share", numh),
             Paragraph("Buys mostly", hdr), Paragraph("Could offer", hdr)]]
    for i, c in enumerate(comps, 1):
        st = bold if i <= 3 else cell
        rows.append([Paragraph(str(i), st), Paragraph(_esc(c["customer"]) + (f"<br/><font size=6.5 color='#8b8f97'>last invoice {c['last_invoice']}</font>" if c["last_invoice"] else ""), st),
                     Paragraph(str(c["invoices"]), num), Paragraph(f"{c['total_value']:,.0f}", numb if i <= 3 else num), Paragraph(f"{c['share_pct']}%", num),
                     Paragraph(_esc(", ".join(f["family"] for f in c["top_families"]) or "services only"), cell), Paragraph(_esc(", ".join(c["could_offer"]) or "—"), cell)])
    story.append(table(rows, [8 * mm, 56 * mm, 16 * mm, 28 * mm, 16 * mm, 70 * mm, W - 194 * mm],
                       extra=[("BACKGROUND", (0, 1), (-1, min(3, len(rows) - 1)), tint)]))

    # heat map (top 8 x 8)
    g = data["grid"]
    if g["rows"]:
        story.append(Spacer(1, 8))
        story.append(KeepTogether([Paragraph("Who buys which kind of part (value quoted, KSh)", h2),
                                   Paragraph("The darker the cell, the more that company buys of that kind of part.", muted)]))
        mx = max((c["value"] for r in g["rows"] for c in r["cells"]), default=0) or 1
        hs = ParagraphStyle("hs", parent=cell, fontSize=6.5, leading=8, fontName="Helvetica-Bold", textColor=colors.white, alignment=1)
        rows = [[Paragraph("Company", hdr)] + [Paragraph(_esc(f), ParagraphStyle("hh", parent=hs)) for f in g["families"]]]
        extra = []
        for ri, r in enumerate(g["rows"], 1):
            row = [Paragraph(_esc(r["customer"].title()), bold)]
            for ci, c in enumerate(r["cells"], 1):
                row.append(Paragraph(f"{c['value']:,.0f}" if c["value"] else "", ParagraphStyle("cc", parent=cell, alignment=1, fontSize=7)))
                if c["value"]:
                    k = (c["value"] / mx) ** 0.5
                    col = colors.Color(1, 1 - 0.78 * k, 1 - 0.82 * k)
                    extra.append(("BACKGROUND", (ci, ri), (ci, ri), col))
            rows.append(row)
        n = len(g["families"])
        first = 40 * mm
        story.append(table(rows, [first] + [(W - first) / max(n, 1)] * n, extra=extra))

    # company by company: what each buys most and least, services, and the invoices with their dates
    buying = data.get("company_buying", [])
    if buying:
        story.append(PageBreak())
        story.append(Paragraph("Company by company — what each one buys most and least", h2))
        story.append(Paragraph("Parts are ranked by units bought. Orange: bought the most · blue: bought the least. "
                               "Services and the proforma invoices (with dates) are listed under each company.", muted))
        story.append(Spacer(1, 4))
        for co in buying:
            name = co["customer"].title() + (" (no company name on the invoice)" if co["unnamed"] else "")
            top, low = co["most_bought"], co["least_bought"]
            summary = (f"<b>Buys most:</b> {_esc(top['label'])} ({top['units']:,.0f} units)" if top else "<b>Parts:</b> none, services only")
            if low:
                summary += f" &nbsp;·&nbsp; <b>Buys least:</b> {_esc(low['label'])} ({low['units']:,.0f} units)"
            head = Table([[Paragraph(f"<b>{_esc(name)}</b><br/><font size=7 color='#6b7078'>{co['invoices']} invoice(s) · "
                                     f"{co['first_date'] or '-'} to {co['last_date'] or '-'}</font>", cell),
                           Paragraph(summary, cell),
                           Paragraph(f"<b>KSh {co['total_value']:,.0f}</b>", num)]],
                         colWidths=[70 * mm, W - 110 * mm, 40 * mm])
            head.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), tint), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                                      ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
            rows = [[Paragraph("Item bought", hdr), Paragraph("Part number", hdr), Paragraph("Family", hdr), Paragraph("Units", numh),
                     Paragraph("Value (KSh)", numh), Paragraph("Times", numh), Paragraph("Last quoted", hdr), Paragraph("", hdr)]]
            extra = []
            n = len(co["parts"])
            for i, p in enumerate(co["parts"], 1):
                tag = "MOST" if i == 1 and n > 1 else ("LEAST" if i == n and n > 1 else "")
                rows.append([Paragraph(_esc(p["label"]), bold if tag else cell), Paragraph(_esc(p["part_number"] or "—"), cell),
                             Paragraph(_esc(p["family"]), cell), Paragraph(f"{p['units']:,.0f}", num), Paragraph(f"{p['value']:,.0f}", num),
                             Paragraph(str(p["times"]), num), Paragraph(p["last"] or "—", cell), Paragraph(tag, bold)])
                if tag:
                    extra.append(("BACKGROUND", (0, i), (-1, i), tint2 if tag == "MOST" else btint))
            for s in co["services"]:
                rows.append([Paragraph(_esc(s["label"]) + " <font size=6.5 color='#6b7078'>(service)</font>", cell), Paragraph("—", cell),
                             Paragraph("Service", cell), Paragraph(f"{s['hours']:,.1f} h", num), Paragraph(f"{s['value']:,.0f}", num),
                             Paragraph(str(s["times"]), num), Paragraph(s["last"] or "—", cell), Paragraph("", cell)])
                extra.append(("BACKGROUND", (0, len(rows) - 1), (-1, len(rows) - 1), grey))
            invs = ", ".join(f"{_esc(i['pi_number'] or '?')} ({i['date'] or 'no date'})" for i in co["invoice_list"])
            block = [head]
            if len(rows) > 1:
                block.append(table(rows, [76 * mm, 30 * mm, 46 * mm, 16 * mm, 26 * mm, 14 * mm, 24 * mm, W - 232 * mm], extra=extra))
            block.append(Paragraph(f"<font size=7 color='#6b7078'>Invoices: {invs}</font>", cell))
            block.append(Spacer(1, 8))
            story += block

    doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return buf.getvalue()
