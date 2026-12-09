"""Register of proforma invoices — one line per invoice — as Excel or PDF, so
a hard copy can be filed and a soft copy kept for tracking. Complements the
per-invoice PDF/Excel; reads the same stored invoices."""
import io
from datetime import datetime
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.enums import TA_RIGHT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from app.proforma.status_colors import STATUS_COLORS, status_colors, status_key, status_label
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

NAVY = colors.HexColor("#14151a")


def _shown_date(inv):
    d = getattr(inv, "invoice_date", None) or getattr(inv, "created_at", None)
    return d.strftime("%a %d %b %Y") if d else "—"


def _status(inv):
    return status_label(inv)


def _kes(cents) -> float:
    return (cents or 0) / 100


def render_register_excel(invoices) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = "Proforma invoices"
    ws["A1"] = "PRINTEX ENGINEERS — PROFORMA INVOICE REGISTER"
    ws["A1"].font = Font(bold=True, size=14, color="14151a")
    ws["A2"] = f"Printed {datetime.now().strftime('%d/%m/%Y %H:%M')} · {len(invoices)} invoice(s)"
    headers = ["Invoice no.", "Date", "Customer", "Status", "Subtotal (KES)", "Discount (KES)", "VAT (KES)", "Total (KES)", "Raised by", "Paid on", "Method", "Reference"]
    for i, h in enumerate(headers, start=1):
        c = ws.cell(row=4, column=i, value=h)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="14151a")
    r = 5
    for inv in invoices:
        vals = [inv.pi_number, _shown_date(inv), inv.customer_name, _status(inv), _kes(inv.subtotal_kes),
                _kes(inv.discount_kes), _kes(inv.tax_kes), _kes(inv.total_kes), inv.created_by.full_name if inv.created_by else "",
                inv.paid_on.strftime("%d/%m/%Y") if getattr(inv, "paid_on", None) else "",
                getattr(inv, "payment_method", None) or "", getattr(inv, "payment_reference", None) or ""]
        strong, tint = status_colors(inv)
        for i, v in enumerate(vals, start=1):
            c = ws.cell(row=r, column=i, value=v)
            c.fill = PatternFill("solid", fgColor=tint)          # whole row tinted by status
        sc = ws.cell(row=r, column=4)                            # status cell in the strong colour
        sc.fill = PatternFill("solid", fgColor=strong)
        sc.font = Font(bold=True, color="FFFFFF")
        r += 1
    ws.cell(row=r + 1, column=7, value="TOTAL").font = Font(bold=True)
    ws.cell(row=r + 1, column=8, value=sum(_kes(i.total_kes) for i in invoices)).font = Font(bold=True)
    # Colour key
    ws.cell(row=r + 3, column=1, value="Colour key").font = Font(bold=True)
    for n, key in enumerate(("draft", "sent", "accepted", "paid", "expired", "void")):
        strong, _ = STATUS_COLORS[key]
        c = ws.cell(row=r + 4 + n, column=1, value=key.title())
        c.fill = PatternFill("solid", fgColor=strong)
        c.font = Font(bold=True, color="FFFFFF")
    for i, w in enumerate([14, 18, 32, 12, 16, 16, 14, 16, 22, 12, 12, 20], start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def render_register_pdf(invoices) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=14 * mm, rightMargin=14 * mm,
                            topMargin=14 * mm, bottomMargin=14 * mm, title="Proforma invoice register")
    st = getSampleStyleSheet()
    small = ParagraphStyle("s", parent=st["Normal"], fontSize=8.5, leading=11)
    hdr = ParagraphStyle("h", parent=small, textColor=colors.white, fontName="Helvetica-Bold")
    num = ParagraphStyle("n", parent=small, alignment=TA_RIGHT)
    numh = ParagraphStyle("nh", parent=hdr, alignment=TA_RIGHT)
    esc = lambda v: str(v or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    story = [Paragraph("<b>PRINTEX ENGINEERS LIMITED</b>", st["Title"]),
             Paragraph("<b>PROFORMA INVOICE REGISTER</b>", st["Heading2"]),
             Paragraph(f"Printed {datetime.now().strftime('%d/%m/%Y %H:%M')} · {len(invoices)} invoice(s)", small),
             Spacer(1, 8)]
    data = [[Paragraph(h, hdr) for h in ("Invoice no.", "Date", "Customer", "Status")] +
            [Paragraph("Total (KES)", numh)] + [Paragraph("Raised by", hdr)]]
    total = 0
    for inv in invoices:
        total += inv.total_kes or 0
        data.append([Paragraph(esc(inv.pi_number), small), Paragraph(_shown_date(inv), small),
                     Paragraph(esc(inv.customer_name), small), Paragraph(f"<font color='white'><b>{_status(inv)}</b></font>", small),
                     Paragraph(f"{_kes(inv.total_kes):,.2f}", num),
                     Paragraph(esc(inv.created_by.full_name if inv.created_by else ""), small)])
    if len(data) == 1:
        data.append([Paragraph("No proforma invoices.", small)] + [""] * 5)
    widths = [26, 36, 78, 24, 32, 40]
    k = (doc.width / mm) / sum(widths)
    tbl = Table(data, colWidths=[w * k * mm for w in widths], repeatRows=1)
    tbl.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), NAVY),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f5f6f8")]),
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#e6e8eb")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    for n, inv in enumerate(invoices, start=1):
        strong, tint = status_colors(inv)
        tbl.setStyle(TableStyle([("BACKGROUND", (0, n), (-1, n), colors.HexColor("#" + tint)),
                                 ("BACKGROUND", (3, n), (3, n), colors.HexColor("#" + strong)),
                                 ("TEXTCOLOR", (3, n), (3, n), colors.white)]))
    story += [tbl, Spacer(1, 6), Paragraph(f"<b>Total quoted: KES {_kes(total):,.2f}</b>", num)]
    doc.build(story)
    return buf.getvalue()
