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
const total = (jobId) => {
  const t = db.prepare('SELECT COALESCE(SUM(qty * unit_price), 0) AS t FROM job_items WHERE job_id = ?').get(jobId).t;
  const p = db.prepare('SELECT COALESCE(SUM(amount), 0) AS p FROM payments WHERE job_id = ?').get(jobId).p;
  return { total: Math.round(t * 100) / 100, paid: Math.round(p * 100) / 100, balance: Math.round((t - p) * 100) / 100 };
};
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
  push.sendTo(ids, { title: number ? `DiiL Autos · ${number}` : 'DiiL Autos', body: S(text, 300), url: jobId ? `/jobs/${jobId}` : '/', tag: jobId || 'diil' });
  return ids.size;
}

/** Email the customer about a job, only if their address is confirmed. Never throws. */
async function emailCustomer(jobId, what, extra = {}, { force } = {}) {
  const j = jobWithBill(jobId);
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

module.exports = { approveUrl, S, idOr, wrap, fail, event, touch, total, getJob, jobWithBill, PLACE_ROLE, PLACE_NAME, notify, emailCustomer };
