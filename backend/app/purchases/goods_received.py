"""Goods-received record — every time stock came IN, from a purchase order
being received or from a part being booked in directly. It reads the stock
ledger (StockMovement, reason=GOODS_RECEIVED), so there is one source of
truth and a printed copy always matches what the system holds.

`fetch_rows` shapes the rows; `render_pdf` / `render_excel` make the
hard-copy and soft-copy versions staff keep for reference."""
import io
from datetime import datetime, timedelta, timezone
from typing import Optional

from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import HRFlowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.products.models import Product, StockMovement, StockMovementReason
from app.purchases.models import Purchase, Supplier

NAVY = colors.HexColor("#14151a")
LIGHT_GREY = colors.HexColor("#f5f6f8")
BORDER_GREY = colors.HexColor("#e6e8eb")
COMPANY_NAME = "PRINTEX ENGINEERS LIMITED"


def _esc(v) -> str:
    if v is None:
        return ""
    return str(v).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


async def fetch_rows(db: AsyncSession, days: int = 30, branch_id: Optional[str] = None) -> list[dict]:
    q = (
        select(StockMovement, Product, User)
        .join(Product, Product.id == StockMovement.product_id)
        .outerjoin(User, User.id == StockMovement.user_id)
        .where(StockMovement.reason == StockMovementReason.GOODS_RECEIVED)
        .order_by(StockMovement.created_at.desc())
    )
    if days and days > 0:
        q = q.where(StockMovement.created_at >= datetime.now(timezone.utc) - timedelta(days=days))
    if branch_id:
        q = q.where(StockMovement.branch_id == branch_id)
    movements = (await db.execute(q.limit(5000))).all()

    # Purchase-order receipts carry the PO number as their reference —
    # look the suppliers up in one go so the record can say who it came from.
    refs = {m.reference for m, _, _ in movements if m.reference and m.reference.startswith("PO-")}
    suppliers: dict[str, str] = {}
    if refs:
        res = await db.execute(
            select(Purchase.purchase_number, Supplier.name)
            .join(Supplier, Supplier.id == Purchase.supplier_id)
            .where(Purchase.purchase_number.in_(refs))
        )
        suppliers = {num: name for num, name in res.all()}

    rows = []
    for m, p, u in movements:
        rows.append({
            "id": m.id,
            "received_at": m.created_at.isoformat() if m.created_at else None,
            "product_id": p.id,
            "part_number": p.part_number,
            "sku": p.sku,
            "name": p.name,
            "thumbnail_url": p.thumbnail_url,
            "quantity": int(m.quantity_delta),
            "stock_after": int(m.quantity_after),
            "reference": m.reference or "Direct receipt",
            "supplier": suppliers.get(m.reference or ""),
            "received_by": u.full_name if u else None,
            "note": m.note,
        })
    return rows


def _when(iso: Optional[str]) -> str:
    if not iso:
        return "—"
    return datetime.fromisoformat(iso).strftime("%d/%m/%Y %H:%M")


def render_pdf(rows: list[dict], period_label: str) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=landscape(A4),
        leftMargin=14 * mm, rightMargin=14 * mm, topMargin=14 * mm, bottomMargin=14 * mm,
        title="Goods received",
    )
    styles = getSampleStyleSheet()
    small = ParagraphStyle("small", parent=styles["Normal"], fontSize=8.5, leading=11)
    hdr = ParagraphStyle("hdr", parent=small, textColor=colors.white, fontName="Helvetica-Bold")
    num = ParagraphStyle("num", parent=small, alignment=TA_RIGHT)
    num_hdr = ParagraphStyle("num_hdr", parent=hdr, alignment=TA_RIGHT)

    story = [
        Paragraph(f"<b>{_esc(COMPANY_NAME)}</b>", styles["Title"]),
        Paragraph("<b>GOODS RECEIVED</b>", styles["Heading2"]),
        Paragraph(f"{_esc(period_label)} · printed {datetime.now().strftime('%d/%m/%Y %H:%M')}", small),
        Spacer(1, 6),
        HRFlowable(width="100%", thickness=0.75, color=BORDER_GREY),
        Spacer(1, 8),
    ]

    data = [[
        Paragraph("Date", hdr), Paragraph("Part No.", hdr), Paragraph("Description", hdr),
        Paragraph("Qty in", num_hdr), Paragraph("Stock now", num_hdr),
        Paragraph("Reference", hdr), Paragraph("Supplier", hdr), Paragraph("Received by", hdr),
        Paragraph("Checked", hdr),
    ]]
    total = 0
    for r in rows:
        total += r["quantity"]
        data.append([
            Paragraph(_when(r["received_at"]), small),
            Paragraph(_esc(r["part_number"] or r["sku"] or "—"), small),
            Paragraph(_esc(r["name"]), small),
            Paragraph(str(r["quantity"]), num),
            Paragraph(str(r["stock_after"]), num),
            Paragraph(_esc(r["reference"]), small),
            Paragraph(_esc(r["supplier"] or "—"), small),
            Paragraph(_esc(r["received_by"] or "—"), small),
            Paragraph("☐", small),
        ])
    if len(data) == 1:
        data.append([Paragraph("No goods received in this period.", small)] + [""] * 8)

    widths = [28, 28, 70, 16, 18, 34, 34, 30, 14]
    scale = (doc.width / mm) / sum(widths)
    tbl = Table(data, colWidths=[w * scale * mm for w in widths], repeatRows=1)
    tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), NAVY),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, LIGHT_GREY]),
        ("GRID", (0, 0), (-1, -1), 0.5, BORDER_GREY),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
    ]))
    story += [tbl, Spacer(1, 6),
              Paragraph(f"<b>{len(rows)} receipt(s) · {total} unit(s) received</b>", num),
              Spacer(1, 18),
              Paragraph("Checked by: ________________________________", small), Spacer(1, 8),
              Paragraph("Signature and date: ________________________________", small)]
    doc.build(story)
    return buf.getvalue()


def render_excel(rows: list[dict], period_label: str) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Goods received"
    ws["A1"] = "PRINTEX ENGINEERS — GOODS RECEIVED"
    ws["A1"].font = Font(bold=True, size=14, color="14151a")
    ws["A2"] = period_label
    headers = ["Date", "Part No.", "SKU", "Description", "Qty in", "Stock now", "Reference", "Supplier", "Received by", "Note"]
    for i, h in enumerate(headers, start=1):
        c = ws.cell(row=4, column=i, value=h)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="14151a")
    r = 5
    for row in rows:
        vals = [_when(row["received_at"]), row["part_number"] or "", row["sku"] or "", row["name"], row["quantity"],
                row["stock_after"], row["reference"], row["supplier"] or "", row["received_by"] or "", row["note"] or ""]
        for i, v in enumerate(vals, start=1):
            ws.cell(row=r, column=i, value=v)
        r += 1
    ws.cell(row=r + 1, column=4, value="TOTAL UNITS").font = Font(bold=True)
    ws.cell(row=r + 1, column=5, value=sum(x["quantity"] for x in rows)).font = Font(bold=True)
    for i, w in enumerate([18, 16, 16, 42, 8, 10, 22, 22, 20, 30], start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
