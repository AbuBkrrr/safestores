// Helpers shared by the API files: input cleaning, job reading, history,
// in-app notifications and customer emails.
const { db, uuid, now, isId } = require('./db');
const mail = require('./mail');
const push = require('./push');

const S = (v, n = 500) => (v == null || v === '' ? null : String(v).trim().slice(0, n) || null);
const idOr = (v) => (isId(v) ? v : uuid());
const wrap = (fn) => (req, res, next) => { try { const out = fn(req, res, next); if (out && out.catch) out.catch(next); } catch (e) { next(e); } };
const fail = (status, msg) => Object.assign(new Error(msg), { status });

const event = (jobId, type, note, userId) => db.prepare('INSERT INTO job_events (id, job_id, type, note, user_id) VALUES (?,?,?,?,?)').run(uuid(), jobId, type, S(note, 2000), userId || null);
const touch = (jobId) => db.prepare('UPDATE jobs SET updated_at = ? WHERE id = ?').run(now(), jobId);
const r2 = (n) => Math.round(n * 100) / 100;
/** The bill: lines, less the job's discount (in %), less payments. */
const total = (jobId) => {
  const sub = db.prepare('SELECT COALESCE(SUM(qty * unit_price), 0) AS t FROM job_items WHERE job_id = ?').get(jobId).t;
  const pct = db.prepare('SELECT discount_pct FROM jobs WHERE id = ?').get(jobId)?.discount_pct || 0;
  const disc = r2(sub * pct / 100); const t = r2(sub - disc);
  const p = db.prepare('SELECT COALESCE(SUM(amount), 0) AS p FROM payments WHERE job_id = ?').get(jobId).p;
  return { subtotal: r2(sub), discount_pct: pct, discount: disc, total: t, paid: r2(p), balance: r2(t - p) };
};
/** The same bill in SQL, for lists (j = the jobs table). */
const BILL_SQL = '((SELECT COALESCE(SUM(qty*unit_price),0) FROM job_items i WHERE i.job_id = j.id) * (1 - COALESCE(j.discount_pct,0) / 100.0))';
const getJob = (id) => db.prepare(`SELECT j.*, c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.email_verified AS customer_email_verified,
    u.name AS technician_name, h.name AS custody_user_name,
    v.kind, v.make, v.model, v.year, v.color, v.vin, v.plate, v.device_type, v.serial_number
  FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN vehicles v ON v.id = j.vehicle_id
  LEFT JOIN users u ON u.id = j.technician_id LEFT JOIN users h ON h.id = j.custody_user_id WHERE j.id = ?`).get(id);
const jobWithBill = (id) => {
  const j = getJob(id);
  if (!j) return null;
  return Object.assign(j, total(id), { items: db.prepare('SELECT * FROM job_items WHERE job_id = ? ORDER BY created_at').all(id) });
};

// Where a car / device can be, and which role looks after each place.
const PLACE_ROLE = { reception: 'receptionist', store: 'storekeeper', workshop: 'technician' };
const PLACE_NAME = { reception: 'Reception', store: 'Store', workshop: 'Workshop', customer: 'Customer' };

/** In-app notification to every active person in the given roles and/or to named people. */
function notify({ roles = [], users = [], except }, jobId, text) {
  const ids = new Set(users.filter(Boolean));
  if (roles.length) db.prepare(`SELECT id FROM users WHERE active = 1 AND role IN (${roles.map(() => '?').join(',')})`).all(...roles).forEach((u) => ids.add(u.id));
  if (except) ids.delete(except);
  const ins = db.prepare('INSERT INTO notifications (id, user_id, job_id, text) VALUES (?,?,?,?)');
  for (const uid of ids) ins.run(uuid(), uid, jobId || null, S(text, 500));
  // Also to their phones / computers, even when the app is closed or the screen is locked.
  const number = jobId ? db.prepare('SELECT number FROM jobs WHERE id = ?').get(jobId)?.number : null;
  require('./whatsapp').toOwners(ids, number ? `${number}: ${S(text, 300)}` : S(text, 300)); // and the owner's WhatsApp, if linked
  push.sendTo(ids, { title: number ? `DiiL Autos · ${number}` : 'DiiL Autos', body: S(text, 300), url: jobId ? `/jobs/${jobId}` : '/', tag: jobId || 'diil' });
  return ids.size;
}

/** Email the customer about a job, only if their address is confirmed. Never throws. */
async function emailCustomer(jobId, what, extra = {}, { force, whatsapp: wa = true } = {}) {
  const j = jobWithBill(jobId);
  const whatsapp = j && wa && ['quote', 'ready', 'invoice', 'payment'].includes(what) ? await whatsappCustomer(j, what, extra) : false;
  return { ...(await emailOnly(j, jobId, what, extra, force)), whatsapp };
}
/** The same news on the customer's WhatsApp (when the business number is linked). Never throws. */
async function whatsappCustomer(j, what, extra = {}) {
  const wa = require('./whatsapp');
  if (!wa.linked() || !j.customer_phone) return false;
  const naira = (n) => `₦${Math.round(Number(n) || 0).toLocaleString('en-NG')}`;
  const v = [j.make, j.model, j.year].filter(Boolean).join(' ') || j.device_type || 'vehicle';
  const text = {
    quote: `Hello ${String(j.customer_name).split(' ')[0]}, your quote for job ${j.number} (${v}) is ready: ${naira(j.total)}${j.discount ? ` after ${j.discount_pct}% discount` : ''}. See it and approve here: ${extra.approve_url || ''}`,
    ready: `Hello ${String(j.customer_name).split(' ')[0]}, job ${j.number} (${v}) is done and ready for pickup.${j.balance > 0.009 ? ` Balance to pay: ${naira(j.balance)}.` : ''} Bring your release code. DiiL Autos`,
    invoice: `DiiL Autos · job ${j.number} (${v}): total ${naira(j.total)}, paid ${naira(j.paid)}, balance ${naira(j.balance)}. Thank you!`,
    payment: `DiiL Autos: payment received for job ${j.number}. Paid ${naira(j.paid)}, balance ${naira(j.balance)}. Thank you!`,
  }[what];
  try { const out = await wa.send(j.customer_phone, text); if (out.sent) event(j.id, 'whatsapp', `${what} → +${out.to}`); return out.sent; } catch (e) { event(j.id, 'whatsapp_failed', `${what}: ${e.message}`); return false; }
}
async function emailOnly(j, jobId, what, extra, force) {
  if (!j || !j.customer_email || !mail.enabled()) return { sent: false, reason: !mail.enabled() ? 'Email is not set up on the server' : 'The customer has no email address' };
  if (!j.customer_email_verified && !force) return { sent: false, reason: 'The customer’s email is not confirmed yet' };
  try {
    const m = mail.jobMail(what, { ...j, ...extra });
    await mail.send(j.customer_email, m.subject, m.html);
    event(jobId, 'emailed', `${m.subject} → ${j.customer_email}`);
    return { sent: true, to: j.customer_email };
  } catch (e) {
    event(jobId, 'email_failed', `${what}: ${e.message}`);
    return { sent: false, reason: e.message };
  }
}

const approveUrl = (jobId) => `${(process.env.PUBLIC_URL || 'https://diilautos.com.ng').replace(/\/$/, '')}/approve/${jobId}?s=${require('./secure').approveSig(jobId)}`;

module.exports = { BILL_SQL, approveUrl, S, idOr, wrap, fail, event, touch, total, getJob, jobWithBill, PLACE_ROLE, PLACE_NAME, notify, emailCustomer };
