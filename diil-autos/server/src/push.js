// Phone / computer alerts that arrive even when the app is closed or the
// screen is locked (Web Push). The VAPID keys are made once and kept in the database.
const webpush = require('web-push');
const { db, now } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS push_subs (
  endpoint TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  sub TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
)`);
const setting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
let keys = { publicKey: process.env.VAPID_PUBLIC_KEY || setting('vapid_public'), privateKey: process.env.VAPID_PRIVATE_KEY || setting('vapid_private') };
if (!keys.publicKey || !keys.privateKey) {
  keys = webpush.generateVAPIDKeys();
  const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  put.run('vapid_public', keys.publicKey); put.run('vapid_private', keys.privateKey);
}
webpush.setVapidDetails(process.env.PUBLIC_URL || 'https://diilautos.com.ng', keys.publicKey, keys.privateKey);

const sent = []; // PUSH_TRANSPORT=memory (tests)
const memory = process.env.PUSH_TRANSPORT === 'memory';

function save(userId, sub) {
  if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw Object.assign(new Error('Bad subscription'), { status: 400 });
  db.prepare(`INSERT INTO push_subs (endpoint, user_id, sub, created_at) VALUES (?,?,?,?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, sub = excluded.sub`).run(sub.endpoint, userId, JSON.stringify(sub), now());
}
const remove = (endpoint, userId) => db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').run(endpoint, userId);
const count = (userId) => db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').get(userId).n;

/** Send to every device of these people. Never throws. */
function sendTo(userIds, msg) {
  const ids = [...userIds]; if (!ids.length) return;
  const subs = db.prepare(`SELECT * FROM push_subs WHERE user_id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const body = JSON.stringify(msg);
  for (const s of subs) {
    if (memory) { sent.push({ user_id: s.user_id, ...msg }); continue; }
    webpush.sendNotification(JSON.parse(s.sub), body, { TTL: 3600, urgency: 'high' }).catch((e) => {
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(s.endpoint); // phone unsubscribed
    });
  }
}

module.exports = { publicKey: () => keys.publicKey, save, remove, count, sendTo, sent };
