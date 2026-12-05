// WhatsApp Business link: the owner runs the shop by message; customers get quotes; Meta's signature is checked.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-wa-'));
process.env.DIIL_SECRET_KEY = 'test-secret-key-test-secret-key-123456';
const request = require('supertest');
const app = require('../src/app');

// Meta's API is not called: every message is captured here.
const sent = [];
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  if (!String(url).includes('graph.facebook.com')) return realFetch(url, opts);
  sent.push({ url: String(url), auth: opts.headers.Authorization, body: JSON.parse(opts.body) });
  return new Response(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const settle = () => new Promise((r) => setTimeout(r, 50));
const lastTo = (n) => [...sent].reverse().find((m) => m.body.to === n);

test('owner links WhatsApp and manages jobs by message', async () => {
  const api = request(app);
  const O = { Authorization: `Bearer ${(await api.post('/api/setup').send({ name: 'Owner', phone: '08030000001', password: 'owner-pass-1' })).body.token}` };
  await api.post('/api/users').set(O).send({ name: 'Rita', phone: '0801', role: 'receptionist', password: 'pass-1234' });
  const R = { Authorization: `Bearer ${(await api.post('/api/auth/login').send({ phone: '0801', password: 'pass-1234' })).body.token}` };

  assert.equal((await api.get('/api/settings/whatsapp').set(R)).status, 403);
  assert.equal((await api.put('/api/settings/whatsapp').set(O).send({ phone_id: 'abc' })).status, 400);
  const st = (await api.put('/api/settings/whatsapp').set(O).send({ phone_id: '1234567890', token: 'EAAG-secret-token', app_secret: 'app-secret', number: '+234 803 000 0009' })).body;
  assert.equal(st.linked, true);
  assert.ok(st.verify_token.length >= 32);
  assert.ok(!JSON.stringify(st).includes('EAAG-secret-token') && !JSON.stringify(st).includes('app-secret')); // never sent back
  assert.equal((await api.get('/api/settings').set(R)).body.whatsapp_linked, true);

  // Meta checks the webhook with the verify token.
  assert.equal((await api.get(`/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42`)).status, 403);
  assert.equal((await api.get(`/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${st.verify_token}&hub.challenge=42`)).text, '42');

  // Test message to the owner's own WhatsApp.
  assert.equal((await api.post('/api/settings/whatsapp/test').set(O)).body.to, '2348030000001');
  assert.equal(sent.at(-1).auth, 'Bearer EAAG-secret-token');

  // A job with an unpriced line from reception.
  const j = (await api.post('/api/jobs').set(R).send({ customer: { name: 'Musa Bello', phone: '0803 123 4567' }, vehicle: { make: 'Toyota', model: 'Camry' }, send_email: false })).body;
  const lab = (await api.post('/api/stock').set(O).send({ name: 'Wiring repair', kind: 'labour' })).body.id;
  await api.post(`/api/jobs/${j.id}/items`).set(R).send({ item_id: lab, unit_price: 9999 });

  const hook = (from, text, secret = 'app-secret') => {
    const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: '1234567890' }, contacts: [{ wa_id: from, profile: { name: 'Someone' } }], messages: [{ from, type: 'text', text: { body: text } }] } }] }] });
    return api.post('/api/whatsapp/webhook').set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`).send(body);
  };
  assert.equal((await hook('2348030000001', 'help', 'forged')).status, 401); // not from Meta
  const owner = '2348030000001';
  await hook(owner, 'help'); await settle();
  assert.match(lastTo(owner).body.text.body, /price DA-123/);
  await hook(owner, j.number.replace('DA-0000', 'da-')); await settle(); // "da-12" finds DA-000012
  assert.match(lastTo(owner).body.text.body, /Wiring repair × 1: ⚠ no price/);
  await hook(owner, `send ${j.number}`); await settle();
  assert.match(lastTo(owner).body.text.body, /no price/); // can't send an unpriced quote
  await hook(owner, `price ${j.number} 1 20000`); await settle();
  assert.match(lastTo(owner).body.text.body, /Total ₦20,000/);
  await hook(owner, `discount ${j.number} 10`); await settle();
  assert.match(lastTo(owner).body.text.body, /Discount 10%: -₦2,000[\s\S]*Total ₦18,000/);
  await hook(owner, `send ${j.number}`); await settle();
  assert.match(lastTo(owner).body.text.body, /sent \(sent on WhatsApp\)/);
  const toCustomer = lastTo('2348031234567').body;
  assert.match(toCustomer.text.body, /quote for job DA-\d+ .*₦18,000 after 10% discount.*\/approve\//);
  await hook(owner, `approve ${j.number}`); await settle();
  const { db } = require('../src/db');
  assert.equal(db.prepare('SELECT status FROM jobs WHERE id = ?').get(j.id).status, 'approved');
  await hook(owner, 'today'); await settle();
  assert.match(lastTo(owner).body.text.body, /Checked in: 1/);

  // A customer's message reaches reception in the app.
  await hook('2348031234567', 'When will my car be ready?'); await settle();
  const notes = (await api.get('/api/notifications').set(R)).body;
  assert.ok(JSON.stringify(notes).includes('WhatsApp from Musa Bello: When will my car be ready?'));

  // With a template set, business-started messages use it (one line).
  await api.put('/api/settings/whatsapp').set(O).send({ template: 'diil_update', template_lang: 'en' });
  await api.post(`/api/jobs/${j.id}/status`).set(O).send({ status: 'in_progress' });
  await api.post(`/api/jobs/${j.id}/status`).set(O).send({ status: 'ready' }); await settle();
  const ready = lastTo('2348031234567').body;
  assert.equal(ready.type, 'template');
  assert.equal(ready.template.name, 'diil_update');
  assert.match(ready.template.components[0].parameters[0].text, /ready for pickup/);

  await api.put('/api/settings/whatsapp').set(O).send({ unlink: true });
  assert.equal((await api.get('/api/settings/whatsapp').set(O)).body.linked, false);
});
