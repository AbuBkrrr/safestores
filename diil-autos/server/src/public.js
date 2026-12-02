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

r.post('/track', (req, res) => {
  const number = String(req.body?.number || '').trim().toUpperCase().replace(/^(\d+)$/, (n) => `DA-${n.padStart(6, '0')}`);
  const code = String(req.body?.code || '').replace(/\D/g, '');
  const j = /^DA-\d{6}$/.test(number) && code.length === 6 && db.prepare(`SELECT j.*, v.kind, v.make, v.model, v.year, v.plate, v.device_type FROM jobs j JOIN vehicles v ON v.id = j.vehicle_id
    WHERE j.number = ? AND j.release_code = ?`).get(number, code);
  if (!j) return res.status(404).json({ error: 'No job matches that number and release code. Check your job card.' });
  const t = db.prepare('SELECT COALESCE(SUM(qty*unit_price),0) AS t FROM job_items WHERE job_id = ?').get(j.id).t;
  const p = db.prepare('SELECT COALESCE(SUM(amount),0) AS p FROM payments WHERE job_id = ?').get(j.id).p;
  res.json({
    number: j.number, status: j.status, label: LABEL[j.status] || j.status, step: STEP[j.status] ?? 1,
    vehicle: j.kind === 'device' ? (j.device_type || 'Device') : [j.make, j.model, j.year].filter(Boolean).join(' ') || 'Vehicle', plate: j.plate,
    checked_in: j.created_at, promised_at: j.promised_at, ready_at: j.ready_at, released_at: j.released_at, updated_at: j.updated_at,
    total: Math.round(t * 100) / 100, balance: Math.round((t - p) * 100) / 100,
  });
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
