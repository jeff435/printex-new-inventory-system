"""
Loans and savings across the months, built from the payrolls already saved.

Each month's payroll holds what was deducted from a person for their loan and
for their savings, so this adds those up per person and per month. Months that
have been finalised count as done; months still in draft are shown as pending.
No loan amount or balance is stored anywhere, so this is what was deducted, not
what is still owed. Money is KSh cents.
"""
import io
from datetime import date

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.payroll.exports import DRAFT, GRID, INK, _esc, _n, _styles, month_label

KINDS = {"loan": "Loans", "savings": "Savings", "advance": "Advances"}
SHOWN = 12  # months across the page of the PDF; earlier ones are added into one column


def short_label(period: str) -> str:
    y, m = period.split("-")
    return date(int(y), int(m), 1).strftime("%b %Y")


def build_ledger(kind: str, rows: list[dict], status: dict[str, str]) -> dict:
    """rows: one dict per person per saved month (employee_id, name, phone,
    period, amount). status: each saved month's 'draft' or 'final'. Only people
    with something deducted are kept, biggest total first."""
    periods = sorted(status)
    people: dict[str, dict] = {}
    for r in rows:
        p = people.setdefault(r["employee_id"], {"employee_id": r["employee_id"], "name": r["name"],
                                                 "phone": r["phone"], "months": {}})
        p["months"][r["period"]] = r["amount"]
    newest = periods[-1] if periods else None
    by_month = {per: 0 for per in periods}
    kept = []
    for p in people.values():
        final = sum(a for per, a in p["months"].items() if status[per] == "final")
        draft = sum(a for per, a in p["months"].items() if status[per] != "final")
        if final + draft <= 0:
            continue
        paying = sorted(per for per, a in p["months"].items() if a > 0)
        p.update(final=final, draft=draft, total=final + draft, active_months=len(paying),
                 first=paying[0], last=paying[-1], latest=p["months"].get(newest, 0) if newest else 0)
        for per, a in p["months"].items():
            by_month[per] += a
        kept.append(p)
    kept.sort(key=lambda p: (-p["total"], p["name"].lower()))
    totals = {"final": sum(p["final"] for p in kept), "draft": sum(p["draft"] for p in kept),
              "total": sum(p["total"] for p in kept), "people": len(kept),
              "paying_now": sum(1 for p in kept if p["latest"] > 0), "newest": newest}
    return {"kind": kind, "periods": [{"period": per, "status": status[per]} for per in periods],
            "people": kept, "by_month": by_month, "totals": totals}


def _note(ledger: dict) -> str:
    what = {"loan": "deducted for loan repayment", "advance": "deducted as salary advance"}.get(ledger["kind"], "deducted for savings")
    return (f"Amounts {what}, taken from each month's payroll. Finalised months are counted as done; "
            "months still in draft are marked draft and counted as pending.")


# ── PDF ──────────────────────────────────────────────────────────────

def render_pdf(ledger: dict, who: dict | None) -> bytes:
    """Everyone, month by month (landscape), or one person's statement."""
    name = KINDS[ledger["kind"]] + (f" - {ledger['scope']}" if ledger.get("scope") else "")
    buf = io.BytesIO()
    page = A4 if who else landscape(A4)
    doc = SimpleDocTemplate(buf, pagesize=page, leftMargin=9 * mm, rightMargin=9 * mm, topMargin=9 * mm,
                            bottomMargin=8 * mm, title=f"{name} - {who['name'] if who else 'all staff'}")
    cell, num, hdr, num_h = _styles(8)
    mid_h = ParagraphStyle("lh", parent=hdr, alignment=TA_CENTER, fontSize=7.5, leading=9)
    bold = ParagraphStyle("lb", parent=cell, fontName="Helvetica-Bold")
    bold_n = ParagraphStyle("lbn", parent=num, fontName="Helvetica-Bold", alignment=TA_RIGHT)
    title = ParagraphStyle("lt", parent=cell, fontName="Helvetica-Bold", fontSize=14, leading=18)
    note = ParagraphStyle("ls", parent=cell, fontSize=8.5, leading=12)
    status = {p["period"]: p["status"] for p in ledger["periods"]}
    pending = any(s != "final" for s in status.values())
    t = ledger["totals"]
    base = [("BACKGROUND", (0, 0), (-1, 0), INK), ("GRID", (0, 0), (-1, -1), 0.4, GRID),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"), ("LEFTPADDING", (0, 0), (-1, -1), 3),
            ("RIGHTPADDING", (0, 0), (-1, -1), 3), ("TOPPADDING", (0, 0), (-1, -1), 2),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]
    total_fill = ("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#e4f9ef"))
    story = []

    if who:
        months = sorted(who["months"])
        data = [[Paragraph(x, mid_h) for x in ("Month", "Status", "Amount (KSh)", "Running total (KSh)")]]
        run = 0
        for per in months:
            run += who["months"][per]
            data.append([Paragraph(month_label(per), cell),
                         Paragraph("Finalised" if status[per] == "final" else "Draft", cell),
                         Paragraph(_n(who["months"][per]), num), Paragraph(_n(run), num)])
        data.append([Paragraph("TOTAL", bold), "", Paragraph(_n(who["total"]), bold_n), Paragraph(_n(who["total"]), bold_n)])
        table = Table(data, colWidths=[48 * mm, 36 * mm, 50 * mm, doc.width - 134 * mm], repeatRows=1)
        table.setStyle(TableStyle(base + [total_fill]))
        phone = f" · {_esc(who['phone'])}" if who.get("phone") else ""
        story += [Paragraph(f"Printex Engineers - {name}", title),
                  Paragraph(f"<b>{_esc(who['name'])}</b>{phone}", note),
                  Paragraph(_note(ledger), note), Spacer(1, 6),
                  Paragraph(f"Counted as done (finalised): <b>KSh {_n(who['final'], dash=False)}</b> · "
                            f"Pending (draft): <b>KSh {_n(who['draft'], dash=False)}</b> · "
                            f"Months with a deduction: <b>{who['active_months']}</b>", note),
                  Spacer(1, 6), table]
        if pending:
            story += [Spacer(1, 4), Paragraph(DRAFT + " - some months above are still drafts.", note)]
        doc.build(story)
        return buf.getvalue()

    pers = [p["period"] for p in ledger["periods"]]
    shown, earlier = pers[-SHOWN:], pers[:-SHOWN]

    def head(per):
        return Paragraph(short_label(per) + ("" if status[per] == "final" else "<br/>draft"), mid_h)

    columns = ["Name"] + shown + (["Earlier"] if earlier else []) + ["Total"]
    data = [[Paragraph("Name", hdr)] + [head(per) for per in shown] + ([Paragraph("Earlier", mid_h)] if earlier else [])
            + [Paragraph("Total", mid_h)]]
    for p in ledger["people"]:
        line = [Paragraph(_esc(p["name"]), cell)] + [Paragraph(_n(p["months"].get(per, 0)), num) for per in shown]
        if earlier:
            line.append(Paragraph(_n(sum(p["months"].get(per, 0) for per in earlier)), num))
        data.append(line + [Paragraph(_n(p["total"]), bold_n)])
    foot = [Paragraph("TOTAL", bold)] + [Paragraph(_n(ledger["by_month"][per]), bold_n) for per in shown]
    if earlier:
        foot.append(Paragraph(_n(sum(ledger["by_month"][per] for per in earlier)), bold_n))
    data.append(foot + [Paragraph(_n(t["total"]), bold_n)])
    first = 46 * mm
    table = Table(data, colWidths=[first] + [(doc.width - first) / (len(columns) - 1)] * (len(columns) - 1), repeatRows=1)
    table.setStyle(TableStyle(base + [total_fill]))
    story += [Paragraph(f"Printex Engineers - {name}", title),
              Paragraph(f"{len(ledger['people'])} people · {len(pers)} saved months"
                        + (f" · <b>{DRAFT}</b>" if pending else ""), note),
              Paragraph(_note(ledger), note), Spacer(1, 6),
              Paragraph(f"Counted as done (finalised): <b>KSh {_n(t['final'], dash=False)}</b> · "
                        f"Pending (draft): <b>KSh {_n(t['draft'], dash=False)}</b> · "
                        f"Total: <b>KSh {_n(t['total'], dash=False)}</b> · "
                        f"Deducting in the newest month: <b>{t['paying_now']}</b>", note),
              Spacer(1, 6), table]
    if not ledger["people"]:
        story.append(Paragraph(f"Nothing has been deducted for {name.lower()} in any saved payroll yet.", note))
    doc.build(story)
    return buf.getvalue()


# ── Excel ────────────────────────────────────────────────────────────

_SIDE = Side(style="thin", color="BFBFBF")
_BORDER = Border(left=_SIDE, right=_SIDE, top=_SIDE, bottom=_SIDE)
_HEAD = PatternFill("solid", start_color="14151A", end_color="14151A")
_GREEN = PatternFill("solid", start_color="E4F9EF", end_color="E4F9EF")
_MONEY = '#,##0.00;-#,##0.00;"-"'


def _head(ws, row: int, labels: list[str]) -> None:
    for col, label in enumerate(labels, start=1):
        c = ws.cell(row=row, column=col, value=label)
        c.font, c.fill, c.border = Font(bold=True, color="FFFFFF"), _HEAD, _BORDER
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)


def _page(ws, repeat: str) -> None:
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = repeat


def render_excel(ledger: dict, who: dict | None) -> bytes:
    """Everyone as a month-by-month table with live totals, or one person's
    statement with a running total."""
    name = KINDS[ledger["kind"]] + (f" - {ledger['scope']}" if ledger.get("scope") else "")
    status = {p["period"]: p["status"] for p in ledger["periods"]}
    wb = Workbook()
    ws = wb.active

    if who:
        ws.title = "Statement"
        ws["A1"] = f"Printex Engineers - {name} statement"
        ws["A1"].font = Font(bold=True, size=13)
        ws["A2"] = who["name"]
        ws["A2"].data_type = "s"  # a name is text even if it begins with "="
        ws["A2"].font = Font(bold=True, size=12)
        _head(ws, 4, ["Month", "Status", "Amount (KSh)", "Running total (KSh)"])
        months = sorted(who["months"])
        first, last = 5, 4 + len(months)
        for n, per in enumerate(months, start=first):
            values = [month_label(per), "Finalised" if status[per] == "final" else "Draft",
                      who["months"][per] / 100, f"=SUM($C${first}:C{n})"]
            for col, value in enumerate(values, start=1):
                c = ws.cell(row=n, column=col, value=value)
                c.border = _BORDER
                c.alignment = Alignment(horizontal="left" if col < 3 else "right", vertical="center")
                if col > 2:
                    c.number_format = _MONEY
        total = last + 1
        ws.cell(row=total, column=1, value="TOTAL")
        ws.cell(row=total, column=3, value=f"=SUM(C{first}:C{last})")
        for col in range(1, 5):
            c = ws.cell(row=total, column=col)
            c.font, c.fill, c.border = Font(bold=True), _GREEN, _BORDER
            if col == 3:
                c.number_format = _MONEY
        for i, (label, word) in enumerate((("Counted as done (finalised)", "Finalised"), ("Pending (draft)", "Draft")), start=total + 2):
            ws.cell(row=i, column=1, value=label)
            c = ws.cell(row=i, column=3, value=f'=SUMIF(B{first}:B{last},"{word}",C{first}:C{last})')
            c.font, c.number_format = Font(bold=True), _MONEY
        for letter, width in zip("ABCD", (24, 14, 18, 20)):
            ws.column_dimensions[letter].width = width
        ws.freeze_panes = "A5"
        _page(ws, "4:4")
    else:
        ws.title = name
        ws["A1"] = f"Printex Engineers - {name} by month (KSh)"
        ws["A1"].font = Font(bold=True, size=13)
        pers = [p["period"] for p in ledger["periods"]]
        _head(ws, 3, ["Name"] + [short_label(per) + ("" if status[per] == "final" else " (draft)") for per in pers] + ["Total"])
        first = 4
        people = ledger["people"]
        last = first + len(people) - 1
        end = get_column_letter(len(pers) + 1)
        for n, p in enumerate(people, start=first):
            values = [p["name"]] + [p["months"].get(per, 0) / 100 for per in pers] + [f"=SUM(B{n}:{end}{n})"]
            for col, value in enumerate(values, start=1):
                c = ws.cell(row=n, column=col, value=value)
                c.border = _BORDER
                if col > 1:
                    c.number_format = _MONEY
                    c.alignment = Alignment(horizontal="right", vertical="center")
            ws.cell(row=n, column=1).data_type = "s"
        total = last + 1
        ws.cell(row=total, column=1, value="TOTAL")
        for col in range(2, len(pers) + 3):
            letter = get_column_letter(col)
            ws.cell(row=total, column=col, value=f"=SUM({letter}{first}:{letter}{last})" if people else 0)
        for col in range(1, len(pers) + 3):
            c = ws.cell(row=total, column=col)
            c.font, c.fill, c.border = Font(bold=True), _GREEN, _BORDER
            if col > 1:
                c.number_format = _MONEY
        ws.column_dimensions["A"].width = 28
        for col in range(2, len(pers) + 3):
            ws.column_dimensions[get_column_letter(col)].width = 13
        ws.freeze_panes = "B4"
        _page(ws, "3:3")

        # One line per person: how long it has run and where it stands.
        sm = wb.create_sheet("Summary")
        sm["A1"] = f"Printex Engineers - {name} summary (KSh)"
        sm["A1"].font = Font(bold=True, size=13)
        _head(sm, 3, ["Name", "Phone", "Months deducted", "First month", "Last month",
                      "Counted as done", "Pending (draft)", "Total", "Newest month"])
        for n, p in enumerate(people, start=4):
            values = [p["name"], p["phone"] or "", p["active_months"], short_label(p["first"]), short_label(p["last"]),
                      p["final"] / 100, p["draft"] / 100, p["total"] / 100, p["latest"] / 100]
            for col, value in enumerate(values, start=1):
                c = sm.cell(row=n, column=col, value=value)
                c.border = _BORDER
                if col >= 6:
                    c.number_format = _MONEY
            sm.cell(row=n, column=1).data_type = "s"
            sm.cell(row=n, column=2).data_type = "s"
        for letter, width in zip("ABCDEFGHI", (28, 16, 16, 13, 13, 16, 16, 14, 14)):
            sm.column_dimensions[letter].width = width
        _page(sm, "3:3")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
