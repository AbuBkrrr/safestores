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

// ---- Upgrades for databases made by older versions ----
// SQLite can't change a CHECK, so such a table is rebuilt with its rows kept.
// legacy_alter_table stops SQLite from rewriting other tables' links to it.
function rebuild(table, sql) {
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    db.transaction(() => {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      db.exec(sql.replace(new RegExp(`CREATE TABLE(?: IF NOT EXISTS)? "?${table}"?`), `CREATE TABLE ${table}__new`));
      const keep = db.prepare(`PRAGMA table_info(${table}__new)`).all().map((c) => c.name).filter((c) => cols.includes(c)).join(', ');
      db.exec(`INSERT INTO ${table}__new (${keep}) SELECT ${keep} FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}__new RENAME TO ${table};`);
    })();
  } finally { db.pragma('legacy_alter_table = OFF'); db.pragma('foreign_keys = ON'); }
}
const sqlOf = (t) => db.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?').get('table', t)?.sql || '';
const fresh = (t) => { const m = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8').match(new RegExp(`CREATE TABLE IF NOT EXISTS ${t} \\([\\s\\S]*?\\n\\);`)); return m[0]; };
const addCol = (t, col, def) => { if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${def}`); };

if (!sqlOf('attachments').includes('device_file')) rebuild('attachments', fresh('attachments'));
// An earlier version of the upgrade above left some links pointing at a table that no longer exists.
for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%attachments_old%'").all()) rebuild(t.name, fresh(t.name));
if (!sqlOf('users').includes('storekeeper')) rebuild('users', fresh('users'));
addCol('customers', 'email_verified', 'INTEGER NOT NULL DEFAULT 0');
addCol('jobs', 'custody', "TEXT NOT NULL DEFAULT 'reception'");
addCol('jobs', 'custody_user_id', 'TEXT REFERENCES users(id)');
addCol('jobs', 'at_cashier_at', 'TEXT');
addCol('jobs', 'wait_take', 'INTEGER NOT NULL DEFAULT 0');
addCol('payments', 'receipt_no', 'TEXT');
addCol('stock_items', 'kind', "TEXT NOT NULL DEFAULT 'part'"); // part (counted stock) or labour (a priced service, never runs out)
addCol('job_items', 'item_id', 'TEXT'); // the store-list entry the line was picked from
addCol('jobs', 'discount_pct', 'REAL NOT NULL DEFAULT 0'); // % off the bill, given by reception (up to the owner's limit) or the owner
addCol('users', 'deleted_at', 'TEXT'); // removed staff keep their history (who checked in, who was paid…) // DA-000123-P1, DA-000123-P2…
db.exec(`CREATE INDEX IF NOT EXISTS idx_attachments_vehicle ON attachments(vehicle_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_attachments_job ON attachments(job_id);
  CREATE INDEX IF NOT EXISTS idx_jobs_custody ON jobs(custody, status);`);
// Store history: fill the move log once from hand-overs accepted before it existed.
if (!db.prepare('SELECT 1 FROM custody_log LIMIT 1').get()) {
  db.exec(`INSERT INTO custody_log (id, job_id, from_place, to_place, given_by, received_by, note, at)
    SELECT id, job_id, from_place, to_place, from_user_id, accepted_by, note, accepted_at FROM handovers WHERE status = 'accepted' AND accepted_at IS NOT NULL`);
}
if (db.pragma('foreign_key_check').length) console.warn('Database: some records point at missing records', db.pragma('foreign_key_check').slice(0, 5));

const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const isId = (v) => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

/** Next job number: DA-000001, DA-000002… */
function nextJobNumber() {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'job_seq'").get();
  const n = (row ? Number(row.value) : 0) + 1;
  db.prepare("INSERT INTO settings (key, value) VALUES ('job_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(n));
  // Once a shop server syncs with this cloud server, jobs made online are numbered DA-W… so the two never clash.
  const prefix = db.prepare("SELECT value FROM settings WHERE key = 'job_prefix'").get()?.value || 'DA-';
  return `${prefix}${String(n).padStart(6, '0')}`;
}

function audit(userId, action, entity, entityId, detail) {
  db.prepare('INSERT INTO audit_log (user_id, action, entity, entity_id, detail) VALUES (?,?,?,?,?)')
    .run(userId || null, action, entity || null, entityId || null, detail ? String(detail).slice(0, 500) : null);
}

module.exports = { db, uuid, now, isId, nextJobNumber, audit, DATA_DIR, FILES_DIR };
