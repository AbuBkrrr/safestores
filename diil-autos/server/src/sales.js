// Counter sales: reception sells parts / items from the store straight to a
// customer (no job). Builds an invoice (DS-000123), takes stock out, and takes
// payment now or later. Linked to the customer so it shows in their history.
const express = require('express');
const { db, uuid, now, isId, audit } = require('./db');
const { allow } = require('./auth');
const { S, idOr, wrap, fail } = require('./lib');

const r = express.Router();
const SELL = ['owner', 'receptionist', 'cashier'];
const METHODS = ['cash', 'transfer', 'pos', 'other'];

function nextSaleNumber() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'sale_seq'").get();
  const n = (row ? Number(row.value) : 0) + 1;
  db.prepare("INSERT INTO settings (key, value) VALUES ('sale_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(n));
  const prefix = db.prepare("SELECT value FROM settings WHERE key = 'sale_prefix'").get()?.value || 'DS-';
  return `${prefix}${String(n).padStart(6, '0')}`;
}
const money = (saleId) => {
  const s = db.prepare('SELECT total FROM sales WHERE id = ?').get(saleId);
  const paid = db.prepare('SELECT COALESCE(SUM(amount),0) AS p FROM sale_payments WHERE sale_id = ?').get(saleId).p;
  return { total: s.total, paid: Math.round(paid * 100) / 100, balance: Math.round((s.total - paid) * 100) / 100 };
};
const full = (id) => {
  const s = db.prepare(`SELECT s.*, COALESCE(c.name, s.customer_name) AS customer, c.phone AS customer_phone, u.name AS user_name
    FROM sales s LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(id);
  if (!s) return null;
  return { ...s, ...money(id), items: db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(id),
    payments: db.prepare('SELECT p.*, u.name AS user_name FROM sale_payments p LEFT JOIN users u ON u.id = p.user_id WHERE sale_id = ? ORDER BY p.created_at').all(id) };
};
function addPayment(saleId, number, p, userId) {
  const amount = Math.round(Number(p.amount) * 100) / 100;
  if (!(amount > 0) || !METHODS.includes(p.method)) throw fail(400, 'Amount and payment method are needed');
  const n = db.prepare('SELECT COUNT(*) AS n FROM sale_payments WHERE sale_id = ?').get(saleId).n + 1;
  db.prepare('INSERT INTO sale_payments (id, sale_id, amount, method, reference, receipt_no, user_id) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
    .run(idOr(p.id), saleId, amount, p.method, S(p.reference, 120), `${number}-P${n}`, userId);
}

r.get('/sales', allow(...SELL, 'storekeeper'), (req, res) => res.json(db.prepare(`SELECT s.id, s.number, s.total, s.created_at, COALESCE(c.name, s.customer_name) AS customer,
    s.total - (SELECT COALESCE(SUM(amount),0) FROM sale_payments p WHERE p.sale_id = s.id) AS balance
  FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
  WHERE ? = '' OR s.customer_id = ? ORDER BY s.created_at DESC LIMIT 200`).all(String(req.query.customer || ''), String(req.query.customer || ''))));
r.get('/sales/:id', allow(...SELL, 'storekeeper'), (req, res) => { const s = full(req.params.id); return s ? res.json(s) : res.status(404).json({ error: 'Sale not found' }); });

r.post('/sales', allow(...SELL), wrap((req, res) => {
  const b = req.body || {};
  if (isId(b.id) && db.prepare('SELECT 1 FROM sales WHERE id = ?').get(b.id)) return res.json(full(b.id)); // offline replay
  const lines = (Array.isArray(b.items) ? b.items : []).filter((l) => Number(l.qty) > 0).slice(0, 100);
  if (!lines.length) return res.status(400).json({ error: 'Add at least one item' });
  const id = idOr(b.id);
  db.transaction(() => {
    // Customer: an existing one, a new one (name + phone / email), or a walk-in name.
    let customerId = isId(b.customer?.id) && db.prepare('SELECT 1 FROM customers WHERE id = ?').get(b.customer.id) ? b.customer.id : null;
    if (!customerId && S(b.customer?.name) && (S(b.customer?.phone) || S(b.customer?.email))) {
      customerId = uuid();
      db.prepare('INSERT INTO customers (id, name, phone, email) VALUES (?,?,?,?)').run(customerId, S(b.customer.name, 120), S(b.customer.phone, 40), S(b.customer.email, 160)?.toLowerCase() || null);
    }
    const number = nextSaleNumber();
    let totalAmt = 0;
    const rows = lines.map((l) => {
      const it = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(l.item_id);
      if (!it) throw fail(400, 'An item is no longer in the store');
      const qty = Number(l.qty);
      const { available, reserved } = require('./stock');
      if (it.kind !== 'labour' && qty > available(it)) throw fail(400, `Only ${available(it)} ${it.unit} of ${it.name} free in the store (${reserved(it.id)} reserved for unpaid jobs / sales)`);
      const price = l.unit_price === '' || l.unit_price == null || req.user.role !== 'owner' ? it.price : Math.max(0, Number(l.unit_price));
      if (!(price > 0)) throw fail(400, `${it.name} has no price yet: the owner sets it in the store list`);
      totalAmt += qty * price;
      return { it, qty, price };
    });
    db.prepare('INSERT INTO sales (id, number, customer_id, customer_name, total, note, user_id) VALUES (?,?,?,?,?,?,?)')
      .run(id, number, customerId, customerId ? null : (S(b.customer?.name, 120) || 'Walk-in customer'), Math.round(totalAmt * 100) / 100, S(b.note, 500), req.user.id);
    for (const { it, qty, price } of rows) {
      db.prepare('INSERT INTO sale_items (id, sale_id, item_id, description, qty, unit_price) VALUES (?,?,?,?,?,?)').run(uuid(), id, it.id, `${it.name}${it.part_number ? ` (${it.part_number})` : ''}`, qty, price);
      if (it.kind !== 'labour') require('./stock').hold({ item: it, qty, saleId: id, userId: req.user.id }); // reserved; leaves stock when paid in full
    }
    if (b.payment && Number(b.payment.amount) > 0) addPayment(id, number, b.payment, req.user.id);
    require('./stock').settleIfPaid({ saleId: id }, req.user.id);
    audit(req.user.id, 'sale.created', 'sale', id, number);
  })();
  res.status(201).json(full(id));
}));

r.post('/sales/:id/payments', allow(...SELL), wrap((req, res) => {
  const s = db.prepare('SELECT * FROM sales WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Sale not found' });
  db.transaction(() => { addPayment(s.id, s.number, req.body || {}, req.user.id); require('./stock').settleIfPaid({ saleId: s.id }, req.user.id); })();
  res.status(201).json(full(s.id));
}));

module.exports = r;
