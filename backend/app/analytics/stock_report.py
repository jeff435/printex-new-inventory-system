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


def _write_parts_sheet(ws, rows: list[dict], show_price: bool):
    headers = ["Status", "Part", "Part number", "SKU", "Category", "On hand", "Reorder at"]
    if show_price:
        headers += ["Price (KES)", "Stock value (KES)"]
    ws.append(headers)
    for c in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=c)
        cell.fill, cell.font, cell.border = _HDR_FILL, Font(color="FFFFFF", bold=True), _BORDER
        cell.alignment = Alignment(horizontal="center", vertical="center")
    for r in rows:
        line = [STATUS_LABEL[r["status"]], r["name"], r["part_number"] or "", r["sku"], r["category"],
                r["quantity_on_hand"], r["reorder_point"]]
        if show_price:
            line += [r["price_kes"] if r["price_kes"] is not None else "",
                     r["stock_value_kes"] if r["stock_value_kes"] is not None else ""]
        ws.append(line)
        row_idx = ws.max_row
        for c in range(1, len(headers) + 1):
            cell = ws.cell(row=row_idx, column=c)
            cell.fill, cell.border = _fill(r["status"]), _BORDER
            cell.font = Font(color=XL_FONT[r["status"]], bold=(c == 1))
            if c >= 6:
                cell.alignment = Alignment(horizontal="right")
            if show_price and c >= 8:
                cell.number_format = "#,##0.00"
    widths = [14, 38, 18, 14, 30, 10, 11] + ([14, 18] if show_price else [])
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = "A2"
    if rows:
        ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{ws.max_row}"


def render_stock_report_excel(rows: list[dict], flt: str, show_price: bool, generated_by: str = "") -> bytes:
    wb = Workbook()
    cnt = counts(rows)
    ws = wb.active
    ws.title = "Summary"
    ws["A1"] = "Printex Engineers — Stock report"
    ws["A1"].font = Font(size=14, bold=True)
    ws["A2"] = f"{FILTER_TITLE[flt]} · generated {datetime.now(NAIROBI).strftime('%d %b %Y %H:%M')} (EAT)" + (f" · {generated_by}" if generated_by else "")
    ws["A2"].font = Font(color="666666")
    ws.append([])
    ws.append(["Status", "Parts", "Share"])
    for c in range(1, 4):
        cell = ws.cell(row=4, column=c)
        cell.fill, cell.font, cell.border = _HDR_FILL, Font(color="FFFFFF", bold=True), _BORDER
    total = cnt["total"] or 1
    for key in ("out_of_stock", "low_stock", "in_stock"):
        ws.append([STATUS_LABEL[key], cnt[key], cnt[key] / total])
        r = ws.max_row
        for c in range(1, 4):
            cell = ws.cell(row=r, column=c)
            cell.fill, cell.font, cell.border = _fill(key), Font(color=XL_FONT[key], bold=True), _BORDER
        ws.cell(row=r, column=3).number_format = "0%"
    ws.append(["Total parts", cnt["total"], 1])
    ws.cell(row=ws.max_row, column=3).number_format = "0%"
    for c in range(1, 4):
        ws.cell(row=ws.max_row, column=c).font = Font(bold=True)
        ws.cell(row=ws.max_row, column=c).border = _BORDER
    ws.append(["Units on hand", cnt["units"]])
    if show_price:
        ws.append(["Stock value (KES)", sum(r["stock_value_kes"] or 0 for r in rows)])
        ws.cell(row=ws.max_row, column=2).number_format = "#,##0.00"
    ws.append([])
    ws.append(["Colour key:  red = out of stock · yellow = low stock · green = in stock"])
    ws.column_dimensions["A"].width = 26
    ws.column_dimensions["B"].width = 14
    ws.column_dimensions["C"].width = 10

    _write_parts_sheet(wb.create_sheet("All parts" if flt == "all" else FILTER_TITLE[flt][:31]), rows, show_price)
    if flt in ("all", "attention"):
        for key, title in (("out_of_stock", "Out of stock"), ("low_stock", "Low stock"), ("in_stock", "In stock")):
            sub = [r for r in rows if r["status"] == key]
            if sub:
                _write_parts_sheet(wb.create_sheet(title), sub, show_price)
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
