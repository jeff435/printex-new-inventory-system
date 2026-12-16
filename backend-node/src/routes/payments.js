'use strict';
// Port of backend/app/payments/router.py (M-Pesa and Flutterwave).
// Not ported: GET /payments/mpesa/debug-auth, which shows parts of the M-Pesa
// keys to anyone who asks.
const crypto = require('crypto');
const settings = require('../config');
const db = require('../db');
const v = require('../validate');
const { notFound, invalid } = require('../errors');
const { sendSms } = require('../notifications');
const { now } = require('../orders/common');
const { securityLog, safeEqual } = require('../security');
const { isAllowedOrigin } = require('../cors');

const mpesaBase = () => (settings.MPESA_ENV === 'sandbox' ? 'https://sandbox.safaricom.co.ke' : 'https://api.safaricom.co.ke');
const basic = (text) => Buffer.from(text).toString('base64');
const timeout = (ms) => AbortSignal.timeout(ms);

async function mpesaToken() {
  const res = await fetch(`${mpesaBase()}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${basic(`${settings.MPESA_CONSUMER_KEY}:${settings.MPESA_CONSUMER_SECRET}`)}` },
    signal: timeout(15000),
  });
  if (!res.ok) throw new Error(`M-Pesa answered ${res.status}`);
  return (await res.json()).access_token;
}

const flutterwave = async (path, options = {}) => {
  const res = await fetch(`https://api.flutterwave.com/v3${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${settings.FLW_SECRET_KEY}`, 'Content-Type': 'application/json' },
    signal: timeout(20000),
  });
  return res.json();
};

const yyyymmddhhmmss = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]
  .map((n) => String(n).padStart(2, '0')).join('');

async function ownOrder(id, user) {
  const order = await db.get('orders', id);
  if (!order || order.user_id !== user.id) throw notFound('Order');
  return order;
}
const paymentWhere = async (column, value) => {
  if (value === null || value === undefined) return null;
  const [payment] = await db.find('payments', `WHERE ${column} = $1`, [String(value)]);
  return payment || null;
};

// A provider's callback body: the parsed JSON, or undefined when it is not JSON.
function callbackBody(req) {
  if (!Buffer.isBuffer(req.body)) return undefined;
  try { return JSON.parse(req.body.toString('utf8')); } catch { return undefined; }
}
const record = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Unexpected callback body');
  return value;
};

// Record a successful payment and confirm its order. Returns the order.
async function markPaid(payment, receipt, response) {
  return db.tx(async (t) => {
    await t.update('payments', payment, { status: 'success', provider_receipt: receipt, provider_response: response });
    const order = await t.get('orders', payment.order_id);
    if (order) await t.update('orders', order, { payment_status: 'paid', status: 'confirmed', confirmed_at: now() });
    return order;
  });
}
const markFailed = (payment, response) => db.update('payments', payment, { status: 'failed', provider_response: response });

async function textCustomer(order, message) {
  const user = order && await db.get('users', order.user_id);
  if (user && user.phone) sendSms(user.phone, message); // not awaited: answer the provider first
}

module.exports = (r) => {
  r.post('/payments/mpesa/stk-push', 'any', async (req) => {
    const q = v.query(req, { order_id: v.str(), phone: v.str() });
    const order = await ownOrder(q.order_id, req.user);
    if (order.payment_status === 'paid') throw invalid('Order already paid');

    let phone = q.phone.trim().replace(/[+ ]/g, '');
    if (phone.startsWith('0')) phone = `254${phone.slice(1)}`;
    const amount = Math.max(1, Math.floor(order.total_kes / 100)); // whole shillings
    const timestamp = yyyymmddhhmmss(new Date());

    let token;
    try { token = await mpesaToken(); } catch (e) { throw invalid(`M-Pesa authentication failed: ${e.message}`); }

    const res = await fetch(`${mpesaBase()}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: settings.MPESA_SHORTCODE,
        Password: basic(`${settings.MPESA_SHORTCODE}${settings.MPESA_PASSKEY}${timestamp}`),
        Timestamp: timestamp,
        TransactionType: 'CustomerPayBillOnline',
        Amount: amount,
        PartyA: phone,
        PartyB: settings.MPESA_SHORTCODE,
        PhoneNumber: phone,
        CallBackURL: settings.MPESA_CALLBACK_URL,
        AccountReference: order.order_number,
        TransactionDesc: `Printex order ${order.order_number}`,
      }),
      signal: timeout(20000),
    });
    const data = await res.json();
    if (data.ResponseCode !== '0') throw invalid(`STK push failed: ${data.ResponseDescription || 'Unknown error'}`);

    await db.insert('payments', {
      order_id: order.id, method: 'mpesa', amount_kes: order.total_kes, mpesa_phone: phone,
      checkout_request_id: data.CheckoutRequestID, provider_ref: data.CheckoutRequestID, provider_response: data,
    });
    return { success: true, checkout_request_id: data.CheckoutRequestID, message: 'STK push sent. Please enter your M-Pesa PIN.' };
  });

  // Called by Safaricom once the customer completes or cancels.
  r.post('/payments/mpesa/callback', 'public', async (req) => {
    const body = callbackBody(req);
    if (body === undefined) return { ResultCode: 0 };
    const callback = record(record(record(body).Body || {}).stkCallback || {});
    const payment = await paymentWhere('checkout_request_id', callback.CheckoutRequestID);
    if (!payment) {
      securityLog('mpesa_callback_unknown', req, { checkout: String(callback.CheckoutRequestID || '').slice(0, 80) });
      return { ResultCode: 0 };
    }
    // A payment that is already settled is never changed again by a repeated or forged call.
    if (payment.status === 'success') return { ResultCode: 0 };

    if (callback.ResultCode === 0) {
      const items = (callback.CallbackMetadata || {}).Item || [];
      const found = items.find((i) => i.Name === 'MpesaReceiptNumber');
      const receipt = found ? String(found.Value) : null;
      // The money received must cover the order: the amount is read from the callback and checked here.
      const paid = items.find((i) => i.Name === 'Amount');
      if (!paid || !(Number(paid.Value) >= Math.floor(payment.amount_kes / 100)) || !receipt) {
        securityLog('mpesa_amount_mismatch', req, { payment: payment.id, paid: paid && paid.Value });
        await markFailed(payment, body);
        return { ResultCode: 0 };
      }
      const order = await markPaid(payment, receipt, body);
      if (order) {
        await textCustomer(order, `Printex: Payment received for ${order.order_number}. Receipt: ${receipt}. We're preparing your order!`);
      }
    } else {
      await markFailed(payment, body);
    }
    return { ResultCode: 0 };
  });

  r.get('/payments/mpesa/status/:checkout', 'any', async (req) => {
    const payment = await paymentWhere('checkout_request_id', req.params.checkout);
    if (!payment) throw notFound('Payment');
    return { status: payment.status, receipt: payment.provider_receipt };
  });

  // The website calls this when Flutterwave redirects back. The result is read
  // from Flutterwave itself, never from the redirect's own parameters.
  r.get('/payments/card/verify', 'any', async (req) => {
    const q = v.query(req, { transaction_id: v.str() });
    const data = await flutterwave(`/transactions/${encodeURIComponent(q.transaction_id)}/verify`);
    if (data.status !== 'success') throw invalid('Could not verify payment with Flutterwave');
    const tx = data.data || {};

    const payment = await paymentWhere('provider_ref', tx.tx_ref);
    if (!payment) throw notFound('Payment');
    const order = await ownOrder(payment.order_id, req.user);
    const answer = (status) => ({ status, order_id: order.id, order_number: order.order_number });
    if (payment.status === 'success') return answer('success');

    if (tx.status === 'successful' && tx.currency === 'KES' && tx.amount >= order.total_kes / 100) {
      await markPaid(payment, String(tx.id), data);
      if (req.user.phone) {
        await sendSms(req.user.phone, `Printex: Card payment confirmed for ${order.order_number}. We're on it!`);
      }
      return answer('success');
    }
    await markFailed(payment, data);
    return answer('failed');
  });

  r.post('/payments/card/initiate', 'any', async (req) => {
    const q = v.query(req, { order_id: v.str(), redirect_url: v.str() });
    // The customer is sent here after paying: only to this website, never to an address someone else supplied.
    let redirectOrigin = '';
    try { redirectOrigin = new URL(q.redirect_url).origin; } catch { /* not a URL */ }
    if (!redirectOrigin || !isAllowedOrigin(redirectOrigin)) throw invalid('redirect_url is not an allowed address');
    const order = await ownOrder(q.order_id, req.user);
    if (order.payment_status === 'paid') throw invalid('Order already paid');
    const reference = `PRTX-${order.order_number}-${crypto.randomBytes(4).toString('hex')}`;
    const data = await flutterwave('/payments', {
      method: 'POST',
      body: JSON.stringify({
        tx_ref: reference,
        amount: order.total_kes / 100,
        currency: 'KES',
        redirect_url: q.redirect_url,
        customer: {
          email: req.user.email || 'noemail@printexengineers.co.ke',
          name: req.user.full_name,
          phonenumber: req.user.phone || '',
        },
        customizations: { title: 'Printex Engineers', description: `Order ${order.order_number}` },
        meta: { order_id: order.id },
      }),
    });
    if (data.status !== 'success') throw invalid(`Payment initiation failed: ${data.message}`);
    await db.insert('payments', {
      order_id: order.id, method: 'card', amount_kes: order.total_kes, provider_ref: reference, provider_response: data,
    });
    return { payment_link: data.data.link, tx_ref: reference };
  });

  r.post('/payments/card/webhook', 'public', async (req) => {
    // With no secret configured nothing can be trusted.
    if (!settings.FLW_WEBHOOK_SECRET || !safeEqual(req.headers['verif-hash'] || '', settings.FLW_WEBHOOK_SECRET)) {
      securityLog('flw_webhook_rejected', req);
      return { status: 'ignored' };
    }
    const body = record(callbackBody(req));
    if (body.event !== 'charge.completed') return { status: 'ignored' };
    const data = record(body.data || {});
    const payment = await paymentWhere('provider_ref', data.tx_ref || null);
    if (!payment) return { status: 'not_found' };
    if (payment.status === 'success') return { status: 'ok' };

    // Same checks as the website's own verification: right currency, and at least the full amount.
    const covers = data.currency === 'KES' && Number(data.amount) >= payment.amount_kes / 100;
    if (data.status === 'successful' && covers) {
      const order = await markPaid(payment, String(data.id), body);
      if (order) await textCustomer(order, `Printex: Card payment confirmed for ${order.order_number}. We're on it!`);
    } else {
      await markFailed(payment, body);
    }
    return { status: 'ok' };
  });
};
