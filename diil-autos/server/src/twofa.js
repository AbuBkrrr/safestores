// Two-step sign-in: a 6-digit code from an authenticator app (Google
// Authenticator, Microsoft Authenticator, Authy…), standard TOTP (RFC 6238),
// with one-time backup codes for a lost phone.
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { db, audit } = require('./db');
const { encrypt, decrypt } = require('./secure');

const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32 = (buf) => { let bits = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); return bits.match(/.{1,5}/g).map((c) => ALPHA[parseInt(c.padEnd(5, '0'), 2)]).join(''); };
const unb32 = (s) => { const bits = String(s).replace(/=+$/, '').toUpperCase().split('').map((c) => ALPHA.indexOf(c).toString(2).padStart(5, '0')).join(''); return Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2))); };
function hotp(key, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const step = () => Math.floor(Date.now() / 30000);
/** Returns the time step the code matched (±1 step for clock drift), or null. */
function checkTotp(secret, code, lastStep) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6) return null;
  const key = unb32(secret);
  for (const d of [0, -1, 1]) {
    const s = step() + d;
    if (s > (lastStep || 0) && crypto.timingSafeEqual(Buffer.from(hotp(key, s)), Buffer.from(c))) return s; // a code works once
  }
  return null;
}

for (const [col, def] of [['totp_secret', 'TEXT'], ['totp_pending', 'TEXT'], ['totp_enabled', 'INTEGER NOT NULL DEFAULT 0'], ['totp_last_step', 'INTEGER'], ['backup_codes', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${def}`);
}
const required = () => db.prepare("SELECT value FROM settings WHERE key = 'require_2fa'").get()?.value === '1';

/** Check a 6-digit app code or a backup code for this user; marks it used. */
function verifyUserCode(u, code) {
  const c = String(code || '').trim();
  if (u.totp_secret) {
    const s = checkTotp(decrypt(u.totp_secret), c, u.totp_last_step);
    if (s) { db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(s, u.id); return 'app'; }
  }
  const codes = JSON.parse(u.backup_codes || '[]');
  const norm = c.replace(/[\s-]/g, '').toLowerCase();
  const i = norm.length === 10 ? codes.findIndex((h) => bcrypt.compareSync(norm, h)) : -1;
  if (i >= 0) { codes.splice(i, 1); db.prepare('UPDATE users SET backup_codes = ? WHERE id = ?').run(JSON.stringify(codes), u.id); audit(u.id, '2fa.backup_code_used', 'user', u.id, `${codes.length} left`); return 'backup'; }
  return null;
}
const newBackupCodes = () => Array.from({ length: 8 }, () => crypto.randomBytes(5).toString('hex'));

// Sign-in step 2: the password was right; a short ticket proves it for 5 minutes.
const TICKET_SECRET = crypto.createHash('sha256').update(`2fa:${process.env.DIIL_SECRET_KEY || 'dev-only-secret-change-me-dev-only-secret'}`).digest('hex');
const ticketFor = (u) => jwt.sign({ sub: u.id, p: '2fa' }, TICKET_SECRET, { expiresIn: '5m' });
const userFromTicket = (t) => { try { const p = jwt.verify(String(t || ''), TICKET_SECRET); return p.p === '2fa' ? db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(p.sub) : null; } catch { return null; } };

// Routes for the signed-in person: set up, turn off, new backup codes.
const me = express.Router();
const full = (req) => db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
me.get('/', (req, res) => { const u = full(req); res.json({ enabled: !!u.totp_enabled, required: required(), backup_left: JSON.parse(u.backup_codes || '[]').length }); });
me.post('/setup', (req, res) => {
  const u = full(req);
  if (u.totp_enabled) return res.status(400).json({ error: 'Two-step sign-in is already on' });
  const secret = b32(crypto.randomBytes(20));
  db.prepare('UPDATE users SET totp_pending = ? WHERE id = ?').run(encrypt(secret), u.id);
  const label = encodeURIComponent(`DiiL Autos:${u.name}`);
  res.json({ secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('DiiL Autos')}&algorithm=SHA1&digits=6&period=30` });
});
me.post('/enable', (req, res) => {
  const u = full(req);
  if (!u.totp_pending) return res.status(400).json({ error: 'Start the set-up first' });
  const s = checkTotp(decrypt(u.totp_pending), req.body?.code, 0);
  if (!s) return res.status(400).json({ error: 'Wrong code. Check the phone’s time is set automatically and try the newest code.' });
  const codes = newBackupCodes();
  db.prepare('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_enabled = 1, totp_last_step = ?, backup_codes = ? WHERE id = ?')
    .run(s, JSON.stringify(codes.map((c) => bcrypt.hashSync(c, 8))), u.id);
  audit(u.id, '2fa.enabled', 'user', u.id);
  res.json({ enabled: true, backup_codes: codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`) });
});
me.post('/disable', (req, res) => {
  const u = full(req);
  if (required() && u.role !== 'owner') return res.status(400).json({ error: 'The owner requires two-step sign-in for all staff' });
  if (!bcrypt.compareSync(String(req.body?.password || ''), u.password_hash) || !verifyUserCode(u, req.body?.code)) return res.status(400).json({ error: 'Wrong password or code' });
  db.prepare('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled = 0, backup_codes = NULL, totp_last_step = NULL WHERE id = ?').run(u.id);
  audit(u.id, '2fa.disabled', 'user', u.id);
  res.json({ enabled: false });
});
me.post('/backup-codes', (req, res) => {
  const u = full(req);
  if (!u.totp_enabled || !verifyUserCode(u, req.body?.code)) return res.status(400).json({ error: 'Enter a current code from your app' });
  const codes = newBackupCodes();
  db.prepare('UPDATE users SET backup_codes = ? WHERE id = ?').run(JSON.stringify(codes.map((c) => bcrypt.hashSync(c, 8))), u.id);
  res.json({ backup_codes: codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`) });
});

module.exports = { me, required, verifyUserCode, ticketFor, userFromTicket, hotp, unb32 };
