'use strict';
// Shapes and helpers shared by the shop routes (orders, payments, deliveries).
const db = require('../db');
const { zulu } = require('../purchases/common');
const { statusFor } = require('../routes/inventory');
const { isoAfter } = require('../auth');

const now = () => isoAfter(0); // as Python's datetime.now(timezone.utc).isoformat()

// Delivery (DeliveryOut)
const deliveryOut = (d) => ({
  id: d.id, order_id: d.order_id, driver_id: d.driver_id, status: d.status,
  estimated_arrival: d.estimated_arrival, picked_up_at: d.picked_up_at, delivered_at: d.delivered_at,
  delivery_otp: d.delivery_otp, otp_verified: d.otp_verified, driver_notes: d.driver_notes,
  failure_reason: d.failure_reason,
});

const byId = (rows) => new Map(rows.map((r) => [r.id, r]));
const wanted = (rows, column) => [...new Set(rows.map((r) => r[column]).filter(Boolean))];

// Orders with their lines, customer, address and delivery (OrderOut).
async function ordersOut(orders) {
  if (!orders.length) return [];
  const ids = orders.map((o) => o.id);
  const items = await db.find('order_items', 'WHERE order_id = ANY($1::uuid[])', [ids]);
  const products = byId(await db.find('products', 'WHERE id = ANY($1::uuid[])', [wanted(items, 'product_id')]));
  const users = byId(await db.find('users', 'WHERE id = ANY($1::uuid[])', [wanted(orders, 'user_id')]));
  const addresses = byId(await db.find('addresses', 'WHERE id = ANY($1::uuid[])', [wanted(orders, 'address_id')]));
  const deliveries = new Map((await db.find('deliveries', 'WHERE order_id = ANY($1::uuid[])', [ids]))
    .map((d) => [d.order_id, d]));

  return orders.map((o) => {
    const user = users.get(o.user_id);
    const address = addresses.get(o.address_id);
    const delivery = deliveries.get(o.id);
    return {
      id: o.id, order_number: o.order_number, branch_id: o.branch_id, status: o.status,
      delivery_type: o.delivery_type, subtotal_kes: o.subtotal_kes, delivery_fee_kes: o.delivery_fee_kes,
      discount_kes: o.discount_kes, loyalty_discount_kes: o.loyalty_discount_kes, total_kes: o.total_kes,
      payment_method: o.payment_method, payment_status: o.payment_status,
      delivery_slot_date: o.delivery_slot_date, delivery_slot_start: o.delivery_slot_start,
      delivery_slot_end: o.delivery_slot_end, special_instructions: o.special_instructions,
      created_at: zulu(o.created_at),
      items: items.filter((i) => i.order_id === o.id).map((i) => {
        const p = products.get(i.product_id);
        return {
          id: i.id, product_id: i.product_id, quantity: i.quantity, unit_price_kes: i.unit_price_kes,
          total_price_kes: i.total_price_kes, substitution_approved: i.substitution_approved,
          substitution_note: i.substitution_note,
          product: p ? { id: p.id, name: p.name, thumbnail_url: p.thumbnail_url } : null,
        };
      }),
      user: user ? { id: user.id, full_name: user.full_name, phone: user.phone, email: user.email } : null,
      address: address ? {
        full_name: address.full_name, phone: address.phone, street: address.street, area: address.area,
        city: address.city, delivery_instructions: address.delivery_instructions,
      } : null,
      delivery: delivery ? deliveryOut(delivery) : null,
    };
  });
}

// Inside a transaction: the stock row for a part at a branch, locked.
async function lockStock(t, productId, branchId) {
  const [row] = await t.find('inventory_items', 'WHERE product_id = $1 AND branch_id = $2 FOR UPDATE', [productId, branchId]);
  return row || null;
}

const setStock = (t, item, changes) => t.update('inventory_items', item, {
  ...changes, stock_status: statusFor({ ...item, ...changes }),
});

// Give back what an order had set aside (and, once delivered, take it off the shelf).
async function releaseStock(t, order, { delivered = false } = {}) {
  const items = await t.find('order_items', 'WHERE order_id = $1', [order.id]);
  for (const line of items) {
    const stock = await lockStock(t, line.product_id, order.branch_id);
    if (!stock) continue;
    const changes = { quantity_reserved: Math.max(0, stock.quantity_reserved - line.quantity) };
    if (delivered) changes.quantity_on_hand = Math.max(0, stock.quantity_on_hand - line.quantity);
    await setStock(t, stock, changes);
  }
}

module.exports = { now, deliveryOut, ordersOut, lockStock, setStock, releaseStock };
