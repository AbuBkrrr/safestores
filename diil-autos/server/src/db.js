// SQLite database (one file) + helpers.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILES_DIR = path.join(DATA_DIR, 'files');
fs.mkdirSync(FILES_DIR, { recursive: true });

const db = new Database(process.env.DB_FILE || path.join(DATA_DIR, 'diil.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

// Upgrade: older databases don't allow the 'device_file' kind yet. SQLite can't
// change a CHECK, so the table is rebuilt once with its rows kept.
const att = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'attachments'").get();
if (att && !att.sql.includes('device_file')) {
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    db.exec(`ALTER TABLE attachments RENAME TO attachments_old;
      ${att.sql.replace("'key_data', 'diagnostic'", "'key_data', 'device_file', 'diagnostic'")};
      INSERT INTO attachments SELECT * FROM attachments_old; DROP TABLE attachments_old;
      CREATE INDEX IF NOT EXISTS idx_attachments_vehicle ON attachments(vehicle_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_attachments_job ON attachments(job_id);`);
  })();
  db.pragma('foreign_keys = ON');
}

const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const isId = (v) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

/** Next job number: DA-000001, DA-000002… */
function nextJobNumber() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'job_seq'").get();
  const n = (row ? Number(row.value) : 0) + 1;
  db.prepare("INSERT INTO settings (key, value) VALUES ('job_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(n));
  return `DA-${String(n).padStart(6, '0')}`;
}

function audit(userId, action, entity, entityId, detail) {
  db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, detail) VALUES (?,?,?,?,?)')
    .run(userId || null, action, entity || null, entityId || null, detail ? String(detail).slice(0, 500) : null);
}

module.exports = { db, uuid, now, isId, nextJobNumber, audit, DATA_DIR, FILES_DIR };
