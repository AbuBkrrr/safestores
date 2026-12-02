// Two-step sign-in with an authenticator app, backup codes, owner reset and "required for all".
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-2fa-'));
process.env.DIIL_SECRET_KEY = 'test-secret-key-test-secret-key-123456';
const request = require('supertest');
const app = require('../src/app');
const { hotp, unb32 } = require('../src/twofa');
const now = (secret, d = 0) => hotp(unb32(secret), Math.floor(Date.now() / 30000) + d);

test('two-step sign-in', async () => {
  const api = request(app);
  const owner = (await api.post('/api/setup').send({ name: 'Owner', phone: '0800', password: 'owner-pass-1' })).body;
  const O = { Authorization: `Bearer ${owner.token}` };
  // Set up: secret + QR link, then confirm with a code; backup codes come back once.
  const s = (await api.post('/api/me/2fa/setup').set(O)).body;
  assert.match(s.uri, /^otpauth:\/\/totp\/DiiL%20Autos/);
  assert.equal((await api.post('/api/me/2fa/enable').set(O).send({ code: '000000' })).status, 400);
  const en = await api.post('/api/me/2fa/enable').set(O).send({ code: now(s.secret) });
  assert.equal(en.body.backup_codes.length, 8);
  // Password alone is no longer enough.
  const step1 = (await api.post('/api/auth/login').send({ phone: '0800', password: 'owner-pass-1' })).body;
  assert.equal(step1.need_2fa, true); assert.equal(step1.token, undefined);
  assert.equal((await api.post('/api/auth/2fa').send({ ticket: step1.ticket, code: '123456' })).status, 401);
  assert.equal((await api.post('/api/auth/2fa').send({ ticket: 'forged', code: now(s.secret) })).status, 401);
  // The code used to turn it on can't be used again; the next one works.
  assert.equal((await api.post('/api/auth/2fa').send({ ticket: step1.ticket, code: now(s.secret) })).status, 401);
  const ok = await api.post('/api/auth/2fa').send({ ticket: step1.ticket, code: now(s.secret, 1) });
  assert.ok(ok.body.token); assert.equal(ok.body.user.twofa_enabled, true);
  // A backup code works once.
  const t2 = (await api.post('/api/auth/login').send({ phone: '0800', password: 'owner-pass-1' })).body.ticket;
  assert.ok((await api.post('/api/auth/2fa').send({ ticket: t2, code: en.body.backup_codes[0] })).body.token);
  const t3 = (await api.post('/api/auth/login').send({ phone: '0800', password: 'owner-pass-1' })).body.ticket;
  assert.equal((await api.post('/api/auth/2fa').send({ ticket: t3, code: en.body.backup_codes[0] })).status, 401);

  // Owner requires it for everyone: staff must set it up before anything else.
  await api.post('/api/users').set(O).send({ name: 'Rita', phone: '0801', role: 'receptionist', password: 'pass-1234' });
  assert.equal((await api.put('/api/settings/require-2fa').set(O).send({ on: true })).body.required, true);
  const R = { Authorization: `Bearer ${(await api.post('/api/auth/login').send({ phone: '0801', password: 'pass-1234' })).body.token}` };
  assert.equal((await api.get('/api/jobs').set(R)).body.code, 'TWOFA_SETUP');
  assert.equal((await api.get('/api/me').set(R)).body.twofa_required, true);
  const rs = (await api.post('/api/me/2fa/setup').set(R)).body;
  await api.post('/api/me/2fa/enable').set(R).send({ code: now(rs.secret) });
  assert.equal((await api.get('/api/jobs').set(R)).status, 200);
  // Lost phone: the owner resets it; they set it up again.
  const rita = (await api.get('/api/users').set(O)).body.find((u) => u.name === 'Rita');
  assert.equal(rita.totp_enabled, 1);
  await api.patch(`/api/users/${rita.id}`).set(O).send({ reset_2fa: true });
  assert.ok((await api.post('/api/auth/login').send({ phone: '0801', password: 'pass-1234' })).body.token);
});
