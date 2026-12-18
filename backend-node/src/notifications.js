'use strict';
// One-time codes by SMS (Africa's Talking) and email (Resend).
const crypto = require('crypto');
const settings = require('./config');
const { isoAfter } = require('./auth');
const { grouped } = require('./lib/py');

const generateOtp = (length = 6) => Array.from({ length }, () => crypto.randomInt(10)).join('');
const otpExpiry = (minutes = 10) => isoAfter(minutes * 60000);

async function sendSms(phone, message) {
  if (!settings.AT_API_KEY) return false; // no provider set up: do not send the number anywhere
  const to = phone.startsWith('+') ? phone : `+254${phone.replace(/^0+/, '')}`;
  try {
    const res = await fetch('https://api.africastalking.com/version1/messaging', {
      method: 'POST',
      headers: { apiKey: settings.AT_API_KEY, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: settings.AT_USERNAME, to, message, from: settings.AT_SENDER_ID }),
      signal: AbortSignal.timeout(15000),
    });
    return res.status === 201;
  } catch (e) {
    console.error(`[SMS] Failed to send: ${e.message}`);
    return false;
  }
}

async function sendOtpSms(phone, otp, purpose = 'verification') {
  if (settings.DEBUG && !settings.AT_API_KEY) {
    console.log(`[DEV OTP] ${purpose} code for ${phone}: ${otp}`);
    return true;
  }
  return sendSms(phone, `Your Printex ${purpose} code is: ${otp}. Valid for 10 minutes. Do not share this code.`);
}

async function sendEmail(to, subject, html) {
  if (!settings.RESEND_API_KEY) {
    console.log(`[EMAIL] Skipped (no API key) - Subject: ${subject}`);
    return true;
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${settings.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: settings.EMAIL_FROM, to: [to], subject, html }),
      signal: AbortSignal.timeout(15000),
    });
    return res.status === 200;
  } catch (e) {
    console.error(`[EMAIL] Failed to send: ${e.message}`);
    return false;
  }
}

async function sendOtpEmail(email, otp) {
  if (settings.DEBUG && !settings.RESEND_API_KEY) {
    console.log(`[DEV OTP] verification code for ${email}: ${otp}`);
    return true;
  }
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:400px;margin:0 auto;padding:24px">
      <h2 style="color:#1B6CA8">Your Printex verification code</h2>
      <p>Use the code below to verify your account. It expires in 10 minutes.</p>
      <div style="font-size:36px;font-weight:bold;letter-spacing:8px;color:#1B6CA8;
                  background:#EBF4FB;padding:16px;border-radius:8px;text-align:center">
        ${otp}
      </div>
      <p style="color:#888;font-size:12px;margin-top:16px">
        If you did not request this, you can safely ignore this email.
      </p>
    </div>`;
  return sendEmail(email, 'Your Printex verification code', html);
}

async function sendOrderConfirmationEmail(email, orderNumber, totalCents) {
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;padding:24px">
      <h2 style="color:#1B6CA8">Order Confirmed! \u{1F389}</h2>
      <p>Thank you for your order. We're getting it ready.</p>
      <div style="background:#EBF4FB;padding:16px;border-radius:8px">
        <p><strong>Order Number:</strong> ${orderNumber}</p>
        <p><strong>Total:</strong> KES ${grouped(totalCents / 100, 2)}</p>
      </div>
      <p>We'll send you an SMS when your order is on its way.</p>
    </div>`;
  return sendEmail(email, `Order Confirmed \u2014 ${orderNumber}`, html);
}

module.exports = { generateOtp, otpExpiry, sendSms, sendEmail, sendOtpSms, sendOtpEmail, sendOrderConfirmationEmail };
