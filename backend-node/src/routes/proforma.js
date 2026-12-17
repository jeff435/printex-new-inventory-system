'use strict';
// Port of backend/app/proforma/router.py. Secretaries see the invoices they
// raised; directors and the super admin see them all. Stock moves only when an
// invoice is marked paid.
const db = require('../db');
const v = require('../validate');
const { notFound, forbidden, invalid } = require('../errors');
const { sendFile } = require('../http');
const { XLSX_TYPE } = require('../lib/xlsx');
const service = require('../proforma/service');
const { STATUSES, localToday } = require('../proforma/common');
const { renderPdf } = require('../proforma/pdf');
const { renderExcel } = require('../proforma/excel');
const register = require('../proforma/register');

const P = '/proforma-invoices';
const METHODS = ['CASH', 'MPESA', 'BANK', 'CHEQUE', 'OTHER'];

const ITEM = v.object({
  product_id: v.opt(v.str()),
  description: v.str(),
  part_number: v.opt(v.str()),
  kind: v.def(v.str({
    check: (x) => {
      const kind = (x || 'PART').trim().toUpperCase();
      if (kind !== 'PART' && kind !== 'SERVICE') throw new v.ValueError('Line kind must be PART or SERVICE');
      return kind;
    },
  }), 'PART'),
  quantity: v.def(v.decimal({
    check: (x) => { if (!(Number(x) > 0)) throw new v.ValueError('Quantity must be greater than zero'); return x; },
  }), '1'),
  unit_price_kes: v.def(v.int({
    check: (x) => { if (x < 0) throw new v.ValueError('Unit price cannot be negative'); return x; },
  }), 0),
});
const discountInRange = (x) => {
  if (Number(x) < 0 || Number(x) > 100) throw new v.ValueError('Discount must be between 0 and 100 percent');
  return x;
};
const someItems = (x) => {
  if (!x.length) throw new v.ValueError('A proforma invoice needs at least one item');
  return x;
};
// The number typed by staff: trimmed, optional (empty = numbered by the system), at most 20 characters.
const PI_NUMBER = v.opt(v.str({
  check: (x) => {
    const n = String(x).trim().replace(/\s+/g, ' ');
    if (!n) return null;
    if (n.length > 20) throw new v.ValueError('The proforma invoice number can be at most 20 characters');
    return n;
  },
}));
async function ensureNumberFree(t, number, exceptId) {
  const clash = await t.one('SELECT id FROM proforma_invoices WHERE lower(pi_number) = lower($1) AND ($2::uuid IS NULL OR id <> $2::uuid)', [number, exceptId || null]);
  if (clash) throw invalid(`Proforma invoice number ${number} is already used. Please type a different number`);
}
const TEXTS = {
  customer_phone: v.opt(v.str()), customer_email: v.opt(v.str()), customer_address: v.opt(v.str()),
  branch_id: v.opt(v.str()), notes: v.opt(v.str()), valid_until: v.opt(v.str()), invoice_date: v.opt(v.date()),
};

// The invoice, if this person may see it.
async function visible(conn, id, user) {
  const inv = await service.loadOne(conn, id);
  if (!inv) throw notFound('Proforma invoice');
  if (!service.FULL_VISIBILITY.includes(user.role) && inv.created_by_id !== user.id) {
    throw forbidden('You can only access proforma invoices you created');
  }
  return inv;
}
// The same, with the row locked for a change.
async function visibleForUpdate(t, id, user) {
  await t.q('SELECT 1 FROM proforma_invoices WHERE id = $1 FOR UPDATE', [id]);
  return visible(t, id, user);
}

async function listFor(req) {
  const { status } = v.query(req, { status: v.opt(v.str()) });
  const where = db.where();
  if (!service.FULL_VISIBILITY.includes(req.user.role)) where.add('i.created_by_id = ?', req.user.id);
  if (status) {
    if (!STATUSES.includes(status)) throw invalid(`Invalid status: ${status}`);
    where.add('i.status = ?', status.toUpperCase());
  }
  return service.load(db, where, 'ORDER BY i.created_at DESC');
}

module.exports = (r) => {
  r.post(P, 'secretary', async (req) => {
    const body = v.body(req, {
      pi_number: PI_NUMBER,
      customer_name: v.str(), ...TEXTS,
      discount_pct: v.def(v.decimal({ check: discountInRange }), '0'),
      items: v.list(ITEM, { check: someItems }),
    });
    return db.tx(async (t) => {
      const { items, subtotal } = await service.buildItems(t, body.items);
      const totals = service.computeTotals(subtotal, body.discount_pct);
      const { items: _, pi_number: typed, ...fields } = body;
      if (typed) await ensureNumberFree(t, typed, null);
      const row = await t.insert('proforma_invoices', {
        ...fields, ...totals, pi_number: typed || await service.nextPiNumber(t), subtotal_kes: subtotal,
        created_by_id: req.user.id,
      });
      const saved = await service.insertItems(t, row.id, items);
      const inv = await service.loadOne(t, row.id);
      return service.serialize({ ...inv, items: saved, discount_pct: body.discount_pct });
    });
  }, { status: 201 });

  r.get(P, 'secretary', async (req) => (await listFor(req)).map(service.serialize));

  r.get(`${P}/register/excel`, 'secretary', async (req, res) => {
    sendFile(res, await register.renderExcel(await listFor(req)), XLSX_TYPE, 'proforma_register.xlsx');
  });
  r.get(`${P}/register/pdf`, 'secretary', async (req, res) => {
    sendFile(res, await register.renderPdf(await listFor(req)), 'application/pdf', 'proforma_register.pdf', 'inline');
  });

  r.get(`${P}/:id`, 'secretary', async (req) => service.serialize(await visible(db, req.params.id, req.user)));

  // Full edit, only while still a draft.
  r.patch(`${P}/:id`, 'secretary', async (req) => {
    const body = v.body(req, {
      pi_number: PI_NUMBER,
      customer_name: v.opt(v.str()), ...TEXTS,
      discount_pct: v.opt(v.decimal({ check: discountInRange })),
      items: v.opt(v.list(ITEM, { check: someItems })),
    });
    return db.tx(async (t) => {
      const inv = await visibleForUpdate(t, req.params.id, req.user);
      if (inv.status !== 'draft') throw forbidden('Only a draft proforma invoice can be edited');
      const { items: lines, discount_pct: sentDiscount, ...fields } = body;
      if (fields.pi_number && fields.pi_number !== inv.pi_number) await ensureNumberFree(t, fields.pi_number, inv.id);
      else delete fields.pi_number;
      const discount = sentDiscount ?? inv.discount_pct;
      const changes = v.compact(fields);
      let subtotal = inv.subtotal_kes;
      let { items } = inv;
      if (lines !== null) {
        await service.restoreStock(t, inv.pi_number, req.user.id, 'edited');
        const built = await service.buildItems(t, lines);
        await t.q('DELETE FROM proforma_invoice_items WHERE proforma_invoice_id = $1', [inv.id]);
        items = await service.insertItems(t, inv.id, built.items);
        subtotal = built.subtotal;
        changes.subtotal_kes = subtotal;
      }
      Object.assign(changes, service.computeTotals(subtotal, discount), { discount_pct: Number(discount) });
      const row = await t.get('proforma_invoices', inv.id);
      await t.update('proforma_invoices', row, changes);
      const after = await service.loadOne(t, inv.id);
      return service.serialize({ ...after, items, discount_pct: discount });
    });
  });

  r.patch(`${P}/:id/status`, 'secretary', async (req) => {
    const body = v.body(req, {
      status: v.str(),
      paid_on: v.opt(v.date()),
      payment_method: v.opt(v.str({
        check: (x) => {
          if (!x.trim()) return null;
          const method = x.trim().toUpperCase();
          if (!METHODS.includes(method)) throw new v.ValueError('Payment method must be CASH, MPESA, BANK, CHEQUE or OTHER');
          return method;
        },
      })),
      payment_reference: v.opt(v.str()),
    });
    if (!STATUSES.includes(body.status)) throw invalid(`Invalid status: ${body.status}`);
    return db.tx(async (t) => {
      const inv = await visibleForUpdate(t, req.params.id, req.user);
      const old = inv.status;
      const next = body.status;
      const wasPaid = old === 'paid' || old === 'converted';
      if (next === old || (next === 'paid' && wasPaid)) return service.serialize(inv);

      const row = await t.get('proforma_invoices', inv.id);
      if (next === 'paid') {
        if (old !== 'sent' && old !== 'accepted') throw invalid('Mark the proforma invoice as sent before marking it paid');
        const paidOn = body.paid_on || localToday();
        const reference = (body.payment_reference || '').trim() || null;
        const stillOwed = service.paidAndBalance(inv)[1];
        await t.update('proforma_invoices', row, {
          status: next, paid_on: paidOn, payment_method: body.payment_method,
          payment_reference: reference, paid_by_id: req.user.id,
        });
        // What was still owed is received now, so the Debts page shows this payment too.
        if (stillOwed > 0) {
          await t.insert('proforma_payments', {
            proforma_invoice_id: inv.id, amount_kes: stillOwed, paid_on: paidOn, method: body.payment_method,
            reference, note: 'Balance paid — marked as paid', closes_invoice: true, recorded_by_id: req.user.id,
          });
        }
        // The customer has paid, so the parts are sold: take them off the shelf.
        await service.deductStock(t, inv.items, inv.branch_id, inv.pi_number, req.user.id);
      } else {
        const changes = { status: next };
        if (wasPaid) {
          Object.assign(changes, { paid_on: null, payment_method: null, payment_reference: null, paid_by_id: null });
        }
        await t.update('proforma_invoices', row, changes);
        // The payment that closed the invoice goes; earlier deposits stay.
        if (wasPaid) await t.q('DELETE FROM proforma_payments WHERE proforma_invoice_id = $1 AND closes_invoice = true', [inv.id]);
        if (wasPaid) {
          // With deposits still on file it is a pending payment again: the customer
          // keeps the parts and the balance is a debt. Otherwise put them back.
          const left = await t.one('SELECT count(*) AS n FROM proforma_payments WHERE proforma_invoice_id = $1', [inv.id]);
          if (next === 'draft' || next === 'void' || next === 'expired' || Number(left.n) === 0) {
            await service.restoreStock(t, inv.pi_number, req.user.id, `changed from paid to ${next}`);
          }
        } else if (next === 'draft' || next === 'void' || next === 'expired') {
          // A pending payment's parts go back when the invoice is voided, expires or returns to a draft.
          await service.restoreStock(t, inv.pi_number, req.user.id, `marked ${next}`);
        }
      }
      return service.serialize(await service.loadOne(t, inv.id));
    });
  });

  // A deposit or instalment. Any staff member can record money received, even on
  // a colleague's invoice, because the Debts page is shared by everyone. When the
  // payments reach the total the invoice becomes paid and its parts leave the shelf.
  r.post(`${P}/:id/payments`, 'secretary', async (req) => {
    const body = v.body(req, {
      amount_kes: v.int({ check: (x) => { if (x <= 0) throw new v.ValueError('The payment amount must be greater than zero'); return x; } }),
      paid_on: v.opt(v.date()),
      method: v.opt(v.str({
        check: (x) => {
          if (!x.trim()) return null;
          const method = x.trim().toUpperCase();
          if (!METHODS.includes(method)) throw new v.ValueError('Payment method must be CASH, MPESA, BANK, CHEQUE or OTHER');
          return method;
        },
      })),
      reference: v.opt(v.str()), note: v.opt(v.str()),
    });
    return db.tx(async (t) => {
      await t.q('SELECT 1 FROM proforma_invoices WHERE id = $1 FOR UPDATE', [req.params.id]);
      const inv = await service.loadOne(t, req.params.id);
      if (!inv) throw notFound('Proforma invoice');
      if (inv.status === 'draft') throw invalid('Mark the proforma invoice as sent before recording a payment');
      if (inv.status !== 'sent' && inv.status !== 'accepted') throw invalid('Payments can only be recorded on a sent or accepted proforma invoice');
      const balance = service.paidAndBalance(inv)[1];
      if (body.amount_kes > balance) throw invalid(`That is more than the balance still owed (KSh ${(balance / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })})`);
      const paidOn = body.paid_on || localToday();
      if (paidOn > localToday()) throw invalid('The payment date cannot be in the future');
      const completes = body.amount_kes === balance;
      const reference = (body.reference || '').trim() || null;
      await t.insert('proforma_payments', {
        proforma_invoice_id: inv.id, amount_kes: body.amount_kes, paid_on: paidOn, method: body.method || null,
        reference, note: (body.note || '').trim() || null, closes_invoice: completes, recorded_by_id: req.user.id,
      });
      if (completes) {
        const row = await t.get('proforma_invoices', inv.id);
        await t.update('proforma_invoices', row, {
          status: 'paid', paid_on: paidOn, payment_method: body.method || null, payment_reference: reference, paid_by_id: req.user.id,
        });
      }
      // Either way the parts are sold: fully paid, or a pending payment where the customer
      // takes the parts and the balance is a debt. Repeating it never takes them twice.
      await service.deductStock(t, inv.items, inv.branch_id, inv.pi_number, req.user.id,
        completes ? 'marked paid' : 'pending payment recorded (balance is a debt)');
      return service.serialize(await service.loadOne(t, inv.id));
    });
  }, { status: 201 });

  // Pending payment with nothing paid yet: the customer takes the parts and pays slowly.
  r.post(`${P}/:id/release-parts`, 'secretary', async (req) => db.tx(async (t) => {
    const inv = await visibleForUpdate(t, req.params.id, req.user);
    if (inv.status !== 'sent' && inv.status !== 'accepted') throw invalid('Mark the proforma invoice as sent before releasing its parts on credit');
    await service.deductStock(t, inv.items, inv.branch_id, inv.pi_number, req.user.id, 'pending payment (nothing paid yet, total is a debt)');
    return service.serialize(await service.loadOne(t, inv.id));
  }));

  // Correct a payment typed wrongly (amount, date, method, reference, note). Any staff
  // member can. The invoice follows the new figures: payments that now reach the total make
  // it paid, and a paid invoice whose payments now fall short goes back to sent.
  // Stock is never touched - the parts were released when the payment was first recorded.
  r.patch(`${P}/:id/payments/:paymentId`, 'secretary', async (req) => {
    const body = v.body(req, {
      amount_kes: v.int({ check: (x) => { if (x <= 0) throw new v.ValueError('The payment amount must be greater than zero'); return x; } }),
      paid_on: v.opt(v.date()),
      method: v.opt(v.str({
        check: (x) => {
          if (!x.trim()) return null;
          const method = x.trim().toUpperCase();
          if (!METHODS.includes(method)) throw new v.ValueError('Payment method must be CASH, MPESA, BANK, CHEQUE or OTHER');
          return method;
        },
      })),
      reference: v.opt(v.str()), note: v.opt(v.str()),
    });
    return db.tx(async (t) => {
      await t.q('SELECT 1 FROM proforma_invoices WHERE id = $1 FOR UPDATE', [req.params.id]);
      const inv = await service.loadOne(t, req.params.id);
      if (!inv) throw notFound('Proforma invoice');
      if (!['sent', 'accepted', 'paid'].includes(inv.status)) throw invalid('Payments can only be edited on a sent, accepted or paid proforma invoice');
      const pay = inv.payments.find((p) => p.id === req.params.paymentId);
      if (!pay) throw notFound('Payment');
      const paidOn = body.paid_on || String(pay.paid_on).slice(0, 10);
      if (paidOn > localToday()) throw invalid('The payment date cannot be in the future');
      const others = inv.payments.filter((p) => p.id !== pay.id).reduce((n, p) => n + p.amount_kes, 0);
      if (others + body.amount_kes > inv.total_kes) {
        throw invalid(`That would make the payments more than the invoice total. The most this payment can be is KSh ${((inv.total_kes - others) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`);
      }
      const reference = (body.reference || '').trim() || null;
      const completes = others + body.amount_kes === inv.total_kes;
      await t.q(
        'UPDATE proforma_payments SET amount_kes = $1, paid_on = $2, method = $3, reference = $4, note = $5, closes_invoice = $6, updated_at = now() WHERE id = $7',
        [body.amount_kes, paidOn, body.method || null, reference, (body.note || '').trim() || null, completes, pay.id],
      );
      const row = await t.get('proforma_invoices', inv.id);
      if (completes) {
        const latest = [...inv.payments.filter((p) => p.id !== pay.id).map((p) => String(p.paid_on).slice(0, 10)), paidOn].sort().pop();
        await t.update('proforma_invoices', row, {
          status: 'paid', paid_on: latest, payment_method: body.method || null, payment_reference: reference, paid_by_id: req.user.id,
        });
      } else if (inv.status === 'paid') {
        await t.update('proforma_invoices', row, { status: 'sent', paid_on: null, payment_method: null, payment_reference: null, paid_by_id: null });
      }
      return service.serialize(await service.loadOne(t, inv.id));
    });
  });

  // Remove a payment entered by mistake - directors and the administrator only.
  // An invoice that had been marked paid goes back to sent (the balance is owed
  // again). Stock is not touched (Redo this invoice does that).
  r.delete(`${P}/:id/payments/:paymentId`, 'secretary', async (req) => {
    if (!service.FULL_VISIBILITY.includes(req.user.role)) throw forbidden('Only a director or the administrator can remove a recorded payment');
    return db.tx(async (t) => {
      await t.q('SELECT 1 FROM proforma_invoices WHERE id = $1 FOR UPDATE', [req.params.id]);
      const inv = await service.loadOne(t, req.params.id);
      if (!inv) throw notFound('Proforma invoice');
      if (inv.status === 'converted') throw invalid('This invoice was converted to a sale, so its payments cannot be removed');
      if (!inv.payments.some((p) => p.id === req.params.paymentId)) throw notFound('Payment');
      await t.q('DELETE FROM proforma_payments WHERE id = $1 AND proforma_invoice_id = $2', [req.params.paymentId, inv.id]);
      if (inv.status === 'paid') {
        const row = await t.get('proforma_invoices', inv.id);
        await t.update('proforma_invoices', row, { status: 'sent', paid_on: null, payment_method: null, payment_reference: null, paid_by_id: null });
      }
      return service.serialize(await service.loadOne(t, inv.id));
    });
  });

  r.delete(`${P}/:id`, 'secretary', async (req) => {
    await db.tx(async (t) => {
      const inv = await visibleForUpdate(t, req.params.id, req.user);
      if (inv.status !== 'draft') throw forbidden('Only a draft proforma invoice can be deleted');
      await service.restoreStock(t, inv.pi_number, req.user.id, 'deleted');
      await t.remove('proforma_invoices', inv.id); // the lines go with it
    });
  });

  r.get(`${P}/:id/pdf`, 'secretary', async (req, res) => {
    const inv = await visible(db, req.params.id, req.user);
    sendFile(res, await renderPdf(inv), 'application/pdf', `${inv.pi_number}.pdf`, 'inline');
  });
  r.get(`${P}/:id/export/excel`, 'secretary', async (req, res) => {
    const inv = await visible(db, req.params.id, req.user);
    sendFile(res, await renderExcel(inv), XLSX_TYPE, `${inv.pi_number}.xlsx`);
  });
};
