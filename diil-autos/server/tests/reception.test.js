// Technician labour + customer approval link, wait & take, counter sales, reception taking payment.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-rc-'));
process.env.DIIL_SECRET_KEY = 'test-secret-key-test-secret-key-123456';
process.env.MAIL_TRANSPORT = 'memory';
process.env.REQUIRE_STAFF_EMAIL = '0';
const request = require('supertest');
const app = require('../src/app');
const { outbox } = require('../src/mail');
const { db } = require('../src/db');

test('reception, technician labour, customer approval, counter sale', async () => {
  const api = request(app);
  const O = { Authorization: `Bearer ${(await api.post('/api/setup').send({ name: 'Owner', phone: '0800', password: 'owner-pass-1' })).body.token}` };
  const H = {};
  for (const [phone, role] of [['0801', 'receptionist'], ['0802', 'technician'], ['0804', 'storekeeper']]) {
    await api.post('/api/users').set(O).send({ name: role, phone, role, password: 'pass-1234' });
    H[role] = { Authorization: `Bearer ${(await api.post('/api/auth/login').send({ phone, password: 'pass-1234' })).body.token}` };
  }
  const R = H.receptionist; const T = H.technician;
  db.prepare("INSERT INTO customers (id, name, email, email_verified) VALUES ('11111111-1111-4111-8111-111111111111','Musa','musa@x.test',1)").run();

  // Wait & take: straight to the workshop, no store.
  const j = (await api.post('/api/jobs').set(R).send({ customer: { id: '11111111-1111-4111-8111-111111111111' }, vehicle: { make: 'Kia' }, wait_take: true })).body;
  assert.equal(j.wait_take, 1);
  const inc = (await api.get('/api/handovers').set(T)).body.incoming;
  assert.equal(inc[0].to_place, 'workshop');
  assert.equal((await api.get('/api/handovers').set(H.storekeeper)).body.incoming.length, 0);
  await api.post(`/api/handovers/${inc[0].id}/accept`).set(T);

  // Technician prices labour (always labour), sees only labour lines, sends the quote.
  await api.post(`/api/jobs/${j.id}/items`).set(T).send({ kind: 'part', description: 'Diagnosis & wiring repair', unit_price: 15000 });
  await api.post(`/api/jobs/${j.id}/items`).set(R).send({ kind: 'part', description: 'Relay', unit_price: 2000 });
  const tj = (await api.get(`/api/jobs/${j.id}`).set(T)).body;
  assert.deepEqual(tj.items.map((i) => [i.kind, i.description]), [['labour', 'Diagnosis & wiring repair']]);
  await api.post(`/api/jobs/${j.id}/status`).set(T).send({ status: 'diagnosing' });
  await api.post(`/api/jobs/${j.id}/status`).set(T).send({ status: 'awaiting_approval' });
  const mail = outbox.find((m) => m.to === 'musa@x.test' && /approve/.test(m.subject));
  const link = mail.html.match(/href="([^"]+\/approve\/[^"]+)"/)[1].replace(/&amp;/g, '&');
  const s = new URL(link).searchParams.get('s');
  // The customer opens the link, sees the quote and approves; forged links are refused.
  assert.equal((await api.get(`/api/public/quote/${j.id}?s=forged`)).status, 404);
  const q = (await api.get(`/api/public/quote/${j.id}?s=${s}`)).body;
  assert.equal(q.total, 17000);
  assert.equal((await api.post(`/api/public/quote/${j.id}`).send({ s, decision: 'approve' })).body.status, 'approved');
  assert.equal((await api.get(`/api/jobs/${j.id}`).set(R)).body.status, 'approved');
  assert.equal((await api.post(`/api/public/quote/${j.id}`).send({ s, decision: 'approve' })).status, 409);
  const tn = (await api.get('/api/notifications').set(T)).body.items;
  assert.ok(tn.some((n) => n.text.includes('approved the quote')));

  // Reception takes payment (cashier work) and hands the car back.
  assert.equal((await api.post(`/api/jobs/${j.id}/payments`).set(R).send({ amount: 17000, method: 'cash' })).status, 201);

  // Counter sale from the store, linked to the customer's history; part payment then the rest.
  const k = H.storekeeper;
  const item = (await api.post('/api/stock').set(k).send({ name: 'Car battery 75Ah', price: 65000, cost: 50000 })).body.id;
  await api.patch(`/api/stock/${item}`).set(k).send({ qty: 3 });
  assert.equal((await api.post('/api/sales').set(R).send({ items: [{ item_id: item, qty: 5 }] })).status, 400);
  const sale = (await api.post('/api/sales').set(R).send({ customer: { id: '11111111-1111-4111-8111-111111111111' }, items: [{ item_id: item, qty: 2 }], payment: { amount: 100000, method: 'transfer' } })).body;
  assert.match(sale.number, /^DS-0000\d\d$/);
  assert.deepEqual([sale.total, sale.paid, sale.balance], [130000, 100000, 30000]);
  assert.equal(sale.payments[0].receipt_no, `${sale.number}-P1`);
  assert.equal((await api.post(`/api/sales/${sale.id}/payments`).set(R).send({ amount: 30000, method: 'cash' })).body.balance, 0);
  assert.equal((await api.get('/api/stock').set(k)).body[0].qty, 1);
  assert.equal((await api.get('/api/customers/11111111-1111-4111-8111-111111111111').set(R)).body.sales.length, 1);
  assert.equal((await api.post('/api/sales').set(T).send({ items: [{ item_id: item, qty: 1 }] })).status, 403);
});
