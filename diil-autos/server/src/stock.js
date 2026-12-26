// Store: parts and supplies. The store manager receives deliveries (with a
// photo / scan of the supplier's invoice), and parts used on a job are taken
// out of stock and added to the customer's bill.
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { db, uuid, now, isId, audit, FILES_DIR } = require('./db');
const { allow } = require('./auth');
const { S, idOr, wrap, fail, event, touch, total } = require('./lib');

const r = express.Router();
const DIR = path.join(FILES_DIR, '_stock');
const upload = multer({ dest: path.join(FILES_DIR, '.incoming'), limits: { fileSize: 25 * 1024 * 1024 } });
const num = (v, d = 0) => (v === '' || v == null || Number.isNaN(Number(v)) ? d : Number(v));
const STORE = ['owner', 'storekeeper'];

// ---- Reserved stock: an unpaid sale or job holds items; they leave stock only when it is paid in full.
const reserved = (itemId) => db.prepare('SELECT COALESCE(SUM(qty), 0) AS n FROM stock_holds WHERE item_id = ?').get(itemId).n;
const available = (it) => Math.round((it.qty - reserved(it.id)) * 1000) / 1000;
function hold({ item, qty, saleId, jobId, jobItemId, userId }) {
  db.prepare('INSERT INTO stock_holds (id, item_id, qty, unit_cost, sale_id, job_id, job_item_id, user_id) VALUES (?,?,?,?,?,?,?,?)')
    .run(uuid(), item.id, qty, item.cost, saleId || null, jobId || null, jobItemId || null, userId);
}
/** Paid in full: the held items leave stock now (recorded in the store history). */
function settleHolds({ saleId, jobId }, userId) {
  const holds = db.prepare(`SELECT h.*, s.number AS sale_no, j.number AS job_no FROM stock_holds h LEFT JOIN sales s ON s.id = h.sale_id LEFT JOIN jobs j ON j.id = h.job_id
    WHERE ${saleId ? 'h.sale_id = ?' : 'h.job_id = ?'}`).all(saleId || jobId);
  for (const h of holds) {
    db.prepare('UPDATE stock_items SET qty = qty - ?, updated_at = ? WHERE id = ?').run(h.qty, now(), h.item_id);
    db.prepare("INSERT INTO stock_moves (id, item_id, job_id, kind, qty, unit_cost, note, user_id) VALUES (?,?,?,'used',?,?,?,?)")
      .run(uuid(), h.item_id, h.job_id, -h.qty, h.unit_cost, h.sale_no ? `Sold: ${h.sale_no} (paid)` : `Paid: ${h.job_no}`, userId);
    db.prepare('DELETE FROM stock_holds WHERE id = ?').run(h.id);
  }
  return holds.length;
}
/** The sale / job is fully paid? Then take its items out of stock. */
function settleIfPaid({ saleId, jobId }, userId) {
  const bal = saleId
    ? db.prepare('SELECT total - (SELECT COALESCE(SUM(amount),0) FROM sale_payments WHERE sale_id = sales.id) AS b FROM sales WHERE id = ?').get(saleId)?.b
    : (() => { const t = total(jobId); return t.balance; })();
  return bal != null && bal <= 0.009 ? settleHolds({ saleId, jobId }, userId) : 0;
}
/** The owner changed a part line's quantity: the reservation follows. */
const resizeHold = (jobItemId, qty) => db.prepare('UPDATE stock_holds SET qty = ? WHERE job_item_id = ?').run(qty, jobItemId);
const releaseHolds = ({ jobId, jobItemId }) => (jobItemId
  ? db.prepare('DELETE FROM stock_holds WHERE job_item_id = ?').run(jobItemId) : db.prepare('DELETE FROM stock_holds WHERE job_id = ?').run(jobId));

r.get('/stock', (req, res) => {
  const q = String(req.query.q || '').trim(); const like = `%${q.replace(/[%_]/g, '')}%`;
  res.json(db.prepare(`SELECT *, (SELECT COALESCE(SUM(h.qty), 0) FROM stock_holds h WHERE h.item_id = stock_items.id) AS reserved,
      (kind = 'part' AND reorder_level IS NOT NULL AND qty <= reorder_level) AS low FROM stock_items
    WHERE ? = '' OR name LIKE ? OR part_number LIKE ? OR barcode = ? ORDER BY name LIMIT 500`).all(q, like, like, q)
    .map((i) => (req.user.role === 'technician' ? { ...i, cost: undefined } : i))); // technicians see the owner's selling price, not the buying price
});

function saveItem(b, userId) {
  if (!S(b.name, 120)) throw fail(400, 'Item name is needed');
  const id = idOr(b.id);
  // Selling prices are set by the owner and the store manager.
  if (!['owner', 'storekeeper'].includes(db.prepare('SELECT role FROM users WHERE id = ?').get(userId)?.role)) b = { ...b, price: db.prepare('SELECT price FROM stock_items WHERE id = ?').get(id)?.price ?? 0 };
  const kind = b.kind === 'labour' ? 'labour' : 'part';
  db.prepare(`INSERT INTO stock_items (id, name, part_number, barcode, unit, cost, price, location, reorder_level, kind) VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, name = excluded.name, part_number = excluded.part_number, barcode = excluded.barcode, unit = excluded.unit,
      cost = excluded.cost, price = excluded.price, location = excluded.location, reorder_level = excluded.reorder_level, updated_at = ?`)
    .run(id, S(b.name, 120), S(b.part_number, 80), S(b.barcode, 80), S(b.unit, 20) || 'pcs', Math.max(0, num(b.cost)), Math.max(0, num(b.price)),
      S(b.location, 60), b.reorder_level === '' || b.reorder_level == null ? null : Math.max(0, num(b.reorder_level)), kind, now());
  // Lines already on open jobs that were waiting for this price get it now.
  if (num(b.price) > 0) db.prepare(`UPDATE job_items SET unit_price = ? WHERE item_id = ? AND unit_price <= 0
    AND job_id IN (SELECT id FROM jobs WHERE status NOT IN ('released','cancelled'))`).run(num(b.price), id);
  audit(userId, 'stock.item_saved', 'stock', id);
  return id;
}
r.post('/stock', allow(...STORE), wrap((req, res) => res.status(201).json({ id: saveItem(req.body || {}, req.user.id) })));
r.patch('/stock/:id', allow(...STORE), wrap((req, res) => {
  const it = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(req.params.id);
  if (!it) return res.status(404).json({ error: 'Not found' });
  const b = req.body || {};
  saveItem({ ...it, ...b, id: it.id }, req.user.id);
  if (b.qty !== undefined && num(b.qty, it.qty) !== it.qty) { // a count / correction
    const diff = num(b.qty) - it.qty;
    db.prepare('UPDATE stock_items SET qty = ? WHERE id = ?').run(num(b.qty), it.id);
    db.prepare("INSERT INTO stock_moves (id, item_id, kind, qty, note, user_id) VALUES (?,?,'adjust',?,?,?)").run(uuid(), it.id, diff, S(b.note, 200) || 'Stock count', req.user.id);
  }
  res.json(db.prepare('SELECT * FROM stock_items WHERE id = ?').get(it.id));
}));
r.get('/stock/:id/moves', allow(...STORE), (req, res) => res.json(db.prepare(`SELECT m.*, u.name AS user_name, j.number AS job_number, s.invoice_no, s.supplier
  FROM stock_moves m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN jobs j ON j.id = m.job_id LEFT JOIN stock_receipts s ON s.id = m.receipt_id
  WHERE m.item_id = ? ORDER BY m.created_at DESC LIMIT 200`).all(req.params.id)));

// A delivery: supplier invoice (photo / PDF) + its lines. New items are created on the way.
r.post('/stock/receipts', allow(...STORE), upload.single('file'), wrap((req, res) => {
  const b = req.body || {}; const f = req.file;
  const clean = () => f && fs.rm(f.path, () => {});
  if (isId(b.id) && db.prepare('SELECT 1 FROM stock_receipts WHERE id = ?').get(b.id)) { clean(); return res.json({ id: b.id }); } // offline replay
  let lines;
  try { lines = typeof b.lines === 'string' ? JSON.parse(b.lines) : b.lines; } catch { lines = null; }
  lines = (Array.isArray(lines) ? lines : []).filter((l) => (S(l.name) || isId(l.item_id)) && num(l.qty) > 0).slice(0, 300);
  if (!lines.length) { clean(); return res.status(400).json({ error: 'Add at least one item with a quantity' }); }
  const id = idOr(b.id);
  let stored = null;
  if (f) {
    if (!/^(image\/|application\/pdf)/.test(f.mimetype || '')) { clean(); return res.status(400).json({ error: 'The invoice must be a photo or a PDF' }); }
    fs.mkdirSync(DIR, { recursive: true });
    stored = `${id}${path.extname(f.originalname || '').slice(0, 8).replace(/[^.\w]/g, '') || (f.mimetype === 'application/pdf' ? '.pdf' : '.jpg')}`;
    fs.renameSync(f.path, path.join(DIR, stored));
  }
  const ownerPrice = (l) => (['owner', 'storekeeper'].includes(req.user.role) ? num(l.price) : 0); // selling prices: owner and store manager
  db.transaction(() => {
    const totalCost = lines.reduce((a, l) => a + num(l.qty) * Math.max(0, num(l.unit_cost)), 0);
    db.prepare('INSERT INTO stock_receipts (id, supplier, invoice_no, invoice_date, total, file_name, file_stored, file_mime, note, user_id) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, S(b.supplier, 120), S(b.invoice_no, 60), S(b.invoice_date, 20), Math.round(totalCost * 100) / 100, f ? S(f.originalname, 200) : null, stored, f ? S(f.mimetype, 80) : null, S(b.note, 1000), req.user.id);
    for (const l of lines) {
      let item = isId(l.item_id) ? db.prepare('SELECT * FROM stock_items WHERE id = ?').get(l.item_id) : null;
      if (!item && S(l.part_number)) item = db.prepare('SELECT * FROM stock_items WHERE part_number = ? COLLATE NOCASE').get(S(l.part_number));
      if (!item) item = db.prepare('SELECT * FROM stock_items WHERE name = ? COLLATE NOCASE').get(S(l.name, 120));
      const itemId = item ? item.id : saveItem({ name: l.name, part_number: l.part_number, unit: l.unit, price: l.price, location: l.location }, req.user.id);
      db.prepare('UPDATE stock_items SET qty = qty + ?, cost = CASE WHEN ? > 0 THEN ? ELSE cost END, price = CASE WHEN ? > 0 THEN ? ELSE price END, updated_at = ? WHERE id = ?')
        .run(num(l.qty), num(l.unit_cost), num(l.unit_cost), ownerPrice(l), ownerPrice(l), now(), itemId);
      db.prepare("INSERT INTO stock_moves (id, item_id, receipt_id, kind, qty, unit_cost, user_id) VALUES (?,?,?,'received',?,?,?)").run(uuid(), itemId, id, num(l.qty), Math.max(0, num(l.unit_cost)), req.user.id);
    }
  })();
  audit(req.user.id, 'stock.received', 'stock_receipt', id, `${lines.length} lines`);
  res.status(201).json({ id });
}));
// Read a photo of a supplier invoice and return its lines for the store manager to check.
const { scan } = require('./ocr');
r.post('/stock/receipts/read', allow(...STORE), upload.single('file'), wrap(async (req, res) => {
  const f = req.file;
  if (!f) return res.status(400).json({ error: 'Take a photo of the invoice' });
  try {
    if (!/^image\//.test(f.mimetype || '')) return res.status(400).json({ error: 'Take a photo of the invoice (PDFs are stored but not read)' });
    // 1. clean the photo into a scanner-like page and a searchable PDF, 2. read the items from it.
    const { text, pdf, ...out } = await scan(f.path);
    if (pdf) out.pdf = pdf.toString('base64'); // the clean copy is kept with the delivery
    const sum = out.lines.reduce((a, l) => a + l.qty * l.unit_cost, 0);
    if (out.total) out.total_matches = Math.abs(sum - out.total) <= Math.max(1, out.total * 0.01);
    const known = db.prepare('SELECT id, name, part_number, price FROM stock_items').all();
    for (const l of out.lines) { // match lines to items already in the store
      const k = known.find((x) => (l.part_number && x.part_number && x.part_number.toLowerCase() === l.part_number.toLowerCase()) || x.name.toLowerCase() === l.name.toLowerCase());
      if (k) Object.assign(l, { item_id: k.id, name: k.name, price: k.price || '' });
    }
    res.json({ ...out, text });
  } finally { fs.rm(f.path, () => {}); }
}));
r.get('/stock/receipts', allow(...STORE), (req, res) => res.json(db.prepare(`SELECT s.*, u.name AS user_name, (SELECT COUNT(*) FROM stock_moves m WHERE m.receipt_id = s.id) AS lines
  FROM stock_receipts s LEFT JOIN users u ON u.id = s.user_id ORDER BY s.created_at DESC LIMIT 200`).all()));
r.get('/stock/receipts/:id', allow(...STORE), (req, res) => {
  const s = db.prepare('SELECT * FROM stock_receipts WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).json({ error: 'Not found' });
  s.lines = db.prepare('SELECT m.*, i.name, i.part_number, i.unit FROM stock_moves m JOIN stock_items i ON i.id = m.item_id WHERE m.receipt_id = ?').all(s.id);
  res.json(s);
});
r.get('/stock/receipts/:id/file', allow(...STORE), (req, res) => {
  const s = db.prepare('SELECT * FROM stock_receipts WHERE id = ?').get(req.params.id);
  const p = s?.file_stored && path.join(DIR, s.file_stored);
  if (!p || !fs.existsSync(p)) return res.status(404).json({ error: 'No invoice file' });
  res.type(s.file_mime || 'application/octet-stream').sendFile(p);
});

/**
 * Put an entry from the store list on a job: parts are reserved (they leave stock when the job
 * is paid), labour is just priced. Every quote line comes from the store list, at its price.
 */
function addToJob({ itemId, jobId, qty: q, id, unitPrice }, user) {
  const it = db.prepare('SELECT * FROM stock_items WHERE id = ?').get(itemId);
  const j = db.prepare('SELECT id, number, status FROM jobs WHERE id = ?').get(jobId);
  if (!it || !j) throw fail(404, 'Choose the item or labour from the store list');
  if (['released', 'cancelled'].includes(j.status)) throw fail(400, 'This job is closed');
  const lineId = idOr(id);
  if (db.prepare('SELECT 1 FROM job_items WHERE id = ?').get(lineId)) return { id: lineId, ...total(j.id) }; // offline replay
  const qty = num(q, 1);
  if (!(qty > 0)) throw fail(400, 'Quantity is needed');
  const labour = it.kind === 'labour';
  if (!labour && qty > available(it)) throw fail(400, `Only ${available(it)} ${it.unit} of ${it.name} free in the store (${reserved(it.id)} reserved for unpaid jobs / sales)`);
  const price = unitPrice === '' || unitPrice == null || user.role !== 'owner' ? it.price : Math.max(0, num(unitPrice)); // the store list's price; only the owner changes it on a job
  db.transaction(() => {
    db.prepare('INSERT INTO job_items (id, job_id, kind, description, qty, unit_price, item_id) VALUES (?,?,?,?,?,?,?)')
      .run(lineId, j.id, labour ? 'labour' : 'part', `${it.name}${it.part_number ? ` (${it.part_number})` : ''}`, qty, price, it.id);
    if (!labour) {
      hold({ item: it, qty, jobId: j.id, jobItemId: lineId, userId: user.id }); // on the bill now; leaves stock when the job is paid in full
      event(j.id, 'part_reserved', `${qty} ${it.unit} ${it.name} reserved from the store (taken out of stock when paid)`, user.id);
    }
    touch(j.id);
  })();
  return { id: lineId, ...total(j.id) };
}
r.post('/stock/:id/issue', allow('owner', 'storekeeper', 'technician', 'receptionist'), wrap((req, res) => {
  const b = req.body || {};
  res.status(201).json(addToJob({ itemId: req.params.id, jobId: b.job_id, qty: b.qty, id: b.id, unitPrice: b.unit_price }, req.user));
}));

module.exports = r;
Object.assign(module.exports, { addToJob, resizeHold, hold, available, reserved, settleIfPaid, settleHolds, releaseHolds });
