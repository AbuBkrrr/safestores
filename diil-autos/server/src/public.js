// Public (no sign-in): the workshop's contact details for the landing page, and
// "track my car" with the job number + the release code from the customer's slip.
const express = require('express');
const { db, uuid } = require('./db');
const mail = require('./mail');

const r = express.Router();
const env = (k) => (process.env[k] || '').trim() || null;
const LABEL = { received: 'Received', diagnosing: 'Being diagnosed', awaiting_approval: 'Quote ready: waiting for your approval', approved: 'Approved: work about to start',
  in_progress: 'Work in progress', quality_check: 'Final checks', ready: 'Ready for pickup', released: 'Collected', cancelled: 'Cancelled' };
const STEP = { received: 1, diagnosing: 2, awaiting_approval: 2, approved: 3, in_progress: 3, quality_check: 3, ready: 4, released: 5, cancelled: 0 };

r.get('/info', (req, res) => res.json({
  phone: env('WORKSHOP_PHONE'), whatsapp: env('WORKSHOP_WHATSAPP') || env('WORKSHOP_PHONE'), email: env('WORKSHOP_EMAIL'),
  address: env('WORKSHOP_ADDRESS'), hours: env('WORKSHOP_HOURS'), map: env('WORKSHOP_MAP_URL'),
}));

// Photo slides for the landing page (the owner picks them in Staff → Landing page photos).
r.get('/slides', (req, res) => res.json(require('./extras').publicSlides()));

r.post('/track', (req, res) => {
  const number = String(req.body?.number || '').trim().toUpperCase().replace(/^(\d+)$/, (n) => `DA-${n.padStart(6, '0')}`);
  const code = String(req.body?.code || '').replace(/\D/g, '');
  const j = /^DA-W?\d{6}$/.test(number) && code.length === 6 && db.prepare(`SELECT j.*, v.kind, v.make, v.model, v.year, v.plate, v.device_type FROM jobs j JOIN vehicles v ON v.id = j.vehicle_id
    WHERE j.number = ? AND j.release_code = ?`).get(number, code);
  if (!j) return res.status(404).json({ error: 'No job matches that number and release code. Check your job card.' });
  const { total: t, paid: p } = require('./lib').total(j.id);
  res.json({
    number: j.number, status: j.status, label: LABEL[j.status] || j.status, step: STEP[j.status] ?? 1,
    vehicle: j.kind === 'device' ? (j.device_type || 'Device') : [j.make, j.model, j.year].filter(Boolean).join(' ') || 'Vehicle', plate: j.plate,
    checked_in: j.created_at, promised_at: j.promised_at, ready_at: j.ready_at, released_at: j.released_at, updated_at: j.updated_at,
    total: Math.round(t * 100) / 100, balance: Math.round((t - p) * 100) / 100,
  });
});

// A tag's QR scanned by anyone: the owner chooses what it shows (tag_show); the tag
// label and job number always. Tag codes carry a random part and this route is rate-limited.
const TAG_FIELDS = ['customer', 'customer_phone', 'vehicle', 'status', 'payment', 'contact'];
const tagShow = () => {
  const v = db.prepare("SELECT value FROM settings WHERE key = 'tag_show'").get()?.value;
  return v == null ? ['vehicle', 'status', 'contact'] : v.split(',').filter((k) => TAG_FIELDS.includes(k));
};
r.get('/tag/:code', (req, res) => {
  const t = db.prepare(`SELECT t.label, j.id, j.number, j.status, j.promised_at, c.name AS customer, c.phone AS customer_phone, v.kind, v.make, v.model, v.year, v.plate, v.device_type
    FROM tags t JOIN jobs j ON j.id = t.job_id JOIN customers c ON c.id = j.customer_id JOIN vehicles v ON v.id = j.vehicle_id WHERE t.code = ?`).get(String(req.params.code || '').trim().toUpperCase().slice(0, 60));
  if (!t) return res.status(404).json({ error: 'This tag is not known. Please call the workshop.' });
  const show = new Set(tagShow()); const s = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value || null;
  const out = { tag: t.label, number: t.number };
  if (show.has('customer')) out.customer = t.customer;
  if (show.has('customer_phone')) out.customer_phone = t.customer_phone || null;
  if (show.has('vehicle')) Object.assign(out, { vehicle: t.kind === 'device' ? (t.device_type || 'Device') : [t.make, t.model, t.year].filter(Boolean).join(' ') || 'Vehicle', plate: t.plate || null });
  if (show.has('status')) Object.assign(out, { status: t.status, label: LABEL[t.status] || t.status, promised_at: t.promised_at });
  if (show.has('payment')) {
    const { total: tot, paid } = require('./lib').total(t.id);
    out.payment = paid <= 0 ? (tot > 0 ? 'Not paid' : 'No charges yet') : paid + 0.005 >= tot ? 'Paid in full' : 'Part paid';
  }
  if (show.has('contact')) Object.assign(out, { phone: s('tag_phone') || env('WORKSHOP_PHONE'), address: s('tag_address') || env('WORKSHOP_ADDRESS') });
  res.json(out);
});

// The customer's quote link (from the email): see the quote, approve or decline.
const { approveSig } = require('./secure');
const crypto = require('crypto');
const sigOk = (id, s) => { const a = Buffer.from(approveSig(id)); const b = Buffer.from(String(s || '')); return a.length === b.length && crypto.timingSafeEqual(a, b); };
r.get('/quote/:id', (req, res) => {
  if (!sigOk(req.params.id, req.query.s)) return res.status(404).json({ error: 'This link is not valid' });
  const j = db.prepare(`SELECT j.id, j.number, j.status, j.diagnosis, j.complaint, j.approved_at, c.name AS customer_name, v.kind, v.make, v.model, v.year, v.plate, v.device_type
    FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN vehicles v ON v.id = j.vehicle_id WHERE j.id = ?`).get(req.params.id);
  if (!j) return res.status(404).json({ error: 'This link is not valid' });
  const items = db.prepare('SELECT kind, description, qty, unit_price FROM job_items WHERE job_id = ? ORDER BY created_at').all(j.id);
  const t = require('./lib').total(j.id);
  res.json({ ...j, customer_name: String(j.customer_name).split(' ')[0], items, subtotal: t.subtotal, discount_pct: t.discount_pct, discount: t.discount, total: t.total });
});
r.post('/quote/:id', (req, res) => {
  if (!sigOk(req.params.id, req.body?.s)) return res.status(404).json({ error: 'This link is not valid' });
  const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!j) return res.status(404).json({ error: 'This link is not valid' });
  if (j.status !== 'awaiting_approval') return res.status(409).json({ error: j.approved_at ? 'This quote was already approved. Thank you!' : 'This quote is not waiting for approval any more. Please call us.', status: j.status });
  const { now, uuid: id } = require('./db');
  const note = String(req.body?.note || '').trim().slice(0, 500);
  const { notify } = require('./lib');
  if (req.body?.decision === 'approve') {
    db.prepare("UPDATE jobs SET status = 'approved', approved_at = ?, approved_by = 'customer, online', updated_at = ? WHERE id = ?").run(now(), now(), j.id);
    db.prepare('INSERT INTO job_events (id, job_id, type, note) VALUES (?,?,?,?)').run(id(), j.id, 'approved', `Customer approved the quote online${note ? `: ${note}` : ''}`);
    notify({ users: [j.technician_id], roles: j.technician_id ? ['receptionist', 'owner'] : ['technician', 'receptionist', 'owner'] }, j.id, `✔ Customer approved the quote for ${j.number} online: start work`);
    return res.json({ status: 'approved' });
  }
  if (req.body?.decision === 'decline') {
    db.prepare('INSERT INTO job_events (id, job_id, type, note) VALUES (?,?,?,?)').run(id(), j.id, 'declined', `Customer declined the quote online${note ? `: ${note}` : ''}`);
    db.prepare('UPDATE jobs SET updated_at = ? WHERE id = ?').run(now(), j.id);
    notify({ roles: ['receptionist', 'owner'], users: [j.technician_id] }, j.id, `✖ Customer declined the quote for ${j.number}${note ? `: “${note}”` : ''}. Call them.`);
    return res.json({ status: 'declined' });
  }
  return res.status(400).json({ error: 'Choose approve or decline' });
});

// Enquiry form: saved, the owner and reception are alerted, and a copy goes to WORKSHOP_EMAIL.
const KINDS = { auction: 'Car auction bidding', repair: 'Repair / installation', other: 'Other' };
r.post('/enquiry', async (req, res) => {
  const b = req.body || {};
  const S = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
  if (S(b.website, 100)) return res.json({ ok: true }); // a hidden field only robots fill in
  const e = { id: uuid(), kind: KINDS[b.kind] ? b.kind : 'other', name: S(b.name, 120), phone: S(b.phone, 40), email: S(b.email, 160).toLowerCase(), car: S(b.car, 200), budget: S(b.budget, 80), message: S(b.message, 3000) };
  if (!e.name || (!e.phone && !e.email)) return res.status(400).json({ error: 'Please give your name and a phone number or email so we can reply.' });
  db.prepare('INSERT INTO enquiries (id, kind, name, phone, email, car, budget, message) VALUES (?,?,?,?,?,?,?,?)').run(e.id, e.kind, e.name, e.phone, e.email, e.car, e.budget, e.message);
  const { notify } = require('./lib');
  notify({ roles: ['owner', 'receptionist'] }, null, `New enquiry (${KINDS[e.kind]}) from ${e.name} ${e.phone}${e.car ? `: ${e.car}` : ''}${e.budget ? `, budget ${e.budget}` : ''}`);
  const to = env('WORKSHOP_EMAIL');
  if (to && mail.enabled()) {
    const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const rows = [['Type', KINDS[e.kind]], ['Name', e.name], ['Phone', e.phone], ['Email', e.email], ['Car', e.car], ['Budget', e.budget], ['Message', e.message]].filter(([, v]) => v);
    mail.send(to, `New enquiry: ${KINDS[e.kind]} from ${e.name}`, `<table cellpadding="6">${rows.map(([k, v]) => `<tr><td><b>${k}</b></td><td>${esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('')}</table>`).catch(() => {});
  }
  res.status(201).json({ ok: true });
});

module.exports = r;
module.exports.TAG_FIELDS = TAG_FIELDS;
module.exports.tagShow = tagShow;
