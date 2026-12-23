ALTER TABLE patients ADD COLUMN IF NOT EXISTS surname TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS identifier_hash TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS identifier_type TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS phone_verified_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_patients_identifier_hash
  ON patients(identifier_hash) WHERE identifier_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS patient_auth_challenges (
  challenge_hash TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'login')),
  patient_id BIGINT REFERENCES patients(id) ON DELETE CASCADE,
  name TEXT,
  surname TEXT,
  identifier_hash TEXT NOT NULL,
  identifier_type TEXT NOT NULL,
  phone TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en-ZA',
  code_hash TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);
