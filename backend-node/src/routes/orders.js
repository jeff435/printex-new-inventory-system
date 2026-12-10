'use strict';
// Port of backend/app/orders/router.py
const crypto = require('crypto');
const db = require('../db');
const v = require('../validate');
const { notFound, invalid, forbidden } = require('../errors');
const { grouped } = require('../lib/py');
const { sendSms, sendOrderConfirmationEmail } = require('../notifications');
const { now, ordersOut, lockStock, setStock, releaseStock } = require('../orders/common');
const { earnPoints } = require('../shop/accounts');

const DELIVERY_FEE_KES = 20000;
const KES_PER_POINT = 50;
const STATUSES = ['pending_payment', 'confirmed', 'picking', 'packed', 'dispatched', 'delivered', 'cancelled', 'refunded'];

const orderIn = {
  branch_id: v.str(),
  address_id: v.str(),
  items: v.list(v.object({ product_id: v.str(), quantity: v.int({ gt: 0 }) }), { minLength: 1 }),
  delivery_type: v.def(v.literal(['home_delivery', 'pickup']), 'home_delivery'),
  payment_method: v.literal(['mpesa', 'card', 'wallet', 'cash_on_delivery']),
  delivery_slot_date: v.opt(v.str()),
  delivery_slot_start: v.opt(v.str()),
  delivery_slot_end: v.opt(v.str()),
  promo_code: v.opt(v.str()),
  special_instructions: v.opt(v.str()),
  loyalty_points_to_use: v.def(v.int({ ge: 0 }), 0),
};

const orderNumber = () => `PX-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 1000000)}`;
// A status filter is given by value ("confirmed") or by its stored name.
const statusParam = (s) => (STATUSES.includes(s) ? s.toUpperCase() : s);
const out = async (order) => (await ordersOut([order]))[0];

async function mustFind(id) {
  const order = await db.get('orders', id);
  if (!order) throw notFound('Order');
  return order;
}

module.exports = (r) => {
  r.post('/orders', 'any', async (req) => {
    const body = v.body(req, orderIn);
    const user = req.user;
    const order = await db.tx(async (t) => {
      const lines = [];
      const stock = new Map(); // one row per part, so repeated lines add up
      let subtotal = 0;
      for (const line of body.items) {
        const product = await t.get('products', line.product_id);
        if (!product) throw notFound(`Product ${line.product_id}`);
        if (!stock.has(product.id)) stock.set(product.id, await lockStock(t, product.id, body.branch_id));
        const inv = stock.get(product.id);
        const available = inv ? Math.max(0, inv.quantity_on_hand - inv.quantity_reserved) : 0;
        if (available < line.quantity) throw invalid(`'${product.name}' only has ${available} units available`);
        const total = product.price_kes * line.quantity;
        subtotal += total;
        lines.push({ product, quantity: line.quantity, unit_price_kes: product.price_kes, total_price_kes: total });
      }

      let discount = 0;
      let points = 0;
      if (body.loyalty_points_to_use > 0) {
        const [account] = await t.find('loyalty_accounts', 'WHERE user_id = $1', [user.id]);
        if (account && account.points_balance >= body.loyalty_points_to_use) {
          points = body.loyalty_points_to_use;
          discount = points * KES_PER_POINT;
        }
      }
      const fee = body.delivery_type === 'home_delivery' ? DELIVERY_FEE_KES : 0;

      const created = await t.insert('orders', {
        order_number: orderNumber(),
        user_id: user.id,
        branch_id: body.branch_id,
        address_id: body.address_id,
        delivery_type: body.delivery_type,
        subtotal_kes: subtotal,
        delivery_fee_kes: fee,
        loyalty_points_used: points,
        loyalty_discount_kes: discount,
        total_kes: Math.max(0, subtotal + fee - discount),
        payment_method: body.payment_method,
        delivery_slot_date: body.delivery_slot_date,
        delivery_slot_start: body.delivery_slot_start,
        delivery_slot_end: body.delivery_slot_end,
        promo_code: body.promo_code,
        special_instructions: body.special_instructions,
      });
      for (const { product, ...line } of lines) {
        await t.insert('order_items', { order_id: created.id, product_id: product.id, ...line });
        const inv = stock.get(product.id);
        if (inv) await setStock(t, inv, { quantity_reserved: inv.quantity_reserved + line.quantity });
      }
      return created;
    });

    if (user.phone) {
      await sendSms(user.phone, `Printex: Order ${order.order_number} confirmed! Total: KES ${grouped(order.total_kes / 100, 0)}.`);
    }
    if (user.email) await sendOrderConfirmationEmail(user.email, order.order_number, order.total_kes);
    return out(order);
  }, { status: 201 });

  r.get('/orders', 'any', async (req) => {
    const q = v.query(req, {
      status: v.opt(v.str()), page: v.def(v.int({ ge: 1 }), 1), limit: v.def(v.int({ ge: 1, le: 50 }), 10),
    });
    const where = db.where().add('user_id = ?', req.user.id);
    if (q.status) where.add('status = ?', statusParam(q.status));
    const rows = await db.find('orders',
      `${where} ORDER BY created_at DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`, where.params);
    return ordersOut(rows);
  });

  r.get('/orders/admin/queue', 'managerOrDirector', async (req) => {
    const q = v.query(req, { branch_id: v.opt(v.str()), status: v.opt(v.str()) });
    const where = db.where();
    if (q.branch_id) where.add('branch_id = ?', q.branch_id);
    if (q.status) where.add('status = ?', statusParam(q.status));
    return ordersOut(await db.find('orders', `${where} ORDER BY created_at DESC`, where.params));
  });

  r.get('/orders/:id', 'any', async (req) => {
    const order = await mustFind(req.params.id);
    if (order.user_id !== req.user.id && !['director', 'super_admin'].includes(req.user.role)) throw forbidden();
    return out(order);
  });

  r.patch('/orders/:id/status', 'manager', async (req) => {
    const body = v.body(req, { status: v.literal(STATUSES), note: v.opt(v.str()) });
    const order = await db.tx(async (t) => {
      const [row] = await t.find('orders', 'WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!row) throw notFound('Order');
      const changes = { status: body.status };
      if (body.status === 'confirmed') Object.assign(changes, { confirmed_at: now(), payment_status: 'paid' });
      else if (body.status === 'dispatched') changes.dispatched_at = now();
      else if (body.status === 'delivered') changes.delivered_at = now();
      else if (body.status === 'cancelled') Object.assign(changes, { cancelled_at: now(), cancellation_reason: body.note });
      await t.update('orders', row, changes);

      if (body.status === 'delivered') {
        await earnPoints(t, row.user_id, row.id, row.total_kes);
        await releaseStock(t, row, { delivered: true });
      } else if (body.status === 'cancelled') {
        await releaseStock(t, row);
      }
      return row;
    });

    const result = await out(order);
    const phone = result.user && result.user.phone;
    if (phone) {
      const no = order.order_number;
      if (body.status === 'confirmed') await sendSms(phone, `Printex: Order ${no} confirmed and being prepared.`);
      else if (body.status === 'dispatched') {
        await sendSms(phone, order.delivery_type === 'pickup'
          ? `Printex: Order ${no} is ready for pickup at your selected branch.`
          : `Printex: Order ${no} is out for delivery.`);
      } else if (body.status === 'delivered' && !result.delivery) {
        await sendSms(phone, `Printex: Order ${no} delivered. Thank you for choosing Printex Engineers!`);
      } else if (body.status === 'cancelled') {
        const reason = order.cancellation_reason ? ` Reason: ${order.cancellation_reason}.` : '';
        await sendSms(phone, `Printex: Order ${no} has been cancelled.${reason}`);
      }
    }
    return result;
  });

  r.post('/orders/:id/substitution', 'any', async (req) => {
    const body = v.body(req, { order_item_id: v.str(), approved: v.bool() });
    const order = await db.get('orders', req.params.id);
    if (!order || order.user_id !== req.user.id) throw notFound('Order');
    const items = await db.find('order_items', 'WHERE order_id = $1', [order.id]);
    const item = items.find((i) => i.id === body.order_item_id);
    if (item) await db.update('order_items', item, { substitution_approved: body.approved });
    return out(order);
  });

  // A customer cancels their own order, only before picking starts.
  r.post('/orders/:id/cancel', 'any', async (req) => {
    const order = await db.tx(async (t) => {
      const [row] = await t.find('orders', 'WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!row) throw notFound('Order');
      if (row.user_id !== req.user.id) throw forbidden();
      if (!['pending_payment', 'confirmed'].includes(row.status)) {
        throw invalid(`Order cannot be cancelled at this stage (${row.status}). Contact support if you need help.`);
      }
      await t.update('orders', row, { status: 'cancelled', cancelled_at: now(), cancellation_reason: 'Cancelled by customer' });
      await releaseStock(t, row);
      return row;
    });
    return out(order);
  });
};
