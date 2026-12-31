"""The messages a website order sends to its customer, step by step, and the receipt documents.

  Steps (kinds):  received -> created -> packaging -> dispatched (sent by bike / ready for pickup)
                  -> delivered (received / collected) -> paid (collected and paid)

  Automatic: an email goes out by itself when an order is received and every time staff move it to the next step
             (if the customer has an email address). Each step is emailed once on its own.
  By hand:   staff can send any step again by email, or open WhatsApp with the same message ready to send.

  GET  /web-orders/email/status          is email connected?
  POST /web-orders/email/test            send a test email
  GET  /web-orders/{id}/messages         what was sent, and the ready-to-send texts
  POST /web-orders/{id}/send             email one step now
  POST /web-orders/{id}/whatsapp-opened  note that staff opened WhatsApp for a step
  POST /web-orders/{id}/payment          confirm the payment was received (cash, M-Pesa, bank, card, other)
  GET  /web-orders/{id}/receipt.pdf      preview / print / download
  GET  /web-orders/{id}/receipt.xlsx     Excel
  POST /public/orders/receipt-email      the customer asks for their receipt to be emailed again
"""
import asyncio
import html as _html
import io
import json
import re
from datetime import datetime, timezone
from typing import Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.deps import require_staff
from app.core.exceptions import AppException, NotFoundError, ValidationError
from app.database import AsyncSessionLocal, get_db
from app.notifications import service as mail

staff_router = APIRouter(prefix="/web-orders", tags=["Order messages"])
public_router = APIRouter(prefix="/public/orders", tags=["Order messages"])

KINDS = ("received", "created", "packaging", "dispatched", "delivered", "paid")
PAY_METHODS = {"cash": "Cash", "mpesa": "M-Pesa", "bank": "Bank transfer", "card": "Card", "other": "Other", "not_paid": "Not paid yet"}
STATUS_KIND = {"new": "received", "created": "created", "contacted": "created", "quoted": "created",
               "packaging": "packaging", "dispatched": "dispatched", "delivered": "delivered", "closed": "delivered"}
COMPANY = "Printex Engineers"
PLACE = "Nairobi, Kenya"
_EMAIL_OK = re.compile(r"^[^@\s]{1,100}@[^@\s]{1,100}\.[^@\s]{2,}$")


def _items(m) -> list:
    raw = m["items"]
    return raw if isinstance(raw, list) else json.loads(raw or "[]")


def _kes(cents) -> str:
    return f"KES {int(cents) / 100:,.2f}"


def _when(value) -> str:
    return value.astimezone(timezone.utc).strftime("%d %b %Y, %H:%M UTC") if value else ""


def _first(name: str) -> str:
    return (name or "").strip().split(" ")[0] or "there"


def _paid(m) -> bool:
    return bool(m.get("paid_at")) and m.get("paid_method") not in (None, "not_paid")


def _pay_line(m) -> str:
    if _paid(m):
        ref = f" (ref {m['paid_note']})" if m.get("paid_note") else ""
        return f"Payment received: {_kes(m['paid_amount'] or 0)} by {PAY_METHODS.get(m['paid_method'], m['paid_method'])}{ref}."
    if m.get("paid_method") == "not_paid":
        return "Payment has not been received yet. Please settle it with us."
    return "Payment is made on delivery or collection (cash, M-Pesa, bank or card). Your products are handed over once the payment is made."


def receipt_token(m) -> str:
    """A signature only Printex can make, so the receipt link works for this order and cannot be guessed."""
    import hashlib
    import hmac
    key = (getattr(settings, "JWT_SECRET", "") or "change-me").encode()
    msg = f"receipt|{m['reference']}|{re.sub(r'[^0-9]', '', m['phone'])[-9:]}".encode()
    return hmac.new(key, msg, hashlib.sha256).hexdigest()[:32]


def receipt_link(m) -> str:
    base = (getattr(settings, "PUBLIC_API_URL", "") or "https://printex-new-inventory-system.onrender.com").rstrip("/")
    return f"{base}/api/v1/public/orders/receipt/{m['reference']}/{receipt_token(m)}.pdf"


def kind_for(m) -> str:
    """The step this order is at, as a message kind (a paid, finished order is 'paid')."""
    k = STATUS_KIND.get(m["status"], "received")
    return "paid" if k == "delivered" and _paid(m) else k


def build(kind: str, m) -> dict:
    """Subject, plain text (also the WhatsApp message) and HTML for one step of one order."""
    bike = m["delivery_method"] == "bike"
    ref, who = m["reference"], _first(m["customer_name"])
    lines = [f"- {i.get('quantity', 1)} x {i.get('name', '')}" + (f" ({i['part_number']})" if i.get("part_number") else "") for i in _items(m)]
    where = (m.get("delivery") or "").strip()
    rider = (m.get("rider_name") or "").strip()
    rphone = (m.get("rider_phone") or "").strip()

    if kind == "received":
        subject, head, badge = f"We received your order {ref}", "We have received your order", "Order received"
        intro = "Thank you for ordering from Printex Engineers. Our team will check the parts and create your order shortly."
    elif kind == "created":
        subject, head, badge = f"Your order {ref} has been created", "Your order has been created", "Order created"
        intro = "Our team has confirmed your order and created it. We will pack it next."
    elif kind == "packaging":
        subject, head, badge = f"We are packing your order {ref}", "We are packaging your order", "Packaging"
        intro = "Your parts are being packed now."
    elif kind == "dispatched":
        if bike:
            subject, head, badge = f"Your order {ref} is on its way", "Your order is on its way by bike", "Sent by bike"
            intro = "Your order has left us." + (f" Your rider is {rider}" + (f", phone {rphone}" if rphone else "") + "." if rider else "")
            if where:
                intro += f" Delivering to: {where}."
        else:
            subject, head, badge = f"Your order {ref} is ready for pickup", "Your order is ready for pickup", "Ready for pickup"
            intro = f"You can collect your order from {COMPANY}, {PLACE}. Please bring your order reference."
    elif kind == "delivered":
        subject, head, badge = (f"Your order {ref} was delivered", "Your order was delivered", "Received") if bike else \
                               (f"Your order {ref} was collected", "Your order was collected", "Collected")
        intro = "Thank you for choosing Printex Engineers."
    else:  # paid
        subject, head, badge = (f"Receipt: order {ref} delivered and paid", "Delivered and paid, thank you", "Received and paid") if bike else \
                               (f"Receipt: order {ref} collected and paid", "Collected and paid, thank you", "Collected and paid")
        intro = "Your order is complete and the payment has been received."

    pay = _pay_line(m)
    text_body = "\n".join([
        f"Hello {who},", "", head + f" ({ref}).", intro, "", "Your order:", *lines, "", pay, "",
        "Open your receipt (PDF):", receipt_link(m), "",
        f"{COMPANY}, {PLACE}",
    ])

    e = _html.escape
    steps = ["Received", "Created", "Packaging", "Sent by bike" if bike else "Ready for pickup", "Received" if bike else "Collected"]
    at = {"received": 0, "created": 1, "packaging": 2, "dispatched": 3, "delivered": 4, "paid": 4}[kind]
    dots = "".join(
        f"<td style='text-align:center;font-size:11px;color:{'#111' if i == at else '#888'};padding:0 2px'>"
        f"<div style='width:22px;height:22px;line-height:22px;margin:0 auto 4px;border-radius:11px;font-weight:bold;color:#fff;"
        f"background:{'#16a34a' if (i < at or (i == at and kind == 'paid')) else '#ff3d00' if i == at else '#d4d4d8'}'>{'&#10003;' if (i < at or (i == at and kind == 'paid')) else i + 1}</div>{e(s)}</td>"
        for i, s in enumerate(steps))
    rows = "".join(
        f"<tr><td style='padding:6px 8px;border-bottom:1px solid #eee'>{e(str(i.get('name', '')))}"
        f"{'<br><span style=color:#888;font-size:12px>' + e(str(i['part_number'])) + '</span>' if i.get('part_number') else ''}</td>"
        f"<td style='padding:6px 8px;border-bottom:1px solid #eee;text-align:right'>{int(i.get('quantity', 1))}</td></tr>" for i in _items(m))
    paid_color = ("#f0fdf4", "#bbf7d0", "#166534") if _paid(m) else ("#fff7ed", "#fed7aa", "#7c2d12")
    html_body = (
        "<div style='font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111'>"
        f"<p style='margin:0;color:#ff3d00;font-weight:bold;letter-spacing:1px;font-size:12px'>{e(COMPANY.upper())}</p>"
        f"<h2 style='margin:4px 0 2px'>{e(head)}</h2>"
        f"<p style='margin:0 0 14px;color:#555'>Order <strong>{e(ref)}</strong> &middot; <span style='background:{'#dcfce7' if kind in ('paid',) else '#ffedd5'};padding:2px 8px;border-radius:10px;font-weight:bold'>{e(badge)}</span></p>"
        f"<table style='width:100%;border-collapse:collapse;margin:0 0 16px'><tr>{dots}</tr></table>"
        f"<p style='font-size:15px'>Hello {e(who)}, {e(intro)}</p>"
        "<table style='width:100%;border-collapse:collapse;margin-top:12px;font-size:14px'>"
        "<tr><th style='text-align:left;padding:6px 8px;border-bottom:2px solid #222'>Part</th>"
        "<th style='text-align:right;padding:6px 8px;border-bottom:2px solid #222'>Qty</th></tr>"
        f"{rows}</table>"
        + (f"<p style='margin:12px 0 0;font-size:14px'><strong>Deliver to:</strong> {e(where)}</p>" if bike and where else "")
        + f"<div style='background:{paid_color[0]};border:1px solid {paid_color[1]};border-radius:10px;padding:12px 14px;margin-top:16px;font-size:14px;color:{paid_color[2]}'>"
        f"<strong>{'Payment received' if _paid(m) else 'Payment'}</strong><br>{e(pay)}</div>"
        f"<p style='margin-top:16px;font-size:14px'>Your receipt is attached as a PDF. <a href='{e(receipt_link(m))}' style='color:#ff3d00;font-weight:bold'>Open the receipt (PDF)</a></p>"
        f"<p style='color:#888;font-size:12px;margin-top:20px'>{e(COMPANY)}, {e(PLACE)}. Quote {e(ref)} when you contact us.</p></div>"
    )
    return {"subject": subject, "text": text_body, "html": html_body, "badge": badge}


# ── Receipt documents ────────────────────────────────────────────────────────────────────────────

def receipt_pdf(m) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm, bottomMargin=16 * mm,
                            title=f"Order {m['reference']}", author=COMPANY)
    ss = getSampleStyleSheet()
    h1 = ParagraphStyle("h1", parent=ss["Title"], fontSize=20, alignment=0, textColor=colors.HexColor("#ff3d00"), spaceAfter=2)
    body = ParagraphStyle("b", parent=ss["BodyText"], fontSize=10, leading=14)
    small = ParagraphStyle("s", parent=body, fontSize=8, textColor=colors.HexColor("#666666"))
    esc = _html.escape
    kind = kind_for(m)
    built = build(kind, m)
    bike = m["delivery_method"] == "bike"
    story = [
        Paragraph(esc(COMPANY), h1), Paragraph(f"{esc(PLACE)}", small), Spacer(1, 6 * mm),
        Paragraph(f"<b>Order {esc(m['reference'])}</b>", ParagraphStyle("t", parent=body, fontSize=14, leading=18)),
        Paragraph(f"Placed {esc(_when(m['created_at']))} &nbsp;|&nbsp; Status: <b>{esc(built['badge'])}</b>", body), Spacer(1, 4 * mm),
    ]
    info = [["Customer", m["customer_name"] + (f" ({m['company']})" if m.get("company") else "")], ["Phone", m["phone"]]]
    if m.get("email"):
        info.append(["Email", m["email"]])
    info.append(["How", "Sent by bike" if bike else "Customer collects"])
    if bike and m.get("delivery"):
        info.append(["Deliver to", m["delivery"]])
    if m.get("delivery_landmark"):
        info.append(["Near", m["delivery_landmark"]])
    if bike and m.get("rider_name"):
        info.append(["Rider", m["rider_name"] + (f", {m['rider_phone']}" if m.get("rider_phone") else "")])
    t = Table([[Paragraph(f"<b>{esc(a)}</b>", body), Paragraph(esc(str(b)), body)] for a, b in info], colWidths=[32 * mm, 140 * mm])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("BOTTOMPADDING", (0, 0), (-1, -1), 2), ("TOPPADDING", (0, 0), (-1, -1), 2)]))
    story += [t, Spacer(1, 6 * mm)]
    data = [["#", "Part", "Part no.", "Qty"]] + [[str(n + 1), Paragraph(esc(str(i.get("name", ""))), body), str(i.get("part_number") or ""), str(int(i.get("quantity", 1)))]
                                                 for n, i in enumerate(_items(m))]
    it = Table(data, colWidths=[10 * mm, 100 * mm, 40 * mm, 20 * mm], repeatRows=1)
    it.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#14151a")), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                            ("FONTSIZE", (0, 0), (-1, -1), 9), ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#cccccc")),
                            ("ALIGN", (3, 0), (3, -1), "RIGHT"), ("VALIGN", (0, 0), (-1, -1), "MIDDLE")]))
    story += [it, Spacer(1, 6 * mm)]
    paid = _paid(m)
    box = Table([[Paragraph(("<b>PAID</b><br/>" if paid else "<b>PAYMENT</b><br/>") + esc(_pay_line(m)) +
                            (f"<br/>Recorded {esc(_when(m['paid_at']))}" if paid and m.get("paid_at") else ""), body)]], colWidths=[172 * mm])
    box.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 1, colors.HexColor("#16a34a" if paid else "#ff3d00")),
                             ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f0fdf4" if paid else "#fff7ed")),
                             ("LEFTPADDING", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    story += [box, Spacer(1, 8 * mm),
              Paragraph("This is an order receipt, not a tax invoice. Printex Engineers confirms availability and issues the priced invoice.", small)]
    doc.build(story)
    return buf.getvalue()


def receipt_xlsx(m) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill

    wb = Workbook()
    ws = wb.active
    ws.title = "Order"
    bold = Font(bold=True)
    ws["A1"], ws["A1"].font = COMPANY, Font(bold=True, size=14, color="FF3D00")
    rows = [
        ("Order", m["reference"]), ("Placed", _when(m["created_at"])), ("Status", build(kind_for(m), m)["badge"]),
        ("Customer", m["customer_name"]), ("Company", m.get("company") or ""), ("Phone", m["phone"]), ("Email", m.get("email") or ""),
        ("How", "Sent by bike" if m["delivery_method"] == "bike" else "Customer collects"), ("Deliver to", m.get("delivery") or ""),
        ("Rider", (m.get("rider_name") or "") + (f", {m['rider_phone']}" if m.get("rider_phone") else "")),
        ("Payment", _pay_line(m)),
    ]
    r = 3
    for a, b in rows:
        ws.cell(r, 1, a).font = bold
        ws.cell(r, 2, b)
        r += 1
    r += 1
    for c, h in enumerate(["#", "Part", "Part number", "Quantity"], 1):
        cell = ws.cell(r, c, h)
        cell.font, cell.fill = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor="14151A")
    for n, i in enumerate(_items(m), 1):
        r += 1
        ws.cell(r, 1, n), ws.cell(r, 2, str(i.get("name", ""))), ws.cell(r, 3, str(i.get("part_number") or "")), ws.cell(r, 4, int(i.get("quantity", 1)))
    for col, w in zip("ABCD", (14, 48, 20, 10)):
        ws.column_dimensions[col].width = w
    ws.column_dimensions["B"].width = 56
    for row in ws.iter_rows(min_row=3, max_row=13):
        row[1].alignment = Alignment(wrap_text=True, vertical="top")
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


# ── Sending and the log ──────────────────────────────────────────────────────────────────────────

def _connected() -> Optional[str]:
    if settings.MAIL_RELAY_URL and settings.MAIL_RELAY_SECRET:
        return "relay"
    if settings.GMAIL_USER and settings.GMAIL_CLIENT_ID and settings.GMAIL_CLIENT_SECRET and settings.GMAIL_REFRESH_TOKEN:
        return "gmail_api"
    if settings.GMAIL_USER and settings.GMAIL_APP_PASSWORD:
        return "smtp"
    if settings.RESEND_API_KEY:
        return "resend"
    return None


async def _log(db: AsyncSession, order_id, kind: str, channel: str, to: Optional[str], ok: bool, by: str, auto: bool) -> None:
    try:
        await db.execute(
            text("INSERT INTO order_messages (order_id, kind, channel, to_addr, ok, by_name, auto) VALUES (:o, :k, :c, :t, :ok, :b, :a)"),
            {"o": order_id, "k": kind, "c": channel, "t": (to or "")[:200], "ok": ok, "b": by[:120], "a": auto})
        await db.commit()
    except ProgrammingError:       # the log table is not there yet: sending still worked
        await db.rollback()


async def send_step_email(db: AsyncSession, m, kind: str, by: str, auto: bool, to: Optional[str] = None) -> dict:
    """Email one step to the customer with the receipt attached. Never raises."""
    address = (to or m.get("email") or "").strip()
    if not address or not _EMAIL_OK.match(address):
        return {"ok": False, "reason": "no_email"}
    if _connected() is None:
        await _log(db, m["id"], kind, "email", address, False, by, auto)
        return {"ok": False, "reason": "not_connected"}
    try:
        built = build(kind, m)
        pdf = await asyncio.to_thread(receipt_pdf, m)
        ok = await mail.send_email(address, built["subject"], built["html"], attachments=[(f"Printex-{m['reference']}.pdf", pdf, "application/pdf")])
    except Exception as exc:  # noqa: BLE001
        print(f"[order-messages] {kind} email for {m['reference']} failed: {type(exc).__name__}")
        ok = False
    await _log(db, m["id"], kind, "email", address, bool(ok), by, auto)
    return {"ok": bool(ok), "reason": None if ok else "failed", "to": address}


async def _order(db: AsyncSession, order_id: str):
    try:
        row = (await db.execute(text("SELECT * FROM web_orders WHERE id = CAST(:id AS uuid)"), {"id": order_id})).first()
    except Exception:  # a malformed id is a 404
        await db.rollback()
        raise NotFoundError("Order")
    if row is None:
        raise NotFoundError("Order")
    return row._mapping


async def _already(db: AsyncSession, order_id, kind: str) -> bool:
    try:
        row = (await db.execute(text("SELECT 1 FROM order_messages WHERE order_id = :o AND kind = :k AND channel = 'email' AND ok = true LIMIT 1"),
                                {"o": order_id, "k": kind})).first()
        return row is not None
    except ProgrammingError:
        await db.rollback()
        return False


async def _auto(order_id: Optional[str], reference: Optional[str], kind: str, by: str) -> None:
    try:
        async with AsyncSessionLocal() as db:
            if reference:
                row = (await db.execute(text("SELECT * FROM web_orders WHERE reference = :r"), {"r": reference})).first()
                if row is None:
                    return
                m = row._mapping
            else:
                m = await _order(db, str(order_id))
            if kind == "delivered" and _paid(m):          # finished and paid: send the full receipt instead
                kind = "paid"
            if not m.get("email") or await _already(db, m["id"], kind):
                return
            await send_step_email(db, m, kind, by, True)
    except Exception as exc:  # noqa: BLE001
        print(f"[order-messages] automatic {kind} email failed: {type(exc).__name__}")


async def auto_send(order_id: str, kind: str, by: str = "Automatic") -> None:
    """Email a step on its own (once per step). Own database session. Never raises."""
    await _auto(order_id, None, kind, by)


async def auto_send_ref(reference: str, kind: str, by: str = "Automatic") -> None:
    await _auto(None, reference, kind, by)


def schedule_auto(order_id: str, kind: str) -> None:
    try:
        asyncio.get_running_loop().create_task(auto_send(str(order_id), kind))
    except RuntimeError:
        pass


# ── Staff endpoints ──────────────────────────────────────────────────────────────────────────────

class SendIn(BaseModel):
    kind: Literal["received", "created", "packaging", "dispatched", "delivered", "paid"]
    to: Optional[str] = Field(None, max_length=200)


class OpenedIn(BaseModel):
    kind: Literal["received", "created", "packaging", "dispatched", "delivered", "paid"]


class PaymentIn(BaseModel):
    amount_kes: float = Field(..., gt=0, le=100_000_000)
    method: Literal["cash", "mpesa", "bank", "card", "other"]
    reference: Optional[str] = Field(None, max_length=120)


class TestIn(BaseModel):
    to: str = Field(..., min_length=5, max_length=200)


def _who(user) -> str:
    return (getattr(user, "full_name", None) or "Staff")[:120]


@staff_router.get("/email/status")
async def email_status(_user=Depends(require_staff)):
    via = _connected()
    return {"connected": via is not None, "via": via, "from": settings.GMAIL_USER or settings.EMAIL_FROM}


@staff_router.post("/email/test")
async def email_test(body: TestIn, _user=Depends(require_staff)):
    if not _EMAIL_OK.match(body.to.strip()):
        raise ValidationError("That email address does not look right.")
    if _connected() is None:
        raise AppException(503, "Email is not connected yet. See the steps shown on the Orders page.", "NOT_CONNECTED")
    ok = await mail.send_email(body.to.strip(), "Printex test email", "<p>This is a test from the Printex system. If you can read it, order emails will reach customers.</p>")
    if not ok:
        raise AppException(502, "The email service refused the message. Check the email settings.", "SEND_FAILED")
    return {"ok": True}


@staff_router.get("/{order_id}/messages")
async def order_messages(order_id: str, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    m = await _order(db, order_id)
    try:
        rows = (await db.execute(text("SELECT kind, channel, to_addr, ok, by_name, auto, at FROM order_messages WHERE order_id = :o ORDER BY at DESC LIMIT 60"),
                                 {"o": m["id"]})).all()
    except ProgrammingError:
        await db.rollback()
        rows = []
    texts = {k: {kk: v for kk, v in build(k, m).items() if kk in ("subject", "text", "badge")} for k in KINDS}
    return {
        "email_connected": _connected() is not None,
        "current": kind_for(m),
        "email": m.get("email"),
        "log": [{"kind": r._mapping["kind"], "channel": r._mapping["channel"], "to": r._mapping["to_addr"], "ok": bool(r._mapping["ok"]),
                 "by": r._mapping["by_name"], "auto": bool(r._mapping["auto"]), "at": r._mapping["at"].isoformat()} for r in rows],
        "texts": texts,
    }


@staff_router.post("/{order_id}/send")
async def send_now(order_id: str, body: SendIn, db: AsyncSession = Depends(get_db), user=Depends(require_staff)):
    m = await _order(db, order_id)
    result = await send_step_email(db, m, body.kind, _who(user), False, body.to)
    if not result["ok"]:
        msg = {"no_email": "This order has no email address. Type one to send to.",
               "not_connected": "Email is not connected yet. See the steps shown on the Orders page."}.get(result["reason"], "The email could not be sent. Try again in a moment.")
        raise AppException(422 if result["reason"] == "no_email" else 503, msg, (result["reason"] or "FAILED").upper())
    return result


@staff_router.post("/{order_id}/whatsapp-opened")
async def whatsapp_opened(order_id: str, body: OpenedIn, db: AsyncSession = Depends(get_db), user=Depends(require_staff)):
    m = await _order(db, order_id)
    await _log(db, m["id"], body.kind, "whatsapp", m["phone"], True, _who(user), False)
    return {"ok": True}


@staff_router.post("/{order_id}/payment")
async def confirm_payment(order_id: str, body: PaymentIn, db: AsyncSession = Depends(get_db), user=Depends(require_staff)):
    """Staff confirm the money was received (the customer may have paid the rider, at the counter, by bank, card or M-Pesa)."""
    m = await _order(db, order_id)
    if m["status"] in ("cancelled",):
        raise AppException(409, "This order was cancelled.", "CANCELLED")
    cents = int(round(body.amount_kes * 100))
    note = " ".join(((body.reference or "").strip() + f" (confirmed by {_who(user)})").split())[:300]
    try:
        await db.execute(
            text("UPDATE web_orders SET paid_amount = :a, paid_method = :m, paid_note = :n, paid_at = now(), updated_at = now() WHERE id = :id"),
            {"a": cents, "m": body.method, "n": note, "id": m["id"]})
        await db.commit()
    except ProgrammingError:
        await db.rollback()
        raise AppException(503, "The system is still updating. Try again in a minute.", "UPDATING")
    fresh = await _order(db, order_id)
    result = None
    if fresh["status"] in ("delivered", "closed"):      # the order is finished: this is the "collected and paid" receipt
        result = await send_step_email(db, fresh, "paid", _who(user), False)
    return {"ok": True, "email": result}


def _file(m, kind: str, data: bytes, media: str, ext: str, download: bool) -> Response:
    disp = "attachment" if download else "inline"
    return Response(content=data, media_type=media, headers={"Content-Disposition": f'{disp}; filename="Printex-{m["reference"]}.{ext}"', "Cache-Control": "no-store"})


@staff_router.get("/{order_id}/receipt.pdf")
async def receipt_pdf_file(order_id: str, download: bool = False, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    m = await _order(db, order_id)
    return _file(m, "pdf", await asyncio.to_thread(receipt_pdf, m), "application/pdf", "pdf", download)


@staff_router.get("/{order_id}/receipt.xlsx")
async def receipt_xlsx_file(order_id: str, db: AsyncSession = Depends(get_db), _user=Depends(require_staff)):
    m = await _order(db, order_id)
    return _file(m, "xlsx", await asyncio.to_thread(receipt_xlsx, m), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx", True)


# ── The customer asks for their receipt again ────────────────────────────────────────────────────

class ReceiptAsk(BaseModel):
    reference: str = Field(..., min_length=6, max_length=30)
    phone: str = Field(..., min_length=7, max_length=30)


@public_router.get("/receipt/{reference}/{token}.pdf")
async def receipt_public(reference: str, token: str, db: AsyncSession = Depends(get_db)):
    """The link in the WhatsApp message and the email: opens the receipt PDF straight in the browser."""
    import hmac
    row = (await db.execute(text("SELECT * FROM web_orders WHERE reference = :r"), {"r": reference.strip().upper()[:30]})).first()
    if row is None or not hmac.compare_digest(token, receipt_token(row._mapping)):
        raise NotFoundError("Receipt")
    m = row._mapping
    return Response(content=await asyncio.to_thread(receipt_pdf, m), media_type="application/pdf",
                    headers={"Content-Disposition": f'inline; filename="Printex-{m["reference"]}.pdf"', "Cache-Control": "no-store"})


@public_router.post("/receipt-email")
async def receipt_email(body: ReceiptAsk, db: AsyncSession = Depends(get_db)):
    """Needs the reference AND the phone number used, like order tracking. At most 3 a day per order."""
    row = (await db.execute(text("SELECT * FROM web_orders WHERE reference = :r"), {"r": body.reference.strip().upper()[:30]})).first()
    tail = re.sub(r"\D", "", body.phone)[-9:]
    if row is None or len(tail) < 7 or re.sub(r"\D", "", row._mapping["phone"])[-9:] != tail:
        raise NotFoundError("Order")
    m = row._mapping
    if not m.get("email"):
        raise AppException(422, "There is no email address on this order. Please call us and we will send it another way.", "NO_EMAIL")
    try:
        sent = (await db.execute(text("SELECT count(*) FROM order_messages WHERE order_id = :o AND by_name = 'Customer' AND at > now() - interval '1 day'"),
                                 {"o": m["id"]})).scalar() or 0
    except ProgrammingError:
        await db.rollback()
        sent = 0
    if sent >= 3:
        raise AppException(429, "We already emailed this receipt a few times today. Please check your inbox and spam folder.", "RATE_LIMITED")
    result = await send_step_email(db, m, kind_for(m), "Customer", False)
    if not result["ok"]:
        raise AppException(503, "We could not send the email just now. Please try again later.", "SEND_FAILED")
    return {"ok": True}
