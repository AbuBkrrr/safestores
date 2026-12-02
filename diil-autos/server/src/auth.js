const { verify } = require('./secure');
const { db } = require('./db');

function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  try {
    const p = verify(h.startsWith('Bearer ') ? h.slice(7) : '');
    const u = db.prepare('SELECT id, name, role, active, email, email_verified, totp_enabled FROM users WHERE id = ?').get(p.sub);
    if (!u || !u.active) return res.status(401).json({ error: 'Please sign in again' });
    req.user = u;
    next();
  } catch { res.status(401).json({ error: 'Please sign in' }); }
}
const allow = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Your role cannot do this' }));

module.exports = { requireAuth, allow };
