"""PDF of the parts still missing a selling price, buying price or part number.
Mirrors the filters of the list on the Inventory page (MissingDetails.tsx)."""
import io

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

TITLES = {"price": "Parts with no selling price", "cost": "Parts with no buying price",
          "part_number": "Parts with no part number"}


def _is_missing(r: dict, field: str) -> bool:
    if field == "part_number":
        return not (r["part_number"] or "").strip()
    return not r["has_price" if field == "price" else "has_cost"]


def select_missing(rows: list[dict], field: str, in_stock: bool, category: str | None, search: str) -> list[dict]:
    q = (search or "").strip().lower()
    out = [r for r in rows if _is_missing(r, field)
           and (not category or r["category"] == category)
           and (not in_stock or r["quantity_on_hand"] > 0)
           and (not q or q in f"{r['name']} {r['sku']} {r['part_number'] or ''}".lower())]
    out.sort(key=lambda r: (-r["quantity_on_hand"], r["name"].lower()))
    return out


def _esc(v) -> str:
    return str(v if v is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def render(rows: list[dict], field: str, show_price: bool, category: str | None = None) -> bytes:
    buf = io.BytesIO()
    ink = colors.HexColor("#14151a")
    base = getSampleStyleSheet()["Normal"]
    cell = ParagraphStyle("c", parent=base, fontSize=8, leading=10, textColor=ink, wordWrap="CJK")
    num = ParagraphStyle("n", parent=cell, alignment=2)
    hdr = ParagraphStyle("h", parent=cell, fontName="Helvetica-Bold", textColor=colors.white)
    num_h = ParagraphStyle("nh", parent=hdr, alignment=2)
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=12 * mm, rightMargin=12 * mm,
                            topMargin=12 * mm, bottomMargin=12 * mm, title=TITLES[field])
    head = [Paragraph(h, hdr) for h in ("Part", "SKU", "Part number", "Category")] + [Paragraph("On hand", num_h)]
    widths = [80, 28, 36, 52, 18]
    if show_price:
        head += [Paragraph("Selling (KSh)", num_h), Paragraph("Buying (USD)", num_h)]
        widths += [24, 24]
    data = [head]
    for r in rows:
        line = [Paragraph(_esc(r["name"]), cell), Paragraph(_esc(r["sku"]), cell),
                Paragraph(_esc(r["part_number"] or "not set"), cell), Paragraph(_esc(r["category"]), cell),
                Paragraph(str(r["quantity_on_hand"]), num)]
        if show_price:
            line += [Paragraph(f"{r['price_kes']:,.2f}" if r["price_kes"] is not None else "not set", num),
                     Paragraph(f"${r['buying_price_usd']:,.2f}" if r["buying_price_usd"] is not None else "not set", num)]
        data.append(line)
    scale = (doc.width / mm) / sum(widths)
    table = Table(data, colWidths=[w * scale * mm for w in widths], repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), ink), ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#d0d3d8")),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f5f6f8")]),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    where = f" in {_esc(category)}" if category else ""
    doc.build([
        Paragraph(f"<b>Printex Engineers — {TITLES[field]}</b>", ParagraphStyle("t", parent=cell, fontSize=15, leading=19)),
        Paragraph(f"{len(rows)} part{'s' if len(rows) != 1 else ''}{where} · most stock first", cell),
        Spacer(1, 8), table if rows else Paragraph("No parts here.", cell),
    ])
    return buf.getvalue()
