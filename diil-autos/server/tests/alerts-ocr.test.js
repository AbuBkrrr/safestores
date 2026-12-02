// Phone alerts (Web Push) for notifications, and reading supplier invoice photos.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-al-'));
process.env.DIIL_SECRET_KEY = 'test-secret-key-test-secret-key-123456';
process.env.PUSH_TRANSPORT = 'memory';
const request = require('supertest');
const app = require('../src/app');
const push = require('../src/push');
const { parse } = require('../src/ocr');

const hasTesseract = (() => { try { execFileSync('tesseract', ['--version']); return true; } catch { return false; } })();

test('invoice text becomes stock lines', () => {
  const r = parse(`KANO AUTO PARTS LTD\nTel 0803 111 2222\nInvoice No: KAP-20481 Date: 28/11/2026\nDescription Qty Unit Price Amount
Spark plug NGK BKR6E 8 2,500.00 20,000.00\n2. Brake pads 2 x 18,000\nOil filter 90915-YZZD2 12 ₦3,200 ₦38,400\nSub total 94,400.00\nVAT 7,080.00\nTotal 101,480.00`);
  assert.equal(r.supplier, 'KANO AUTO PARTS LTD');
  assert.equal(r.invoice_no, 'KAP-20481');
  assert.equal(r.invoice_date, '2026-11-28');
  assert.deepEqual(r.lines.map((l) => [l.name, l.qty, l.unit_cost]), [['Spark plug NGK BKR6E', 8, 2500], ['Brake pads', 2, 18000], ['Oil filter 90915-YZZD2', 12, 3200]]);
  assert.equal(r.lines[2].part_number, '90915-YZZD2');
});

test('notifications also go to subscribed phones; a supplier invoice photo is read', async () => {
  const api = request(app);
  const owner = (await api.post('/api/setup').send({ name: 'Owner', phone: '0800', password: 'owner-pass-1' })).body;
  const O = { Authorization: `Bearer ${owner.token}` };
  await api.post('/api/users').set(O).send({ name: 'Kemi', phone: '0804', role: 'storekeeper', password: 'pass-1234' });
  const K = { Authorization: `Bearer ${(await api.post('/api/auth/login').send({ phone: '0804', password: 'pass-1234' })).body.token}` };
  assert.ok((await api.get('/api/push/key').set(K)).body.key.length > 40);
  assert.equal((await api.post('/api/push/subscribe').set(K).send({ subscription: { endpoint: 'http://bad' } })).status, 400);
  const sub = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'x'.repeat(20), auth: 'y'.repeat(8) } };
  assert.equal((await api.post('/api/push/subscribe').set(K).send({ subscription: sub })).body.devices, 1);
  const j = (await api.post('/api/jobs').set(O).send({ customer: { name: 'Ada' }, vehicle: { make: 'Kia' } })).body;
  const alert = push.sent.find((m) => m.body.startsWith(`New job ${j.number}`));
  assert.ok(alert, 'store manager phone alerted about the new job');
  assert.equal(alert.url, `/jobs/${j.id}`);
  await api.post('/api/push/unsubscribe').set(K).send({ endpoint: sub.endpoint });
  assert.equal((await api.get('/api/push/key').set(K)).body.devices, 0);

  if (!hasTesseract) return;
  const r = await api.post('/api/stock/receipts/read').set(K).attach('file', path.join(__dirname, 'fixtures', 'supplier-invoice.jpg'));
  assert.equal(r.status, 200);
  assert.equal(r.body.invoice_no, 'KAP-20481');
  assert.equal(r.body.lines.length, 5);
  assert.deepEqual(r.body.lines.map((l) => l.qty), [8, 2, 6, 10, 12]);
});

test('public page: contact details and track my car', async () => {
  const api = request(app);
  process.env.WORKSHOP_PHONE = '0803 000 0000';
  assert.equal((await api.get('/api/public/info')).body.whatsapp, '0803 000 0000');
  const { db } = require('../src/db');
  const job = db.prepare('SELECT number, release_code FROM jobs LIMIT 1').get();
  const ok = await api.post('/api/public/track').send({ number: job.number.toLowerCase(), code: job.release_code });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.step, 1);
  assert.equal(ok.body.release_code, undefined);
  assert.equal(ok.body.customer_name, undefined);
  assert.equal((await api.post('/api/public/track').send({ number: job.number, code: '123' })).status, 404);
  assert.equal((await api.post('/api/public/track').send({ number: job.number, code: job.release_code === '111111' ? '222222' : '111111' })).status, 404);
});

test('public enquiry form: saved, owner alerted, robots ignored', async () => {
  const api = request(app);
  const { db } = require('../src/db');
  assert.equal((await api.post('/api/public/enquiry').send({ name: 'Ada' })).status, 400);
  assert.equal((await api.post('/api/public/enquiry').send({ kind: 'auction', name: 'Ada', phone: '0803', car: 'Camry 2017', budget: '12m' })).status, 201);
  await api.post('/api/public/enquiry').send({ name: 'Bot', phone: '1', website: 'http://spam' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM enquiries').get().n, 1);
  assert.ok(db.prepare("SELECT 1 FROM notifications WHERE text LIKE 'New enquiry (Car auction bidding) from Ada%'").get());
  const O = { Authorization: `Bearer ${require('../src/secure').sign(db.prepare("SELECT id, role, name FROM users WHERE role = 'owner'").get())}` };
  const list = (await api.get('/api/enquiries').set(O)).body;
  assert.equal(list[0].car, 'Camry 2017');
  await api.post(`/api/enquiries/${list[0].id}/done`).set(O);
  assert.equal(db.prepare('SELECT status FROM enquiries').get().status, 'done');
});
