import httpx
import random
import string
from datetime import datetime, timedelta, timezone

from app.config import settings


def generate_otp(length: int = 6) -> str:
    return "".join(random.choices(string.digits, k=length))


def otp_expiry(minutes: int = 10) -> str:
    return (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat()


async def send_sms(phone: str, message: str) -> bool:
    if not phone.startswith("+"):
        phone = "+254" + phone.lstrip("0")
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.post(
                "https://api.africastalking.com/version1/messaging",
                headers={
                    "apiKey": settings.AT_API_KEY,
                    "Accept": "application/json",
                    "Content-Type": "application/x-www-form-urlencoded",
                },
                data={
                    "username": settings.AT_USERNAME,
                    "to": phone,
                    "message": message,
                    "from": settings.AT_SENDER_ID,
                },
                timeout=15,
            )
            return resp.status_code == 201
    except Exception as e:
        print(f"[SMS] Failed to send to {phone}: {e}")
        return False


async def send_otp_sms(phone: str, otp: str, purpose: str = "verification") -> bool:
    if settings.DEBUG and not settings.AT_API_KEY:
        # No SMS provider configured in dev — print so staff/admin logins
        # (which still go through OTP) are testable locally.
        print(f"[DEV OTP] {purpose} code for {phone}: {otp}")
        return True
    message = f"Your Printex {purpose} code is: {otp}. Valid for 10 minutes. Do not share this code."
    return await send_sms(phone, message)


_gmail_token = {"value": "", "until": 0.0}


async def _gmail_access_token(client: httpx.AsyncClient) -> str:
    """A short-lived Gmail API token, got from the long-lived refresh token and kept for ~50 minutes."""
    import time
    if _gmail_token["value"] and time.time() < _gmail_token["until"]:
        return _gmail_token["value"]
    resp = await client.post("https://oauth2.googleapis.com/token", data={
        "client_id": settings.GMAIL_CLIENT_ID, "client_secret": settings.GMAIL_CLIENT_SECRET,
        "refresh_token": settings.GMAIL_REFRESH_TOKEN, "grant_type": "refresh_token",
    }, timeout=15)
    resp.raise_for_status()
    _gmail_token["value"] = resp.json()["access_token"]
    _gmail_token["until"] = time.time() + 3000
    return _gmail_token["value"]


def _mime(to: str, subject: str, html: str, attachments=None):
    from email.message import EmailMessage
    from email.utils import formataddr
    msg = EmailMessage()
    msg["From"] = formataddr(("Printex Engineers", settings.GMAIL_USER))
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content("Please open this email in an email app that shows formatted messages.")
    msg.add_alternative(html, subtype="html")
    for name, data, mime in (attachments or []):
        main, _, sub = mime.partition("/")
        msg.add_attachment(data, maintype=main, subtype=sub or "octet-stream", filename=name)
    return msg


async def _send_relay(to: str, subject: str, html: str, attachments=None) -> bool:
    """Hand the email to the Printex website (Vercel), which sends it through Gmail. Needed because free hosts block SMTP."""
    import base64
    payload = {"to": to, "subject": subject, "html": html,
               "attachments": [{"filename": n, "content_b64": base64.b64encode(d).decode(), "mime": m} for n, d, m in (attachments or [])]}
    async with httpx.AsyncClient() as client:
        resp = await client.post(settings.MAIL_RELAY_URL, json=payload, headers={"X-Relay-Secret": settings.MAIL_RELAY_SECRET}, timeout=30)
    if resp.status_code != 200:
        print(f"[EMAIL] Relay refused the message to {to}: HTTP {resp.status_code}")
    return resp.status_code == 200


async def _send_gmail_api(to: str, subject: str, html: str, attachments=None) -> bool:
    import base64
    raw = base64.urlsafe_b64encode(_mime(to, subject, html, attachments).as_bytes()).decode()
    async with httpx.AsyncClient() as client:
        token = await _gmail_access_token(client)
        resp = await client.post("https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
                                 headers={"Authorization": f"Bearer {token}"}, json={"raw": raw}, timeout=20)
        if resp.status_code == 401:             # the token went stale early: get a new one once
            _gmail_token["value"] = ""
            token = await _gmail_access_token(client)
            resp = await client.post("https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
                                     headers={"Authorization": f"Bearer {token}"}, json={"raw": raw}, timeout=20)
        return resp.status_code == 200


def _smtp_send(to: str, subject: str, html: str, attachments=None) -> None:
    import smtplib
    with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=20) as server:
        server.login(settings.GMAIL_USER, settings.GMAIL_APP_PASSWORD.replace(" ", ""))
        server.send_message(_mime(to, subject, html, attachments))


async def send_email(to: str, subject: str, html: str, attachments=None) -> bool:
    """attachments: a list of (filename, bytes, mime). Tries the website relay, the Gmail API, Gmail SMTP, then Resend."""
    if settings.MAIL_RELAY_URL and settings.MAIL_RELAY_SECRET:
        try:
            if await _send_relay(to, subject, html, attachments):
                return True
        except Exception as e:  # noqa: BLE001
            print(f"[EMAIL] Relay failed for {to}: {type(e).__name__}")
    # 1. Gmail (the company mailbox), by the Gmail API or by SMTP with an App Password.
    if settings.GMAIL_USER and settings.GMAIL_CLIENT_ID and settings.GMAIL_CLIENT_SECRET and settings.GMAIL_REFRESH_TOKEN:
        try:
            if await _send_gmail_api(to, subject, html, attachments):
                return True
            print(f"[EMAIL] Gmail API refused the message to {to}")
        except Exception as e:  # noqa: BLE001
            print(f"[EMAIL] Gmail API failed for {to}: {type(e).__name__}")
    if settings.GMAIL_USER and settings.GMAIL_APP_PASSWORD:
        try:
            import asyncio
            await asyncio.to_thread(_smtp_send, to, subject, html, attachments)
            return True
        except Exception as e:  # noqa: BLE001
            print(f"[EMAIL] Gmail SMTP failed for {to}: {type(e).__name__}")
    # 2. Resend, if that is what is set up.
    if not settings.RESEND_API_KEY:
        print(f"[EMAIL] Skipped (no API key) — To: {to} | Subject: {subject}")
        return True
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.post(
                "https://api.resend.com/emails",
                headers={
                    "Authorization": f"Bearer {settings.RESEND_API_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "from": settings.EMAIL_FROM,
                    "to": [to],
                    "subject": subject,
                    "html": html,
                    **({"attachments": [{"filename": n, "content": __import__("base64").b64encode(d).decode()} for n, d, _m in attachments]} if attachments else {}),
                },
                timeout=15,
            )
            return resp.status_code == 200
    except Exception as e:
        print(f"[EMAIL] Failed to send to {to}: {e}")
        return False


async def send_otp_email(email: str, otp: str) -> bool:
    if settings.DEBUG and not settings.RESEND_API_KEY:
        print(f"[DEV OTP] verification code for {email}: {otp}")
        return True
    html = f"""
    <div style="font-family:Arial,sans-serif;max-width:400px;margin:0 auto;padding:24px">
      <h2 style="color:#1B6CA8">Your Printex verification code</h2>
      <p>Use the code below to verify your account. It expires in 10 minutes.</p>
      <div style="font-size:36px;font-weight:bold;letter-spacing:8px;color:#1B6CA8;
                  background:#EBF4FB;padding:16px;border-radius:8px;text-align:center">
        {otp}
      </div>
      <p style="color:#888;font-size:12px;margin-top:16px">
        If you did not request this, you can safely ignore this email.
      </p>
    </div>
    """
    return await send_email(email, "Your Printex verification code", html)


async def send_order_confirmation_email(email: str, order_number: str, total_kes: int) -> bool:
    html = f"""
    <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:24px">
      <h2 style="color:#1B6CA8">Order Confirmed! 🎉</h2>
      <p>Thank you for your order. We're getting it ready.</p>
      <div style="background:#EBF4FB;padding:16px;border-radius:8px">
        <p><strong>Order Number:</strong> {order_number}</p>
        <p><strong>Total:</strong> KES {total_kes / 100:,.2f}</p>
      </div>
      <p>We'll send you an SMS when your order is on its way.</p>
    </div>
    """
    return await send_email(email, f"Order Confirmed — {order_number}", html)
