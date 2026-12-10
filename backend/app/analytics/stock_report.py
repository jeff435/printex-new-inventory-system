"""
Stock report: one role-aware source of truth for the Analytics page, its
"needs attention / low / out / in stock" lists, and their Excel / PDF exports.

Status rule is the SAME one the Parts catalogue badges use (summed over branches):
    available = max(0, on_hand - reserved)
    out   -> available <= 0
    low   -> available <= reorder point
    in    -> otherwise
so a count here, a badge in the catalogue and a row in an export never disagree.

Money: Product.price_kes is integer minor units; callers pass `show_price` and
rows carry whole shillings (or None). Secretaries never get prices.
"""
import io
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload, joinedload

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.products.models import InventoryItem, Product, StockMovement

NAIROBI = timezone(timedelta(hours=3))  # East Africa Time has no daylight saving

STATUS_ORDER = {"out_of_stock": 0, "low_stock": 1, "in_stock": 2}
STATUS_LABEL = {"out_of_stock": "Out of stock", "low_stock": "Low stock", "in_stock": "In stock"}
FILTERS = {"all", "attention", "low", "out", "in"}
FILTER_TITLE = {
    "all": "All parts", "attention": "Parts needing attention", "low": "Low stock parts",
    "out": "Out of stock parts", "in": "In stock parts",
}

# Excel highlight colours — Excel's own red / yellow / green so they read as expected.
XL_FILL = {"out_of_stock": "FFC7CE", "low_stock": "FFEB9C", "in_stock": "C6EFCE"}
XL_FONT = {"out_of_stock": "9C0006", "low_stock": "7F6000", "in_stock": "006100"}


def _money(cents) -> Decimal:
    return (Decimal(cents or 0) / Decimal(100)).quantize(Decimal("0.01"))


def matches(status: str, flt: str) -> bool:
    return (flt == "all" or (flt == "attention" and status != "in_stock")
            or (flt == "low" and status == "low_stock") or (flt == "out" and status == "out_of_stock")
            or (flt == "in" and status == "in_stock"))


async def build_rows(db: AsyncSession, show_price: bool, branch_id: Optional[str] = None) -> list[dict]:
    """Every part with summed stock and its status, worst first (out, low, in), then A-Z."""
    inv = select(
        InventoryItem.product_id.label("pid"),
        func.coalesce(func.sum(InventoryItem.quantity_on_hand), 0).label("qty"),
        func.coalesce(func.sum(InventoryItem.quantity_reserved), 0).label("reserved"),
        func.coalesce(func.max(InventoryItem.reorder_point), 0).label("rp"),
    ).group_by(InventoryItem.product_id)
    if branch_id:
        inv = inv.where(InventoryItem.branch_id == branch_id)
    inv = inv.subquery()

    q = (select(Product, inv.c.qty, inv.c.reserved, inv.c.rp)
         .outerjoin(inv, inv.c.pid == Product.id)
         .options(joinedload(Product.category)))
    rows = []
    for p, qty, reserved, rp in (await db.execute(q)).all():
        qty, reserved, rp = int(qty or 0), int(reserved or 0), int(rp or 0)
        avail = max(0, qty - reserved)
        status = "out_of_stock" if avail <= 0 else ("low_stock" if avail <= rp else "in_stock")
        price = _money(p.price_kes) if show_price and p.price_kes else None
        cost = _money(p.buying_price_usd) if show_price and p.buying_price_usd else None
        rows.append({
            "product_id": p.id, "name": p.name, "part_number": p.part_number, "sku": p.sku,
            "category": p.category.name if p.category else "Uncategorised",
            "thumbnail_url": p.thumbnail_url, "short_description": getattr(p, "short_description", None),
            "quantity_on_hand": qty, "reorder_point": rp, "status": status,
            # Whether a figure is recorded at all (0 means "not set"). Anyone may
            # know a selling price is missing; buying cost stays privileged.
            "letter": p.register_column, "unit": p.unit,
            "has_price": bool(p.price_kes),
            "has_cost": bool(p.buying_price_usd) if show_price else None,
            "price_kes": float(price) if price is not None else None,
            "stock_value_kes": float(price * qty) if price is not None else None,
            "buying_price_usd": float(cost) if cost is not None else None,
            "stock_cost_usd": float(cost * qty) if cost is not None else None,
        })
    rows.sort(key=lambda r: (STATUS_ORDER[r["status"]], r["category"].lower(), r["name"].lower()))
    return rows


def counts(rows: list[dict]) -> dict:
    c = {"total": len(rows), "in_stock": 0, "low_stock": 0, "out_of_stock": 0, "units": 0}
    for r in rows:
        c[r["status"]] += 1
        c["units"] += r["quantity_on_hand"]
    c["attention"] = c["low_stock"] + c["out_of_stock"]
    # Money totals exist only when prices were included (never for a secretary).
    if any(r.get("stock_value_kes") is not None or r.get("stock_cost_usd") is not None for r in rows):
        c["value_kes"] = round(sum(r.get("stock_value_kes") or 0 for r in rows), 2)
        c["cost_usd"] = round(sum(r.get("stock_cost_usd") or 0 for r in rows), 2)
    return c


# ── movement trend ───────────────────────────────────────────────────────────
RANGES = {"24h", "1m", "2m", "3m", "6m", "1y", "ytd"}


def _month_start(d: datetime, back: int) -> datetime:
    m = d.month - 1 - back
    return d.replace(year=d.year + m // 12, month=m % 12 + 1, day=1, hour=0, minute=0, second=0, microsecond=0)


def _make_buckets(rng: str, now: datetime) -> tuple[str, list[dict], datetime]:
    """(unit, buckets, window_start). Buckets carry their [start, end) in Nairobi time."""
    out: list[dict] = []
    if rng == "24h":
        top = now.replace(minute=0, second=0, microsecond=0)
        for i in range(23, -1, -1):
            s = top - timedelta(hours=i)
            out.append({"start": s, "end": s + timedelta(hours=1), "label": s.strftime("%H"), "long": s.strftime("%a %d %b, %H:00")})
        return "hour", out, out[0]["start"]
    if rng == "1m":
        top = now.replace(hour=0, minute=0, second=0, microsecond=0)
        for i in range(29, -1, -1):
            s = top - timedelta(days=i)
            out.append({"start": s, "end": s + timedelta(days=1), "label": str(s.day), "long": s.strftime("%a %d %b")})
        return "day", out, out[0]["start"]
    if rng in ("2m", "3m"):
        weeks = 9 if rng == "2m" else 13
        top = now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)  # end of today
        for i in range(weeks - 1, -1, -1):
            e = top - timedelta(days=7 * i)
            s = e - timedelta(days=7)
            last = e - timedelta(days=1)
            out.append({"start": s, "end": e, "label": s.strftime("%d %b").lstrip("0"),
                        "long": f"{s.strftime('%d %b')} – {last.strftime('%d %b')}"})
        return "week", out, out[0]["start"]
    if rng == "ytd":
        for m in range(12):
            s = now.replace(month=m + 1, day=1, hour=0, minute=0, second=0, microsecond=0)
            e = s.replace(year=s.year + 1, month=1) if m == 11 else s.replace(month=m + 2)
            out.append({"start": s, "end": e, "label": s.strftime("%b"), "long": s.strftime("%B %Y")})
        return "month", out, out[0]["start"]
    n = 6 if rng == "6m" else 12
    for i in range(n - 1, -1, -1):
        s = _month_start(now, i)
        e = _month_start(now, i - 1) if i else (s.replace(year=s.year + 1, month=1) if s.month == 12 else s.replace(month=s.month + 1))
        out.append({"start": s, "end": e, "label": s.strftime("%b"), "long": s.strftime("%B %Y")})
    return "month", out, out[0]["start"]


async def movement_trend(db: AsyncSession, rng: str, branch_id: Optional[str] = None) -> dict:
    now = datetime.now(NAIROBI)
    unit, buckets, start = _make_buckets(rng, now)
    q = select(StockMovement.created_at, StockMovement.quantity_delta).where(
        StockMovement.created_at >= start.astimezone(timezone.utc))
    if branch_id:
        q = q.where(StockMovement.branch_id == branch_id)
    for b in buckets:
        b["received"] = 0
        b["out"] = 0
    for created, delta in (await db.execute(q.limit(200_000))).all():
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        t = created.astimezone(NAIROBI)
        for b in buckets:
            if b["start"] <= t < b["end"]:
                if delta >= 0:
                    b["received"] += int(delta)
                else:
                    b["out"] += int(-delta)
                break
    return {
        "range": rng, "unit": unit,
        "received": sum(b["received"] for b in buckets), "out": sum(b["out"] for b in buckets),
        "buckets": [{"key": b["start"].isoformat(), "label": b["label"], "long": b["long"],
                     "received": b["received"], "out": b["out"], "net": b["received"] - b["out"]} for b in buckets],
    }


# ── Excel ────────────────────────────────────────────────────────────────────
_HDR_FILL = PatternFill("solid", start_color="14151A", end_color="14151A")
_THIN = Side(style="thin", color="D9D9D9")
_BORDER = Border(left=_THIN, right=_THIN, top=_THIN, bottom=_THIN)


def _fill(status: str) -> PatternFill:
    return PatternFill("solid", start_color=XL_FILL[status], end_color=XL_FILL[status])


# The Excel file mirrors the PDF exactly: the same title and summary line, one
# table with the same columns, and every row tinted by status in the same colours.
_PDF_ROW_BG = {"out_of_stock": "FFD6D6", "low_stock": "FFF1B8", "in_stock": "D4F1DB"}
_PDF_ROW_FG = {"out_of_stock": "9C0006", "low_stock": "7F6000", "in_stock": "006100"}
_INK = "14151A"
_GRID = Side(style="thin", color="D0D3D8")
_GRID_BORDER = Border(left=_GRID, right=_GRID, top=_GRID, bottom=_GRID)


def render_stock_report_excel(rows: list[dict], flt: str, show_price: bool, generated_by: str = "") -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = FILTER_TITLE[flt][:31]
    cnt = counts(rows)

    headers = ["Status", "Part", "Part number", "SKU", "Category", "On hand", "Reorder at"]
    widths = [24, 70, 34, 26, 44, 17, 19]            # same proportions as the PDF table
    if show_price:
        headers += ["Price (KES)", "Value (KES)"]
        widths += [24, 28]
    ncols = len(headers)
    last = get_column_letter(ncols)

    ws["A1"] = "Printex Engineers — Stock report"
    ws["A1"].font = Font(bold=True, size=17, color=_INK)
    ws.merge_cells(f"A1:{last}1")
    ws.row_dimensions[1].height = 26

    summary = (f"{FILTER_TITLE[flt]} · {len(rows)} part{'s' if len(rows) != 1 else ''} · "
               f"{cnt['out_of_stock']} out · {cnt['low_stock']} low · {cnt['in_stock']} in stock · "
               f"generated {datetime.now(NAIROBI).strftime('%d %b %Y %H:%M')}"
               + (f" · {generated_by}" if generated_by else ""))
    ws["A2"] = summary
    ws["A2"].font = Font(size=9, color=_INK)
    ws.merge_cells(f"A2:{last}2")

    head_row = 4
    for c, h in enumerate(headers, start=1):
        cell = ws.cell(row=head_row, column=c, value=h)
        cell.fill = PatternFill("solid", start_color=_INK, end_color=_INK)
        cell.font = Font(bold=True, color="FFFFFF", size=9)
        cell.border = _GRID_BORDER
        cell.alignment = Alignment(horizontal="right" if c >= 6 else "left", vertical="center")
    ws.row_dimensions[head_row].height = 20

    r_idx = head_row
    for r in rows:
        r_idx += 1
        line = [STATUS_LABEL[r["status"]], r["name"], r["part_number"] or "—", r["sku"], r["category"],
                r["quantity_on_hand"], r["reorder_point"]]
        if show_price:
            line += [r["price_kes"] if r["price_kes"] is not None else "—",
                     r["stock_value_kes"] if r["stock_value_kes"] is not None else "—"]
        fill = PatternFill("solid", start_color=_PDF_ROW_BG[r["status"]], end_color=_PDF_ROW_BG[r["status"]])
        for c, v in enumerate(line, start=1):
            cell = ws.cell(row=r_idx, column=c, value=v)
            cell.fill, cell.border = fill, _GRID_BORDER
            cell.font = Font(size=9, bold=(c == 1), color=_PDF_ROW_FG[r["status"]] if c == 1 else _INK)
            cell.alignment = Alignment(horizontal="right" if c >= 6 else "left", vertical="center", wrap_text=(c in (2, 5)))
            if show_price and c >= 8 and isinstance(v, (int, float)):
                cell.number_format = "#,##0.00"
    if not rows:
        ws.cell(row=head_row + 1, column=1, value="No parts in this list.").font = Font(size=9, color=_INK)

    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = round(w * 0.5, 1)
    ws.freeze_panes = ws.cell(row=head_row + 1, column=1)
    if rows:
        ws.auto_filter.ref = f"A{head_row}:{last}{r_idx}"
    # Print the way the PDF is laid out: landscape A4, one page wide, header on every page.
    ws.page_setup.orientation = "landscape"
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = f"{head_row}:{head_row}"
    ws.page_margins.left = ws.page_margins.right = ws.page_margins.top = ws.page_margins.bottom = 0.47

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ── PDF (also used for Print / Save as PDF) ──────────────────────────────────
_PDF_BG = {"out_of_stock": colors.HexColor("#ffd6d6"), "low_stock": colors.HexColor("#fff1b8"), "in_stock": colors.HexColor("#d4f1db")}
_PDF_FG = {"out_of_stock": colors.HexColor("#9c0006"), "low_stock": colors.HexColor("#7f6000"), "in_stock": colors.HexColor("#006100")}


def _esc(v) -> str:
    return str(v if v is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def render_stock_report_pdf(rows: list[dict], flt: str, show_price: bool) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=12 * mm, rightMargin=12 * mm,
                            topMargin=12 * mm, bottomMargin=12 * mm, title=f"Stock report — {FILTER_TITLE[flt]}")
    st = getSampleStyleSheet()
    ink = colors.HexColor("#14151a")
    cell = ParagraphStyle("c", parent=st["Normal"], fontSize=8, leading=10, textColor=ink, wordWrap="CJK")
    hdr = ParagraphStyle("h", parent=cell, fontName="Helvetica-Bold", textColor=colors.white)
    num = ParagraphStyle("n", parent=cell, alignment=2)
    num_h = ParagraphStyle("nh", parent=hdr, alignment=2)
    cnt = counts(rows)
    story = [
        Paragraph("<b>Printex Engineers — Stock report</b>", ParagraphStyle("t", parent=st["Title"], fontSize=17, leading=20, alignment=0, textColor=ink)),
        Paragraph(f"{FILTER_TITLE[flt]} · {len(rows)} part{'s' if len(rows) != 1 else ''} · "
                  f"<font color='#9c0006'><b>{cnt['out_of_stock']} out</b></font> · "
                  f"<font color='#7f6000'><b>{cnt['low_stock']} low</b></font> · "
                  f"<font color='#006100'><b>{cnt['in_stock']} in stock</b></font> · "
                  f"generated {datetime.now(NAIROBI).strftime('%d %b %Y %H:%M')}", ParagraphStyle("s", parent=cell, fontSize=9, leading=12)),
        Spacer(1, 8),
    ]
    head = [Paragraph(x, hdr) for x in ("Status", "Part", "Part number", "SKU", "Category")] + [Paragraph("On hand", num_h), Paragraph("Reorder at", num_h)]
    widths = [24, 70, 34, 26, 44, 17, 19]
    if show_price:
        head += [Paragraph("Price (KES)", num_h), Paragraph("Value (KES)", num_h)]
        widths += [24, 28]
    scale = (doc.width / mm) / sum(widths)
    data = [head]
    style = [("BACKGROUND", (0, 0), (-1, 0), ink), ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#d0d3d8")),
             ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]
    for i, r in enumerate(rows, start=1):
        line = [Paragraph(f"<b><font color='{_PDF_FG[r['status']].hexval().replace('0x', '#')}'>{STATUS_LABEL[r['status']]}</font></b>", cell),
                Paragraph(_esc(r["name"]), cell), Paragraph(_esc(r["part_number"] or "—"), cell), Paragraph(_esc(r["sku"]), cell),
                Paragraph(_esc(r["category"]), cell), Paragraph(str(r["quantity_on_hand"]), num), Paragraph(str(r["reorder_point"]), num)]
        if show_price:
            line += [Paragraph(f"{r['price_kes']:,.2f}" if r["price_kes"] is not None else "—", num),
                     Paragraph(f"{r['stock_value_kes']:,.2f}" if r["stock_value_kes"] is not None else "—", num)]
        data.append(line)
        style.append(("BACKGROUND", (0, i), (-1, i), _PDF_BG[r["status"]]))
    if not rows:
        story.append(Paragraph("No parts in this list.", cell))
    else:
        tbl = Table(data, colWidths=[w * scale * mm for w in widths], repeatRows=1)
        tbl.setStyle(TableStyle(style))
        story.append(tbl)
    doc.build(story)
    return buf.getvalue()
