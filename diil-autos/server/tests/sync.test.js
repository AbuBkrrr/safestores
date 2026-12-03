// A shop server and a cloud server, as two real processes: the shop copies the
// cloud at first, then changes made on either side reach the other, files too.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const KEY = 'sync-key-for-tests-0123456789abcdef';
const SECRET = 'test-secret-key-test-secret-key-123456';
const start = (port, extra) => spawn(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'diil-sync-')), DIIL_SECRET_KEY: SECRET, REQUIRE_STAFF_EMAIL: '0', BACKUP_DIR: os.tmpdir(), ...extra },
  stdio: 'ignore',
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(port, method, url, body, token, raw) {
  const res = await fetch(`http://127.0.0.1:${port}/api${url}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body && !raw ? { 'Content-Type': 'application/json' } : {}) }, body: raw || (body ? JSON.stringify(body) : undefined) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function until(fn, ms = 15000) { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out'); await wait(300); } }

test('shop ⇄ cloud sync', { timeout: 90000 }, async () => {
  const C = 4311; const S = 4312;
  const cloud = start(C, { SYNC_KEY: KEY });
  let shop;
  try {
    await until(() => api(C, 'GET', '/setup').then((r) => r.status === 200));
    const owner = (await api(C, 'POST', '/setup', { name: 'Owner', phone: '0800', password: 'owner-pass-1' })).body;
    const j1 = (await api(C, 'POST', '/jobs', { customer: { name: 'Musa' }, vehicle: { make: 'Toyota', plate: 'KAN-1' } }, owner.token)).body;
    assert.equal(j1.number, 'DA-000001');
    const fd = new FormData(); fd.append('vehicle_id', j1.vehicle_id); fd.append('job_id', j1.id); fd.append('kind', 'photo');
    fd.append('file', new Blob([Buffer.from('fake-photo-bytes')], { type: 'image/jpeg' }), 'car.jpg');
    const photo = await (await fetch(`http://127.0.0.1:${C}/api/files`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}` }, body: fd })).json();
    assert.equal((await api(C, 'GET', '/sync/hello', null, 'wrong-key')).status, 401);

    // The shop server starts empty and copies the cloud.
    shop = start(S, { SYNC_KEY: KEY, SYNC_UPSTREAM: `http://127.0.0.1:${C}`, LAN_HTTPS_PORT: '4313' });
    await until(() => api(S, 'GET', '/setup').then((r) => r.body && r.body.needsSetup === false));
    const so = (await until(() => api(S, 'POST', '/auth/login', { phone: '0800', password: 'owner-pass-1' }).then((r) => r.body.token && r.body))).token;
    await until(() => api(S, 'GET', `/jobs/${j1.id}`, null, so).then((r) => r.status === 200));
    await until(async () => (await fetch(`http://127.0.0.1:${S}/api/files/${photo.id}`, { headers: { Authorization: `Bearer ${so}` } })).status === 200);

    // Made at the shop (no internet needed): numbered after the cloud's jobs, then sent up.
    const j2 = (await api(S, 'POST', '/jobs', { customer: { name: 'Ada' }, vehicle: { make: 'Kia' } }, so)).body;
    assert.equal(j2.number, 'DA-000002');
    await api(S, 'POST', '/shop-status/sync-now', {}, so);
    assert.equal((await api(C, 'GET', `/jobs/${j2.id}`, null, owner.token)).body.number, 'DA-000002');
    // Made online after pairing: DA-W…, and it comes down to the shop.
    const j3 = (await api(C, 'POST', '/jobs', { customer: { name: 'Bello' }, vehicle: { make: 'Honda' } }, owner.token)).body;
    assert.equal(j3.number, 'DA-W000001');
    await api(C, 'POST', `/jobs/${j1.id}/notes`, { note: 'Customer called' }, owner.token);
    await api(S, 'POST', '/shop-status/sync-now', {}, so);
    assert.equal((await api(S, 'GET', `/jobs/${j3.id}`, null, so)).status, 200);
    assert.ok((await api(S, 'GET', `/jobs/${j1.id}`, null, so)).body.events.some((e) => e.note === 'Customer called'));
    // Newest change wins.
    await api(S, 'PATCH', `/jobs/${j1.id}`, { bay: 'Bay 1' }, so);
    await wait(20);
    await api(C, 'PATCH', `/jobs/${j1.id}`, { bay: 'Bay 7' }, owner.token);
    await api(S, 'POST', '/shop-status/sync-now', {}, so);
    assert.equal((await api(S, 'GET', `/jobs/${j1.id}`, null, so)).body.bay, 'Bay 7');
    assert.equal((await api(C, 'GET', `/jobs/${j1.id}`, null, owner.token)).body.bay, 'Bay 7');
    const st = (await api(S, 'GET', '/shop-status', null, so)).body;
    assert.equal(st.role, 'shop'); assert.equal(st.pending, 0); assert.equal(st.last_error, null);
  } finally { cloud.kill(); shop?.kill(); }
});
