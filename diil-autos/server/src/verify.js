// Confirm an email address with a six-digit code: staff confirm their own,
// reception confirms a customer's at the counter (the customer reads the code out).
const express = require('express');
const crypto = require('crypto');
const { db, uuid, now, audit } = require('./db');
const { signEmailToken } = require('./secure');
const { wrap } = require('./lib');
const mail = require('./mail');

const r = express.Router();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const hash = (id, code) => crypto.createHash('sha256').update(`${id}:${code}`).digest('hex');

r.post('/send', wrap(async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 160) return res.status(400).json({ error: 'Type a valid email address' });
  if (!mail.enabled()) return res.status(503).json({ error: 'Email is not set up on the server yet (SMTP settings in .env)' });
  const recent = db.prepare('SELECT COUNT(*) AS n FROM email_codes WHERE email = ? AND created_at > ?').get(email, new Date(Date.now() - 3600e3).toISOString()).n;
  if (recent >= 5) return res.status(429).json({ error: 'Too many codes sent to this address. Try again in an hour.' });
  const id = uuid(); const code = String(crypto.randomInt(100000, 1000000));
  db.prepare('INSERT INTO email_codes (id, email, code_hash, expires_at, created_by) VALUES (?,?,?,?,?)').run(id, email, hash(id, code), new Date(Date.now() + 15 * 60e3).toISOString(), req.user.id);
  const m = mail.codeMail(code);
  try { await mail.send(email, m.subject, m.html); } catch (e) { return res.status(502).json({ error: `The email could not be sent: ${e.message}` }); }
  res.status(201).json({ id, email });
}));

r.post('/check', wrap((req, res) => {
  const row = db.prepare('SELECT * FROM email_codes WHERE id = ?').get(String(req.body?.id || ''));
  if (!row || row.used || row.expires_at < now()) return res.status(400).json({ error: 'This code has expired. Send a new one.' });
  if (row.attempts >= 5) return res.status(429).json({ error: 'Too many wrong tries. Send a new code.' });
  if (hash(row.id, String(req.body?.code || '').trim()) !== row.code_hash) {
    db.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    return res.status(400).json({ error: 'Wrong code' });
  }
  db.prepare('UPDATE email_codes SET used = 1 WHERE id = ?').run(row.id);
  audit(req.user.id, 'email.confirmed', 'email', null, row.email);
  res.json({ email: row.email, email_token: signEmailToken(row.email) });
}));

module.exports = r;
