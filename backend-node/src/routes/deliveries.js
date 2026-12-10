'use strict';
// Port of backend/app/delivery/router.py
const db = require('../db');
const v = require('../validate');
const { notFound, invalid, forbidden } = require('../errors');
const { sendSms, generateOtp } = require('../notifications');
const { now, deliveryOut } = require('../orders/common');

const STATUSES = ['assigned', 'picked_up', 'en_route', 'delivered', 'failed'];

const deliveryFor = async (orderId) => (await db.find('deliveries', 'WHERE order_id = $1', [orderId]))[0] || null;

// The order, its delivery and the customer (for the text messages).
async function orderWithDelivery(id) {
  const order = await db.get('orders', id);
  if (!order) throw notFound('Order');
  return { order, delivery: await deliveryFor(order.id), customer: await db.get('users', order.user_id) };
}
const text = async (customer, message) => {
  if (customer && customer.phone) await sendSms(customer.phone, message);
};

module.exports = (r) => {
  r.post('/deliveries/assign/:orderId', 'manager', async (req) => {
    const body = v.body(req, { driver_id: v.str(), estimated_arrival: v.opt(v.str()) });
    const found = await orderWithDelivery(req.params.orderId);
    const { order, customer } = found;
    let { delivery } = found;
    const reassigned = Boolean(delivery);

    if (delivery) {
      await db.update('deliveries', delivery, {
        driver_id: body.driver_id, estimated_arrival: body.estimated_arrival || undefined,
      });
    } else {
      delivery = await db.insert('deliveries', {
        order_id: order.id, driver_id: body.driver_id, estimated_arrival: body.estimated_arrival, delivery_otp: generateOtp(),
      });
    }

    if (customer && customer.phone) {
      const driver = await db.get('users', body.driver_id);
      const eta = body.estimated_arrival ? ` ETA: ${body.estimated_arrival}.` : '';
      await text(customer, `Printex: ${driver ? driver.full_name : 'Your driver'} has been ${reassigned ? 'reassigned to' : 'assigned to'} `
        + `deliver your order ${order.order_number}.${eta}`);
    }
    return deliveryOut(delivery);
  });

  // Managers may update any delivery, a driver only their own.
  r.patch('/deliveries/status/:orderId', 'managerOrDriver', async (req) => {
    const body = v.body(req, {
      status: v.str(), driver_notes: v.opt(v.str()), failure_reason: v.opt(v.str()), estimated_arrival: v.opt(v.str()),
    });
    const { order, delivery, customer } = await orderWithDelivery(req.params.orderId);
    if (!delivery) throw notFound('Delivery record — assign a driver first');
    if (req.user.role === 'driver' && delivery.driver_id !== req.user.id) throw forbidden('This delivery is not assigned to you');
    const { status } = body;
    if (!STATUSES.includes(status)) {
      throw invalid(`Invalid status '${status}'. Must be one of: ${STATUSES.join(', ')}`);
    }

    const changes = {
      status,
      driver_notes: body.driver_notes || undefined,
      estimated_arrival: body.estimated_arrival || undefined,
    };
    let orderStatus;
    if (status === 'picked_up') changes.picked_up_at = now();
    else if (status === 'delivered') {
      changes.delivered_at = now();
      orderStatus = 'delivered';
    } else if (status === 'failed') {
      changes.failure_reason = body.failure_reason;
      orderStatus = 'cancelled';
    }
    await db.tx(async (t) => {
      await t.update('deliveries', delivery, changes);
      if (orderStatus) await t.update('orders', order, { status: orderStatus });
    });

    const no = order.order_number;
    if (status === 'picked_up') {
      await text(customer, `Printex: Your order ${no} has been picked up and is on its way to the dispatch point.`);
    } else if (status === 'en_route') {
      const otp = delivery.delivery_otp
        ? ` Your delivery OTP is ${delivery.delivery_otp} — share it with the driver on arrival.` : '';
      await text(customer, `Printex: Your driver is on the way with order ${no}!${otp}`);
    } else if (status === 'delivered') {
      await text(customer, `Printex: Order ${no} delivered. Thank you for choosing Printex Engineers!`);
    } else if (status === 'failed') {
      const reason = delivery.failure_reason ? ` Reason: ${delivery.failure_reason}.` : '';
      await text(customer, `Printex: We were unable to deliver order ${no}.${reason} Our team will be in touch shortly.`);
    }
    return deliveryOut(delivery);
  });

  // The customer confirms receipt with the code they were sent.
  r.post('/deliveries/verify-otp/:orderId', 'any', async (req) => {
    const { otp } = v.body(req, { otp: v.str() });
    const { order, delivery, customer } = await orderWithDelivery(req.params.orderId);
    if (order.user_id !== req.user.id) throw forbidden('You can only verify OTP for your own order');
    if (!delivery) throw notFound('Delivery');
    if (delivery.otp_verified) throw invalid('OTP already verified');
    if (delivery.delivery_otp !== otp) throw invalid('Invalid OTP');

    await db.tx(async (t) => {
      await t.update('deliveries', delivery, { otp_verified: true, status: 'delivered', delivered_at: now() });
      await t.update('orders', order, { status: 'delivered' });
    });
    await text(customer, `Printex: Order ${order.order_number} delivered. Thank you for choosing Printex Engineers!`);
    return deliveryOut(delivery);
  });

  r.get('/deliveries/my-deliveries', 'driver', async (req) => {
    if (req.user.role !== 'driver') return [];
    const deliveries = await db.find('deliveries',
      "WHERE driver_id = $1 AND status IN ('ASSIGNED', 'PICKED_UP', 'EN_ROUTE') ORDER BY id DESC", [req.user.id]);
    const out = [];
    for (const d of deliveries) {
      const order = await db.get('orders', d.order_id);
      let summary = null;
      if (order) {
        const user = await db.get('users', order.user_id);
        const address = order.address_id ? await db.get('addresses', order.address_id) : null;
        summary = {
          order_number: order.order_number,
          total_kes: order.total_kes,
          payment_method: order.payment_method,
          payment_status: order.payment_status,
          special_instructions: order.special_instructions,
          customer_name: user ? user.full_name : null,
          customer_phone: user ? user.phone : null,
          address_street: address ? address.street : null,
          address_area: address ? address.area : null,
          address_phone: address ? address.phone : null,
          address_instructions: address ? address.delivery_instructions : null,
        };
      }
      out.push({ ...deliveryOut(d), order: summary });
    }
    return out;
  });

  r.get('/deliveries/track/:orderId', 'any', async (req) => {
    const order = await db.get('orders', req.params.orderId);
    if (!order || order.user_id !== req.user.id) throw notFound('Order');
    const delivery = await deliveryFor(order.id);
    const driver = delivery && delivery.driver_id ? await db.get('users', delivery.driver_id) : null;
    return {
      order_number: order.order_number,
      order_status: order.status,
      // The code is shown to the customer only while the driver is on the way.
      delivery: delivery
        ? { ...deliveryOut(delivery), delivery_otp: delivery.status === 'en_route' ? delivery.delivery_otp : null }
        : null,
      driver_name: driver ? driver.full_name : null,
      driver_phone: driver ? driver.phone : null,
    };
  });
};
