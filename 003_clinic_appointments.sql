CREATE TABLE IF NOT EXISTS clinic_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  clinic_name TEXT NOT NULL,
  location TEXT NOT NULL,
  opening_hours JSONB NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL REFERENCES staff_accounts(id)
);

CREATE TABLE IF NOT EXISTS appointment_slots (
  id TEXT PRIMARY KEY,
  service_name TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 10 AND 120),
  staff_id TEXT NOT NULL REFERENCES staff_accounts(id),
  recommended BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cancelled')),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES staff_accounts(id)
);

CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY,
  patient_id BIGINT NOT NULL REFERENCES patients(id),
  slot_id TEXT NOT NULL UNIQUE REFERENCES appointment_slots(id),
  booked_by_type TEXT NOT NULL CHECK (booked_by_type IN ('patient', 'staff')),
  booked_by_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'checked_in', 'cancelled')),
  checked_in_at TEXT,
  is_on_time BOOLEAN,
  queue_type TEXT CHECK (queue_type IN ('appointment', 'consultation')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clinic_queue_entries (
  id TEXT PRIMARY KEY,
  patient_id BIGINT NOT NULL REFERENCES patients(id),
  visit_id TEXT REFERENCES patient_visits(id),
  appointment_id TEXT UNIQUE REFERENCES appointments(id),
  queue_type TEXT NOT NULL CHECK (queue_type IN ('appointment', 'consultation')),
  reason TEXT NOT NULL,
  entered_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'called', 'completed'))
);

CREATE INDEX IF NOT EXISTS idx_appointment_slots_start
  ON appointment_slots(starts_at, status);
CREATE INDEX IF NOT EXISTS idx_appointments_patient_start
  ON appointments(patient_id, status);
CREATE INDEX IF NOT EXISTS idx_clinic_queue_waiting
  ON clinic_queue_entries(queue_type, status, entered_at);
