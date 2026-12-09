"""Excel (.xlsx) export for a single proforma invoice, via openpyxl."""
import io
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

from app.proforma.pdf import PAYMENT_DETAILS, PAYBILL, TILL
from app.proforma.status_colors import status_colors, status_label

NAVY = "14151A"
GREEN = "2F8F4E"
LIGHT_GREY = "F5F6F8"

thin = Side(style="thin", color="E6E8EB")
BORDER = Border(left=thin, right=thin, top=thin, bottom=thin)


def _kes(cents: int) -> float:
    return round(cents / 100, 2)


def render_proforma_excel(inv) -> bytes:
    """inv: an app.proforma.models.ProformaInvoice with .items loaded."""
    wb = Workbook()
    ws = wb.active
    ws.title = inv.pi_number[:31]

    ws.merge_cells("A1:E1")
    ws["A1"] = "PRINTEX ENGINEERS — PROFORMA INVOICE"
    ws["A1"].font = Font(bold=True, size=14, color=NAVY)

    ws["A3"] = "PI Number:"
    ws["B3"] = inv.pi_number
    ws["A4"] = "Customer:"
    ws["B4"] = inv.customer_name
    ws["A5"] = "Phone:"
    ws["B5"] = inv.customer_phone or "—"
    ws["A6"] = "Email:"
    ws["B6"] = inv.customer_email or "—"
    ws["A7"] = "Address:"
    ws["B7"] = getattr(inv, "customer_address", None) or "—"
    ws["A8"] = "Status:"
    ws["B8"] = status_label(inv)
    strong, _tint = status_colors(inv)
    ws["B8"].fill = PatternFill("solid", fgColor=strong)
    ws["B8"].font = Font(bold=True, color="FFFFFF")
    ws["B8"].alignment = Alignment(horizontal="center")
    ws["A9"] = "Valid until:"
    ws["B9"] = inv.valid_until or "—"
    if getattr(inv, "paid_on", None):
        ws["A10"] = "Paid:"
        ws["B10"] = " · ".join(x for x in (inv.paid_on.strftime("%d/%m/%Y"), inv.payment_method, inv.payment_reference) if x)
    for row in range(3, 11):
        ws[f"A{row}"].font = Font(bold=True, color=NAVY)

    header_row = 12
    parts = [i for i in inv.items if (getattr(i, "kind", None) or "PART") == "PART"]
    services = [i for i in inv.items if getattr(i, "kind", None) == "SERVICE"]
    sections = [(t, rows) for t, rows in (("PARTS QUOTATION", parts), ("SERVICES QUOTATION", services)) if rows]
    headers = ["#", "Part No.", "Description", "Qty", "Unit Price (KES)", "Line Total (KES)"]

    r = header_row
    for title, rows in sections:
        # Each quotation (parts / services) gets its own titled block and total.
        ws.cell(row=r, column=1, value=title).font = Font(bold=True, size=11, color=GREEN)
        r += 1
        for col, head in enumerate(headers, start=1):
            cell = ws.cell(row=r, column=col, value=head)
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor=NAVY)
            cell.alignment = Alignment(horizontal="center")
            cell.border = BORDER
        r += 1
        for idx, it in enumerate(rows, start=1):
            qty = float(it.quantity)
            values = [idx, getattr(it, "part_number", None) or "—", it.description, qty,
                      _kes(it.unit_price_kes), _kes(it.line_total_kes)]
            for col, val in enumerate(values, start=1):
                cell = ws.cell(row=r, column=col, value=val)
                cell.border = BORDER
                if r % 2 == 0:
                    cell.fill = PatternFill("solid", fgColor=LIGHT_GREY)
                if col >= 4:
                    cell.alignment = Alignment(horizontal="right")
                else:
                    # Long descriptions wrap inside the cell instead of spilling
                    # across the columns beside them when the sheet is printed.
                    cell.alignment = Alignment(vertical="top", wrap_text=(col == 3))
            r += 1
        ws.cell(row=r, column=5, value=title.split()[0].title() + " total").font = Font(bold=True, color=NAVY)
        sub = ws.cell(row=r, column=6, value=_kes(sum(i.line_total_kes for i in rows)))
        sub.font = Font(bold=True, color=NAVY)
        sub.alignment = Alignment(horizontal="right")
        r += 2

    totals = [("Subtotal", _kes(inv.subtotal_kes))]
    if inv.discount_kes:
        totals.append((f"Discount ({float(inv.discount_pct):g}%)", -_kes(inv.discount_kes)))
    totals.append(("VAT (16%)", _kes(inv.tax_kes)))
    totals.append(("Total", _kes(inv.total_kes)))

    for label, val in totals:
        ws.cell(row=r, column=5, value=label).font = Font(bold=(label == "Total"), color=NAVY)
        amount_cell = ws.cell(row=r, column=6, value=val)
        amount_cell.alignment = Alignment(horizontal="right")
        if label == "Total":
            amount_cell.font = Font(bold=True, size=12, color=GREEN)
            ws.cell(row=r, column=5).font = Font(bold=True, size=12, color=NAVY)
        r += 1

    if inv.notes:
        r += 1
        ws.cell(row=r, column=1, value="Notes:").font = Font(bold=True, color=NAVY)
        r += 1
        ws.merge_cells(start_row=r, start_column=1, end_row=r, end_column=6)
        ws.cell(row=r, column=1, value=inv.notes)

    # Signature, then payment details — stacked in the same top-to-bottom
    # order as the printed PDF (Received by / Signature and date first,
    # THEN Account Payable To below it), so the Excel download carries the
    # same information as the print/PDF version instead of stopping short.
    r += 2
    ws.cell(row=r, column=1, value="Received by: ________________________________").font = Font(color=NAVY)
    r += 2
    ws.cell(row=r, column=1, value="Signature and date: ________________________________").font = Font(color=NAVY)
    r += 2

    def _payment_block(title: str, details: dict, row: int) -> int:
        ws.cell(row=row, column=1, value=title).font = Font(bold=True, color=NAVY)
        row += 1
        for k, v in details.items():
            ws.cell(row=row, column=1, value=f"{k}:").font = Font(bold=True, color=NAVY)
            ws.cell(row=row, column=2, value=str(v))
            row += 1
        return row + 1

    r = _payment_block("ACCOUNT PAYABLE TO:", PAYMENT_DETAILS, r)
    ws.cell(row=r, column=1, value="OR,").font = Font(bold=True, color=NAVY)
    r += 1
    r = _payment_block("", PAYBILL, r)
    ws.cell(row=r, column=1, value="OR,").font = Font(bold=True, color=NAVY)
    r += 1
    r = _payment_block("", TILL, r)

    widths = [6, 20, 46, 8, 18, 18]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
