// Daily backups: a consistent snapshot of the database, plus a copy of every
// stored file, in BACKUP_DIR (point it at a second disk or a mounted cloud
// folder). The last BACKUP_KEEP days of database snapshots are kept.
const fs = require('fs');
const path = require('path');
const { db, DATA_DIR, FILES_DIR } = require('./db');

const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups');
const KEEP = Math.max(3, Number(process.env.BACKUP_KEEP) || 30);
const NAME = /^\d{4}-\d{2}-\d{2}$/;

function copyNewFiles(src, dst) {
  let n = 0;
  if (!fs.existsSync(src)) return n;
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const s = path.join(src, e.name); const d = path.join(dst, e.name);
    if (e.isDirectory()) n += copyNewFiles(s, d);
    else if (!fs.existsSync(d)) { fs.copyFileSync(s, d); n += 1; }
  }
  return n;
}

async function run() {
  const name = new Date().toISOString().slice(0, 10);
  const dir = path.join(BACKUP_DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  await db.backup(path.join(dir, 'diil.db'));
  const copied = copyNewFiles(FILES_DIR, path.join(BACKUP_DIR, 'files'));
  const snaps = fs.readdirSync(BACKUP_DIR).filter((n) => NAME.test(n)).sort();
  for (const old of snaps.slice(0, Math.max(0, snaps.length - KEEP))) fs.rmSync(path.join(BACKUP_DIR, old), { recursive: true, force: true });
  db.prepare("INSERT INTO settings (key, value) VALUES ('last_backup', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(new Date().toISOString());
  return { name, files_copied: copied, size: fs.statSync(path.join(dir, 'diil.db')).size };
}

function list() {
  if (!fs.existsSync(BACKUP_DIR)) return { dir: BACKUP_DIR, backups: [], last: null };
  const backups = fs.readdirSync(BACKUP_DIR).filter((n) => NAME.test(n)).sort().reverse()
    .map((n) => ({ name: n, size: fs.existsSync(path.join(BACKUP_DIR, n, 'diil.db')) ? fs.statSync(path.join(BACKUP_DIR, n, 'diil.db')).size : 0 }));
  return { dir: BACKUP_DIR, backups, last: db.prepare("SELECT value FROM settings WHERE key = 'last_backup'").get()?.value || null };
}
const dirOf = (name) => (NAME.test(name) && fs.existsSync(path.join(BACKUP_DIR, name, 'diil.db')) ? path.join(BACKUP_DIR, name) : null);

/** Back up once a day (and on start if today's is missing). */
function schedule() {
  const tick = () => {
    const today = new Date().toISOString().slice(0, 10);
    if (!dirOf(today)) run().catch((e) => console.error('[backup] failed:', e.message));
  };
  setTimeout(tick, 30 * 1000);
  return setInterval(tick, 60 * 60 * 1000);
}

module.exports = { run, list, dirOf, schedule, BACKUP_DIR };
