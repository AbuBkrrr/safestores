// DiiL Autos API. Creates accept a client-made `id`, so a change made offline
// and sent again later is stored once (the second copy is ignored).
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { spawn } = require('child_process');
const { db, uuid, now, isId, nextJobNumber, audit, FILES_DIR, DATA_DIR } = require('./db');
const { encrypt, decrypt, sign, verifyEmailToken } = require('./secure');
const { S, idOr, wrap, event, touch, total, getJob, notify, emailCustomer, approveUrl, BILL_SQL } = require('./lib');
const mail = require('./mail');
const { requireAuth, allow } = require('./auth');
const backup = require('./backup');

const r = express.Router();
const jobs = require('./jobActions');
const { STATUSES } = jobs;
const STAFF = ['owner', 'receptionist', 'technician', 'cashier', 'storekeeper'];
const twofa = require('./twofa');
const userView = (u) => ({ id: u.id, name: u.name, role: u.role, email: u.email || null, email_verified: !!u.email_verified, twofa_enabled: !!u.totp_enabled, twofa_required: twofa.required() });
// Staff confirm their email before using the app (when email is set up on the server).
const emailRequired = () => mail.enabled() && process.env.REQUIRE_STAFF_EMAIL !== '0';

// ---------------------------------------------------------------- setup / login
// A new shop server gets its staff from diilautos.com on the first sync: no separate owner set-up there.
const firstSyncPending = () => !!process.env.SYNC_UPSTREAM && !db.prepare("SELECT 1 FROM settings WHERE key = 'sync_pulled'").get();
r.get('/setup', (req, res) => res.json({ needsSetup: !firstSyncPending() && !db.prepare('SELECT 1 FROM users LIMIT 1').get(), syncing: firstSyncPending(), email: mail.enabled() }));
r.post('/setup', wrap((req, res) => {
  if (firstSyncPending()) return res.status(409).json({ error: 'This shop server is still copying the staff from diilautos.com. Check the internet, then sign in with your usual details.' });
  if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) return res.status(409).json({ error: 'Already set up' });
  const { name, phone, password } = req.body || {};
  if (!S(name) || !S(phone) || String(password || '').length < 8) return res.status(400).json({ error: 'Name, phone and a password of at least 8 characters are needed' });
  const u = { id: uuid(), name: S(name, 120), role: 'owner' };
  db.prepare('INSERT INTO users (id, name, phone, role, password_hash) VALUES (?,?,?,?,?)').run(u.id, u.name, S(phone, 40), 'owner', bcrypt.hashSync(password, 10));
  res.status(201).json({ token: sign(u), user: { ...u, email: null, email_verified: false }, email_required: emailRequired() });
}));
r.post('/auth/login', wrap((req, res) => {
  const { phone, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE phone = ? AND active = 1').get(S(phone, 40));
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) return res.status(401).json({ error: 'Wrong phone number or password' });
  if (u.totp_enabled) return res.json({ need_2fa: true, ticket: twofa.ticketFor(u) }); // step 2: the code from the app
  audit(u.id, 'login', 'user', u.id);
  res.json({ token: sign(u), user: userView(u), email_required: emailRequired() });
}));
r.post('/auth/2fa', wrap((req, res) => {
  const u = twofa.userFromTicket(req.body?.ticket);
  if (!u) return res.status(401).json({ error: 'Sign in again: that took too long' });
  const how = twofa.verifyUserCode(u, req.body?.code);
  if (!how) { audit(u.id, '2fa.failed', 'user', u.id); return res.status(401).json({ error: 'Wrong code' }); }
  audit(u.id, how === 'backup' ? 'login.backup_code' : 'login', 'user', u.id);
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
  res.json({ token: sign(fresh), user: userView(fresh), email_required: emailRequired(), backup_left: JSON.parse(fresh.backup_codes || '[]').length });
}));

r.use(requireAuth);
r.get('/me', (req, res) => res.json({ ...userView(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)), email_required: emailRequired() }));
r.use('/me/2fa', twofa.me);
r.use('/verify', require('./verify'));
r.post('/me/email', wrap((req, res) => {
  const email = verifyEmailToken(req.body?.email_token);
  if (!email) return res.status(400).json({ error: 'Confirm the email with the code first' });
  db.prepare('UPDATE users SET email = ?, email_verified = 1 WHERE id = ?').run(email, req.user.id);
  audit(req.user.id, 'user.email_confirmed', 'user', req.user.id, email);
  res.json(userView(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)));
}));
r.use((req, res, next) => (emailRequired() && !req.user.email_verified
  ? res.status(403).json({ error: 'Confirm your own staff email first (sign out and back in to get the code)', code: 'EMAIL_UNVERIFIED' }) : next()));
// When the owner requires it, everyone turns on two-step sign-in before using the app.
r.use((req, res, next) => (twofa.required() && !req.user.totp_enabled
  ? res.status(403).json({ error: 'Turn on two-step sign-in first', code: 'TWOFA_SETUP' }) : next()));
r.put('/settings/require-2fa', allow('owner'), wrap((req, res) => {
  const on = !!req.body?.on;
  if (on && !db.prepare('SELECT totp_enabled FROM users WHERE id = ?').get(req.user.id).totp_enabled) return res.status(400).json({ error: 'Turn on two-step sign-in for your own account first' });
  db.prepare("INSERT INTO settings (key, value) VALUES ('require_2fa', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(on ? '1' : '0');
  audit(req.user.id, on ? '2fa.required_on' : '2fa.required_off', 'settings', null);
  res.json({ required: on });
}));

// ---------------------------------------------------------------- staff
r.get('/users', (req, res) => res.json(db.prepare(`SELECT id, name, ${req.user.role === 'owner' ? 'phone, email, email_verified, totp_enabled, ' : ''}role, active, created_at FROM users WHERE deleted_at IS NULL ORDER BY name`).all()));
r.post('/users', allow('owner'), wrap((req, res) => {
  const { name, phone, role, password } = req.body || {};
  if (!S(name) || !S(phone) || !STAFF.includes(role) || String(password || '').length < 8) return res.status(400).json({ error: 'Name, phone, role and a password of at least 8 characters are needed' });
  if (db.prepare('SELECT 1 FROM users WHERE phone = ?').get(S(phone, 40))) return res.status(409).json({ error: 'That phone number already has an account' });
  const id = uuid();
  db.prepare('INSERT INTO users (id, name, phone, role, password_hash) VALUES (?,?,?,?,?)').run(id, S(name, 120), S(phone, 40), role, bcrypt.hashSync(password, 10));
  audit(req.user.id, 'user.created', 'user', id, role);
  res.status(201).json({ id });
}));
r.patch('/users/:id', allow('owner'), wrap((req, res) => {
  const { role, active, password, name, phone, email } = req.body || {};
  const target = db.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'Staff not found' });
  if (req.params.id === req.user.id && (active === false || (role && role !== 'owner'))) return res.status(400).json({ error: 'You cannot remove your own owner access' });
  if (name !== undefined) { if (!S(name, 120)) return res.status(400).json({ error: 'Name is needed' }); db.prepare('UPDATE users SET name = ? WHERE id = ?').run(S(name, 120), target.id); }
  if (phone !== undefined) {
    if (!S(phone, 40)) return res.status(400).json({ error: 'Phone is needed' });
    if (db.prepare('SELECT 1 FROM users WHERE phone = ? AND id <> ?').get(S(phone, 40), target.id)) return res.status(409).json({ error: 'That phone number already has an account' });
    db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(S(phone, 40), target.id);
  }
  if (email !== undefined) { // a new address must be confirmed again by that person
    const em = S(email, 160)?.toLowerCase() || null;
    if (em !== target.email) db.prepare('UPDATE users SET email = ?, email_verified = 0 WHERE id = ?').run(em, target.id);
  }
  if (role && !STAFF.includes(role)) return res.status(400).json({ error: 'Unknown role' });
  if (role) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, req.params.id);
  if (active !== undefined) db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, req.params.id);
  if (password) {
    if (String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), req.params.id);
  }
  if (req.body?.reset_2fa) { // lost phone: they set it up again at their next sign-in
    db.prepare('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled = 0, backup_codes = NULL, totp_last_step = NULL WHERE id = ?').run(target.id);
    audit(req.user.id, '2fa.reset', 'user', target.id);
  }
  audit(req.user.id, 'user.changed', 'user', req.params.id);
  res.json({ ok: true });
}));
// Remove a staff member: they can no longer sign in and leave the list; their past work keeps their name.
r.delete('/users/:id', allow('owner'), wrap((req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!u) return res.status(404).json({ error: 'Staff not found' });
  if (u.id === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account' });
  db.transaction(() => {
    db.prepare("UPDATE users SET active = 0, deleted_at = ?, phone = ?, email = NULL, email_verified = 0, password_hash = '!' WHERE id = ?").run(now(), `deleted:${u.id}`, u.id);
    db.prepare('DELETE FROM notifications WHERE user_id = ?').run(u.id);
    db.prepare('DELETE FROM push_subs WHERE user_id = ?').run(u.id);
    db.prepare("UPDATE handovers SET status = 'cancelled' WHERE status = 'pending' AND (to_user_id = ? OR from_user_id = ?)").run(u.id, u.id);
  })();
  audit(req.user.id, 'user.deleted', 'user', u.id, `${u.name} (${u.role})`);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- customers & vehicles
function upsertCustomer(c, userId) {
  if (isId(c.id) && db.prepare('SELECT 1 FROM customers WHERE id = ?').get(c.id) && !c.name) return c.id;
  const id = idOr(c.id);
  if (!S(c.name, 120)) throw Object.assign(new Error('Customer name is needed'), { status: 400 });
  // The email counts as confirmed with a fresh code check, or if it is the same confirmed address as before.
  const email = S(c.email, 160)?.toLowerCase() || null;
  const had = db.prepare('SELECT email, email_verified FROM customers WHERE id = ?').get(id);
  const verified = email && (verifyEmailToken(c.email_token) === email || (had?.email_verified && had.email === email)) ? 1 : 0;
  db.prepare(`INSERT INTO customers (id, name, phone, email, address, notes, email_verified) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, phone = excluded.phone, email = excluded.email, address = excluded.address, notes = excluded.notes,
      email_verified = excluded.email_verified, updated_at = ?`)
    .run(id, S(c.name, 120), S(c.phone, 40), email, S(c.address, 300), S(c.notes, 2000), verified, now());
  audit(userId, 'customer.saved', 'customer', id);
  return id;
}
function upsertVehicle(v, customerId, userId) {
  if (isId(v.id) && db.prepare('SELECT 1 FROM vehicles WHERE id = ?').get(v.id) && !v.make && !v.vin && !v.plate && !v.device_type) return v.id;
  const id = idOr(v.id);
  const kind = v.kind === 'device' ? 'device' : 'car';
  db.prepare(`INSERT INTO vehicles (id, customer_id, kind, make, model, year, color, engine, vin, plate, device_type, serial_number, notes)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET customer_id = excluded.customer_id, kind = excluded.kind, make = excluded.make, model = excluded.model, year = excluded.year,
      color = excluded.color, engine = excluded.engine, vin = excluded.vin, plate = excluded.plate, device_type = excluded.device_type,
      serial_number = excluded.serial_number, notes = excluded.notes, updated_at = ?`)
    .run(id, customerId, kind, S(v.make, 60), S(v.model, 60), S(v.year, 10), S(v.color, 30), S(v.engine, 60),
      S(v.vin, 40)?.toUpperCase() || null, S(v.plate, 20)?.toUpperCase() || null, S(v.device_type, 60), S(v.serial_number, 80), S(v.notes, 2000), now());
  audit(userId, 'vehicle.saved', 'vehicle', id);
  return id;
}
// Technicians work on the car only: no customer details, no prices or payments.
const isTech = (req) => req.user.role === 'technician';
// Prices are for the owner and reception (and the cashier, who collects the money).
const seesPrices = (req) => ['owner', 'receptionist', 'cashier'].includes(req.user.role);
const noCustomer = (o) => ({ ...o, customer_name: undefined, customer_phone: undefined, customer_email: undefined, customer_email_verified: undefined, customer_id: undefined });
r.use(['/customers', '/customers/:id', '/customers/:id/export'], (req, res, next) => (isTech(req) ? res.status(403).json({ error: 'Technicians do not see customer details' }) : next()));
const like = (q) => `%${String(q || '').trim().replace(/[%_]/g, '')}%`;

r.get('/customers', (req, res) => res.json(db.prepare(
  `SELECT c.*, (SELECT COUNT(*) FROM vehicles v WHERE v.customer_id = c.id) AS vehicles, (SELECT COUNT(*) FROM jobs j WHERE j.customer_id = c.id) AS jobs
   FROM customers c WHERE ? = '' OR c.name LIKE ? OR c.phone LIKE ? ORDER BY c.updated_at DESC LIMIT 200`).all(String(req.query.q || '').trim(), like(req.query.q), like(req.query.q))));
r.post('/customers', wrap((req, res) => res.status(201).json({ id: upsertCustomer(req.body || {}, req.user.id) })));
r.patch('/customers/:id', wrap((req, res) => res.json({ id: upsertCustomer({ ...(req.body || {}), id: req.params.id }, req.user.id) })));
r.get('/customers/:id', (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  c.vehicles = db.prepare('SELECT * FROM vehicles WHERE customer_id = ? ORDER BY updated_at DESC').all(c.id);
  c.jobs = db.prepare('SELECT id, number, status, created_at, vehicle_id FROM jobs WHERE customer_id = ? ORDER BY created_at DESC').all(c.id);
  c.sales = db.prepare(`SELECT s.id, s.number, s.total, s.created_at, s.total - (SELECT COALESCE(SUM(amount),0) FROM sale_payments p WHERE p.sale_id = s.id) AS balance
    FROM sales s WHERE s.customer_id = ? ORDER BY s.created_at DESC`).all(c.id);
  res.json(c);
});

r.get('/vehicles', (req, res) => res.json(db.prepare(
  `SELECT v.*, c.name AS customer_name, c.phone AS customer_phone FROM vehicles v JOIN customers c ON c.id = v.customer_id
   WHERE ? = '' OR v.vin LIKE ? OR v.plate LIKE ? OR v.make LIKE ? OR v.model LIKE ? OR v.serial_number LIKE ? OR c.phone LIKE ? OR c.name LIKE ?
   ORDER BY v.updated_at DESC LIMIT 200`).all(String(req.query.q || '').trim(), ...Array(7).fill(like(req.query.q))).map((v) => (isTech(req) ? noCustomer(v) : v))));
r.post('/vehicles', wrap((req, res) => {
  const b = req.body || {};
  if (!isId(b.customer_id) || !db.prepare('SELECT 1 FROM customers WHERE id = ?').get(b.customer_id)) return res.status(400).json({ error: 'Choose the customer first' });
  res.status(201).json({ id: upsertVehicle(b, b.customer_id, req.user.id) });
}));
r.patch('/vehicles/:id', wrap((req, res) => {
  const v = db.prepare('SELECT customer_id FROM vehicles WHERE id = ?').get(req.params.id);
  if (!v) return res.status(404).json({ error: 'Not found' });
  res.json({ id: upsertVehicle({ ...(req.body || {}), id: req.params.id }, v.customer_id, req.user.id) });
}));
const keyView = (k) => ({ ...k, secret_enc: undefined, has_secret: !!k.secret_enc });
r.get('/vehicles/:id', (req, res) => {
  const v = db.prepare('SELECT v.*, c.name AS customer_name, c.phone AS customer_phone FROM vehicles v JOIN customers c ON c.id = v.customer_id WHERE v.id = ?').get(req.params.id);
  if (!v) return res.status(404).json({ error: 'Not found' });
  v.jobs = db.prepare('SELECT id, number, status, complaint, created_at, released_at FROM jobs WHERE vehicle_id = ? ORDER BY created_at DESC').all(v.id);
  v.ecu = db.prepare('SELECT e.*, j.number AS job_number FROM ecu_records e LEFT JOIN jobs j ON j.id = e.job_id WHERE e.vehicle_id = ? ORDER BY e.created_at DESC').all(v.id);
  v.keys = db.prepare('SELECT k.*, j.number AS job_number FROM key_records k LEFT JOIN jobs j ON j.id = k.job_id WHERE k.vehicle_id = ? ORDER BY k.created_at DESC').all(v.id).map(keyView);
  v.files = db.prepare('SELECT a.*, j.number AS job_number FROM attachments a LEFT JOIN jobs j ON j.id = a.job_id WHERE a.vehicle_id = ? ORDER BY a.created_at DESC').all(v.id);
  res.json(isTech(req) ? noCustomer(v) : v);
});

// ---------------------------------------------------------------- jobs
r.get('/jobs', (req, res) => {
  const st = String(req.query.status || '');
  const open = st === 'open' || !!req.query.mine || !!req.query.custody || !!req.query.at_cashier;
  const custody = ['reception', 'store', 'workshop'].includes(req.query.custody) ? req.query.custody : '';
  const mine = req.query.mine ? req.user.id : '';
  const rows = db.prepare(`SELECT j.id, j.number, j.status, j.bay, j.complaint, j.created_at, j.updated_at, j.promised_at, j.custody, j.at_cashier_at, j.technician_id, j.wait_take,
      c.name AS customer_name, c.phone AS customer_phone, v.kind, v.make, v.model, v.plate, v.vin, v.device_type, u.name AS technician_name, h.name AS custody_user_name,
      ROUND(${BILL_SQL} - (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.job_id = j.id), 2) AS balance,
      (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.job_id = j.id AND substr(p.created_at,1,10) = ?) AS paid_today
    FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN vehicles v ON v.id = j.vehicle_id LEFT JOIN users u ON u.id = j.technician_id LEFT JOIN users h ON h.id = j.custody_user_id
    WHERE ((? = '' AND ? = 0) OR (? = 1 AND j.status NOT IN ('released','cancelled')) OR j.status = ?)
      AND (? = '' OR j.custody = ?) AND (? = '' OR j.technician_id = ? OR j.custody_user_id = ?) AND (? = 0 OR j.at_cashier_at IS NOT NULL)
      AND (? = '' OR (? = 'working' AND j.status IN ('diagnosing','approved','in_progress','quality_check'))
        OR (? = 'today' AND substr(j.created_at,1,10) = ?) OR (? = 'owing' AND j.status <> 'cancelled' AND balance > 0.009)
        OR (? = 'paid_today' AND paid_today > 0))
      AND (? = '' OR j.number LIKE ? OR v.plate LIKE ? OR v.vin LIKE ? OR c.phone LIKE ? OR c.name LIKE ?)
    ORDER BY j.updated_at DESC LIMIT 300`).all(now().slice(0, 10), st, open ? 1 : 0, open ? 1 : 0, st, custody, custody, mine, mine, mine, req.query.at_cashier ? 1 : 0,
    ...(() => { const v = ['working', 'today', 'owing', 'paid_today'].includes(req.query.view) ? req.query.view : ''; return [v, v, v, now().slice(0, 10), v, v]; })(),
    String(req.query.q || '').trim(), ...Array(5).fill(like(req.query.q))).map((x) => (isTech(req) ? { ...noCustomer(x), balance: undefined } : seesPrices(req) ? x : { ...x, balance: undefined, paid_today: undefined }));
  res.json(rows);
});

// Check-in: customer (new or existing) + vehicle/device (new or existing) + the job, in one go.
r.post('/jobs', allow('owner', 'receptionist'), wrap((req, res) => {
  const b = req.body || {};
  if (isId(b.id) && db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(b.id)) return res.status(200).json(getJob(b.id)); // already received (offline replay)
  const out = db.transaction(() => {
    const customerId = upsertCustomer(b.customer || {}, req.user.id);
    const vehicleId = upsertVehicle(b.vehicle || {}, customerId, req.user.id);
    const id = idOr(b.id);
    const number = nextJobNumber();
    const releaseCode = String(crypto.randomInt(100000, 999999));
    db.prepare(`INSERT INTO jobs (id, number, customer_id, vehicle_id, complaint, mileage, fuel_level, items_left, damage_notes, signature, bay, promised_at, release_code, created_by, custody, custody_user_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'reception',?)`)
      .run(id, number, customerId, vehicleId, S(b.complaint, 4000), S(b.mileage, 20), S(b.fuel_level, 20), S(b.items_left, 2000), S(b.damage_notes, 2000),
        typeof b.signature === 'string' && b.signature.startsWith('data:image/') && b.signature.length < 400000 ? b.signature : null,
        S(b.bay, 40), S(b.promised_at, 40), releaseCode, req.user.id, req.user.id);
    for (const label of (Array.isArray(b.tags) && b.tags.length ? b.tags : ['Car key']).slice(0, 10)) {
      db.prepare('INSERT INTO tags (code, job_id, label) VALUES (?,?,?)').run(`${number}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, id, S(label, 60) || 'Item');
    }
    event(id, 'received', 'Checked in at reception', req.user.id);
    if (b.wait_take) { // the customer waits: straight to a technician and back, no store
      db.prepare('UPDATE jobs SET wait_take = 1 WHERE id = ?').run(id);
      db.prepare("INSERT INTO handovers (id, job_id, from_place, to_place, from_user_id, note) VALUES (?,?,'reception','workshop',?,?)").run(uuid(), id, req.user.id, 'Wait & take: customer is waiting');
      event(id, 'handover', 'Wait & take · Reception → Workshop: waiting for a technician to accept', req.user.id);
    } else if (b.send_to_store !== false) { // reception hands it straight on to the store manager, who signs for it
      db.prepare("INSERT INTO handovers (id, job_id, from_place, to_place, from_user_id, note) VALUES (?,?,'reception','store',?,?)").run(uuid(), id, req.user.id, 'New check-in');
      event(id, 'handover', 'Reception → Store: waiting for the store manager to accept', req.user.id);
    }
    audit(req.user.id, 'job.created', 'job', id, number);
    return id;
  })();
  const j = getJob(out);
  const what = `${j.kind === 'device' ? (j.device_type || 'Device') : [j.make, j.model].filter(Boolean).join(' ') || 'Car'}${j.plate ? ` ${j.plate}` : ''}`;
  notify({ roles: b.wait_take ? ['technician'] : ['storekeeper', 'technician'], except: req.user.id }, out, `${b.wait_take ? '⏱ WAIT & TAKE (customer is waiting): ' : 'New job '}${j.number}: ${what}${j.complaint ? ` — ${j.complaint.slice(0, 120)}` : ''}`);
  if (b.send_email !== false) emailCustomer(out, 'card');
  res.status(201).json(j);
}));

r.get('/jobs/:id', (req, res) => {
  const j = getJob(req.params.id);
  if (!j) return res.status(404).json({ error: 'Job not found' });
  Object.assign(j, total(j.id));
  j.items = db.prepare('SELECT * FROM job_items WHERE job_id = ? ORDER BY created_at').all(j.id);
  j.payments = db.prepare('SELECT p.*, u.name AS user_name FROM payments p LEFT JOIN users u ON u.id = p.user_id WHERE job_id = ? ORDER BY p.created_at').all(j.id);
  // The full history is for the owner; staff see only the notes written on the job.
  j.events = db.prepare(`SELECT e.*, u.name AS user_name FROM job_events e LEFT JOIN users u ON u.id = e.user_id WHERE job_id = ? ${req.user.role === 'owner' ? '' : "AND e.type = 'note'"} ORDER BY e.created_at`).all(j.id);
  j.tags = db.prepare('SELECT * FROM tags WHERE job_id = ? ORDER BY created_at').all(j.id);
  j.files = db.prepare('SELECT * FROM attachments WHERE job_id = ? ORDER BY created_at DESC').all(j.id);
  j.ecu = db.prepare('SELECT * FROM ecu_records WHERE job_id = ? ORDER BY created_at DESC').all(j.id);
  j.keys = db.prepare('SELECT * FROM key_records WHERE job_id = ? ORDER BY created_at DESC').all(j.id).map(keyView);
  j.handovers = db.prepare(`SELECT h.*, f.name AS from_name, t.name AS to_name, a.name AS accepted_name FROM handovers h LEFT JOIN users f ON f.id = h.from_user_id
    LEFT JOIN users t ON t.id = h.to_user_id LEFT JOIN users a ON a.id = h.accepted_by WHERE h.job_id = ? ORDER BY h.created_at`).all(j.id);
  j.stock_used = db.prepare('SELECT m.*, s.name, s.unit FROM stock_moves m JOIN stock_items s ON s.id = m.item_id WHERE m.job_id = ? ORDER BY m.created_at').all(j.id);
  if (isTech(req)) Object.assign(j, noCustomer(j), { signature: undefined });
  if (!seesPrices(req)) { // every line (so they see the whole job), but no prices, totals or payments
    Object.assign(j, { items: j.items.map((i) => ({ ...i, unit_price: undefined, priced: i.unit_price > 0 })), payments: [], subtotal: undefined, discount: undefined, total: undefined, paid: undefined, balance: undefined });
    j.stock_used = j.stock_used.map((m) => ({ ...m, unit_cost: undefined }));
  }
  if (['technician', 'storekeeper'].includes(req.user.role)) j.release_code = undefined; // only reception / cashier / owner hand cars back
  if (!['owner', 'receptionist', 'cashier'].includes(req.user.role)) { j.customer_email = undefined; j.signature = undefined; }
  res.json(j);
});

r.patch('/jobs/:id', wrap((req, res) => {
  const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!j) return res.status(404).json({ error: 'Job not found' });
  const b = req.body || {};
  if (b.diagnosis !== undefined && !['owner', 'technician'].includes(req.user.role)) return res.status(403).json({ error: 'Only technicians write the diagnosis' });
  if (b.technician_id !== undefined && !['owner', 'receptionist', 'storekeeper'].includes(req.user.role)) return res.status(403).json({ error: 'Reception or the store manager assigns technicians' });
  const fields = { complaint: 4000, diagnosis: 8000, bay: 40, promised_at: 40, quality_note: 2000, items_left: 2000, damage_notes: 2000, mileage: 20, fuel_level: 20 };
  const sets = []; const vals = [];
  for (const [k, n] of Object.entries(fields)) if (b[k] !== undefined) { sets.push(`${k} = ?`); vals.push(S(b[k], n)); }
  if (b.technician_id !== undefined) {
    if (b.technician_id && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(b.technician_id)) return res.status(400).json({ error: 'Unknown technician' });
    sets.push('technician_id = ?'); vals.push(b.technician_id || null);
  }
  if (b.warranty_days !== undefined) { sets.push('warranty_days = ?'); vals.push(b.warranty_days === '' || b.warranty_days === null ? null : Math.max(0, parseInt(b.warranty_days, 10) || 0)); }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to change' });
  db.prepare(`UPDATE jobs SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, now(), j.id);
  if (b.bay !== undefined && S(b.bay) !== j.bay) event(j.id, 'moved', `Now kept at: ${S(b.bay) || '—'}`, req.user.id);
  if (b.technician_id !== undefined && b.technician_id !== j.technician_id) {
    event(j.id, 'assigned', `Technician: ${db.prepare('SELECT name FROM users WHERE id = ?').get(b.technician_id)?.name || 'none'}`, req.user.id);
    if (b.technician_id) notify({ users: [b.technician_id], except: req.user.id }, j.id, `You are assigned to job ${j.number}`);
  }
  if (b.diagnosis !== undefined && S(b.diagnosis) !== j.diagnosis) event(j.id, 'diagnosis', 'Diagnosis updated', req.user.id);
  res.json(getJob(j.id));
}));

r.post('/jobs/:id/status', wrap(async (req, res) => {
  const { status, note, approved_by } = req.body || {};
  await jobs.setStatus(req.params.id, status, req.user.id, { note, approved_by });
  res.json(getJob(req.params.id));
}));
// Technician: the lines are on the job; the owner prices them and reception sends the quote.
r.post('/jobs/:id/quote-ready', allow('owner', 'technician'), wrap((req, res) => {
  const j = db.prepare('SELECT id, number FROM jobs WHERE id = ?').get(req.params.id);
  if (!j) return res.status(404).json({ error: 'Job not found' });
  if (!db.prepare('SELECT 1 FROM job_items WHERE job_id = ?').get(j.id)) return res.status(400).json({ error: 'Add the items and labour first' });
  const n = jobs.unpriced(j.id);
  event(j.id, 'quote_ready', 'Items for the quote are in', req.user.id);
  notify({ roles: ['owner'], except: req.user.id }, j.id, n ? `${j.number}: quote items are in, ${n} line${n > 1 ? 's' : ''} to price` : `${j.number}: quote items are in`);
  notify({ roles: ['receptionist'], except: req.user.id }, j.id, n ? `${j.number}: quote items are in; waiting for the owner's prices before you send it` : `${j.number}: quote is ready to send to the customer`);
  res.json({ ok: true, unpriced: n });
}));
// Discount in % (reception up to the owner's limit).
r.post('/jobs/:id/discount', allow('owner', 'receptionist'), wrap((req, res) => res.json(jobs.setDiscount(req.params.id, req.body?.pct, req.user.id))));
r.use(require('./extras').router); // landing page slides, owner files, Drive link (owner)
// Shop settings everyone's screens need (no secrets).
const setting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value || '';
r.get('/settings', (req, res) => res.json({ max_discount_pct: jobs.maxDiscount(), whatsapp_linked: require('./whatsapp').linked(), tag_phone: setting('tag_phone'), tag_address: setting('tag_address'), tag_show: require('./public').tagShow() }));
// The shop's phone number and address printed on QR tags (owner).
r.put('/settings/tags', allow('owner'), wrap((req, res) => {
  const phone = S(req.body?.phone, 40) || ''; const address = S(req.body?.address, 120) || '';
  const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  put.run('tag_phone', phone); put.run('tag_address', address);
  const { TAG_FIELDS, tagShow } = require('./public');
  if (Array.isArray(req.body?.show)) put.run('tag_show', TAG_FIELDS.filter((k) => req.body.show.includes(k)).join(',') || 'none');
  audit(req.user.id, 'settings.tag_contact', 'settings', null, [phone, address, `scan shows: ${tagShow().join(', ') || 'nothing'}`].filter(Boolean).join(' · '));
  res.json({ tag_phone: phone, tag_address: address, tag_show: tagShow() });
}));
r.put('/settings/discount', allow('owner'), wrap((req, res) => {
  const p = Number(req.body?.max_discount_pct);
  if (!(p >= 0 && p <= 100)) return res.status(400).json({ error: 'Enter a percentage from 0 to 100' });
  db.prepare("INSERT INTO settings (key, value) VALUES ('max_discount_pct', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(p));
  audit(req.user.id, 'settings.max_discount', 'settings', null, `${p}%`);
  res.json({ max_discount_pct: p });
}));
// WhatsApp Business link (owner only). The token is write-only: it is never sent back.
r.get('/settings/whatsapp', allow('owner'), (req, res) => res.json(require('./whatsapp').status()));
r.put('/settings/whatsapp', allow('owner'), wrap((req, res) => {
  const wa = require('./whatsapp'); const b = req.body || {};
  if (b.unlink) { for (const k of ['wa_phone_id', 'wa_token', 'wa_app_secret', 'wa_display_number']) wa.set(k, ''); audit(req.user.id, 'whatsapp.unlinked', 'settings', null); return res.json(wa.status()); }
  if (b.phone_id !== undefined) { if (b.phone_id && !/^\d{5,30}$/.test(String(b.phone_id).trim())) return res.status(400).json({ error: 'The phone number ID is the long number from Meta (digits only)' }); wa.set('wa_phone_id', String(b.phone_id).trim()); }
  if (S(b.token, 1000)) wa.set('wa_token', S(b.token, 1000));
  if (S(b.app_secret, 200)) wa.set('wa_app_secret', S(b.app_secret, 200));
  if (b.number !== undefined) wa.set('wa_display_number', S(b.number, 30) || '');
  if (b.template !== undefined) { const t = String(b.template || '').trim(); if (t && !/^[a-z0-9_]{1,512}$/.test(t)) return res.status(400).json({ error: 'Template names are lower-case letters, numbers and _' }); wa.set('wa_template', t); }
  if (b.template_lang !== undefined) wa.set('wa_template_lang', S(b.template_lang, 15) || 'en');
  if (b.notify_owner !== undefined) wa.set('wa_notify_owner', b.notify_owner ? '1' : '0');
  if (!wa.status().verify_token) wa.set('wa_verify_token', crypto.randomBytes(16).toString('hex'));
  audit(req.user.id, 'whatsapp.settings', 'settings', null);
  res.json(wa.status());
}));
r.post('/settings/whatsapp/test', allow('owner'), wrap(async (req, res) => {
  const owner = db.prepare('SELECT phone FROM users WHERE id = ?').get(req.user.id);
  if (!owner?.phone) return res.status(400).json({ error: 'Add your phone number to your staff record first' });
  const out = await require('./whatsapp').send(owner.phone, 'DiiL Autos is linked to WhatsApp ✅ Reply *help* to see what you can do from here.');
  if (!out.sent) return res.status(400).json({ error: out.reason });
  res.json(out);
}));

r.post('/jobs/:id/notes', wrap((req, res) => {
  if (!db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Job not found' });
  if (!S(req.body?.note)) return res.status(400).json({ error: 'Write a note' });
  event(req.params.id, 'note', req.body.note, req.user.id); touch(req.params.id);
  res.status(201).json({ ok: true });
}));

// Quote lines are picked from the store list only (parts and labour), at the list price.
r.post('/jobs/:id/items', allow('owner', 'receptionist', 'technician', 'storekeeper'), wrap((req, res) => {
  const b = req.body || {};
  if (!isId(b.item_id)) return res.status(400).json({ error: 'Choose the item or labour from the store list' });
  res.status(201).json(require('./stock').addToJob({ itemId: b.item_id, jobId: req.params.id, qty: b.qty, id: b.id, unitPrice: b.unit_price }, req.user));
}));
r.patch('/items/:id', allow('owner'), wrap((req, res) => res.json(jobs.editItem(req.params.id, req.body || {}, req.user.id))));
r.delete('/items/:id', allow('owner'), (req, res) => { // only the owner deletes anything
  const it = db.prepare('SELECT job_id, kind FROM job_items WHERE id = ?').get(req.params.id);
  if (!it) return res.status(404).json({ error: 'Not found' });
  db.prepare('DELETE FROM job_items WHERE id = ?').run(req.params.id); require('./stock').releaseHolds({ jobItemId: req.params.id }); touch(it.job_id);
  res.json(total(it.job_id));
});

r.post('/jobs/:id/payments', allow('owner', 'cashier', 'receptionist'), wrap((req, res) => {
  const b = req.body || {};
  if (!db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Job not found' });
  const amount = Math.round(Number(b.amount) * 100) / 100;
  if (!(amount > 0) || !['cash', 'transfer', 'pos', 'other'].includes(b.method)) return res.status(400).json({ error: 'Amount and payment method are needed' });
  const id = idOr(b.id);
  const jobNo = db.prepare('SELECT number FROM jobs WHERE id = ?').get(req.params.id).number;
  const receiptNo = `${jobNo}-P${db.prepare('SELECT COUNT(*) AS n FROM payments WHERE job_id = ?').get(req.params.id).n + 1}`;
  const r1 = db.prepare('INSERT INTO payments (id, job_id, amount, method, reference, receipt_no, user_id) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
    .run(id, req.params.id, amount, b.method, S(b.reference, 120), receiptNo, req.user.id);
  if (r1.changes) require('./stock').settleIfPaid({ jobId: req.params.id }, req.user.id); // paid in full: reserved parts leave stock
  if (r1.changes) { event(req.params.id, 'payment', `${receiptNo}: paid ${amount.toLocaleString()} by ${b.method}${S(b.reference) ? ` (ref ${S(b.reference, 60)})` : ''}`, req.user.id); touch(req.params.id); audit(req.user.id, 'payment', 'job', req.params.id, amount); emailCustomer(req.params.id, 'payment', { last_payment: amount }); }
  res.status(201).json({ id, ...total(req.params.id) });
}));

// Hand the car / device back: needs the code on the customer's slip, and payment in full (owner can override).
r.post('/jobs/:id/release', allow('owner', 'receptionist', 'cashier', 'storekeeper'), wrap((req, res) => {
  const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!j) return res.status(404).json({ error: 'Job not found' });
  if (j.status === 'released') return res.json(getJob(j.id));
  const b = req.body || {};
  if (String(b.code || '').trim() !== j.release_code) return res.status(400).json({ error: 'The release code does not match the customer’s slip' });
  const t = total(j.id);
  if (t.balance > 0.009 && !(req.user.role === 'owner' && b.allow_unpaid)) return res.status(400).json({ error: `There is an unpaid balance of ${t.balance.toLocaleString()}`, balance: t.balance });
  db.prepare("UPDATE jobs SET status = ?, released_at = ?, released_to = ?, custody = 'customer', custody_user_id = ?, updated_at = ? WHERE id = ?").run('released', now(), S(b.released_to, 120) || 'customer', req.user.id, now(), j.id);
  db.prepare('INSERT INTO custody_log (id, job_id, from_place, to_place, given_by, note) VALUES (?,?,?,?,?,?)').run(uuid(), j.id, j.custody, 'customer', req.user.id, `Collected by ${S(b.released_to, 120) || 'the customer'}`);
  db.prepare("UPDATE handovers SET status = 'cancelled' WHERE job_id = ? AND status = 'pending'").run(j.id);
  event(j.id, 'released', `Handed to ${S(b.released_to, 120) || 'customer'}${t.balance > 0.009 ? ` with ${t.balance} unpaid (owner)` : ''}`, req.user.id);
  require('./stock').settleHolds({ jobId: j.id }, req.user.id); // handed over: its parts have left the store
  emailCustomer(j.id, 'invoice');
  db.prepare("UPDATE tags SET location = 'With customer' WHERE job_id = ?").run(j.id);
  audit(req.user.id, 'job.released', 'job', j.id);
  res.json(getJob(j.id));
}));

// ---------------------------------------------------------------- QR tags
r.get('/tags/:code', (req, res) => {
  const t = db.prepare('SELECT t.*, j.number, j.status FROM tags t JOIN jobs j ON j.id = t.job_id WHERE t.code = ?').get(String(req.params.code).trim().toUpperCase());
  if (!t) {
    const j = db.prepare('SELECT id, number, status FROM jobs WHERE number = ?').get(String(req.params.code).trim().toUpperCase());
    return j ? res.json({ job_id: j.id, number: j.number, status: j.status }) : res.status(404).json({ error: 'No job with that tag' });
  }
  res.json(t);
});
r.post('/jobs/:id/tags', wrap((req, res) => {
  const j = db.prepare('SELECT number FROM jobs WHERE id = ?').get(req.params.id);
  if (!j) return res.status(404).json({ error: 'Job not found' });
  const code = `${j.number}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  db.prepare('INSERT INTO tags (code, job_id, label, location) VALUES (?,?,?,?)').run(code, req.params.id, S(req.body?.label, 60) || 'Item', S(req.body?.location, 60));
  res.status(201).json({ code });
}));
r.patch('/tags/:code', wrap((req, res) => {
  const t = db.prepare('SELECT * FROM tags WHERE code = ?').get(req.params.code);
  if (!t) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE tags SET location = ?, label = COALESCE(?, label) WHERE code = ?').run(S(req.body?.location, 60), S(req.body?.label, 60), t.code);
  event(t.job_id, 'tag', `${t.label} → ${S(req.body?.location, 60) || '—'}`, req.user.id);
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- files (photos, ECU dumps, reports)
const upload = multer({ dest: path.join(FILES_DIR, '.incoming'), limits: { fileSize: 200 * 1024 * 1024 } });
const SENSITIVE = ['ecu_original', 'ecu_modified', 'key_data', 'device_file'];
r.post('/files', upload.single('file'), wrap(async (req, res) => {
  const b = req.body || {};
  const f = req.file;
  if (!f) return res.status(400).json({ error: 'Choose a file' });
  const clean = () => fs.rm(f.path, () => {});
  const v = db.prepare('SELECT id FROM vehicles WHERE id = ?').get(b.vehicle_id);
  if (!v) { clean(); return res.status(400).json({ error: 'Vehicle not found' }); }
  if (b.job_id && !db.prepare('SELECT 1 FROM jobs WHERE id = ? AND vehicle_id = ?').get(b.job_id, v.id)) { clean(); return res.status(400).json({ error: 'That job is for another vehicle' }); }
  const kind = ['photo', 'ecu_original', 'ecu_modified', 'key_data', 'device_file', 'diagnostic', 'document', 'other'].includes(b.kind) ? b.kind : 'other';
  if (isId(b.id)) { const had = db.prepare('SELECT * FROM attachments WHERE id = ?').get(b.id); if (had) { clean(); return res.json(had); } }
  const sha256 = await new Promise((resolve, reject) => { // streamed: device dumps can be large
    const h = crypto.createHash('sha256');
    fs.createReadStream(f.path).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
  const id = idOr(b.id);
  const stored = `${id}${path.extname(f.originalname || '').slice(0, 12).replace(/[^.\w]/g, '')}`;
  const dir = path.join(FILES_DIR, v.id); fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(f.path, path.join(dir, stored));
  db.prepare(`INSERT INTO attachments (id, vehicle_id, job_id, kind, label, original_name, stored_name, mime, size, sha256, uploaded_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, v.id, b.job_id || null, kind, S(b.label, 200), S(f.originalname, 200) || 'file', stored, S(f.mimetype, 100), f.size, sha256, req.user.id);
  if (b.job_id) { event(b.job_id, 'file', `${kind.replace('_', ' ')} added: ${S(f.originalname, 120)} (SHA-256 ${sha256.slice(0, 12)}…)`, req.user.id); touch(b.job_id); }
  audit(req.user.id, 'file.uploaded', 'attachment', id, `${kind} ${sha256}`);
  res.status(201).json(db.prepare('SELECT * FROM attachments WHERE id = ?').get(id));
}));
r.get('/files/:id', wrap((req, res) => {
  const a = db.prepare('SELECT * FROM attachments WHERE id = ?').get(req.params.id);
  if (!a) return res.status(404).json({ error: 'Not found' });
  if (SENSITIVE.includes(a.kind) && !['owner', 'technician'].includes(req.user.role)) return res.status(403).json({ error: 'Only technicians and the owner can open ECU, key and device files' });
  if (SENSITIVE.includes(a.kind)) audit(req.user.id, 'file.downloaded', 'attachment', a.id, a.kind);
  const p = path.join(FILES_DIR, a.vehicle_id, a.stored_name);
  if (!fs.existsSync(p)) return res.status(410).json({ error: 'The file is missing on the server — restore it from a backup' });
  res.setHeader('X-Content-SHA256', a.sha256);
  if (req.query.inline && a.kind === 'photo') return res.type(a.mime || 'image/jpeg').sendFile(p);
  res.download(p, a.original_name);
}));

// ---------------------------------------------------------------- brainbox (ECU) and keys
const fileOk = (id, vehicleId) => !id || !!db.prepare('SELECT 1 FROM attachments WHERE id = ? AND vehicle_id = ?').get(id, vehicleId);
r.use(require('./flow'));
r.use(require('./stock'));
r.use(require('./sales'));

r.post('/ecu', allow('owner', 'technician'), wrap((req, res) => {
  const b = req.body || {};
  if (!db.prepare('SELECT 1 FROM vehicles WHERE id = ?').get(b.vehicle_id)) return res.status(400).json({ error: 'Vehicle not found' });
  if (!fileOk(b.original_file_id, b.vehicle_id) || !fileOk(b.modified_file_id, b.vehicle_id)) return res.status(400).json({ error: 'Attach files from this vehicle' });
  const id = idOr(b.id);
  db.prepare(`INSERT INTO ecu_records (id, job_id, vehicle_id, ecu_type, part_number, hw_version, sw_version, operation, tool, original_file_id, modified_file_id, notes, user_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
    .run(id, b.job_id || null, b.vehicle_id, S(b.ecu_type, 80), S(b.part_number, 80), S(b.hw_version, 60), S(b.sw_version, 60), S(b.operation, 80), S(b.tool, 60),
      b.original_file_id || null, b.modified_file_id || null, S(b.notes, 4000), req.user.id);
  if (b.job_id) { event(b.job_id, 'ecu', `Brainbox: ${[S(b.operation), S(b.ecu_type), S(b.part_number)].filter(Boolean).join(' · ')}`, req.user.id); touch(b.job_id); }
  audit(req.user.id, 'ecu.saved', 'ecu', id);
  res.status(201).json({ id });
}));
r.post('/keys', allow('owner', 'technician'), wrap((req, res) => {
  const b = req.body || {};
  if (!db.prepare('SELECT 1 FROM vehicles WHERE id = ?').get(b.vehicle_id)) return res.status(400).json({ error: 'Vehicle not found' });
  const id = idOr(b.id);
  db.prepare(`INSERT INTO key_records (id, job_id, vehicle_id, key_type, transponder, keys_made, keys_total, tool, secret_enc, notes, user_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
    .run(id, b.job_id || null, b.vehicle_id, S(b.key_type, 60), S(b.transponder, 60), Math.max(0, parseInt(b.keys_made, 10) || 1),
      b.keys_total === '' || b.keys_total == null ? null : Math.max(0, parseInt(b.keys_total, 10) || 0), S(b.tool, 60), encrypt(S(b.secret, 2000)), S(b.notes, 4000), req.user.id);
  if (b.job_id) { event(b.job_id, 'keys', `Keys: ${parseInt(b.keys_made, 10) || 1} × ${S(b.key_type) || 'key'}${S(b.transponder) ? ` (${S(b.transponder)})` : ''}`, req.user.id); touch(b.job_id); }
  audit(req.user.id, 'keys.saved', 'key', id);
  res.status(201).json({ id });
}));
r.get('/keys/:id/secret', allow('owner', 'technician'), (req, res) => {
  const k = db.prepare('SELECT secret_enc FROM key_records WHERE id = ?').get(req.params.id);
  if (!k) return res.status(404).json({ error: 'Not found' });
  audit(req.user.id, 'keys.secret_viewed', 'key', req.params.id);
  res.json({ secret: decrypt(k.secret_enc) });
});

// ---------------------------------------------------------------- dashboard, search, audit
r.get('/dashboard', (req, res) => {
  const counts = Object.fromEntries(db.prepare("SELECT status, COUNT(*) AS n FROM jobs WHERE status NOT IN ('released','cancelled') GROUP BY status").all().map((x) => [x.status, x.n]));
  const day = now().slice(0, 10);
  res.json({
    counts,
    in_workshop: Object.values(counts).reduce((a, b) => a + b, 0),
    ready: db.prepare("SELECT j.id, j.number, c.name AS customer_name, c.phone AS customer_phone, v.make, v.model, v.plate, v.device_type, j.ready_at FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN vehicles v ON v.id = j.vehicle_id WHERE j.status = 'ready' ORDER BY j.ready_at").all(),
    overdue: db.prepare("SELECT j.id, j.number, j.status, j.promised_at, v.make, v.model, v.plate, v.device_type FROM jobs j JOIN vehicles v ON v.id = j.vehicle_id WHERE j.status NOT IN ('released','cancelled','ready') AND j.promised_at IS NOT NULL AND j.promised_at < ? ORDER BY j.promised_at").all(now()),
    long_stay: db.prepare("SELECT j.id, j.number, j.status, j.created_at, v.make, v.model, v.plate, v.device_type FROM jobs j JOIN vehicles v ON v.id = j.vehicle_id WHERE j.status NOT IN ('released','cancelled') AND j.created_at < ? ORDER BY j.created_at LIMIT 20").all(new Date(Date.now() - 14 * 864e5).toISOString()),
    today: {
      checked_in: db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE substr(created_at,1,10) = ?').get(day).n,
      released: db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE substr(released_at,1,10) = ?').get(day).n,
      takings: ['owner', 'cashier'].includes(req.user.role) ? db.prepare('SELECT COALESCE(SUM(amount),0) AS t FROM payments WHERE substr(created_at,1,10) = ?').get(day).t : undefined,
    },
    unpaid: ['owner', 'cashier'].includes(req.user.role) ? db.prepare(`SELECT COALESCE(SUM(t.total - t.paid), 0) AS owed FROM (
        SELECT j.id, ${BILL_SQL} AS total,
               (SELECT COALESCE(SUM(amount),0) FROM payments p WHERE p.job_id = j.id) AS paid
        FROM jobs j WHERE j.status <> 'cancelled') t WHERE t.total > t.paid`).get().owed : undefined,
  });
});
r.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ jobs: [], vehicles: [], customers: [] });
  const tag = db.prepare('SELECT job_id FROM tags WHERE code = ?').get(q.toUpperCase());
  res.json({
    tag_job_id: tag?.job_id || null,
    jobs: db.prepare("SELECT j.id, j.number, j.status, v.make, v.model, v.plate, v.device_type FROM jobs j JOIN vehicles v ON v.id = j.vehicle_id WHERE j.number LIKE ? ORDER BY j.created_at DESC LIMIT 20").all(like(q)),
    vehicles: db.prepare('SELECT v.id, v.kind, v.make, v.model, v.year, v.plate, v.vin, v.device_type, c.name AS customer_name FROM vehicles v JOIN customers c ON c.id = v.customer_id WHERE v.vin LIKE ? OR v.plate LIKE ? OR v.serial_number LIKE ? LIMIT 20').all(like(q), like(q), like(q)),
    customers: isTech(req) ? [] : db.prepare('SELECT id, name, phone FROM customers WHERE name LIKE ? OR phone LIKE ? LIMIT 20').all(like(q), like(q)),
  });
});
// Shop network & sync status (owner): this computer's network addresses, last sync, waiting changes.
r.get('/shop-status', allow('owner'), (req, res) => {
  const os = require('os');
  const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  const sync = require('./sync').status();
  res.json({ ...sync, lan: sync.role === 'shop' ? lan.map((ip) => `https://${ip}:${process.env.LAN_HTTPS_PORT || 4443}`) : [] });
});
r.post('/shop-status/sync-now', allow('owner'), wrap(async (req, res) => res.json(await require('./sync').syncOnce())));
r.get('/audit', allow('owner'), (req, res) => res.json(db.prepare('SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 500').all()));

// ---------------------------------------------------------------- backups & export
r.get('/backups', allow('owner'), (req, res) => res.json(backup.list()));
r.post('/backups', allow('owner'), wrap(async (req, res) => res.status(201).json(await backup.run())));
r.get('/backups/:name/download', allow('owner'), (req, res) => {
  const dir = backup.dirOf(req.params.name);
  if (!dir) return res.status(404).json({ error: 'Not found' });
  audit(req.user.id, 'backup.downloaded', 'backup', req.params.name);
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="diil-autos-backup-${req.params.name}.tar.gz"`);
  // The database snapshot of that day plus every stored file.
  const tar = spawn('tar', ['-czf', '-', '-C', dir, 'diil.db', '-C', DATA_DIR, 'files', '--exclude', 'files/.incoming']);
  tar.stdout.pipe(res);
  tar.on('error', () => res.end());
});
// Everything about one customer: their details, vehicles, jobs, records and files.
r.get('/customers/:id/export', allow('owner', 'receptionist'), wrap((req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const vehicles = db.prepare('SELECT * FROM vehicles WHERE customer_id = ?').all(c.id);
  const vIds = vehicles.map((v) => v.id);
  const inV = (sql) => (vIds.length ? db.prepare(sql.replace('?LIST', vIds.map(() => '?').join(','))).all(...vIds) : []);
  const data = {
    exported_at: now(), customer: c, vehicles,
    jobs: db.prepare('SELECT * FROM jobs WHERE customer_id = ?').all(c.id).map((j) => ({ ...j, signature: undefined, release_code: undefined, items: db.prepare('SELECT * FROM job_items WHERE job_id = ?').all(j.id), payments: db.prepare('SELECT * FROM payments WHERE job_id = ?').all(j.id), events: db.prepare('SELECT * FROM job_events WHERE job_id = ?').all(j.id) })),
    ecu_records: inV('SELECT * FROM ecu_records WHERE vehicle_id IN (?LIST)'),
    key_records: inV('SELECT * FROM key_records WHERE vehicle_id IN (?LIST)').map(keyView),
    files: inV('SELECT * FROM attachments WHERE vehicle_id IN (?LIST)'),
  };
  audit(req.user.id, 'customer.exported', 'customer', c.id);
  const tmp = fs.mkdtempSync(path.join(DATA_DIR, '.export-'));
  fs.writeFileSync(path.join(tmp, 'customer.json'), JSON.stringify(data, null, 2));
  const args = ['-czf', '-', '-C', tmp, 'customer.json', ...vIds.filter((id) => fs.existsSync(path.join(FILES_DIR, id))).flatMap((id) => ['-C', FILES_DIR, id])];
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="customer-${c.name.replace(/[^\w-]+/g, '_')}.tar.gz"`);
  const tar = spawn('tar', args);
  tar.stdout.pipe(res);
  tar.on('close', () => fs.rm(tmp, { recursive: true, force: true }, () => {}));
}));

module.exports = r;
