'use strict';
// What the Python models set in code rather than in the database. Every insert
// goes through db.insert(), which applies these.
//   defaults: values used when a column is not given
//   json:     jsonb columns
//   enums:    columns stored as UPPER-CASE enum names, used lower-case in the API
//   noId:     table whose key is not a generated uuid
module.exports = {
  users: {
    enums: ['role', 'status'],
    defaults: { role: 'customer', status: 'active', is_phone_verified: false, is_email_verified: false },
  },
  otp_codes: { defaults: { is_used: false } },
  refresh_tokens: { defaults: { is_revoked: false } },
  addresses: { defaults: { city: 'Nairobi', county: 'Nairobi', is_default: false } },
  branches: { json: ['opening_hours'], defaults: { city: 'Nairobi', delivery_radius_km: 10.0, is_active: true } },
  categories: { defaults: { sort_order: 0, is_active: true } },
  brands: { defaults: { is_active: true } },
  products: {
    enums: ['status'],
    json: ['images', 'tags', 'nutritional_info', 'allergens'],
    defaults: {
      needs_pricing: false, images: [], tags: [], allergens: [], is_age_restricted: false,
      is_online_exclusive: false, is_private_label: false, status: 'active', rating_count: 0,
    },
  },
  product_suppliers: {},
  inventory_items: {
    enums: ['stock_status'],
    defaults: {
      quantity_on_hand: 0, quantity_reserved: 0, reorder_point: 10, reorder_quantity: 50,
      stock_status: 'out_of_stock',
    },
  },
  stock_movements: { enums: ['reason'], defaults: {} },
  // Payroll: money defaults live in the database (migrations 024-028).
  payroll_employees: {},
  payroll_runs: { noId: true, key: 'period' },
  payroll_entries: { json: ['timesheet'] },
  suppliers: { defaults: { is_active: true } },
  purchases: { defaults: { total_amount: 0 } }, // its status labels are lower-case in the database
  purchase_items: {},
  expenses: { enums: ['category'], defaults: { category: 'other' } },
  // The online shop (unused while public sign-up is off).
  orders: {
    enums: ['order_type', 'status', 'delivery_type', 'payment_method'],
    defaults: {
      order_type: 'invoice', status: 'pending_payment', delivery_type: 'home_delivery', delivery_fee_kes: 0,
      discount_pct: 0, discount_kes: 0, vat_rate: 16, vat_kes: 0, loyalty_points_used: 0,
      loyalty_discount_kes: 0, payment_status: 'unpaid',
    },
  },
  order_items: {},
  payments: {
    enums: ['method', 'status'], json: ['provider_response'],
    defaults: { status: 'pending', currency: 'KES', refund_amount_kes: 0 },
  },
  deliveries: { enums: ['status'], defaults: { status: 'assigned', otp_verified: false } },
  loyalty_accounts: { enums: ['tier'], defaults: { points_balance: 0, lifetime_points: 0, tier: 'bronze' } },
  loyalty_transactions: { enums: ['type'] },
  wallets: { defaults: { balance_kes: 0 } },
  wallet_transactions: { enums: ['type'] },
  favorites: {},
  product_ratings: {},
  proforma_invoices: { enums: ['status'], defaults: { status: 'draft', subtotal_kes: 0, discount_pct: 0, discount_kes: 0, tax_kes: 0, total_kes: 0 } },
  admin_ai_memories: {},
  proforma_payments: { defaults: { closes_invoice: false } },
  proforma_invoice_items: { defaults: { kind: 'PART', quantity: 1, unit_price_kes: 0, line_total_kes: 0 } },
};
