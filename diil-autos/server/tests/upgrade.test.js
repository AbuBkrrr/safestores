// A database made by the first version (no 'device_file' kind) is upgraded in place.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

test('older attachments table gains the device_file kind and keeps its rows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-up-'));
  const old = new Database(path.join(dir, 'diil.db'));
  const schema = fs.readFileSync(path.join(__dirname, '..', 'src', 'schema.sql'), 'utf8').replace("'key_data', 'device_file', 'diagnostic'", "'key_data', 'diagnostic'");
  old.exec(schema);
  old.exec(`INSERT INTO customers (id, name) VALUES ('c1', 'A'); INSERT INTO vehicles (id, customer_id) VALUES ('v1', 'c1');
    INSERT INTO attachments (id, vehicle_id, kind, original_name, stored_name, size, sha256) VALUES ('a1', 'v1', 'photo', 'x.jpg', 'a1.jpg', 1, 'h');`);
  assert.throws(() => old.prepare("INSERT INTO attachments (id, vehicle_id, kind, original_name, stored_name, size, sha256) VALUES ('a2','v1','device_file','d','d',1,'h')").run());
  old.close();
  process.env.DATA_DIR = dir; process.env.DIIL_SECRET_KEY = 'test-secret-key-test-secret-key-123456';
  const { db } = require('../src/db');
  db.prepare("INSERT INTO attachments (id, vehicle_id, kind, original_name, stored_name, size, sha256) VALUES ('a2','v1','device_file','d','d',1,'h')").run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attachments').get().n, 2);
});

test('first-version database: store manager role added, broken file links repaired', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diil-up2-'));
  const old = new Database(path.join(dir, 'diil.db'));
  // The first version's users table, and an ecu_records table pointing at a dropped table (left by an older upgrade).
  old.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'schema.sql'), 'utf8')
    .replace(", 'storekeeper'", '').replace(/  email TEXT,\n  email_verified INTEGER NOT NULL DEFAULT 0,\n/, '')
    .replace(/REFERENCES attachments\(id\)/g, 'REFERENCES "attachments_old"(id)'));
  old.exec(`INSERT INTO users (id, name, phone, role, password_hash) VALUES ('u1','A','1','owner','x');
    INSERT INTO customers (id, name) VALUES ('c1', 'A'); INSERT INTO vehicles (id, customer_id) VALUES ('v1', 'c1');
    INSERT INTO attachments (id, vehicle_id, kind, original_name, stored_name, size, sha256) VALUES ('a1', 'v1', 'ecu_original', 'x.bin', 'a1.bin', 1, 'h');`);
  old.close();
  const { execFileSync } = require('child_process');
  // A fresh process, so db.js runs its upgrades on this file.
  const out = execFileSync(process.execPath, ['-e', `
    const { db } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'db'))});
    db.prepare("INSERT INTO users (id, name, phone, role, password_hash) VALUES ('u2','B','2','storekeeper','x')").run();
    db.prepare("INSERT INTO ecu_records (id, vehicle_id, original_file_id) VALUES ('e1','v1','a1')").run();
    console.log(JSON.stringify({ users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n, email: db.prepare('SELECT email_verified FROM users WHERE id = ?').get('u1').email_verified }));
  `], { env: { ...process.env, DATA_DIR: dir, DIIL_SECRET_KEY: 'test-secret-key-test-secret-key-123456' } }).toString();
  assert.deepEqual(JSON.parse(out.trim().split('\n').pop()), { users: 2, email: 0 });
});
