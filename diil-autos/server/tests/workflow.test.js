// Staff and customer email confirmation, role hand-overs, notifications,
// the cashier step, customer emails, and the store (stock in, parts used).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-wf-'));
process.env.DIIL_SECRET_KEY = 'test-secret-key-test-secret-key-123456';
process.env.MAIL_TRANSPORT = 'memory';
const request = require('supertest');
const app = require('../src/app');
const { outbox } = require('../src/mail');

const lastCode = (to) => [...outbox].reverse().find((m) => m.to === to).html.match(/(\d{6})<\/p>/)[1];

test('the whole hand-over chain with emails', async () => {
  const api = request(app);
  const owner = (await api.post('/api/setup').send({ name: 'Owner', phone: '0800', password: 'owner-pass-1' })).body;
  assert.equal(owner.email_required, true);
  const O = { Authorization: `Bearer ${owner.token}` };
  // Nothing works until the email is confirmed.
  assert.equal((await api.get('/api/jobs').set(O)).body.code, 'EMAIL_UNVERIFIED');
  const confirm = async (H, email) => {
    const s = await api.post('/api/verify/send').set(H).send({ email });
    assert.equal(s.status, 201);
    assert.equal((await api.post('/api/verify/check').set(H).send({ id: s.body.id, code: '000000' })).status, 400);
    const c = await api.post('/api/verify/check').set(H).send({ id: s.body.id, code: lastCode(email.toLowerCase()) });
    assert.equal(c.status, 200);
    return c.body.email_token;
  };
  const me = await api.post('/api/me/email').set(O).send({ email_token: await confirm(O, 'Owner@Diil.test') });
  assert.equal(me.body.email_verified, true);
  assert.equal(me.body.email, 'owner@diil.test');
  assert.equal((await api.get('/api/jobs').set(O)).status, 200);

  const H = {};
  for (const [phone, role] of [['0801', 'receptionist'], ['0802', 'technician'], ['0803', 'cashier'], ['0804', 'storekeeper']]) {
    assert.equal((await api.post('/api/users').set(O).send({ name: role, phone, role, password: 'pass-1234' })).status, 201);
    H[role] = { Authorization: `Bearer ${(await api.post('/api/auth/login').send({ phone, password: 'pass-1234' })).body.token}` };
    await api.post('/api/me/email').set(H[role]).send({ email_token: await confirm(H[role], `${role}@diil.test`) });
  }
  const R = H.receptionist; const T = H.technician; const C = H.cashier; const K = H.storekeeper;

  // Technicians and the store don't check cars in.
  assert.equal((await api.post('/api/jobs').set(T).send({ customer: { name: 'x' }, vehicle: { make: 'y' } })).status, 403);
  // Reception confirms the customer's email at the counter, then checks the car in.
  const custToken = await confirm(R, 'musa@example.test');
  const sent = outbox.length;
  const j = (await api.post('/api/jobs').set(R).send({ customer: { name: 'Musa', phone: '0803', email: 'musa@example.test', email_token: custToken }, vehicle: { make: 'Toyota', plate: 'abc-1' }, complaint: 'No start' })).body;
  assert.equal(j.custody, 'reception');
  assert.equal(j.customer_email_verified, 1);
  await new Promise((r) => setImmediate(r));
  const card = outbox.slice(sent).find((m) => m.to === 'musa@example.test');
  assert.match(card.subject, /Job card/);
  assert.ok(card.html.includes(j.release_code));
  // An unconfirmed email gets nothing.
  const j2 = (await api.post('/api/jobs').set(R).send({ customer: { name: 'Ada', email: 'ada@example.test' }, vehicle: { make: 'Kia' } })).body;
  assert.equal(j2.customer_email_verified, 0);

  // Store manager and technicians are told about the new job.
  const kn = (await api.get('/api/notifications').set(K)).body;
  assert.ok(kn.items.some((n) => n.text.includes(j.number)));
  assert.ok((await api.get('/api/notifications').set(T)).body.unread >= 1);

  // Reception → store (made at check-in), the store accepts.
  const inbox = (await api.get('/api/handovers').set(K)).body.incoming.find((h) => h.job_id === j.id);
  assert.ok(inbox);
  assert.equal((await api.post(`/api/handovers/${inbox.id}/accept`).set(T)).status, 403); // not for the technician
  assert.equal((await api.post(`/api/handovers/${inbox.id}/accept`).set(K)).status, 200);
  let job = (await api.get(`/api/jobs/${j.id}`).set(O)).body;
  assert.equal(job.custody, 'store');
  // Reception no longer has it, so it can't hand it on.
  assert.equal((await api.post(`/api/jobs/${j.id}/handover`).set(R).send({ to_place: 'workshop' })).status, 403);
  // Store → workshop; the technician accepts and becomes the job's technician.
  assert.equal((await api.post(`/api/jobs/${j.id}/handover`).set(K).send({ to_place: 'workshop', note: 'Key in drawer 3' })).status, 201);
  const th = (await api.get('/api/handovers').set(T)).body.incoming[0];
  await api.post(`/api/handovers/${th.id}/accept`).set(T);
  job = (await api.get(`/api/jobs/${j.id}`).set(O)).body;
  assert.equal(job.custody, 'workshop');
  assert.equal(job.technician_name, 'technician');
  assert.equal((await api.get('/api/jobs?mine=1').set(T)).body.length, 1);

  // Roles: the cashier can't move the work, the technician can't take money.
  assert.equal((await api.post(`/api/jobs/${j.id}/status`).set(C).send({ status: 'diagnosing' })).status, 403);
  assert.equal((await api.post(`/api/jobs/${j.id}/payments`).set(T).send({ amount: 5, method: 'cash' })).status, 403);
  assert.equal((await api.patch(`/api/jobs/${j.id}`).set(R).send({ diagnosis: 'x' })).status, 403);

  // The store receives parts with a scanned invoice; the technician uses one on the job.
  const rec = await api.post('/api/stock/receipts').set(K).field('supplier', 'Auto Parts Ltd').field('invoice_no', 'INV-77')
    .field('lines', JSON.stringify([{ name: 'Spark plug', part_number: 'SP-1', qty: 8, unit_cost: 2000, price: 3500 }, { name: 'Engine oil 5L', qty: 3, unit_cost: 18000, price: 25000 }]))
    .attach('file', Buffer.from('fake-jpeg'), { filename: 'invoice.jpg', contentType: 'image/jpeg' });
  assert.equal(rec.status, 201);
  assert.equal((await api.post('/api/stock/receipts').set(T).field('lines', '[]')).status, 403);
  const plug = (await api.get('/api/stock?q=SP-1').set(T)).body[0];
  assert.equal(plug.qty, 8);
  const { db } = require('../src/db');
  assert.equal(db.prepare('SELECT price FROM stock_items WHERE id = ?').get(plug.id).price, 3500); // the store manager sets selling prices (here from the invoice)
  await api.patch(`/api/stock/${plug.id}`).set(T).send({ price: 1 }); // technicians can't
  assert.equal(db.prepare('SELECT price FROM stock_items WHERE id = ?').get(plug.id).price, 3500);
  assert.equal((await api.get(`/api/stock/receipts/${rec.body.id}/file`).set(K)).status, 200);
  assert.equal((await api.post(`/api/stock/${plug.id}/issue`).set(T).send({ job_id: j.id, qty: 9 })).status, 400);
  const moveId = '22222222-3333-4444-8555-666666666666';
  const used = await api.post(`/api/stock/${plug.id}/issue`).set(T).send({ id: moveId, job_id: j.id, qty: 4 });
  assert.equal(used.body.total, 14000);
  await api.post(`/api/stock/${plug.id}/issue`).set(T).send({ id: moveId, job_id: j.id, qty: 4 }); // replay: once
  // Reserved for the job, not taken out of stock until it is paid.
  const plugNow = (await api.get('/api/stock?q=SP-1').set(K)).body[0];
  assert.deepEqual([plugNow.qty, plugNow.reserved], [8, 4]);
  assert.equal((await api.post(`/api/stock/${plug.id}/issue`).set(T).send({ job_id: j.id, qty: 5 })).status, 400); // only 4 free

  // Quote → customer email; approval; work; done → store, reception and customer are told.
  await api.post(`/api/jobs/${j.id}/status`).set(T).send({ status: 'diagnosing' });
  await api.post(`/api/jobs/${j.id}/status`).set(R).send({ status: 'awaiting_approval' });
  await new Promise((r) => setImmediate(r));
  assert.ok(outbox.some((m) => m.to === 'musa@example.test' && /Quote/.test(m.subject) && m.html.includes('Spark plug')));
  await api.post(`/api/jobs/${j.id}/status`).set(R).send({ status: 'approved', approved_by: 'phone' });
  await api.post(`/api/jobs/${j.id}/status`).set(T).send({ status: 'in_progress' });
  await api.post(`/api/jobs/${j.id}/status`).set(T).send({ status: 'ready' });
  await new Promise((r) => setImmediate(r));
  assert.ok(outbox.some((m) => m.to === 'musa@example.test' && /ready for pickup/.test(m.subject)));
  for (const X of [K, R]) assert.ok((await api.get('/api/notifications').set(X)).body.items.some((n) => n.text.startsWith('Job done')));
  // Technician hands it back to the store.
  await api.post(`/api/jobs/${j.id}/handover`).set(T).send({ to_place: 'store' });
  await api.post(`/api/handovers/${(await api.get('/api/handovers').set(K)).body.incoming[0].id}/accept`).set(K);

  // The customer comes back: reception → cashier; cashier takes payment and hands it over.
  assert.equal((await api.post(`/api/jobs/${j2.id}/to-cashier`).set(R)).status, 400); // not ready
  await api.post(`/api/jobs/${j.id}/to-cashier`).set(R).send({});
  assert.equal((await api.get('/api/jobs?at_cashier=1').set(C)).body[0].id, j.id);
  assert.ok((await api.get('/api/notifications').set(C)).body.items.some((n) => n.text.includes('pay and collect')));
  const pay = await api.post(`/api/jobs/${j.id}/payments`).set(C).send({ amount: 14000, method: 'pos', reference: 'POS-991' }); assert.equal(pay.status, 201);
  const paidPlug = (await api.get('/api/stock?q=SP-1').set(K)).body[0];
  assert.deepEqual([paidPlug.qty, paidPlug.reserved], [4, 0]); // paid in full: now out of stock
  assert.equal((await api.get(`/api/jobs/${j.id}`).set(C)).body.payments[0].receipt_no, `${j.number}-P1`);
  const code = (await api.get(`/api/jobs/${j.id}`).set(C)).body.release_code;
  const rel = await api.post(`/api/jobs/${j.id}/release`).set(C).send({ code, released_to: 'Musa' });
  assert.equal(rel.body.custody, 'customer');
  await new Promise((r) => setImmediate(r));
  assert.ok(outbox.some((m) => m.to === 'musa@example.test' && /Invoice/.test(m.subject)));
  assert.ok(outbox.some((m) => m.to === 'musa@example.test' && /Payment received/.test(m.subject)));
  // Email on request; refused for the unconfirmed customer.
  assert.equal((await api.post(`/api/jobs/${j.id}/email`).set(R).send({ what: 'invoice' })).status, 200);
  assert.equal((await api.post(`/api/jobs/${j2.id}/email`).set(R).send({ what: 'card' })).status, 400);
  // Read notifications.
  await api.post('/api/notifications/read').set(C).send({});
  assert.equal((await api.get('/api/notifications').set(C)).body.unread, 0);
});

test('technicians see the car, not the customer or the job money', async () => {
  const api = request(app);
  const { db } = require('../src/db');
  const tech = db.prepare("SELECT id FROM users WHERE role = 'technician'").get();
  const T = { Authorization: `Bearer ${require('../src/secure').sign({ id: tech.id, role: 'technician', name: 't' })}` };
  const job = db.prepare('SELECT id FROM jobs LIMIT 1').get();
  const j = (await api.get(`/api/jobs/${job.id}`).set(T)).body;
  for (const k of ['customer_name', 'customer_phone', 'customer_email', 'total', 'balance', 'release_code']) assert.equal(j[k], undefined, k);
  assert.ok(j.items.every((i) => i.unit_price === undefined)); assert.deepEqual(j.payments, []);
  assert.ok(j.make);
  assert.equal((await api.get('/api/jobs').set(T)).body[0].customer_name, undefined);
  assert.equal((await api.get('/api/customers').set(T)).status, 403);
  assert.equal((await api.get('/api/stock').set(T)).body[0].cost, undefined); // the selling price shows; the buying price never
  assert.equal((await api.get('/api/stock/receipts').set(T)).status, 403);
});

test('owner edits and deletes staff', async () => {
  const api = request(app);
  const { db } = require('../src/db');
  const { sign } = require('../src/secure');
  const owner = db.prepare("SELECT id FROM users WHERE role = 'owner'").get();
  const O = { Authorization: `Bearer ${sign({ id: owner.id, role: 'owner', name: 'o' })}` };
  const c = db.prepare("SELECT * FROM users WHERE role = 'cashier'").get();
  assert.equal((await api.patch(`/api/users/${c.id}`).set(O).send({ phone: '0801' })).status, 409); // reception's number
  assert.equal((await api.patch(`/api/users/${c.id}`).set(O).send({ name: 'Musa', phone: '0899', email: 'new@diil.test' })).status, 200);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(c.id);
  assert.deepEqual([u.name, u.phone, u.email, u.email_verified], ['Musa', '0899', 'new@diil.test', 0]);
  assert.equal((await api.delete(`/api/users/${owner.id}`).set(O)).status, 400);
  assert.equal((await api.delete(`/api/users/${c.id}`).set(O)).status, 200);
  assert.ok(!(await api.get('/api/users').set(O)).body.some((x) => x.id === c.id));
  assert.equal((await api.post('/api/auth/login').send({ phone: '0899', password: 'pass-1234' })).status, 401);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM payments WHERE user_id = ?').get(c.id).n >= 1); // their payments keep their name
});

test('dashboard tiles open matching job lists', async () => {
  const api = request(app);
  const { db } = require('../src/db');
  const owner = db.prepare("SELECT id FROM users WHERE role = 'owner'").get();
  const O = { Authorization: `Bearer ${require('../src/secure').sign({ id: owner.id, role: 'owner', name: 'o' })}` };
  const today = (await api.get('/api/jobs?view=today').set(O)).body;
  assert.equal(today.length, db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n);
  const paid = (await api.get('/api/jobs?view=paid_today').set(O)).body;
  assert.ok(paid.length >= 1 && paid.every((j) => j.paid_today > 0));
  assert.ok((await api.get('/api/jobs?view=owing').set(O)).body.every((j) => j.balance > 0));
});
