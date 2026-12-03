// Encryption for key PIN / immobilizer data (AES-256-GCM) and login tokens.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const SECRET = process.env.DIIL_SECRET_KEY || (process.env.NODE_ENV === 'production' ? null : 'dev-only-secret-change-me-dev-only-secret');
if (!SECRET) throw new Error('Set DIIL_SECRET_KEY (a long random string) in .env');
const KEY = crypto.createHash('sha256').update(`enc:${SECRET}`).digest();
const JWT_SECRET = crypto.createHash('sha256').update(`jwt:${SECRET}`).digest('hex');

function encrypt(text) {
  if (text == null || text === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}
function decrypt(blob) {
  if (!blob) return null;
  const [, iv, tag, data] = String(blob).split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

const sign = (user) => jwt.sign({ sub: user.id, role: user.role, name: user.name }, JWT_SECRET, { expiresIn: '30d' });
const verify = (token) => jwt.verify(token, JWT_SECRET);

// Proof that an email address was confirmed with a code (valid 2 hours).
const signEmailToken = (email) => jwt.sign({ em: email, p: 'email' }, JWT_SECRET, { expiresIn: '2h' });
const verifyEmailToken = (t) => { try { const p = jwt.verify(String(t || ''), JWT_SECRET); return p.p === 'email' ? p.em : null; } catch { return null; } };

// Signature for the customer's "approve the quote" link in the email.
const approveSig = (jobId) => crypto.createHmac('sha256', JWT_SECRET).update(`approve:${jobId}`).digest('base64url').slice(0, 32);

module.exports = { encrypt, decrypt, sign, verify, signEmailToken, verifyEmailToken, approveSig };
