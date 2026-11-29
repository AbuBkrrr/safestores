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
