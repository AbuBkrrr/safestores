-- DiiL Autos — one workshop, one SQLite database (WAL mode).
-- Every id is a UUID made by the device that created the record, so phones
-- and the reception computer can work offline and send their changes later
-- without ever clashing.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'receptionist', 'technician', 'cashier')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);

-- A car, or a device brought in on its own (a brainbox, a key, a cluster…).
CREATE TABLE IF NOT EXISTS vehicles (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  kind TEXT NOT NULL DEFAULT 'car' CHECK (kind IN ('car', 'device')),
  make TEXT, model TEXT, year TEXT, color TEXT, engine TEXT,
  vin TEXT, plate TEXT,
  device_type TEXT,          -- for kind = device: "ECU", "Key", "Cluster"…
  serial_number TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_vehicles_vin ON vehicles(vin);
CREATE INDEX IF NOT EXISTS idx_vehicles_plate ON vehicles(plate);
CREATE INDEX IF NOT EXISTS idx_vehicles_customer ON vehicles(customer_id);

-- received → diagnosing → awaiting_approval → approved → in_progress
--   → quality_check → ready → released   (or cancelled at any point)
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,               -- DA-000123, printed on tags and slips
  customer_id TEXT NOT NULL REFERENCES customers(id),
  vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
  status TEXT NOT NULL DEFAULT 'received',
  complaint TEXT,                            -- in the customer's words
  mileage TEXT, fuel_level TEXT,
  items_left TEXT,                           -- things left in the car
  damage_notes TEXT,                         -- scratches/dents at check-in
  signature TEXT,                            -- customer's check-in signature (image data)
  diagnosis TEXT,
  bay TEXT,                                  -- where the car / device is kept
  technician_id TEXT REFERENCES users(id),
  promised_at TEXT,
  approved_at TEXT, approved_by TEXT,        -- how the customer approved (in person, phone call…)
  quality_note TEXT,
  ready_at TEXT,
  release_code TEXT NOT NULL,                -- on the customer's slip; needed to release
  released_at TEXT, released_to TEXT,
  warranty_days INTEGER,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_jobs_vehicle ON jobs(vehicle_id);

-- Everything that happened to a job, in order (status changes, notes…).
CREATE TABLE IF NOT EXISTS job_events (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  note TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events(job_id, created_at);

-- Quote / invoice lines.
CREATE TABLE IF NOT EXISTS job_items (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'labour' CHECK (kind IN ('labour', 'part', 'other')),
  description TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  unit_price REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL CHECK (method IN ('cash', 'transfer', 'pos', 'other')),
  reference TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Photos, ECU reads/writes, diagnostic reports… stored on disk with a
-- SHA-256 fingerprint, always tied to the vehicle and (usually) the job.
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
  job_id TEXT REFERENCES jobs(id),
  kind TEXT NOT NULL CHECK (kind IN ('photo', 'ecu_original', 'ecu_modified', 'key_data', 'device_file', 'diagnostic', 'document', 'other')),
  label TEXT,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  uploaded_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_attachments_vehicle ON attachments(vehicle_id, created_at);
CREATE INDEX IF NOT EXISTS idx_attachments_job ON attachments(job_id);

-- Brainbox (ECU) work.
CREATE TABLE IF NOT EXISTS ecu_records (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES jobs(id),
  vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
  ecu_type TEXT, part_number TEXT, hw_version TEXT, sw_version TEXT,
  operation TEXT,                       -- read, clone, repair, virginize, immo off, remap…
  tool TEXT,                            -- Autel, Xhorse, KTAG, KESS…
  original_file_id TEXT REFERENCES attachments(id),
  modified_file_id TEXT REFERENCES attachments(id),
  notes TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_ecu_vehicle ON ecu_records(vehicle_id);

-- Key programming. PIN / immobilizer codes are encrypted (AES-256-GCM).
CREATE TABLE IF NOT EXISTS key_records (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES jobs(id),
  vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
  key_type TEXT,                        -- smart, flip, blade, proximity…
  transponder TEXT,                     -- ID46, ID48, Hitag Pro…
  keys_made INTEGER NOT NULL DEFAULT 1,
  keys_total INTEGER,                   -- keys the car now has
  tool TEXT,
  secret_enc TEXT,                      -- encrypted PIN / immo data
  notes TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_keys_vehicle ON key_records(vehicle_id);

-- QR tags stuck on the car key, the brainbox, loose parts…
CREATE TABLE IF NOT EXISTS tags (
  code TEXT PRIMARY KEY,                -- printed as a QR code
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  label TEXT NOT NULL,                  -- "Car key", "ECU", "Spare key"…
  location TEXT,                        -- shelf / drawer
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_tags_job ON tags(job_id);

-- Who looked at what sensitive data, and who changed what.
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
