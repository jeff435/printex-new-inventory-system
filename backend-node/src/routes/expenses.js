'use strict';
// Port of the expenses part of backend/app/purchases/router.py
const db = require('../db');
const v = require('../validate');
const { zulu } = require('../purchases/common');

const expenseOut = (e) => ({
  branch_id: e.branch_id, category: e.category, description: e.description, amount: String(e.amount),
  incurred_at: zulu(e.incurred_at), id: e.id, created_at: zulu(e.created_at),
});

module.exports = (r) => {
  r.get('/expenses', 'staff', async (req) => {
    const { branch_id: branch } = v.query(req, { branch_id: v.opt(v.str()) });
    const rows = await db.find('expenses', `${branch ? 'WHERE branch_id = $1' : ''} ORDER BY created_at DESC`, branch ? [branch] : []);
    return rows.map(expenseOut);
  });

  r.post('/expenses', 'staff', async (req) => {
    const body = v.body(req, {
      branch_id: v.opt(v.str()), category: v.def(v.str(), 'other'), description: v.str({ minLength: 1 }),
      amount: v.decimal({ gt: 0 }), incurred_at: v.opt(v.datetime()),
    });
    return expenseOut(await db.insert('expenses', { ...body, created_by_id: req.user.id }));
  }, { status: 201 });
};
