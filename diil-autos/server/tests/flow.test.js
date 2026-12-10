// The whole day in a workshop: setup, staff, check-in, tags, diagnosis, quote,
// approval, ECU + key records, files, payment, release, backup, export.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-'));
process.env.DIIL_SECRET_KEY = 'test-secret-key-test-secret-key-123456';
const request = require('supertest');
const app = require('../src/app');
const { db } = require('../src/db');

test('a car goes through the workshop', async () => {
  const api = request(app);
  assert.equal((await api.get('/api/setup')).body.needsSetup, true);
  const owner = await api.post('/api/setup').send({ name: 'Diil Owner', phone: '0800', password: 'owner-pass-1' });
  assert.equal(owner.status, 201);
  assert.equal((await api.post('/api/setup').send({ name: 'x', phone: '1', password: '12345678' })).status, 409);
  const O = { Authorization: `Bearer ${owner.body.token}` };
  for (const [phone, role] of [['0801', 'receptionist'], ['0802', 'technician'], ['0803', 'cashier']]) {
    assert.equal((await api.post('/api/users').set(O).send({ name: role, phone, role, password: 'pass-1234' })).status, 201);
  }
  const login = async (phone) => ({ Authorization: `Bearer ${(await api.post('/api/auth/login').send({ phone, password: 'pass-1234' })).body.token}` });
  const R = await login('0801'); const T = await login('0802'); const C = await login('0803');
  assert.equal((await api.post('/api/auth/login').send({ phone: '0801', password: 'wrong' })).status, 401);
  assert.equal((await api.get('/api/jobs')).status, 401);

  // Reception checks the car in (the same request twice = offline replay → one job).
  const jobId = '11111111-2222-4333-8444-555555555555';
  const checkin = { id: jobId, customer: { name: 'Musa Bello', phone: '08031234567' }, vehicle: { make: 'Toyota', model: 'Camry', year: '2012', vin: 'jtnbe46k123456789', plate: 'kan-123-ab' },
    complaint: 'Car will not start, key not detected', mileage: '182000', fuel_level: '1/4', items_left: 'Phone charger', tags: ['Car key', 'ECU'] };
  const j1 = await api.post('/api/jobs').set(R).send(checkin);
  assert.equal(j1.status, 201);
  assert.equal((await api.post('/api/jobs').set(R).send(checkin)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n, 1);
  const job = j1.body;
  assert.match(job.number, /^DA-0000\d\d$/);
  assert.equal(job.vin, 'JTNBE46K123456789');
  const full = (await api.get(`/api/jobs/${jobId}`).set(R)).body;
  assert.equal(full.tags.length, 2);
  assert.equal((await api.get(`/api/tags/${full.tags[0].code}`).set(T)).body.job_id, jobId);
  assert.equal((await api.get(`/api/jobs/${jobId}`).set(T)).body.release_code, undefined); // technicians don't see it

  // Diagnosis, quote, approval, work.
  const tech = db.prepare("SELECT id FROM users WHERE role = 'technician'").get().id;
  await api.patch(`/api/jobs/${jobId}`).set(R).send({ technician_id: tech, bay: 'Bay 2' });
  await api.patch(`/api/jobs/${jobId}`).set(T).send({ diagnosis: 'Immobilizer lost key data; ECU needs reflash' });
  const stockItem = async (body, qty) => { const id = (await api.post('/api/stock').set(O).send({ price: 0, ...body })).body.id; if (qty) await api.patch(`/api/stock/${id}`).set(O).send({ qty }); return id; };
  assert.equal((await api.post(`/api/jobs/${jobId}/items`).set(T).send({ kind: 'labour', description: 'Typed by hand', unit_price: 45000 })).status, 400); // store list only
  await api.post(`/api/jobs/${jobId}/items`).set(T).send({ item_id: await stockItem({ name: 'ECU reprogramming', kind: 'labour', unit: 'job' }), unit_price: 45000 });
  const it = await api.post(`/api/jobs/${jobId}/items`).set(T).send({ item_id: await stockItem({ name: 'Smart key' }, 5), qty: 2, unit_price: 25000 });
  assert.equal(it.body.total, 0); // technicians add lines; only the owner prices them
  const lines = db.prepare('SELECT id, description FROM job_items WHERE job_id = ? ORDER BY created_at').all(jobId);
  assert.equal((await api.patch(`/api/items/${lines[0].id}`).set(R).send({ unit_price: 1 })).status, 403);
  await api.patch(`/api/items/${lines[0].id}`).set(O).send({ unit_price: 45000 });
  assert.equal((await api.patch(`/api/items/${lines[1].id}`).set(O).send({ unit_price: 25000 })).body.total, 95000);
  // The owner puts the shop's phone and address on the QR tags; others can't change them.
  assert.equal((await api.put('/api/settings/tags').set(R).send({ phone: '1' })).status, 403);
  await api.put('/api/settings/tags').set(O).send({ phone: '0803 555 0101', address: '12 Workshop Road' });
  assert.deepEqual((({ tag_phone, tag_address }) => ({ tag_phone, tag_address }))((await api.get('/api/settings').set(T)).body), { tag_phone: '0803 555 0101', tag_address: '12 Workshop Road' });
  // Anyone scanning a tag sees which job it is and the shop's contact, but no customer or money.
  const pub = (await api.get(`/api/public/tag/${full.tags[0].code}`)).body;
  assert.equal(pub.tag, 'Car key'); assert.equal(pub.number, full.number); assert.equal(pub.phone, '0803 555 0101');
  assert.ok(!('customer_name' in pub) && !('total' in pub));
  assert.equal((await api.get('/api/public/tag/DA-000001-FFFFFF')).status, 404);
  // The owner chooses what a scan shows: customer and payment too.
  await api.put('/api/settings/tags').set(O).send({ phone: '0803 555 0101', address: '12 Workshop Road', show: ['customer', 'vehicle', 'payment', 'bogus'] });
  const pub2 = (await api.get(`/api/public/tag/${full.tags[0].code}`)).body;
  assert.ok(pub2.customer && pub2.vehicle); assert.equal(pub2.payment, 'Not paid'); assert.ok(!('phone' in pub2) && !('label' in pub2));
  assert.deepEqual((await api.get('/api/settings').set(T)).body.tag_show, ['customer', 'vehicle', 'payment']);
  // Reception approves for the customer, straight from diagnosis (customer agreed by phone); a technician can't.
  assert.equal((await api.post(`/api/jobs/${jobId}/status`).set(T).send({ status: 'approved', approved_by: 'phone call' })).status, 403);
  assert.equal((await api.post(`/api/jobs/${jobId}/status`).set(R).send({ status: 'approved', approved_by: 'phone call' })).status, 200);
  assert.match(db.prepare('SELECT approved_by FROM jobs WHERE id = ?').get(jobId).approved_by, /^phone call, recorded by .+/);
  assert.equal((await api.post(`/api/jobs/${jobId}/status`).set(T).send({ status: 'cancelled' })).status, 403);

  // ECU: original read + written file, with fingerprints. Keys with an encrypted PIN.
  const vehicleId = full.vehicle_id;
  const orig = await api.post('/api/files').set(T).field('vehicle_id', vehicleId).field('job_id', jobId).field('kind', 'ecu_original').attach('file', Buffer.from('ORIGINAL-EEPROM'), 'camry_orig.bin');
  assert.equal(orig.status, 201);
  assert.equal(orig.body.sha256.length, 64);
  const mod = await api.post('/api/files').set(T).field('vehicle_id', vehicleId).field('job_id', jobId).field('kind', 'ecu_modified').attach('file', Buffer.from('NEW-EEPROM'), 'camry_new.bin');
  assert.equal((await api.post('/api/ecu').set(T).send({ vehicle_id: vehicleId, job_id: jobId, ecu_type: '89661-06K20', operation: 'Key learning', tool: 'Autel IM608', original_file_id: orig.body.id, modified_file_id: mod.body.id })).status, 201);
  const key = await api.post('/api/keys').set(T).send({ vehicle_id: vehicleId, job_id: jobId, key_type: 'Smart', transponder: 'H chip', keys_made: 2, keys_total: 2, secret: 'PIN 4471' });
  assert.equal((await api.get(`/api/keys/${key.body.id}/secret`).set(R)).status, 403);
  assert.equal((await api.get(`/api/keys/${key.body.id}/secret`).set(T)).body.secret, 'PIN 4471');
  assert.ok(!db.prepare('SELECT secret_enc FROM key_records').get().secret_enc.includes('4471')); // stored encrypted
  assert.equal((await api.get(`/api/files/${orig.body.id}`).set(R)).status, 403);
  const dl = await api.get(`/api/files/${orig.body.id}`).set(T);
  assert.equal(dl.headers['x-content-sha256'], orig.body.sha256);
  const veh = (await api.get(`/api/vehicles/${vehicleId}`).set(R)).body;
  assert.equal(veh.ecu.length, 1); assert.equal(veh.keys[0].has_secret, true); assert.equal(veh.keys[0].secret_enc, undefined);

  // Files read from the customer's device: any type, technician/owner download only.
  const dev = await api.post('/api/files').set(R).field('vehicle_id', vehicleId).field('job_id', jobId).field('kind', 'device_file').field('label', 'Full flash backup').attach('file', Buffer.alloc(300000, 7), 'flash_dump.hex');
  assert.equal(dev.status, 201); assert.equal(dev.body.kind, 'device_file'); assert.equal(dev.body.size, 300000);
  assert.equal((await api.get(`/api/files/${dev.body.id}`).set(R)).status, 403);
  assert.equal((await api.get(`/api/files/${dev.body.id}`).set(T)).status, 200);

  // Ready, payment, release (code + full payment).
  await api.post(`/api/jobs/${jobId}/status`).set(T).send({ status: 'ready' });
  await api.post(`/api/jobs/${jobId}/payments`).set(C).send({ amount: 50000, method: 'transfer' });
  const code = full.release_code;
  assert.equal((await api.post(`/api/jobs/${jobId}/release`).set(C).send({ code: '000000' })).status, 400);
  const unpaid = await api.post(`/api/jobs/${jobId}/release`).set(C).send({ code });
  assert.equal(unpaid.body.balance, 45000);
  await api.post(`/api/jobs/${jobId}/payments`).set(C).send({ amount: 45000, method: 'cash' });
  const rel = await api.post(`/api/jobs/${jobId}/release`).set(C).send({ code, released_to: 'Musa Bello' });
  assert.equal(rel.body.status, 'released');

  // History by plate, dashboard, backup, export.
  assert.equal((await api.get('/api/search?q=KAN-123').set(R)).body.vehicles.length, 1);
  assert.equal((await api.get('/api/dashboard').set(O)).body.today.takings, 95000);
  const b = await api.post('/api/backups').set(O);
  assert.equal(b.status, 201); assert.ok(b.body.files_copied >= 2);
  assert.equal((await api.get('/api/backups').set(O)).body.backups.length, 1);
  assert.equal((await api.get('/api/backups').set(T)).status, 403);
  const exp = await api.get(`/api/customers/${full.customer_id}/export`).set(O).buffer(true).parse((res, cb) => { const ch = []; res.on('data', (d) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
  assert.equal(exp.status, 200); assert.ok(exp.body.length > 100);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'keys.secret_viewed'").get().n >= 1);
});
