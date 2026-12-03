// Shop ⇄ cloud sync. A shop server (the DiiL Windows app on the shop computer)
// works on its own over the shop's Wi-Fi with no internet; whenever the internet
// is up it swaps every change with the cloud server (diilautos.com.ng):
//   push: the shop's changes go up;  pull: changes made online come down.
// Every change to a synced table is logged by a trigger. A change received from
// the other side is applied with the log muted, so it is never sent back.
// The newest change to a record wins. Files (photos, ECU dumps, invoices) follow.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { db, now, FILES_DIR } = require('./db');

// Synced tables, parents before children, with their key column.
const TABLES = [['users', 'id'], ['customers', 'id'], ['vehicles', 'id'], ['jobs', 'id'], ['job_events', 'id'], ['job_items', 'id'], ['payments', 'id'],
  ['attachments', 'id'], ['ecu_records', 'id'], ['key_records', 'id'], ['tags', 'code'], ['handovers', 'id'], ['notifications', 'id'],
  ['stock_items', 'id'], ['stock_receipts', 'id'], ['stock_moves', 'id'], ['enquiries', 'id'], ['sales', 'id'], ['sale_items', 'id'], ['sale_payments', 'id'], ['custody_log', 'id'], ['stock_holds', 'id']];
const PK = Object.fromEntries(TABLES);

db.exec(`CREATE TABLE IF NOT EXISTS sync_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, pk TEXT NOT NULL, op TEXT NOT NULL,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  CREATE INDEX IF NOT EXISTS idx_sync_log_row ON sync_log(tbl, pk, seq);
  CREATE TABLE IF NOT EXISTS sync_mute (x INTEGER);
  CREATE TABLE IF NOT EXISTS sync_errors (id INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT, pk TEXT, error TEXT, at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  DELETE FROM sync_mute;`);
for (const [t, k] of TABLES) {
  const w = 'WHEN NOT EXISTS (SELECT 1 FROM sync_mute)';
  db.exec(`CREATE TRIGGER IF NOT EXISTS sync_${t}_i AFTER INSERT ON ${t} ${w} BEGIN INSERT INTO sync_log (tbl, pk, op) VALUES ('${t}', NEW.${k}, 'u'); END;
    CREATE TRIGGER IF NOT EXISTS sync_${t}_u AFTER UPDATE ON ${t} ${w} BEGIN INSERT INTO sync_log (tbl, pk, op) VALUES ('${t}', NEW.${k}, 'u'); END;
    CREATE TRIGGER IF NOT EXISTS sync_${t}_d AFTER DELETE ON ${t} ${w} BEGIN INSERT INTO sync_log (tbl, pk, op) VALUES ('${t}', OLD.${k}, 'd'); END;`);
}
const cols = {};
const colsOf = (t) => (cols[t] ||= db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
const setting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));

/** Latest change per record since a log position: [{ seq, tbl, pk, op, at, row }]. */
function changesSince(since, limit = 300) {
  const rows = db.prepare(`SELECT l.* FROM sync_log l JOIN (SELECT MAX(seq) AS seq FROM sync_log WHERE seq > ? GROUP BY tbl, pk) m ON m.seq = l.seq ORDER BY l.seq LIMIT ?`).all(since, limit);
  return rows.map((c) => {
    const row = c.op === 'd' || !PK[c.tbl] ? null : db.prepare(`SELECT * FROM ${c.tbl} WHERE ${PK[c.tbl]} = ?`).get(c.pk);
    return { seq: c.seq, tbl: c.tbl, pk: c.pk, op: row ? 'u' : 'd', at: c.at, row };
  });
}
const headSeq = () => db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM sync_log').get().s;

/** Apply changes from the other side; a record changed here more recently is kept. Returns files still missing. */
function apply(changes) {
  const missing = [];
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.prepare('INSERT INTO sync_mute (x) VALUES (1)').run();
      for (const c of changes) {
        const k = PK[c.tbl]; if (!k) continue;
        const mine = db.prepare('SELECT at FROM sync_log WHERE tbl = ? AND pk = ? ORDER BY seq DESC LIMIT 1').get(c.tbl, c.pk);
        if (mine && mine.at > c.at) continue; // changed here after: newest wins
        try {
          if (c.op === 'd' || !c.row) db.prepare(`DELETE FROM ${c.tbl} WHERE ${k} = ?`).run(c.pk);
          else {
            const cs = colsOf(c.tbl).filter((x) => x in c.row);
            db.prepare(`INSERT INTO ${c.tbl} (${cs.join(',')}) VALUES (${cs.map(() => '?').join(',')})
              ON CONFLICT(${k}) DO UPDATE SET ${cs.filter((x) => x !== k).map((x) => `${x} = excluded.${x}`).join(', ') || `${k} = excluded.${k}`}`).run(...cs.map((x) => c.row[x]));
            if (c.tbl === 'attachments' && !fs.existsSync(fileOf('attachments', c.row))) missing.push(['attachments', c.pk]);
            if (c.tbl === 'stock_receipts' && c.row.file_stored && !fs.existsSync(fileOf('stock_receipts', c.row))) missing.push(['stock_receipts', c.pk]);
          }
        } catch (e) { db.prepare('INSERT INTO sync_errors (tbl, pk, error) VALUES (?,?,?)').run(c.tbl, c.pk, e.message.slice(0, 300)); }
      }
      db.prepare('DELETE FROM sync_mute').run();
    })();
  } finally { db.pragma('foreign_keys = ON'); }
  return missing;
}

const fileOf = (tbl, row) => (tbl === 'attachments' ? path.join(FILES_DIR, row.vehicle_id, row.stored_name) : path.join(FILES_DIR, '_stock', row.file_stored || 'none'));
const rowOf = (tbl, id) => (['attachments', 'stock_receipts'].includes(tbl) ? db.prepare(`SELECT * FROM ${tbl} WHERE id = ?`).get(id) : null);

// ------------------------------------------------------------ cloud side: endpoints the shop calls
const r = express.Router();
const keyOk = (req) => {
  const want = process.env.SYNC_KEY || ''; const got = String(req.get('authorization') || '').replace(/^Bearer /, '');
  return want.length >= 16 && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
};
r.use((req, res, next) => {
  if (!keyOk(req)) return res.status(401).json({ error: 'Wrong sync key' });
  // Online-made jobs and sales get a W prefix from now on, so they never clash with the shop's numbers.
  if (!setting('job_prefix')) { setSetting('job_prefix', 'DA-W'); setSetting('job_seq', 0); setSetting('sale_prefix', 'DS-W'); setSetting('sale_seq', 0); }
  return next();
});
r.get('/hello', (req, res) => res.json({ ok: true, head: headSeq(), secret: process.env.DIIL_SECRET_KEY || null }));
r.get('/snapshot', (req, res) => {
  const t = String(req.query.tbl || ''); const k = PK[t];
  if (!k) return res.status(400).json({ error: 'Unknown table' });
  res.json(db.prepare(`SELECT * FROM ${t} WHERE ${k} > ? ORDER BY ${k} LIMIT 500`).all(String(req.query.after || '')));
});
r.get('/pull', (req, res) => { const c = changesSince(Number(req.query.since) || 0, 300); res.json({ changes: c, head: headSeq() }); });
r.post('/push', express.json({ limit: '50mb' }), (req, res) => {
  const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
  res.json({ need_files: apply(changes) });
});
r.get('/file/:tbl/:id', (req, res) => {
  const row = rowOf(req.params.tbl, req.params.id); const p = row && fileOf(req.params.tbl, row);
  if (!p || !fs.existsSync(p)) return res.status(404).json({ error: 'No file' });
  res.sendFile(p);
});
r.put('/file/:tbl/:id', express.raw({ type: '*/*', limit: '210mb' }), (req, res) => {
  const row = rowOf(req.params.tbl, req.params.id); if (!row) return res.status(404).json({ error: 'Unknown record' });
  const p = fileOf(req.params.tbl, row); fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, req.body); res.json({ ok: true });
});

// ------------------------------------------------------------ shop side: the sync loop
const state = { role: process.env.SYNC_UPSTREAM ? 'shop' : (process.env.SYNC_KEY ? 'cloud' : 'standalone'), last_ok: null, last_error: null, running: false };
async function call(method, url, body, raw) {
  const base = process.env.SYNC_UPSTREAM.replace(/\/$/, '');
  const res = await fetch(`${base}/api/sync${url}`, {
    method, headers: { Authorization: `Bearer ${process.env.SYNC_KEY}`, ...(body && !raw ? { 'Content-Type': 'application/json' } : {}) },
    body: raw ? body : body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(raw ? 300000 : 30000),
  });
  if (!res.ok) throw new Error(`${url.split('?')[0]}: ${res.status} ${(await res.text()).slice(0, 120)}`);
  return raw === 'buffer' ? Buffer.from(await res.arrayBuffer()) : res.json();
}
async function fetchFiles(list) {
  for (const [tbl, id] of list) {
    const row = rowOf(tbl, id); if (!row) continue;
    const p = fileOf(tbl, row); if (fs.existsSync(p)) continue;
    try { const buf = await call('GET', `/file/${tbl}/${id}`, null, 'buffer'); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, buf); } catch { /* next time */ }
  }
}
async function syncOnce() {
  if (state.role !== 'shop' || state.running) return state;
  state.running = true;
  try {
    // First time: copy everything the cloud already has.
    if (!setting('sync_pulled')) {
      const hello = await call('GET', '/hello');
      const missing = [];
      for (const [t, k] of TABLES) {
        let after = '';
        for (;;) {
          const rows = await call('GET', `/snapshot?tbl=${t}&after=${encodeURIComponent(after)}`);
          if (!rows.length) break;
          missing.push(...apply(rows.map((row) => ({ tbl: t, pk: row[k], op: 'u', at: '0000', row }))));
          after = rows[rows.length - 1][k];
        }
      }
      // Carry on the cloud's numbering here (the cloud switches to DA-W… / DS-W…).
      const maxNo = (sql) => Number(db.prepare(sql).get()?.n || 0);
      setSetting('job_seq', Math.max(Number(setting('job_seq') || 0), maxNo("SELECT MAX(CAST(substr(number, 4) AS INTEGER)) AS n FROM jobs WHERE number GLOB 'DA-[0-9]*'")));
      setSetting('sale_seq', Math.max(Number(setting('sale_seq') || 0), maxNo("SELECT MAX(CAST(substr(number, 4) AS INTEGER)) AS n FROM sales WHERE number GLOB 'DS-[0-9]*'")));
      setSetting('sync_pulled', hello.head); setSetting('sync_pushed', headSeq());
      await fetchFiles(missing);
    }
    // Push what changed here.
    for (;;) {
      const since = Number(setting('sync_pushed') || 0);
      const changes = changesSince(since, 200);
      if (!changes.length) break;
      const { need_files: need } = await call('POST', '/push', { changes });
      for (const [tbl, id] of need || []) {
        const row = rowOf(tbl, id); const p = row && fileOf(tbl, row);
        if (p && fs.existsSync(p)) await call('PUT', `/file/${tbl}/${id}`, fs.readFileSync(p), true);
      }
      setSetting('sync_pushed', changes[changes.length - 1].seq);
    }
    // Pull what changed online.
    for (;;) {
      const since = Number(setting('sync_pulled') || 0);
      const { changes } = await call('GET', `/pull?since=${since}`);
      if (!changes.length) break;
      await fetchFiles(apply(changes));
      setSetting('sync_pulled', changes[changes.length - 1].seq);
    }
    state.last_ok = now(); state.last_error = null;
  } catch (e) { state.last_error = e.message; } finally { state.running = false; }
  return state;
}
function startSyncLoop(ms = 20000) {
  if (state.role !== 'shop') return () => {};
  const t = setInterval(syncOnce, ms); setTimeout(syncOnce, 2000);
  return () => clearInterval(t);
}
function status() {
  return { ...state, pending: state.role === 'shop' ? db.prepare('SELECT COUNT(DISTINCT tbl || pk) AS n FROM sync_log WHERE seq > ?').get(Number(setting('sync_pushed') || 0)).n : 0,
    upstream: process.env.SYNC_UPSTREAM || null, errors: db.prepare('SELECT * FROM sync_errors ORDER BY id DESC LIMIT 5').all() };
}

module.exports = { router: r, syncOnce, startSyncLoop, status, apply, changesSince, TABLES };
