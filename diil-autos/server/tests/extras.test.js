// Landing page slides, the owner's file cabinet and Drive link, and technicians seeing store prices.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-ex-'));
process.env.DIIL_SECRET_KEY = 'test-secret-key-test-secret-key-123456';
process.env.MAIL_TRANSPORT = 'memory';
process.env.REQUIRE_STAFF_EMAIL = '0';
const request = require('supertest');
const app = require('../src/app');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

test('slides, owner files, drive link, technician prices', async () => {
  const api = request(app);
  const O = { Authorization: `Bearer ${(await api.post('/api/setup').send({ name: 'Owner', phone: '0800', password: 'owner-pass-1' })).body.token}` };
  await api.post('/api/users').set(O).send({ name: 'Tech', phone: '0802', role: 'technician', password: 'pass-1234' });
  const T = { Authorization: `Bearer ${(await api.post('/api/auth/login').send({ phone: '0802', password: 'pass-1234' })).body.token}` };

  // Slides: owner only; shown on the public landing page in the owner's order.
  assert.deepEqual((await api.get('/api/public/slides')).body, []);
  assert.equal((await api.post('/api/slides').set(T).attach('file', PNG, 'a.png')).status, 403);
  assert.equal((await api.post('/api/slides').set(O).attach('file', Buffer.from('hi'), { filename: 'a.txt', contentType: 'text/plain' })).status, 400);
  const a = (await api.post('/api/slides').set(O).field('caption', 'Our workshop').attach('file', PNG, 'a.png')).body;
  const b = (await api.post('/api/slides').set(O).attach('file', PNG, 'b.png')).body;
  assert.equal(b.length, 2);
  await api.put('/api/slides').set(O).send({ order: [b[1].id, a[0].id], captions: { [b[1].id]: 'Key programming' } });
  const pub = (await api.get('/api/public/slides')).body;
  assert.deepEqual(pub.map((s) => s.caption), ['Key programming', 'Our workshop']);
  const img = await api.get(pub[0].src);
  assert.equal(img.status, 200); assert.match(img.headers['content-type'], /image\/png/);
  await api.delete(`/api/slides/${a[0].id}`).set(O);
  assert.equal((await api.get('/api/public/slides')).body.length, 1);

  // Owner files: folders, upload, same-name files kept apart, download, delete.
  assert.equal((await api.get('/api/owner-files').set(T)).status, 403);
  assert.deepEqual((await api.get('/api/owner-files').set(O)).body.folders.map((f) => f.name), ['General']);
  await api.post('/api/owner-files/folders').set(O).send({ name: '../Receipts 2026' });
  await api.post('/api/owner-files').set(O).field('folder', 'Receipts 2026').attach('file', Buffer.from('one'), 'bill.pdf');
  await api.post('/api/owner-files').set(O).field('folder', 'Receipts 2026').attach('file', Buffer.from('two'), 'bill.pdf');
  const list = (await api.get('/api/owner-files').set(O)).body.folders;
  assert.deepEqual(list.map((f) => f.name), ['General', 'Receipts 2026']);
  assert.deepEqual(list[1].files.map((f) => f.name).sort(), ['bill (2).pdf', 'bill.pdf']);
  const dl = await api.get(`/api/owner-files/${encodeURIComponent('Receipts 2026')}/bill.pdf`).set(O).buffer(true).parse((res, cb) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => cb(null, d)); });
  assert.equal(dl.body, 'one');
  assert.equal((await api.get('/api/owner-files/..%2F..%2F/diil.db').set(O)).status, 404);
  assert.equal((await api.delete(`/api/owner-files/folders/${encodeURIComponent('Receipts 2026')}`).set(O)).status, 400); // not empty
  await api.delete(`/api/owner-files/${encodeURIComponent('Receipts 2026')}/bill.pdf`).set(O);
  await api.delete(`/api/owner-files/${encodeURIComponent('Receipts 2026')}/${encodeURIComponent('bill (2).pdf')}`).set(O);
  assert.equal((await api.delete(`/api/owner-files/folders/${encodeURIComponent('Receipts 2026')}`).set(O)).status, 200);

  // Drive link: Google Drive only.
  assert.equal((await api.put('/api/settings/drive').set(O).send({ url: 'https://evil.test/x' })).status, 400);
  await api.put('/api/settings/drive').set(O).send({ url: 'https://drive.google.com/drive/folders/abc123' });
  assert.equal((await api.get('/api/owner-files').set(O)).body.drive_url, 'https://drive.google.com/drive/folders/abc123');

  // Technicians see the owner's selling price on the store list, never the buying price.
  await api.post('/api/stock').set(O).send({ name: 'Key shell', cost: 1200, price: 2000 });
  const item = (await api.get('/api/stock').set(T)).body.find((i) => i.name === 'Key shell');
  assert.equal(item.price, 2000); assert.equal(item.cost, undefined);
});
