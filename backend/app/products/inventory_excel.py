import io
from datetime import datetime, timezone
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

HEADER_FILL = PatternFill(start_color="1F2937", end_color="1F2937", fill_type="solid")
HEADER_FONT = Font(color="FFFFFF", bold=True)

STATUS_FILL = {
    "OUT_OF_STOCK": PatternFill(start_color="FDE2E2", end_color="FDE2E2", fill_type="solid"),
    "LOW_STOCK": PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid"),
    "IN_STOCK": PatternFill(start_color="DCFCE7", end_color="DCFCE7", fill_type="solid"),
}

STATUS_LABEL = {
    "OUT_OF_STOCK": "Out of stock",
    "LOW_STOCK": "Low stock",
    "IN_STOCK": "In stock",
}

# "Part No." is the manufacturer's catalogue number staff reorder against;
# "SKU" is Printex's own internal stock code. The export used to carry only
# the SKU, which made a printed inventory sheet useless for placing an order
# with a supplier.
HEADERS = [
    "SKU", "Part No.", "Product", "Branch", "On Hand", "Reserved",
    "Available", "Reorder Point", "Status",
]


def _write_sheet(ws, rows: list):
    ws.append(HEADERS)
    for col in range(1, len(HEADERS) + 1):
        cell = ws.cell(row=1, column=col)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(horizontal="center")
    ws.freeze_panes = "A2"

    for item in rows:
        status = item.get("stock_status", "")
        available = max(0, item.get("quantity_on_hand", 0) - item.get("quantity_reserved", 0))
        ws.append([
            item.get("sku", ""),
            item.get("part_number", "") or "—",
            item.get("product_name", ""),
            item.get("branch_name", ""),
            item.get("quantity_on_hand", 0),
            item.get("quantity_reserved", 0),
            available,
            item.get("reorder_point", 0),
            STATUS_LABEL.get(status, status),
        ])
        fill = STATUS_FILL.get(status)
        if fill:
            for col in range(1, len(HEADERS) + 1):
                ws.cell(row=ws.max_row, column=col).fill = fill

    widths = (16, 20, 34, 20, 10, 10, 10, 14, 14)
    for i, width in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = width


def render_inventory_excel(all_items: list, low_stock_items: list, out_of_stock_items: list) -> bytes:
    """Builds a workbook for secretaries/directors to analyse stock levels.

    all_items: every inventory row matching the current filters.
    low_stock_items / out_of_stock_items: pre-split subsets for their own
    sheets so a secretary can open straight to what needs attention.
    """
    wb = Workbook()

    ws_summary = wb.active
    ws_summary.title = "Summary"
    ws_summary.append(["Printex Inventory Report"])
    ws_summary["A1"].font = Font(bold=True, size=14)
    ws_summary.append([f"Generated: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')}"])
    ws_summary.append([])
    ws_summary.append(["Metric", "Count"])
    _style_row = ws_summary.max_row
    for col in (1, 2):
        cell = ws_summary.cell(row=_style_row, column=col)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
    ws_summary.append(["Total items in view", len(all_items)])
    ws_summary.append(["Low stock", len(low_stock_items)])
    ws_summary.append(["Out of stock", len(out_of_stock_items)])
    ws_summary.column_dimensions["A"].width = 28
    ws_summary.column_dimensions["B"].width = 16

    ws_all = wb.create_sheet("All Inventory")
    _write_sheet(ws_all, all_items)

    ws_low = wb.create_sheet("Low Stock")
    _write_sheet(ws_low, low_stock_items)

    ws_out = wb.create_sheet("Out of Stock")
    _write_sheet(ws_out, out_of_stock_items)

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def render_inventory_pdf(rows: list) -> bytes:
    """The inventory list as a landscape A4 table, rows tinted by stock status."""
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    def esc(v):
        return str(v if v is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    ink = colors.HexColor("#14151a")
    base = getSampleStyleSheet()["Normal"]
    cell = ParagraphStyle("c", parent=base, fontSize=8, leading=10, textColor=ink, wordWrap="CJK")
    num = ParagraphStyle("n", parent=cell, alignment=2)
    hdr = ParagraphStyle("h", parent=cell, fontName="Helvetica-Bold", textColor=colors.white)
    num_h = ParagraphStyle("nh", parent=hdr, alignment=2)
    tint = {"OUT_OF_STOCK": "#ffd6d6", "LOW_STOCK": "#fff1b8", "IN_STOCK": "#d4f1db"}

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=12 * mm, rightMargin=12 * mm,
                            topMargin=12 * mm, bottomMargin=12 * mm, title="Printex inventory")
    data = [[Paragraph(h, hdr) for h in ("SKU", "Part No.", "Product", "Branch")]
            + [Paragraph(h, num_h) for h in ("On hand", "Reserved", "Reorder at")] + [Paragraph("Status", hdr)]]
    style = [("BACKGROUND", (0, 0), (-1, 0), ink), ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#d0d3d8")),
             ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]
    for i, r in enumerate(rows, start=1):
        status = r.get("stock_status", "")
        data.append([Paragraph(esc(r["sku"]), cell), Paragraph(esc(r["part_number"] or "—"), cell),
                     Paragraph(esc(r["product_name"]), cell), Paragraph(esc(r["branch_name"]), cell),
                     Paragraph(str(r["quantity_on_hand"]), num), Paragraph(str(r["quantity_reserved"]), num),
                     Paragraph(str(r["reorder_point"]), num), Paragraph(STATUS_LABEL.get(status, status), cell)])
        if status in tint:
            style.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor(tint[status])))
    widths = (26, 36, 86, 32, 18, 18, 20, 25)
    scale = (doc.width / mm) / sum(widths)
    table = Table(data, colWidths=[w * scale * mm for w in widths], repeatRows=1)
    table.setStyle(TableStyle(style))
    units = sum(r["quantity_on_hand"] for r in rows)
    doc.build([
        Paragraph("<b>Printex Engineers — Inventory</b>", ParagraphStyle("t", parent=cell, fontSize=16, leading=20)),
        Paragraph(f"{len(rows)} stock lines · {units:,} units · generated {datetime.now(timezone.utc).strftime('%d %b %Y %H:%M UTC')}", cell),
        Spacer(1, 8), table if rows else Paragraph("No parts match these filters.", cell),
    ])
    return buf.getvalue()
