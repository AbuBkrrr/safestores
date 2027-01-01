// Start DiiL Autos on a clean slate, keeping the products (stock list), staff
// accounts and passwords, and the shop settings. Everything else goes: jobs,
// payments, customers, vehicles, counter sales, supplier deliveries and store
// history. Stock counts go to 0 and job / sale numbers start again at 000001.
//
// A full copy of the database is saved first (data/backups/before-reset-…db) and
// the removed files are moved next to it, not deleted.
//
//   node src/reset.js          shows what would be removed
//   node src/reset.js --yes    does it
const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '..', '.env'); // same .env loader as index.js
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
const { db, DATA_DIR, FILES_DIR } = require('./db');
require('./sync'); // the sync triggers, so a shop server also receives the removals

// Children before parents.
const CLEAR = ['sale_payments', 'sale_items', 'sales', 'stock_holds', 'custody_log', 'notifications', 'handovers', 'tags', 'key_records', 'ecu_records',
  'attachments', 'payments', 'job_items', 'job_events', 'enquiries', 'jobs', 'stock_moves', 'stock_receipts', 'vehicles', 'customers', 'email_codes'];
const exists = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
const tables = CLEAR.filter(exists);
const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;

console.log(`Database: ${path.join(DATA_DIR, 'diil.db')}`);
for (const t of tables) console.log(`  ${t.padEnd(16)} ${count(t)} to remove`);
console.log(`  stock_items      ${count('stock_items')} kept, counts set to 0`);
console.log(`  users            ${count('users')} kept`);
if (!process.argv.includes('--yes')) { console.log('\nNothing changed. Run again with --yes to clear.'); process.exit(0); }

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const backupDir = path.join(process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups'));
fs.mkdirSync(backupDir, { recursive: true });
const copy = path.join(backupDir, `before-reset-${stamp}.db`);
db.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
console.log(`\nSaved a full copy first: ${copy}`);

db.transaction(() => {
  for (const t of tables) db.prepare(`DELETE FROM ${t}`).run();
  db.prepare("UPDATE stock_items SET qty = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
  for (const k of ['job_seq', 'sale_seq']) db.prepare("INSERT INTO settings (key, value) VALUES (?, '0') ON CONFLICT(key) DO UPDATE SET value = '0'").run(k);
})();

// Vehicle photos / ECU / key files and supplier invoices: moved aside, not deleted.
// The landing page photos (_slides) and the owner's Files (_owner) stay.
const aside = path.join(backupDir, `before-reset-${stamp}-files`);
let moved = 0;
if (fs.existsSync(FILES_DIR)) {
  for (const e of fs.readdirSync(FILES_DIR, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === '_slides' || e.name === '_owner') continue;
    fs.mkdirSync(aside, { recursive: true });
    fs.renameSync(path.join(FILES_DIR, e.name), path.join(aside, e.name)); moved += 1;
  }
}
console.log(`Cleared. ${moved ? `Old files moved to ${aside}` : 'No old files to move.'}`);
console.log('Restart the app so every screen starts fresh.');
