// The way a job moves through the workshop:
// - digital hand-overs between reception, the store and the workshop (the receiver accepts);
// - in-app notifications;
// - reception sends the customer to the cashier;
// - job card / quote / invoice emailed to the customer.
const express = require('express');
const { db, uuid, now, audit } = require('./db');
const { allow } = require('./auth');
const { S, wrap, event, touch, PLACE_ROLE, PLACE_NAME, notify, emailCustomer, approveUrl } = require('./lib');

const r = express.Router();
const myPlace = (u) => Object.keys(PLACE_ROLE).find((p) => PLACE_ROLE[p] === u.role);
// Only the person / role it is handed to can accept it (store → store manager, workshop → technician, reception → receptionist).
const canAccept = (h, u) => h.to_user_id === u.id || (!h.to_user_id && PLACE_ROLE[h.to_place] === u.role);

r.post('/jobs/:id/handover', wrap((req, res) => {
  const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!j) return res.status(404).json({ error: 'Job not found' });
  if (['released', 'cancelled'].includes(j.status)) return res.status(400).json({ error: 'This job is closed' });
  const b = req.body || {};
  if (!PLACE_ROLE[b.to_place]) return res.status(400).json({ error: 'Hand it to reception, the store or the workshop' });
  if (req.user.role !== 'owner' && j.custody !== myPlace(req.user) && j.custody_user_id !== req.user.id) {
    return res.status(403).json({ error: `Only whoever has it now (${PLACE_NAME[j.custody] || j.custody}) can hand it over` });
  }
  if (b.to_place === j.custody && !b.to_user_id) return res.status(400).json({ error: `It is already at ${PLACE_NAME[j.custody]}` });
  if (b.to_user_id && !db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1').get(b.to_user_id)) return res.status(400).json({ error: 'Unknown person' });
  const id = uuid();
  db.transaction(() => {
    db.prepare("UPDATE handovers SET status = 'cancelled' WHERE job_id = ? AND status = 'pending'").run(j.id);
    db.prepare('INSERT INTO handovers (id, job_id, from_place, to_place, from_user_id, to_user_id, note) VALUES (?,?,?,?,?,?,?)')
      .run(id, j.id, j.custody, b.to_place, req.user.id, b.to_user_id || null, S(b.note, 500));
    event(j.id, 'handover', `${PLACE_NAME[j.custody] || j.custody} → ${PLACE_NAME[b.to_place]}: waiting to be accepted${S(b.note) ? ` (${S(b.note, 200)})` : ''}`, req.user.id);
    touch(j.id);
  })();
  notify({ users: b.to_user_id ? [b.to_user_id] : [], roles: b.to_user_id ? [] : [PLACE_ROLE[b.to_place]], except: req.user.id }, j.id,
    `${j.number} is being handed to you (${PLACE_NAME[b.to_place]}) by ${req.user.name}. Accept it when you have it.`);
  res.status(201).json({ id });
}));

r.post('/handovers/:id/accept', wrap((req, res) => {
  const h = db.prepare('SELECT * FROM handovers WHERE id = ?').get(req.params.id);
  if (!h || h.status !== 'pending') return res.status(400).json({ error: 'This hand-over is no longer open' });
  if (!canAccept(h, req.user)) return res.status(403).json({ error: 'This hand-over is for someone else' });
  const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(h.job_id);
  db.transaction(() => {
    db.prepare("UPDATE handovers SET status = 'accepted', accepted_by = ?, accepted_at = ? WHERE id = ?").run(req.user.id, now(), h.id);
    db.prepare('UPDATE jobs SET custody = ?, custody_user_id = ?, updated_at = ? WHERE id = ?').run(h.to_place, req.user.id, now(), j.id);
    db.prepare('INSERT INTO custody_log (id, job_id, from_place, to_place, given_by, received_by, note) VALUES (?,?,?,?,?,?,?)').run(uuid(), j.id, h.from_place, h.to_place, h.from_user_id, req.user.id, h.note);
    if (h.to_place === 'workshop' && !j.technician_id && req.user.role === 'technician') db.prepare('UPDATE jobs SET technician_id = ? WHERE id = ?').run(req.user.id, j.id);
    event(j.id, 'handover', `${PLACE_NAME[h.from_place] || h.from_place} → ${PLACE_NAME[h.to_place]}: received by ${req.user.name}`, req.user.id);
  })();
  audit(req.user.id, 'handover.accepted', 'job', j.id, `${h.from_place}→${h.to_place}`);
  notify({ users: [h.from_user_id], except: req.user.id }, j.id, `${req.user.name} received ${j.number} (${PLACE_NAME[h.to_place]})`);
  res.json({ ok: true });
}));

r.post('/handovers/:id/cancel', wrap((req, res) => {
  const h = db.prepare('SELECT * FROM handovers WHERE id = ?').get(req.params.id);
  if (!h || h.status !== 'pending') return res.status(400).json({ error: 'This hand-over is no longer open' });
  if (h.from_user_id !== req.user.id && req.user.role !== 'owner') return res.status(403).json({ error: 'Only the sender can cancel it' });
  db.prepare("UPDATE handovers SET status = 'cancelled' WHERE id = ?").run(h.id);
  event(h.job_id, 'handover', `Hand-over to ${PLACE_NAME[h.to_place]} cancelled`, req.user.id);
  res.json({ ok: true });
}));

/** Hand-overs waiting for me to accept, and the ones I sent that are not accepted yet. */
r.get('/handovers', (req, res) => {
  const rows = db.prepare(`SELECT h.*, j.number, j.status AS job_status, v.kind, v.make, v.model, v.plate, v.device_type, f.name AS from_name, t.name AS to_name
    FROM handovers h JOIN jobs j ON j.id = h.job_id JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN users f ON f.id = h.from_user_id LEFT JOIN users t ON t.id = h.to_user_id
    WHERE h.status = 'pending' ORDER BY h.created_at`).all();
  res.json({ incoming: rows.filter((h) => canAccept(h, req.user) && h.from_user_id !== req.user.id), outgoing: rows.filter((h) => h.from_user_id === req.user.id) });
});

const push = require('./push');
r.get('/push/key', (req, res) => res.json({ key: push.publicKey(), devices: push.count(req.user.id) }));
r.post('/push/subscribe', wrap((req, res) => { push.save(req.user.id, req.body?.subscription); res.status(201).json({ ok: true, devices: push.count(req.user.id) }); }));
r.post('/push/unsubscribe', wrap((req, res) => { push.remove(String(req.body?.endpoint || ''), req.user.id); res.json({ ok: true }); }));
r.post('/push/test', (req, res) => { push.sendTo([req.user.id], { title: 'DiiL Autos', body: 'Alerts are working on this device 🔔', url: '/', tag: 'test' }); res.json({ ok: true }); });

r.get('/notifications', (req, res) => res.json({
  unread: db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(req.user.id).n,
  items: db.prepare('SELECT n.*, j.number FROM notifications n LEFT JOIN jobs j ON j.id = n.job_id WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 40').all(req.user.id),
}));
r.post('/notifications/read', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 200) : null;
  if (ids?.length) db.prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).run(now(), req.user.id, ...ids);
  else db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now(), req.user.id);
  res.json({ ok: true });
});

// The customer came back: reception checks them and sends them to the cashier; the store brings the car / device out.
r.post('/jobs/:id/to-cashier', allow('owner', 'receptionist'), wrap((req, res) => {
  const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!j) return res.status(404).json({ error: 'Job not found' });
  if (j.status !== 'ready') return res.status(400).json({ error: 'The job is not ready for pickup yet' });
  db.prepare('UPDATE jobs SET at_cashier_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), j.id);
  event(j.id, 'at_cashier', `${S(req.body?.collected_by, 120) || 'Customer'} is here to collect: sent to the cashier`, req.user.id);
  notify({ roles: ['cashier'], except: req.user.id }, j.id, `Customer for ${j.number} is coming to pay and collect`);
  notify({ roles: ['storekeeper'], except: req.user.id }, j.id, `Customer is here for ${j.number}: bring it out for collection`);
  res.json({ ok: true });
}));

// Send the job card, quote or invoice to the customer's (confirmed) email.
r.post('/jobs/:id/email', allow('owner', 'receptionist', 'cashier'), wrap(async (req, res) => {
  if (!db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Job not found' });
  const what = ['card', 'quote', 'ready', 'invoice'].includes(req.body?.what) ? req.body.what : 'invoice';
  if (what === 'quote' && require('./jobActions').unpriced(req.params.id)) return res.status(400).json({ error: 'Some lines have no price yet: the owner sets the prices first' });
  const out = await emailCustomer(req.params.id, what, what === 'quote' ? { approve_url: approveUrl(req.params.id) } : {}, { whatsapp: false });
  if (!out.sent) return res.status(400).json({ error: out.reason });
  res.json(out);
}));

// Store: every customer car / device the store manager has signed for (with its tags), and those on the way.
r.get('/store/customer-items', allow('owner', 'storekeeper'), (req, res) => {
  const jobs = db.prepare(`SELECT j.id, j.number, j.status, j.bay, j.complaint, j.created_at, j.custody, h.name AS held_by, c.name AS customer_name,
      v.kind, v.make, v.model, v.year, v.plate, v.device_type, v.serial_number,
      (SELECT MAX(accepted_at) FROM handovers x WHERE x.job_id = j.id AND x.to_place = 'store' AND x.status = 'accepted') AS in_store_since
    FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN users h ON h.id = j.custody_user_id
    WHERE j.custody = 'store' AND j.status NOT IN ('released', 'cancelled') ORDER BY j.updated_at DESC`).all();
  const tagsOf = db.prepare('SELECT code, label, location FROM tags WHERE job_id = ? ORDER BY created_at');
  const coming = db.prepare(`SELECT h.id, h.created_at, h.note, j.id AS job_id, j.number, v.kind, v.make, v.model, v.plate, v.device_type, f.name AS from_name
    FROM handovers h JOIN jobs j ON j.id = h.job_id JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN users f ON f.id = h.from_user_id
    WHERE h.status = 'pending' AND h.to_place = 'store' ORDER BY h.created_at`).all();
  res.json({ in_store: jobs.map((j) => ({ ...j, tags: tagsOf.all(j.id) })), coming });
});

// Store history: customer cars / devices in and out of the store, and parts / stock in and out, with who and when.
r.get('/store/history', allow('owner', 'storekeeper'), (req, res) => {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : '0000';
  const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? `${req.query.to}T99` : '9999';
  const type = String(req.query.type || 'all');
  const rows = [];
  if (type !== 'stock') {
    for (const x of db.prepare(`SELECT l.*, j.id AS job_id, j.number, v.kind, v.make, v.model, v.plate, v.device_type, g.name AS given_name, rc.name AS received_name
      FROM custody_log l JOIN jobs j ON j.id = l.job_id JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN users g ON g.id = l.given_by LEFT JOIN users rc ON rc.id = l.received_by
      WHERE (l.from_place = 'store' OR l.to_place = 'store') AND l.at >= ? AND l.at <= ? ORDER BY l.at DESC LIMIT 500`).all(from, to)) {
      const tags = db.prepare('SELECT label FROM tags WHERE job_id = ?').all(x.job_id).map((t) => t.label);
      const what = x.kind === 'device' ? (x.device_type || 'Device') : [x.make, x.model].filter(Boolean).join(' ') || 'Car';
      rows.push({ at: x.at, dir: x.to_place === 'store' ? 'in' : 'out', type: 'customer', job_id: x.job_id, ref: x.number,
        what: `${what}${x.plate ? ` ${x.plate}` : ''}${tags.length ? ` (${tags.join(', ')})` : ''}`,
        from: x.from_place, to: x.to_place, given_by: x.given_name, received_by: x.received_name || (x.to_place === 'customer' ? 'Customer' : null), note: x.note });
    }
  }
  if (type !== 'customer') {
    for (const m of db.prepare(`SELECT m.*, s.name, s.unit, u.name AS user_name, u.role AS user_role, r.supplier, r.invoice_no, j.number AS job_number, j.id AS job_id
      FROM stock_moves m JOIN stock_items s ON s.id = m.item_id LEFT JOIN users u ON u.id = m.user_id LEFT JOIN stock_receipts r ON r.id = m.receipt_id LEFT JOIN jobs j ON j.id = m.job_id
      WHERE m.created_at >= ? AND m.created_at <= ? ORDER BY m.created_at DESC LIMIT 500`).all(from, to)) {
      rows.push({ at: m.created_at, dir: m.qty >= 0 ? 'in' : 'out', type: 'stock', job_id: m.job_id, ref: m.job_number || m.invoice_no || null,
        what: `${Math.abs(m.qty)} ${m.unit} ${m.name}`,
        from: m.kind === 'received' ? (m.supplier || 'Supplier') : m.kind === 'adjust' ? (m.qty >= 0 ? 'Stock count' : 'Store') : 'Store',
        to: m.kind === 'used' ? (m.job_number ? `Job ${m.job_number}` : (m.note || 'Sold')) : m.kind === 'adjust' ? (m.qty >= 0 ? 'Store' : 'Stock count') : 'Store',
        // In: who brought it (supplier) and who received it. Out: a technician taking it is "taken by"; anyone else "handed" it out.
        given_by: m.qty >= 0 ? (m.kind === 'received' ? (m.supplier || 'Supplier') : null) : (m.user_role === 'technician' ? null : m.user_name),
        received_by: m.qty >= 0 ? m.user_name : (m.user_role === 'technician' ? m.user_name : (m.kind === 'used' && !m.job_number ? 'Customer' : null)), note: m.kind === 'adjust' ? m.note : m.invoice_no ? `Invoice ${m.invoice_no}` : m.note });
    }
  }
  rows.sort((a, b) => (a.at < b.at ? 1 : -1));
  res.json(rows.slice(0, 800));
});

// Enquiries from the public page.
r.get('/enquiries', allow('owner', 'receptionist'), (req, res) => res.json(db.prepare(`SELECT e.*, u.name AS handled_name FROM enquiries e LEFT JOIN users u ON u.id = e.handled_by
  ORDER BY e.status = 'done', e.created_at DESC LIMIT 200`).all()));
r.post('/enquiries/:id/done', allow('owner', 'receptionist'), (req, res) => {
  db.prepare("UPDATE enquiries SET status = 'done', handled_by = ? WHERE id = ?").run(req.user.id, req.params.id);
  res.json({ ok: true });
});

module.exports = r;
