// The database driver. better-sqlite3 where its ready-made build loads; otherwise
// Node's own node:sqlite (Node 22.13+), e.g. on shared hosting with an old system
// library (GLIBC too old for better-sqlite3). Only the calls this app uses are covered.
// DIIL_SQLITE=node forces node:sqlite.
function better() {
  if (process.env.DIIL_SQLITE === 'node') return null;
  try { const B = require('better-sqlite3'); new B(':memory:').close(); return B; } catch (e) {
    console.warn(`better-sqlite3 unavailable (${String(e.message).split('\n')[0]}); using node:sqlite`);
    return null;
  }
}

function nodeSqlite() {
  const { DatabaseSync } = require('node:sqlite');
  const fs = require('fs');
  const val = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  const args = (a) => (a.length === 1 && a[0] && typeof a[0] === 'object' && !Buffer.isBuffer(a[0]) && !(a[0] instanceof Uint8Array)
    ? [Object.fromEntries(Object.entries(a[0]).map(([k, v]) => [k, val(v)]))] : a.map(val));
  const row = (r) => (r ? { ...r } : r);
  class Statement {
    constructor(st) { this.st = st; }
    get(...a) { return row(this.st.get(...args(a))); }
    all(...a) { return this.st.all(...args(a)).map(row); }
    run(...a) { const r = this.st.run(...args(a)); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; }
  }
  return class Database {
    constructor(file) { this.d = new DatabaseSync(file); this.depth = 0; }
    prepare(sql) { return new Statement(this.d.prepare(sql)); }
    exec(sql) { this.d.exec(sql); return this; }
    pragma(s) { return this.d.prepare(`PRAGMA ${s}`).all().map(row); }
    close() { this.d.close(); }
    transaction(fn) {
      return (...a) => {
        const sp = `sp${this.depth}`;
        this.d.exec(this.depth ? `SAVEPOINT ${sp}` : 'BEGIN');
        this.depth += 1;
        try {
          const out = fn(...a);
          this.depth -= 1; this.d.exec(this.depth ? `RELEASE ${sp}` : 'COMMIT');
          return out;
        } catch (e) {
          this.depth -= 1;
          try { this.d.exec(this.depth ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK'); } catch { /* already rolled back */ }
          throw e;
        }
      };
    }
    async backup(dest) {
      fs.rmSync(dest, { force: true });
      this.d.prepare('VACUUM INTO ?').run(dest);
    }
  };
}

module.exports = better() || nodeSqlite();
