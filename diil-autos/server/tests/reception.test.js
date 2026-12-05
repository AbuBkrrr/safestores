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

  // Technician picks the lines; the owner prices them; reception sends the quote.
  const stockItem = async (body, qty) => { const id = (await api.post('/api/stock').set(O).send({ price: 0, ...body })).body.id; if (qty) await api.patch(`/api/stock/${id}`).set(O).send({ qty }); return id; };
  await api.post(`/api/jobs/${j.id}/items`).set(T).send({ item_id: await stockItem({ name: 'Diagnosis & wiring repair', kind: 'labour' }), unit_price: 15000 });
  await api.post(`/api/jobs/${j.id}/items`).set(R).send({ item_id: await stockItem({ name: 'Horn switch' }, 4), unit_price: 2000 });
  const tj = (await api.get(`/api/jobs/${j.id}`).set(T)).body;
  assert.deepEqual(tj.items.map((i) => [i.kind, i.description, i.unit_price, i.priced]), [['labour', 'Diagnosis & wiring repair', undefined, false], ['part', 'Horn switch', undefined, false]]);
  assert.equal((await api.get(`/api/jobs/${j.id}`).set(H.storekeeper)).body.total, undefined); // prices are for the owner and the front desk
  await api.post(`/api/jobs/${j.id}/status`).set(T).send({ status: 'diagnosing' });
  assert.equal((await api.post(`/api/jobs/${j.id}/status`).set(T).send({ status: 'awaiting_approval' })).status, 403); // reception sends quotes
  assert.equal((await api.post(`/api/jobs/${j.id}/quote-ready`).set(T)).body.unpriced, 2);
  assert.match((await api.post(`/api/jobs/${j.id}/status`).set(R).send({ status: 'awaiting_approval' })).body.error, /no price/);
  for (const [n, p] of [[0, 15000], [1, 2000]]) await api.patch(`/api/items/${tj.items[n].id}`).set(O).send({ unit_price: p });
  // Discounts: reception up to the owner's limit.
  assert.equal((await api.post(`/api/jobs/${j.id}/discount`).set(R).send({ pct: 5 })).status, 400); // limit is 0 until the owner sets one
  assert.equal((await api.put('/api/settings/discount').set(R).send({ max_discount_pct: 50 })).status, 403);
  await api.put('/api/settings/discount').set(O).send({ max_discount_pct: 10 });
  assert.equal((await api.get('/api/settings').set(R)).body.max_discount_pct, 10);
  assert.equal((await api.post(`/api/jobs/${j.id}/discount`).set(R).send({ pct: 15 })).status, 400);
  assert.equal((await api.post(`/api/jobs/${j.id}/discount`).set(T).send({ pct: 5 })).status, 403);
  assert.deepEqual((({ subtotal, discount, total }) => [subtotal, discount, total])((await api.post(`/api/jobs/${j.id}/discount`).set(R).send({ pct: 10 })).body), [17000, 1700, 15300]);
  assert.equal((await api.post(`/api/jobs/${j.id}/status`).set(R).send({ status: 'awaiting_approval' })).status, 200);
  const mail = outbox.find((m) => m.to === 'musa@x.test' && /approve/.test(m.subject));
  const link = mail.html.match(/href="([^"]+\/approve\/[^"]+)"/)[1].replace(/&amp;/g, '&');
  const s = new URL(link).searchParams.get('s');
  // The customer opens the link, sees the quote and approves; forged links are refused.
  assert.equal((await api.get(`/api/public/quote/${j.id}?s=forged`)).status, 404);
  const q = (await api.get(`/api/public/quote/${j.id}?s=${s}`)).body;
  assert.deepEqual([q.subtotal, q.discount_pct, q.total], [17000, 10, 15300]);
  assert.equal((await api.post(`/api/public/quote/${j.id}`).send({ s, decision: 'approve' })).body.status, 'approved');
  assert.equal((await api.get(`/api/jobs/${j.id}`).set(R)).body.status, 'approved');
  assert.equal((await api.post(`/api/public/quote/${j.id}`).send({ s, decision: 'approve' })).status, 409);
  const tn = (await api.get('/api/notifications').set(T)).body.items;
  assert.ok(tn.some((n) => n.text.includes('approved the quote')));

  // Reception takes payment (cashier work) and hands the car back.
  assert.equal((await api.post(`/api/jobs/${j.id}/payments`).set(R).send({ amount: 15300, method: 'cash' })).status, 201);

  // Counter sale from the store, linked to the customer's history; part payment then the rest.
  const k = H.storekeeper;
  const item = (await api.post('/api/stock').set(k).send({ name: 'Car battery 75Ah', price: 65000, cost: 50000 })).body.id;
  await api.patch(`/api/stock/${item}`).set(k).send({ qty: 3 });
  assert.equal((await api.post('/api/sales').set(R).send({ items: [{ item_id: item, qty: 5 }] })).status, 400);
  const sale = (await api.post('/api/sales').set(R).send({ customer: { id: '11111111-1111-4111-8111-111111111111' }, items: [{ item_id: item, qty: 2 }], payment: { amount: 100000, method: 'transfer' } })).body;
  assert.match(sale.number, /^DS-0000\d\d$/);
  assert.deepEqual([sale.total, sale.paid, sale.balance], [130000, 100000, 30000]);
  const mid = (await api.get('/api/stock').set(k)).body[0];
  assert.deepEqual([mid.qty, mid.reserved], [3, 2]); // part paid: still in stock, reserved
  assert.equal(sale.payments[0].receipt_no, `${sale.number}-P1`);
  assert.equal((await api.post(`/api/sales/${sale.id}/payments`).set(R).send({ amount: 30000, method: 'cash' })).body.balance, 0);
  assert.equal((await api.get('/api/stock').set(k)).body[0].qty, 1);
  assert.equal((await api.get('/api/customers/11111111-1111-4111-8111-111111111111').set(R)).body.sales.length, 1);
  assert.equal((await api.post('/api/sales').set(T).send({ items: [{ item_id: item, qty: 1 }] })).status, 403);
});

test('only the receiving role accepts a hand-over; history is the owner’s; the store lists customer items', async () => {
  const api = request(app);
  const tok = (role) => ({ Authorization: `Bearer ${require('../src/secure').sign(db.prepare('SELECT id, role, name FROM users WHERE role = ?').get(role))}` });
  const O = tok('owner'); const R = tok('receptionist'); const K = tok('storekeeper'); const T = tok('technician');
  const j = (await api.post('/api/jobs').set(R).send({ customer: { name: 'Ada', phone: '0809' }, vehicle: { make: 'Honda', plate: 'ABJ-9' }, tags: ['Car key'] })).body;
  const h = (await api.get('/api/handovers').set(K)).body.incoming.find((x) => x.job_id === j.id);
  assert.ok(h);
  assert.ok(!(await api.get('/api/handovers').set(O)).body.incoming.some((x) => x.job_id === j.id)); // not the owner's to accept
  assert.ok(!(await api.get('/api/handovers').set(T)).body.incoming.some((x) => x.job_id === j.id));
  assert.equal((await api.post(`/api/handovers/${h.id}/accept`).set(O)).status, 403);
  assert.equal((await api.post(`/api/handovers/${h.id}/accept`).set(T)).status, 403);
  assert.equal((await api.post(`/api/handovers/${h.id}/accept`).set(K)).status, 200);
  const store = (await api.get('/api/store/customer-items').set(K)).body;
  assert.equal(store.in_store.find((x) => x.id === j.id).tags[0].label, 'Car key');
  assert.equal((await api.get('/api/store/customer-items').set(R)).status, 403);
  // History: owner sees everything, staff only the notes.
  await api.post(`/api/jobs/${j.id}/notes`).set(R).send({ note: 'Customer prefers WhatsApp' });
  assert.ok((await api.get(`/api/jobs/${j.id}`).set(O)).body.events.some((e) => e.type === 'handover'));
  assert.deepEqual((await api.get(`/api/jobs/${j.id}`).set(R)).body.events.map((e) => e.type), ['note']);
  // The technician sees every line, never a price.
  const stockItem = async (body, qty) => { const id = (await api.post('/api/stock').set(O).send({ price: 0, ...body })).body.id; if (qty) await api.patch(`/api/stock/${id}`).set(O).send({ qty }); return id; };
  const fuse = await stockItem({ name: 'Fuse box' }, 2);
  await api.post(`/api/jobs/${j.id}/items`).set(R).send({ item_id: fuse, unit_price: 9000 });
  await api.post(`/api/jobs/${j.id}/items`).set(T).send({ item_id: await stockItem({ name: 'Fitting', kind: 'labour' }), unit_price: 4000 });
  const items = (await api.get(`/api/jobs/${j.id}`).set(T)).body.items;
  assert.deepEqual(items.map((i) => [i.description, i.unit_price]), [['Fuse box', undefined], ['Fitting', undefined]]);
  assert.deepEqual((await api.get(`/api/jobs/${j.id}`).set(O)).body.items.map((i) => i.unit_price), [0, 0]); // waiting for a price
  // The store manager prices the store list; lines waiting on that item pick the price up.
  await api.patch(`/api/stock/${fuse}`).set(K).send({ price: 9000 });
  assert.deepEqual((await api.get(`/api/jobs/${j.id}`).set(O)).body.items.map((i) => i.unit_price), [9000, 0]);
});

test('store history: customer items and stock in / out, with who and when', async () => {
  const api = request(app);
  const tok = (role) => ({ Authorization: `Bearer ${require('../src/secure').sign(db.prepare('SELECT id, role, name FROM users WHERE role = ?').get(role))}` });
  const R = tok('receptionist'); const K = tok('storekeeper'); const T = tok('technician');
  const j = (await api.post('/api/jobs').set(R).send({ customer: { name: 'Bello', phone: '0811' }, vehicle: { make: 'Lexus', plate: 'KN-77' } })).body;
  await api.post(`/api/handovers/${(await api.get('/api/handovers').set(K)).body.incoming.find((x) => x.job_id === j.id).id}/accept`).set(K);
  await api.post(`/api/jobs/${j.id}/handover`).set(K).send({ to_place: 'workshop' });
  await api.post(`/api/handovers/${(await api.get('/api/handovers').set(T)).body.incoming.find((x) => x.job_id === j.id).id}/accept`).set(T);
  const h = (await api.get('/api/store/history?type=customer').set(K)).body.filter((x) => x.job_id === j.id);
  assert.deepEqual(h.map((x) => [x.dir, x.given_by, x.received_by]), [['out', 'storekeeper', 'technician'], ['in', 'receptionist', 'storekeeper']]);
  const stock = (await api.get('/api/store/history?type=stock').set(K)).body;
  assert.ok(stock.some((x) => x.dir === 'out' && /Car battery/.test(x.what)));
  assert.equal((await api.get('/api/store/history').set(R)).status, 403);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await api.get(`/api/store/history?from=2000-01-01&to=2000-01-02`).set(K)).body.length, 0);
  assert.ok((await api.get(`/api/store/history?from=${today}&to=${today}`).set(K)).body.length > 0);
});

test('only the owner deletes', async () => {
  const api = request(app);
  const tok = (role) => ({ Authorization: `Bearer ${require('../src/secure').sign(db.prepare('SELECT id, role, name FROM users WHERE role = ?').get(role))}` });
  const it = db.prepare('SELECT id FROM job_items LIMIT 1').get();
  for (const role of ['receptionist', 'technician', 'storekeeper']) assert.equal((await api.delete(`/api/items/${it.id}`).set(tok(role))).status, 403, role);
  assert.equal((await api.delete(`/api/items/${it.id}`).set(tok('owner'))).status, 200);
});

test('a cancelled job gives its reserved parts back; release takes them out', async () => {
  const api = request(app);
  const tok = (role) => ({ Authorization: `Bearer ${require('../src/secure').sign(db.prepare('SELECT id, role, name FROM users WHERE role = ?').get(role))}` });
  const R = tok('receptionist'); const K = tok('storekeeper'); const O = tok('owner');
  const item = (await api.post('/api/stock').set(K).send({ name: 'Relay 12V', price: 1500 })).body.id;
  await api.patch(`/api/stock/${item}`).set(K).send({ qty: 10 });
  const j = (await api.post('/api/jobs').set(R).send({ customer: { name: 'Z', phone: '0812' }, vehicle: { make: 'Ford' } })).body;
  await api.post(`/api/stock/${item}/issue`).set(K).send({ job_id: j.id, qty: 3 });
  const row = async () => (await api.get('/api/stock?q=Relay').set(K)).body[0];
  assert.deepEqual([(await row()).qty, (await row()).reserved], [10, 3]);
  await api.post(`/api/jobs/${j.id}/status`).set(O).send({ status: 'cancelled' });
  assert.deepEqual([(await row()).qty, (await row()).reserved], [10, 0]);
});
