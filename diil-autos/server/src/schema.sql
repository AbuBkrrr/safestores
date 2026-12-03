-- DiiL Autos — one workshop, one SQLite database (WAL mode).
-- Every id is a UUID made by the device that created the record, so phones
-- and the reception computer can work offline and send their changes later
-- without ever clashing.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'receptionist', 'technician', 'cashier', 'storekeeper')),
  password_hash TEXT NOT NULL,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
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
  email_verified INTEGER NOT NULL DEFAULT 0,   -- job cards, quotes and invoices are emailed only to a confirmed address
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
  custody TEXT NOT NULL DEFAULT 'reception', -- where the car / device is now: reception, store, workshop, customer
  custody_user_id TEXT REFERENCES users(id), -- who signed for it last
  at_cashier_at TEXT,                        -- reception sent the customer to the cashier to pay and collect
  wait_take INTEGER NOT NULL DEFAULT 0,      -- customer waits: reception → technician → reception, no store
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
  reference TEXT,                            -- bank transfer / POS reference, if any
  receipt_no TEXT,                           -- the job number + payment count: DA-000123-P1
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

-- Digital hand-over of a car / device between roles (reception → store →
-- technician → store …). The receiver accepts it, so the owner always knows
-- who has what.
CREATE TABLE IF NOT EXISTS handovers (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  from_place TEXT NOT NULL,
  to_place TEXT NOT NULL CHECK (to_place IN ('reception', 'store', 'workshop')),
  from_user_id TEXT REFERENCES users(id),
  to_user_id TEXT REFERENCES users(id),      -- a named person, or anyone in that role
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'cancelled')),
  accepted_by TEXT REFERENCES users(id),
  accepted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_handovers_job ON handovers(job_id, created_at);
CREATE INDEX IF NOT EXISTS idx_handovers_pending ON handovers(status, to_place);

-- In-app notifications (one row per person).
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);

-- Six-digit codes sent to confirm an email address (staff and customers).
CREATE TABLE IF NOT EXISTS email_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_email_codes_email ON email_codes(email, created_at);

-- Store: parts and supplies kept by the store manager.
CREATE TABLE IF NOT EXISTS stock_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  part_number TEXT,
  barcode TEXT,
  unit TEXT NOT NULL DEFAULT 'pcs',
  qty REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,              -- last buying price
  price REAL NOT NULL DEFAULT 0,             -- selling price to customers
  location TEXT,
  reorder_level REAL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_stock_name ON stock_items(name);

-- A supplier delivery, with a photo / scan of the supplier's invoice.
CREATE TABLE IF NOT EXISTS stock_receipts (
  id TEXT PRIMARY KEY,
  supplier TEXT,
  invoice_no TEXT,
  invoice_date TEXT,
  total REAL NOT NULL DEFAULT 0,
  file_name TEXT, file_stored TEXT, file_mime TEXT,
  note TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Every stock change: received, used on a job, counted / corrected.
CREATE TABLE IF NOT EXISTS stock_moves (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES stock_items(id),
  receipt_id TEXT REFERENCES stock_receipts(id),
  job_id TEXT REFERENCES jobs(id),
  kind TEXT NOT NULL CHECK (kind IN ('received', 'used', 'adjust')),
  qty REAL NOT NULL,                         -- + in, - out
  unit_cost REAL,
  note TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_stock_moves_item ON stock_moves(item_id, created_at);

-- Messages sent from the public page (car auction bidding, repairs, other).
CREATE TABLE IF NOT EXISTS enquiries (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'repair',
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  car TEXT,
  budget TEXT,
  message TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'done')),
  handled_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Counter sales: reception sells parts / items from the store straight to a customer (no job).
CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,               -- DS-000123
  customer_id TEXT REFERENCES customers(id),
  customer_name TEXT,                        -- walk-in name when no customer record
  total REAL NOT NULL DEFAULT 0,
  note TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS sale_items (
  id TEXT PRIMARY KEY,
  sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  item_id TEXT REFERENCES stock_items(id),
  description TEXT NOT NULL,
  qty REAL NOT NULL,
  unit_price REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sale_payments (
  id TEXT PRIMARY KEY,
  sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL,
  reference TEXT,
  receipt_no TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales(customer_id, created_at);

-- Every move of a customer's car / device between places (who gave it, who received it, when).
CREATE TABLE IF NOT EXISTS custody_log (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  from_place TEXT NOT NULL,
  to_place TEXT NOT NULL,                    -- reception, store, workshop or customer
  given_by TEXT REFERENCES users(id),
  received_by TEXT REFERENCES users(id),
  note TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_custody_log_at ON custody_log(at);

-- Stock reserved for an unpaid sale or job: taken out of stock only once it is paid in full.
CREATE TABLE IF NOT EXISTS stock_holds (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES stock_items(id),
  qty REAL NOT NULL,
  unit_cost REAL,
  sale_id TEXT REFERENCES sales(id) ON DELETE CASCADE,
  job_id TEXT REFERENCES jobs(id) ON DELETE CASCADE,
  job_item_id TEXT,
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_stock_holds_item ON stock_holds(item_id);
