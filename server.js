"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { DatabaseSync } = require("node:sqlite");
const patientAuth = require("./private/patient-auth");
const clinicScheduling = require("./private/clinic-scheduling");

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DB_PATH = process.env.LLAMACARE_DB || path.join(ROOT, "private", "data", "llamacare-dev.sqlite");
const PORT = Number(process.env.PORT || 3000);
const SESSION_COOKIE = "llamacare_session";
const CSRF_COOKIE = "llamacare_csrf";
const SESSION_IDLE_MS = 30 * 60 * 1000;
const SESSION_MAX_MS = 8 * 60 * 60 * 1000;
const PASSWORD_ITERATIONS = 210000;
const MAX_BODY_BYTES = 100000;
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS patients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    age INTEGER,
    gender TEXT,
    id_number TEXT,
    phone TEXT,
    language TEXT NOT NULL DEFAULT 'en-ZA',
    created_at TEXT NOT NULL,
    email TEXT UNIQUE,
    password_salt TEXT,
    password_hash TEXT,
    role TEXT NOT NULL DEFAULT 'patient',
    status TEXT NOT NULL DEFAULT 'active'
  );
  CREATE TABLE IF NOT EXISTS staff_accounts (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('receptionist','nurse','doctor')),
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    password_iterations INTEGER NOT NULL DEFAULT 150000
  );
  CREATE TABLE IF NOT EXISTS patient_visits (
    id TEXT PRIMARY KEY,
    patient_id INTEGER NOT NULL,
    visit_type TEXT NOT NULL,
    symptom_description TEXT,
    duration TEXT,
    worsening TEXT,
    pain_severity INTEGER CHECK(pain_severity BETWEEN 1 AND 10),
    medication TEXT,
    allergies TEXT,
    chronic_conditions TEXT,
    language TEXT,
    status TEXT NOT NULL,
    submitted_at TEXT,
    assigned_nurse_id TEXT,
    assigned_doctor_id TEXT,
    summary TEXT,
    FOREIGN KEY(patient_id) REFERENCES patients(id)
  );
  CREATE TABLE IF NOT EXISTS clinical_assessments (
    id TEXT PRIMARY KEY,
    visit_id TEXT NOT NULL,
    nurse_id TEXT NOT NULL,
    assessment TEXT NOT NULL,
    priority TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(visit_id) REFERENCES patient_visits(id)
  );
  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    actor_type TEXT NOT NULL,
    actor_id TEXT,
    action TEXT NOT NULL,
    target_type TEXT,
    target_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_sessions (
    token_hash TEXT PRIMARY KEY,
    csrf_hash TEXT NOT NULL,
    actor_type TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    absolute_expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS api_rate_limits (
    key_hash TEXT NOT NULL,
    window_start INTEGER NOT NULL,
    requests INTEGER NOT NULL,
    PRIMARY KEY(key_hash, window_start)
  );
  CREATE TABLE IF NOT EXISTS patient_auth_challenges (
    challenge_hash TEXT PRIMARY KEY,
    purpose TEXT NOT NULL CHECK(purpose IN ('register', 'login')),
    patient_id INTEGER,
    name TEXT,
    surname TEXT,
    identifier_hash TEXT NOT NULL,
    identifier_type TEXT NOT NULL,
    phone TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'en-ZA',
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY(patient_id) REFERENCES patients(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS recovery_surveys (
    id TEXT PRIMARY KEY,
    patient_id INTEGER NOT NULL,
    answers TEXT NOT NULL,
    submitted_at TEXT NOT NULL,
    FOREIGN KEY(patient_id) REFERENCES patients(id)
  );
  CREATE TABLE IF NOT EXISTS surgery_bookings (
    id TEXT PRIMARY KEY,
    patient_id INTEGER NOT NULL,
    procedure_name TEXT NOT NULL,
    surgery_iso TEXT,
    doctor_name TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(patient_id) REFERENCES patients(id)
  );
  CREATE TABLE IF NOT EXISTS clinic_settings (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    clinic_name TEXT NOT NULL,
    location TEXT NOT NULL,
    opening_hours TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL REFERENCES staff_accounts(id)
  );
  CREATE TABLE IF NOT EXISTS appointment_slots (
    id TEXT PRIMARY KEY,
    service_name TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL CHECK(duration_minutes BETWEEN 10 AND 120),
    staff_id TEXT NOT NULL REFERENCES staff_accounts(id),
    recommended INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'cancelled')),
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES staff_accounts(id)
  );
  CREATE TABLE IF NOT EXISTS appointments (
    id TEXT PRIMARY KEY,
    patient_id INTEGER NOT NULL REFERENCES patients(id),
    slot_id TEXT NOT NULL UNIQUE REFERENCES appointment_slots(id),
    booked_by_type TEXT NOT NULL CHECK(booked_by_type IN ('patient', 'staff')),
    booked_by_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'booked' CHECK(status IN ('booked', 'checked_in', 'cancelled')),
    checked_in_at TEXT,
    is_on_time INTEGER,
    queue_type TEXT CHECK(queue_type IN ('appointment', 'consultation')),
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS clinic_queue_entries (
    id TEXT PRIMARY KEY,
    patient_id INTEGER NOT NULL REFERENCES patients(id),
    visit_id TEXT REFERENCES patient_visits(id),
    appointment_id TEXT UNIQUE REFERENCES appointments(id),
    queue_type TEXT NOT NULL CHECK(queue_type IN ('appointment', 'consultation')),
    reason TEXT NOT NULL,
    entered_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting', 'called', 'completed'))
  );
  CREATE INDEX IF NOT EXISTS idx_appointment_slots_start
    ON appointment_slots(starts_at, status);
  CREATE INDEX IF NOT EXISTS idx_appointments_patient_start
    ON appointments(patient_id, status);
  CREATE INDEX IF NOT EXISTS idx_clinic_queue_waiting
    ON clinic_queue_entries(queue_type, status, entered_at);
`);

function tableColumns(table) {
  return db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all().map(row => row.name);
}

function addColumn(table, definition) {
  const name = definition.split(/\s+/)[0];
  if (!tableColumns(table).includes(name)) {
    db.exec(`ALTER TABLE "${table}" ADD COLUMN ${definition}`);
  }
}

addColumn("patients", "email TEXT");
addColumn("patients", "password_salt TEXT");
addColumn("patients", "password_hash TEXT");
addColumn("patients", "role TEXT NOT NULL DEFAULT 'patient'");
addColumn("patients", "status TEXT NOT NULL DEFAULT 'active'");
addColumn("patients", "password_iterations INTEGER NOT NULL DEFAULT 150000");
addColumn("patients", "date_of_birth TEXT");
addColumn("patients", "location TEXT");
addColumn("patients", "surname TEXT");
addColumn("patients", "identifier_hash TEXT");
addColumn("patients", "identifier_type TEXT");
addColumn("patients", "phone_verified_at TEXT");
addColumn("staff_accounts", "password_iterations INTEGER NOT NULL DEFAULT 150000");
addColumn("patient_visits", "summary TEXT");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_patients_email ON patients(email)");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_patients_identifier_hash ON patients(identifier_hash) WHERE identifier_hash IS NOT NULL");

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hashPassword(password, salt, iterations = PASSWORD_ITERATIONS) {
  return crypto.pbkdf2Sync(password, salt, iterations, 32, "sha256").toString("hex");
}

function safeEqualHex(left, right) {
  const a = Buffer.from(left || "", "hex");
  const b = Buffer.from(right || "", "hex");
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function parseCookies(req) {
  const cookies = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    try {
      cookies[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      cookies[key] = "";
    }
  }
  return cookies;
}

function setSessionCookies(res, token, csrfToken) {
  res.setHeader("Set-Cookie", [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800`,
    `${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}; Secure; SameSite=Strict; Path=/; Max-Age=28800`
  ]);
}

function clearSessionCookies(res) {
  res.setHeader("Set-Cookie", [
    `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`,
    `${CSRF_COOKIE}=; Secure; SameSite=Strict; Path=/; Max-Age=0`
  ]);
}

function securityHeaders() {
  return {
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net; font-src 'self' data: https://cdnjs.cloudflare.com; connect-src 'self'; upgrade-insecure-requests",
    "Permissions-Policy": "camera=(), geolocation=(), microphone=(self)",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY"
  };
}

function send(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    ...securityHeaders(),
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders
  });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    let tooLarge = false;
    req.on("data", chunk => {
      if (tooLarge) return;
      body += chunk.toString("utf8");
      if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
        tooLarge = true;
        reject(Object.assign(new Error("Request body exceeds the allowed size."), { status: 413 }));
      }
    });
    req.on("end", () => {
      if (tooLarge) return;
      try {
        const data = body ? JSON.parse(body) : {};
        if (!data || typeof data !== "object" || Array.isArray(data)) {
          throw new Error("JSON body must be an object.");
        }
        resolve(data);
      } catch {
        reject(Object.assign(new Error("Request body must contain valid JSON."), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function validateSameOrigin(req) {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

function enforceCsrf(req, session) {
  if (!validateSameOrigin(req)) return false;
  const cookies = parseCookies(req);
  const header = req.headers["x-csrf-token"];
  return Boolean(
    session &&
    typeof header === "string" &&
    cookies[CSRF_COOKIE] === header &&
    safeEqualHex(session.csrf_hash, sha256(header))
  );
}

function getSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token || token.length > 256) return null;
  const now = Date.now();
  const session = db.prepare(`
    SELECT token_hash, csrf_hash, actor_type, actor_id, role, expires_at, absolute_expires_at
    FROM app_sessions WHERE token_hash = ?
  `).get(sha256(token));
  if (!session) return null;
  if (now >= session.expires_at || now >= session.absolute_expires_at) {
    db.prepare("DELETE FROM app_sessions WHERE token_hash = ?").run(session.token_hash);
    return null;
  }
  session.expires_at = Math.min(now + SESSION_IDLE_MS, session.absolute_expires_at);
  db.prepare("UPDATE app_sessions SET expires_at = ? WHERE token_hash = ?").run(session.expires_at, session.token_hash);
  return session;
}

function createSession(actorType, actor) {
  const token = crypto.randomBytes(32).toString("base64url");
  const csrfToken = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare(`
    INSERT INTO app_sessions
      (token_hash, csrf_hash, actor_type, actor_id, role, created_at, expires_at, absolute_expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sha256(token), sha256(csrfToken), actorType, String(actor.id), actor.role,
    now, now + SESSION_IDLE_MS, now + SESSION_MAX_MS
  );
  return { token, csrfToken };
}

function audit(session, action, targetType, targetId) {
  db.prepare(`
    INSERT INTO audit_logs (id, actor_type, actor_id, action, target_type, target_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(crypto.randomUUID(), session.actor_type, session.actor_id, action, targetType, targetId, new Date().toISOString());
}

function consumeRateLimit(req, route, maximum = 10) {
  const ip = req.socket.remoteAddress || "unknown";
  const keyHash = sha256(`${ip}:${route}`);
  const now = Date.now();
  const windowStart = Math.floor(now / 60000) * 60000;
  db.prepare(`
    INSERT INTO api_rate_limits (key_hash, window_start, requests) VALUES (?, ?, 1)
    ON CONFLICT(key_hash, window_start) DO UPDATE SET requests = requests + 1
  `).run(keyHash, windowStart);
  const { requests } = db.prepare(
    "SELECT requests FROM api_rate_limits WHERE key_hash = ? AND window_start = ?"
  ).get(keyHash, windowStart);
  if (requests > maximum) return false;
  db.prepare("DELETE FROM api_rate_limits WHERE window_start < ?").run(now - 10 * 60000);
  return true;
}

function consumePhoneRateLimit(phone, maximum = 3) {
  const now = Date.now();
  const windowStart = Math.floor(now / 60000) * 60000;
  const keyHash = patientAuth.hashOtp("sms-rate-limit", `${windowStart}:${phone}`);
  db.prepare(`
    INSERT INTO api_rate_limits (key_hash, window_start, requests) VALUES (?, ?, 1)
    ON CONFLICT(key_hash, window_start) DO UPDATE SET requests = requests + 1
  `).run(keyHash, windowStart);
  const { requests } = db.prepare(
    "SELECT requests FROM api_rate_limits WHERE key_hash = ? AND window_start = ?"
  ).get(keyHash, windowStart);
  return requests <= maximum;
}

function validEmail(value) {
  return typeof value === "string" && value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validText(value, maxLength, allowEmpty = true) {
  return typeof value === "string" && value.length <= maxLength &&
    (allowEmpty || value.trim().length > 0);
}

function publicPatient(patient) {
  return {
    id: patient.id,
    name: [patient.name, patient.surname].filter(Boolean).join(" "),
    surname: patient.surname || "",
    email: patient.email,
    language: patient.language || "en-ZA",
    gender: patient.gender || "",
    location: patient.location || "",
    dateOfBirth: patient.date_of_birth || ""
  };
}

async function issuePatientOtp(purpose, data, patientId = null) {
  db.prepare("DELETE FROM patient_auth_challenges WHERE expires_at <= ?").run(Date.now());
  const challenge = crypto.randomBytes(32).toString("base64url");
  const challengeHash = sha256(challenge);
  const code = patientAuth.createOtp();
  db.prepare(`
    INSERT INTO patient_auth_challenges
      (challenge_hash, purpose, patient_id, name, surname, identifier_hash,
       identifier_type, phone, language, code_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    challengeHash, purpose, patientId, data.name || null, data.surname || null,
    data.identifierHash, data.identifierType, data.phone, data.language || "en-ZA",
    patientAuth.hashOtp(challengeHash, code), Date.now() + 5 * 60 * 1000, Date.now()
  );
  try {
    await patientAuth.sendOtp(data.phone, code);
  } catch (error) {
    db.prepare("DELETE FROM patient_auth_challenges WHERE challenge_hash = ?").run(challengeHash);
    throw error;
  }
  return challenge;
}

function visitForPatient(visit) {
  return {
    id: visit.id,
    sessionType: visit.visit_type,
    answers: {
      q1: visit.symptom_description || "",
      q2: visit.duration || "",
      q3: visit.worsening || "",
      q4: visit.pain_severity == null ? "" : String(visit.pain_severity),
      q5: visit.medication || "",
      q6: visit.allergies ? visit.allergies.split(", ").filter(Boolean) : [],
      q7: visit.chronic_conditions || ""
    },
    summary: visit.summary || "",
    status: visit.status,
    submittedAt: visit.submitted_at,
    language: visit.language || "en-ZA"
  };
}

async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !validateSameOrigin(req)) {
    return send(res, 403, { error: "This request must come from the same site." });
  }
  if (req.method !== "GET" && !consumeRateLimit(req, route)) {
    return send(res, 429, { error: "Too many requests. Please wait before trying again." }, { "Retry-After": "60" });
  }

  if (req.method === "POST" && url.pathname === "/api/patient/register") {
    const data = await readJson(req);
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const surname = typeof data.surname === "string" ? data.surname.trim() : "";
    const identifierType = data.identifierType;
    const identifier = patientAuth.normalizeIdentifier(identifierType, data.identifier);
    const phone = typeof data.phone === "string" ? data.phone.trim() : "";
    const language = typeof data.language === "string" ? data.language : "en-ZA";
    if (name.length < 2 || name.length > 80 || surname.length < 2 || surname.length > 80 ||
        !identifier || !patientAuth.isValidPhone(phone) || !patientAuth.isValidLanguage(language)) {
      return send(res, 400, { error: "Enter a valid first name, surname, South African ID or passport number, and phone number." });
    }
    const identifierHash = patientAuth.hashIdentifier(identifierType, identifier);
    const existing = db.prepare("SELECT id FROM patients WHERE identifier_hash = ?").get(identifierHash);
    if (existing) return send(res, 409, { error: "An account with this identifier already exists." });

    const now = new Date().toISOString();
    let patient;
    try {
      const patientId = db.prepare(`
        INSERT INTO patients
          (name, surname, identifier_hash, identifier_type, phone, phone_verified_at, language, created_at, role, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'patient', 'active')
      `).run(name, surname, identifierHash, identifierType, phone, now, language, now).lastInsertRowid;
      patient = db.prepare(`
        SELECT id, name, surname, email, language, gender, location, date_of_birth
        FROM patients WHERE id = ?
      `).get(patientId);
      audit({ actor_type: "patient", actor_id: String(patientId) }, "patient.register", "patient", String(patientId));
    } catch (error) {
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return send(res, 409, { error: "An account with this identifier already exists." });
      }
      throw error;
    }

    const session = createSession("patient", { id: patient.id, role: "patient" });
    setSessionCookies(res, session.token, session.csrfToken);
    return send(res, 201, { patient: publicPatient(patient), csrfToken: session.csrfToken });
  }

  if (req.method === "POST" && url.pathname === "/api/patient/login") {
    const data = await readJson(req);
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const surname = typeof data.surname === "string" ? data.surname.trim() : "";
    const identifierType = data.identifierType;
    const identifier = patientAuth.normalizeIdentifier(identifierType, data.identifier);
    const language = typeof data.language === "string" ? data.language : null;
    if (name.length < 2 || name.length > 80 || surname.length < 2 || surname.length > 80 ||
        !identifier || (language && !patientAuth.isValidLanguage(language))) {
      return send(res, 400, { error: "Enter your first name, surname, and valid ID or passport number." });
    }
    const identifierHash = patientAuth.hashIdentifier(identifierType, identifier);
    const patient = db.prepare(`
      SELECT id, name, surname, phone, language, status
      FROM patients
      WHERE lower(name) = lower(?) AND lower(surname) = lower(?) AND identifier_hash = ?
        AND phone_verified_at IS NOT NULL
    `).get(name, surname, identifierHash);
    if (patient && patient.status === "active" && patient.phone) {
      if (!consumePhoneRateLimit(patient.phone)) {
        return send(res, 429, { error: "Too many verification messages. Please wait before trying again." }, { "Retry-After": "60" });
      }
      const challenge = await issuePatientOtp("login", {
        identifierHash, identifierType, phone: patient.phone, language: language || patient.language
      }, patient.id);
      return send(res, 202, { challenge, message: "If the details match an active account, a code has been sent to its verified phone." });
    }
    return send(res, 202, {
      challenge: crypto.randomBytes(32).toString("base64url"),
      message: "If the details match an active account, a code has been sent to its verified phone."
    });
  }

  if (req.method === "POST" && url.pathname === "/api/patient/otp/verify") {
    const data = await readJson(req);
    const challenge = typeof data.challenge === "string" ? data.challenge : "";
    const code = typeof data.code === "string" ? data.code.trim() : "";
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(challenge) || !/^\d{6}$/.test(code)) {
      return send(res, 400, { error: "Enter the verification code sent to your phone." });
    }
    const challengeHash = sha256(challenge);
    const pending = db.prepare("SELECT * FROM patient_auth_challenges WHERE challenge_hash = ?").get(challengeHash);
    if (!pending || pending.expires_at <= Date.now() || pending.attempts >= 5) {
      db.prepare("DELETE FROM patient_auth_challenges WHERE challenge_hash = ?").run(challengeHash);
      return send(res, 401, { error: "The verification code is invalid or expired. Request a new code." });
    }
    const expected = patientAuth.hashOtp(challengeHash, code);
    if (!safeEqualHex(expected, pending.code_hash)) {
      const attempts = pending.attempts + 1;
      if (attempts >= 5) {
        db.prepare("DELETE FROM patient_auth_challenges WHERE challenge_hash = ?").run(challengeHash);
      } else {
        db.prepare("UPDATE patient_auth_challenges SET attempts = ? WHERE challenge_hash = ?")
          .run(attempts, challengeHash);
      }
      return send(res, 401, { error: "The verification code is invalid or expired. Request a new code." });
    }

    let patient;
    if (pending.purpose === "register") {
      try {
        db.exec("BEGIN");
        const patientId = db.prepare(`
          INSERT INTO patients
            (name, surname, identifier_hash, identifier_type, phone, phone_verified_at, language, created_at, role, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'patient', 'active')
        `).run(pending.name, pending.surname, pending.identifier_hash, pending.identifier_type,
          pending.phone, new Date().toISOString(), pending.language, new Date().toISOString()).lastInsertRowid;
        patient = db.prepare(`
          SELECT id, name, surname, email, language, gender, location, date_of_birth
          FROM patients WHERE id = ?
        `).get(patientId);
        db.prepare("DELETE FROM patient_auth_challenges WHERE challenge_hash = ?").run(challengeHash);
        db.exec("COMMIT");
        audit({ actor_type: "patient", actor_id: String(patientId) }, "patient.register", "patient", String(patientId));
      } catch (error) {
        db.exec("ROLLBACK");
        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
          db.prepare("DELETE FROM patient_auth_challenges WHERE challenge_hash = ?").run(challengeHash);
          return send(res, 409, { error: "An account with this identifier already exists." });
        }
        throw error;
      }
    } else {
      patient = db.prepare(`
        SELECT id, name, surname, email, language, gender, location, date_of_birth, role, status
        FROM patients WHERE id = ? AND status = 'active'
      `).get(pending.patient_id);
      if (patient && pending.language) {
        db.prepare("UPDATE patients SET language = ? WHERE id = ?").run(pending.language, patient.id);
        patient.language = pending.language;
      }
      db.prepare("DELETE FROM patient_auth_challenges WHERE challenge_hash = ?").run(challengeHash);
      if (!patient) return send(res, 401, { error: "The verification code is invalid or expired. Request a new code." });
      audit({ actor_type: "patient", actor_id: String(patient.id) }, "patient.login", "patient", String(patient.id));
    }
    const session = createSession("patient", { id: patient.id, role: "patient" });
    setSessionCookies(res, session.token, session.csrfToken);
    return send(res, 200, { patient: publicPatient(patient), csrfToken: session.csrfToken });
  }

  if (req.method === "POST" && url.pathname === "/api/staff/login") {
    const data = await readJson(req);
    const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
    const password = typeof data.password === "string" ? data.password : "";
    if (!validEmail(email) || password.length > 256) return send(res, 400, { error: "Enter a valid email and password." });
    const staff = db.prepare(`
      SELECT id, name, email, password_salt, password_hash, password_iterations, role, active
      FROM staff_accounts WHERE email = ?
    `).get(email);
    const salt = staff?.password_salt || "llamacare-invalid-login-salt";
    const expected = staff?.password_hash || crypto.randomBytes(32).toString("hex");
    const validHash = safeEqualHex(
      hashPassword(password, salt, staff?.password_iterations || PASSWORD_ITERATIONS),
      expected
    );
    if (!staff || !staff.active || !validHash) return send(res, 401, { error: "Email or password is incorrect." });
    const session = createSession("staff", { id: staff.id, role: staff.role });
    audit({ actor_type: "staff", actor_id: String(staff.id) }, "staff.login", "staff", String(staff.id));
    setSessionCookies(res, session.token, session.csrfToken);
    return send(res, 200, {
      staff: { id: staff.id, name: staff.name, email: staff.email, role: staff.role },
      csrfToken: session.csrfToken
    });
  }

  const logoutMatch = url.pathname.match(/^\/api\/(patient|staff)\/logout$/);
  if (req.method === "POST" && logoutMatch) {
    const session = getSession(req);
    if (!session || session.actor_type !== logoutMatch[1] || !enforceCsrf(req, session)) {
      clearSessionCookies(res);
      return send(res, 401, { error: "The session is invalid or has expired." });
    }
    audit(session, `${session.actor_type}.logout`, session.actor_type, session.actor_id);
    db.prepare("DELETE FROM app_sessions WHERE token_hash = ?").run(session.token_hash);
    clearSessionCookies(res);
    return send(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/staff/me") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication required." });
    const staff = db.prepare(`
      SELECT id, name, email, role FROM staff_accounts WHERE id = ? AND active = 1
    `).get(session.actor_id);
    const csrfToken = parseCookies(req)[CSRF_COOKIE] || "";
    if (!staff || !csrfToken || !safeEqualHex(session.csrf_hash, sha256(csrfToken))) {
      return send(res, 401, { error: "Staff authentication required." });
    }
    return send(res, 200, { staff, csrfToken });
  }

  if (req.method === "GET" && url.pathname === "/api/patient/me") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    const patient = db.prepare(`
      SELECT id, name, surname, email, language, gender, location, date_of_birth
      FROM patients WHERE id = ? AND status = 'active'
    `).get(session.actor_id);
    if (!patient) return send(res, 401, { error: "Authentication required." });
    const csrfToken = parseCookies(req)[CSRF_COOKIE] || "";
    return send(res, 200, { patient: publicPatient(patient), csrfToken });
  }

  if (req.method === "PATCH" && url.pathname === "/api/patient/me") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    const updates = [];
    if (Object.prototype.hasOwnProperty.call(data, "dateOfBirth")) {
      const dateOfBirth = typeof data.dateOfBirth === "string" ? data.dateOfBirth : "";
      const birthDate = new Date(`${dateOfBirth}T00:00:00Z`);
      if (Number.isNaN(birthDate.getTime()) || birthDate > new Date()) {
        return send(res, 400, { error: "Enter a valid date of birth that is not in the future." });
      }
      updates.push({ column: "date_of_birth", value: dateOfBirth });
    }
    if (Object.prototype.hasOwnProperty.call(data, "phone")) {
      const phone = typeof data.phone === "string" ? data.phone.trim() : "";
      if (phone && (phone.length < 7 || phone.length > 30 || !/^[+0-9 ()-]+$/.test(phone))) {
        return send(res, 400, { error: "Enter a valid phone number." });
      }
      updates.push({ column: "phone", value: phone || null });
    }
    if (!updates.length) return send(res, 400, { error: "Provide a supported profile field to update." });
    const values = updates.map(update => update.value);
    values.push(session.actor_id);
    const setClause = updates.map((update, index) => `${update.column} = ?`).join(", ");
    db.prepare(`UPDATE patients SET ${setClause} WHERE id = ?`).run(...values);
    audit(session, "patient.profile.updated", "patient", session.actor_id);
    return send(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/clinic") {
    const settings = db.prepare("SELECT clinic_name, location, opening_hours FROM clinic_settings WHERE id = 1").get();
    if (!settings) return send(res, 200, { clinic: null });
    let openingHours;
    try {
      openingHours = JSON.parse(settings.opening_hours);
    } catch {
      throw new Error("Clinic opening hours are invalid.");
    }
    return send(res, 200, {
      clinic: {
        name: settings.clinic_name,
        location: settings.location,
        openingHours,
        timeZone: clinicScheduling.TIME_ZONE
      }
    });
  }

  if (req.method === "GET" && url.pathname === "/api/staff/clinic") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    if (session.role !== "doctor") return send(res, 403, { error: "Only an authorized doctor can change clinic settings." });
    const settings = db.prepare("SELECT clinic_name, location, opening_hours FROM clinic_settings WHERE id = 1").get();
    return send(res, 200, {
      clinic: settings ? {
        name: settings.clinic_name,
        location: settings.location,
        openingHours: JSON.parse(settings.opening_hours),
        timeZone: clinicScheduling.TIME_ZONE
      } : null
    });
  }

  if (req.method === "POST" && url.pathname === "/api/staff/clinic") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    if (session.role !== "doctor") return send(res, 403, { error: "Only an authorized doctor can change clinic settings." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    const clinicName = typeof data.name === "string" ? data.name.trim() : "";
    const location = typeof data.location === "string" ? data.location.trim() : "";
    const openingHours = clinicScheduling.normalizeClinicHours(data.openingHours);
    if (clinicName.length < 2 || clinicName.length > 120 || location.length < 2 ||
        location.length > 240 || !openingHours) {
      return send(res, 400, { error: "Enter the clinic name, location, open days, and valid opening and closing times." });
    }
    db.prepare(`
      INSERT INTO clinic_settings (id, clinic_name, location, opening_hours, updated_at, updated_by)
      VALUES (1, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET clinic_name = excluded.clinic_name,
        location = excluded.location, opening_hours = excluded.opening_hours,
        updated_at = excluded.updated_at, updated_by = excluded.updated_by
    `).run( clinicName, location, JSON.stringify(openingHours), new Date().toISOString(), session.actor_id);
    audit(session, "clinic.settings.updated", "clinic", "1");
    return send(res, 200, { ok: true, clinic: { name: clinicName, location, openingHours } });
  }

  if (req.method === "GET" && url.pathname === "/api/patient/appointment-slots") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    const slots = db.prepare(`
      SELECT s.id, s.service_name, s.starts_at, s.duration_minutes, s.recommended,
        staff.name AS staff_name, staff.role AS staff_role
      FROM appointment_slots s
      JOIN staff_accounts staff ON staff.id = s.staff_id AND staff.active = 1
      WHERE s.status = 'open' AND s.starts_at > ?
        AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = s.id AND a.status <> 'cancelled')
      ORDER BY s.starts_at LIMIT 100
    `).all(new Date().toISOString()).map(slot => ({ ...slot, recommended: Boolean(slot.recommended) }));
    return send(res, 200, { slots });
  }

  if (req.method === "GET" && url.pathname === "/api/patient/appointments") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    const appointments = db.prepare(`
      SELECT a.id, a.status, a.checked_in_at, a.is_on_time, a.queue_type,
        s.service_name, s.starts_at, s.duration_minutes, s.recommended,
        staff.name AS staff_name, staff.role AS staff_role,
        q.status AS queue_status
      FROM appointments a
      JOIN appointment_slots s ON s.id = a.slot_id
      JOIN staff_accounts staff ON staff.id = s.staff_id
      LEFT JOIN clinic_queue_entries q ON q.appointment_id = a.id
      WHERE a.patient_id = ? AND a.status <> 'cancelled'
        AND (s.starts_at >= ? OR a.status = 'checked_in')
      ORDER BY s.starts_at LIMIT 10
    `).all(session.actor_id, new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
      .map(appointment => ({ ...appointment, isOnTime: appointment.is_on_time == null ? null : Boolean(appointment.is_on_time) }));
    return send(res, 200, { appointments });
  }

  if (req.method === "POST" && url.pathname === "/api/patient/appointments") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    const slotId = typeof data.slotId === "string" ? data.slotId : "";
    if (!/^[0-9a-f-]{36}$/i.test(slotId)) return send(res, 400, { error: "Choose an available appointment time." });
    const slot = db.prepare("SELECT id, starts_at FROM appointment_slots WHERE id = ? AND status = 'open'").get(slotId);
    if (!slot || Date.parse(slot.starts_at) <= Date.now()) return send(res, 409, { error: "That appointment time is no longer available." });
    const id = crypto.randomUUID();
    try {
      db.prepare(`
        INSERT INTO appointments (id, patient_id, slot_id, booked_by_type, booked_by_id, created_at)
        VALUES (?, ?, ?, 'patient', ?, ?)
      `).run(id, session.actor_id, slotId, session.actor_id, new Date().toISOString());
    } catch (error) {
      if (db.prepare("SELECT id FROM appointments WHERE slot_id = ?").get(slotId)) {
        return send(res, 409, { error: "That appointment time was just booked. Choose another time." });
      }
      throw error;
    }
    audit(session, "appointment.booked", "appointment", id);
    return send(res, 201, { appointmentId: id });
  }

  const patientCheckinMatch = url.pathname.match(/^\/api\/patient\/appointments\/([0-9a-f-]{36})\/check-in$/i);
  if (req.method === "POST" && patientCheckinMatch) {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const appointment = db.prepare(`
      SELECT a.id, a.status, a.queue_type, a.is_on_time, s.starts_at, s.service_name
      FROM appointments a JOIN appointment_slots s ON s.id = a.slot_id
      WHERE a.id = ? AND a.patient_id = ?
    `).get(patientCheckinMatch[1], session.actor_id);
    if (!appointment) return send(res, 404, { error: "Appointment not found." });
    if (appointment.status === "checked_in") {
      return send(res, 200, {
        queueType: appointment.queue_type,
        isOnTime: Boolean(appointment.is_on_time)
      });
    }
    if (appointment.status !== "booked") return send(res, 409, { error: "This appointment cannot be checked in." });
    const now = Date.now();
    const startsAt = Date.parse(appointment.starts_at);
    if (!clinicScheduling.isSameClinicDay(now, startsAt)) {
      return send(res, 409, { error: "Check-in is available on the scheduled clinic day." });
    }
    if (now < startsAt - 60 * 60 * 1000) {
      return send(res, 409, { error: "Check-in opens 60 minutes before the appointment." });
    }
    const { isOnTime, queueType } = clinicScheduling.classifyAppointmentArrival(now, startsAt);
    const queueId = crypto.randomUUID();
    db.exec("BEGIN");
    try {
      db.prepare(`
        UPDATE appointments SET status = 'checked_in', checked_in_at = ?, is_on_time = ?, queue_type = ?
        WHERE id = ? AND patient_id = ? AND status = 'booked'
      `).run(new Date(now).toISOString(), isOnTime ? 1 : 0, queueType, appointment.id, session.actor_id);
      db.prepare(`
        INSERT INTO clinic_queue_entries (id, patient_id, appointment_id, queue_type, reason, entered_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(queueId, session.actor_id, appointment.id, queueType, appointment.service_name, new Date(now).toISOString());
      audit(session, "appointment.checked_in", "appointment", appointment.id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return send(res, 200, {
      queueType,
      isOnTime,
      message: isOnTime
        ? "You are checked in to the appointment line. Please wait; clinic staff will call you when available."
        : "You are more than 15 minutes late and have joined the consultation line. Please wait; clinic staff will call you when available."
    });
  }

  if (req.method === "GET" && url.pathname === "/api/staff/appointment-slots") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    const slots = db.prepare(`
      SELECT s.id, s.service_name, s.starts_at, s.duration_minutes, s.recommended, s.status,
        staff.name AS staff_name, staff.role AS staff_role,
        patient.name AS patient_name, patient.surname AS patient_surname
      FROM appointment_slots s
      JOIN staff_accounts staff ON staff.id = s.staff_id
      LEFT JOIN appointments a ON a.slot_id = s.id AND a.status <> 'cancelled'
      LEFT JOIN patients patient ON patient.id = a.patient_id
      WHERE s.starts_at >= ?
      ORDER BY s.starts_at LIMIT 200
    `).all(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
      .map(slot => ({ ...slot, recommended: Boolean(slot.recommended), available: !slot.patient_name }));
    return send(res, 200, { slots });
  }

  if (req.method === "POST" && url.pathname === "/api/staff/appointment-slots") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    if (!["doctor", "nurse"].includes(session.role)) return send(res, 403, { error: "Only clinical staff may publish appointment availability." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    const serviceName = typeof data.serviceName === "string" ? data.serviceName.trim() : "";
    const startsAt = typeof data.startsAt === "string" ? data.startsAt : "";
    const durationMinutes = Number(data.durationMinutes);
    const startTime = Date.parse(startsAt);
    const clinic = db.prepare("SELECT opening_hours FROM clinic_settings WHERE id = 1").get();
    if (serviceName.length < 2 || serviceName.length > 80 || !Number.isFinite(startTime) ||
        startTime <= Date.now() || !Number.isInteger(durationMinutes) ||
        durationMinutes < 10 || durationMinutes > 120 || !clinic) {
      return send(res, 400, { error: "Enter a service, future date, duration, and configure clinic hours first." });
    }
    const hours = clinicScheduling.normalizeClinicHours(JSON.parse(clinic.opening_hours));
    if (!hours || !clinicScheduling.slotFitsClinicHours(startsAt, durationMinutes, hours)) {
      return send(res, 400, { error: "This time is outside the configured clinic opening hours." });
    }
    const existing = db.prepare("SELECT starts_at, duration_minutes FROM appointment_slots WHERE staff_id = ? AND status = 'open'").all(session.actor_id);
    if (existing.some(slot => startTime < Date.parse(slot.starts_at) + slot.duration_minutes * 60000 &&
        Date.parse(slot.starts_at) < startTime + durationMinutes * 60000)) {
      return send(res, 409, { error: "This clinician already has an overlapping appointment slot." });
    }
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO appointment_slots
        (id, service_name, starts_at, duration_minutes, staff_id, recommended, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, serviceName, new Date(startTime).toISOString(), durationMinutes, session.actor_id,
      data.recommended === true ? 1 : 0, new Date().toISOString(), session.actor_id);
    audit(session, "appointment.availability.published", "appointment_slot", id);
    return send(res, 201, { slotId: id });
  }

  if (req.method === "POST" && url.pathname === "/api/staff/patient-lookup") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    const identifierType = data.identifierType;
    const identifier = patientAuth.normalizeIdentifier(identifierType, data.identifier);
    if (!identifier) return send(res, 400, { error: "Enter a valid ID or passport number." });
    const patient = db.prepare(`
      SELECT id, name, surname FROM patients
      WHERE identifier_hash = ? AND phone_verified_at IS NOT NULL AND status = 'active'
    `).get(patientAuth.hashIdentifier(identifierType, identifier));
    if (!patient) return send(res, 404, { error: "No verified patient account was found for those details." });
    audit(session, "patient.appointment.lookup", "patient", String(patient.id));
    return send(res, 200, { patient: { id: patient.id, name: [patient.name, patient.surname].filter(Boolean).join(" ") } });
  }

  if (req.method === "POST" && url.pathname === "/api/staff/appointments") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    const slotId = typeof data.slotId === "string" ? data.slotId : "";
    const patientId = typeof data.patientId === "number" || typeof data.patientId === "string" ? String(data.patientId) : "";
    if (!/^[0-9a-f-]{36}$/i.test(slotId) || !/^\d+$/.test(patientId)) {
      return send(res, 400, { error: "Choose a verified patient and available appointment time." });
    }
    const patient = db.prepare("SELECT id FROM patients WHERE id = ? AND status = 'active' AND phone_verified_at IS NOT NULL").get(patientId);
    const slot = db.prepare("SELECT id, starts_at FROM appointment_slots WHERE id = ? AND status = 'open'").get(slotId);
    if (!patient || !slot || Date.parse(slot.starts_at) <= Date.now()) {
      return send(res, 409, { error: "The patient or appointment time is no longer available." });
    }
    const id = crypto.randomUUID();
    try {
      db.prepare(`
        INSERT INTO appointments (id, patient_id, slot_id, booked_by_type, booked_by_id, created_at)
        VALUES (?, ?, ?, 'staff', ?, ?)
      `).run(id, patientId, slotId, session.actor_id, new Date().toISOString());
    } catch (error) {
      if (db.prepare("SELECT id FROM appointments WHERE slot_id = ?").get(slotId)) {
        return send(res, 409, { error: "That appointment time was just booked." });
      }
      throw error;
    }
    audit(session, "appointment.booked.for_patient", "appointment", id);
    return send(res, 201, { appointmentId: id });
  }

  if (req.method === "GET" && url.pathname === "/api/staff/queue") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    const queue = db.prepare(`
      SELECT q.id, q.queue_type, q.reason, q.entered_at, p.name AS patient_name, p.surname AS patient_surname,
        staff.name AS staff_name, staff.role AS staff_role
      FROM clinic_queue_entries q
      JOIN patients p ON p.id = q.patient_id
      LEFT JOIN appointments a ON a.id = q.appointment_id
      LEFT JOIN appointment_slots s ON s.id = a.slot_id
      LEFT JOIN staff_accounts staff ON staff.id = s.staff_id
      WHERE q.status = 'waiting'
      ORDER BY CASE q.queue_type WHEN 'appointment' THEN 0 ELSE 1 END, q.entered_at
    `).all().map(row => ({
      ...row,
      patient_name: [row.patient_name, row.patient_surname].filter(Boolean).join(" ")
    }));
    return send(res, 200, { queue });
  }

  if (req.method === "POST" && url.pathname === "/api/patient/visits") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    const pain = Number(data.painSeverity);
    const allergies = Array.isArray(data.allergies) ? data.allergies.join(", ") : data.allergies;
    if (!validText(data.reason, 5000, false) || !Number.isInteger(pain) || pain < 1 || pain > 10 ||
        !validText(data.visitType || "Consultation", 30, false) ||
        !validText(data.duration || "", 200) || !validText(data.worsening || "", 200) ||
        !validText(data.medication || "", 500) || !validText(allergies || "", 500) ||
        !validText(data.chronicConditions || "", 500) ||
        !validText(data.language || "en-ZA", 12)) {
      return send(res, 400, { error: "Complete the required visit fields using the indicated limits." });
    }
    const id = crypto.randomUUID();
    const submittedAt = new Date().toISOString();
    const visitType = data.visitType || "Consultation";
    db.exec("BEGIN");
    try {
      db.prepare(`
        INSERT INTO patient_visits
          (id, patient_id, visit_type, symptom_description, duration, worsening, pain_severity,
           medication, allergies, chronic_conditions, language, status, submitted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Awaiting nurse assessment', ?)
      `).run(id, session.actor_id, visitType, data.reason.trim(),
        data.duration || "", data.worsening || "", pain, data.medication || "",
        allergies || "", data.chronicConditions || "", data.language || "en-ZA", submittedAt);
      db.prepare(`
        INSERT INTO clinic_queue_entries (id, patient_id, visit_id, queue_type, reason, entered_at)
        VALUES (?, ?, ?, 'consultation', ?, ?)
      `).run(crypto.randomUUID(), session.actor_id, id, visitType, submittedAt);
      audit(session, "visit.submitted", "patient_visit", id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return send(res, 201, { visitId: id, status: "Awaiting nurse assessment" });
  }

  if (req.method === "GET" && url.pathname === "/api/patient/visits") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    const visits = db.prepare(`
      SELECT id, visit_type, symptom_description, duration, worsening, pain_severity, medication,
        allergies, chronic_conditions, language, status, submitted_at, summary
      FROM patient_visits WHERE patient_id = ? ORDER BY submitted_at DESC
    `).all(session.actor_id).map(visitForPatient);
    return send(res, 200, { visits });
  }

  const summaryMatch = url.pathname.match(/^\/api\/patient\/visits\/([0-9a-f-]{36})$/i);
  if (summaryMatch && req.method === "PATCH") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    if (!validText(data.summary, 5000, false)) return send(res, 400, { error: "A summary of up to 5,000 characters is required." });
    const result = db.prepare("UPDATE patient_visits SET summary = ? WHERE id = ? AND patient_id = ?")
      .run(data.summary.trim(), summaryMatch[1], session.actor_id);
    if (!result.changes) return send(res, 404, { error: "Visit not found." });
    audit(session, "visit.summary.updated", "patient_visit", summaryMatch[1]);
    return send(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/patient/surgery-booking") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    const booking = db.prepare(`
      SELECT procedure_name, surgery_iso, doctor_name, status
      FROM surgery_bookings WHERE patient_id = ? ORDER BY created_at DESC LIMIT 1
    `).get(session.actor_id);
    return send(res, 200, { booking: booking || null });
  }

  if (req.method === "POST" && url.pathname === "/api/patient/recovery-surveys") {
    const session = getSession(req);
    if (!session || session.actor_type !== "patient") return send(res, 401, { error: "Authentication required." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    if (!data.answers || typeof data.answers !== "object" || Array.isArray(data.answers) ||
        Object.keys(data.answers).length > 20 ||
        Object.values(data.answers).some(value => !["low", "medium", "high"].includes(value))) {
      return send(res, 400, { error: "Survey answers must contain up to 20 validated selections." });
    }
    const id = crypto.randomUUID();
    const submittedAt = new Date().toISOString();
    db.prepare("INSERT INTO recovery_surveys (id, patient_id, answers, submitted_at) VALUES (?, ?, ?, ?)")
      .run(id, session.actor_id, JSON.stringify(data.answers), submittedAt);
    audit(session, "recovery_survey.submitted", "recovery_survey", id);
    return send(res, 201, { id, submittedAt });
  }

  if (req.method === "GET" && url.pathname === "/api/reception/dashboard") {
    const session = getSession(req);
    if (!session || !["receptionist", "nurse", "doctor"].includes(session.role)) {
      return send(res, 403, { error: "Staff authentication is required." });
    }
    const stats = {
      started: db.prepare("SELECT COUNT(*) AS count FROM patient_visits WHERE status = 'Check-in started'").get().count,
      completed: db.prepare("SELECT COUNT(*) AS count FROM patient_visits WHERE status IN ('Information submitted', 'Awaiting nurse assessment')").get().count,
      awaitingNurse: db.prepare("SELECT COUNT(*) AS count FROM patient_visits WHERE status = 'Awaiting nurse assessment'").get().count
    };
    return send(res, 200, { stats });
  }

  if (req.method === "GET" && url.pathname === "/api/nurse/visits") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    if (!["nurse", "doctor"].includes(session.role)) return send(res, 403, { error: "You are not authorised to access this resource." });
    const visits = db.prepare(`
      SELECT v.id, v.patient_id, p.name AS patient_name, v.visit_type, v.symptom_description,
        v.duration, v.worsening, v.pain_severity, v.medication, v.allergies,
        v.chronic_conditions, v.status, v.submitted_at
      FROM patient_visits v JOIN patients p ON p.id = v.patient_id
      WHERE v.status = 'Awaiting nurse assessment' OR v.assigned_nurse_id = ?
      ORDER BY v.submitted_at DESC
    `).all(session.actor_id);
    audit(session, "nurse.visits.view", "patient_visit_queue", null);
    return send(res, 200, { visits });
  }

  if (req.method === "POST" && url.pathname === "/api/nurse/assessment") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    if (session.role !== "nurse") return send(res, 403, { error: "You are not authorised to access this resource." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    const visitId = typeof data.visitId === "string" ? data.visitId : "";
    const assessment = typeof data.assessment === "string" ? data.assessment.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(visitId) || !validText(assessment, 5000, false) ||
        !["routine", "urgent-clinical-review", "emergency"].includes(data.priority)) {
      return send(res, 400, { error: "Visit, assessment and a validated clinical priority are required." });
    }
    const visit = db.prepare("SELECT id FROM patient_visits WHERE id = ?").get(visitId);
    if (!visit) return send(res, 404, { error: "Visit not found." });
    db.exec("BEGIN");
    try {
      db.prepare(`
        INSERT INTO clinical_assessments
          (id, visit_id, nurse_id, assessment, priority, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'completed', ?)
      `).run(crypto.randomUUID(), visit.id, session.actor_id, assessment, data.priority, new Date().toISOString());
      db.prepare("UPDATE patient_visits SET status = 'Awaiting doctor', assigned_nurse_id = ? WHERE id = ?")
        .run(session.actor_id, visit.id);
      audit(session, "nurse.assessment.completed", "patient_visit", visit.id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return send(res, 200, { status: "Awaiting doctor" });
  }

  if (req.method === "GET" && url.pathname === "/api/doctor/visits") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    if (session.role !== "doctor") return send(res, 403, { error: "You are not authorised to access this resource." });
    const visits = db.prepare(`
      SELECT v.*, p.name AS patient_name,
        (SELECT ca.assessment FROM clinical_assessments ca WHERE ca.visit_id = v.id ORDER BY ca.created_at DESC LIMIT 1) AS assessment,
        (SELECT ca.priority FROM clinical_assessments ca WHERE ca.visit_id = v.id ORDER BY ca.created_at DESC LIMIT 1) AS priority
      FROM patient_visits v JOIN patients p ON p.id = v.patient_id
      WHERE v.assigned_doctor_id = ? OR (v.status = 'Awaiting doctor' AND v.assigned_doctor_id IS NULL)
      ORDER BY v.submitted_at DESC
    `).all(session.actor_id);
    audit(session, "doctor.visits.view", "patient_visit_queue", null);
    return send(res, 200, { visits });
  }

  if (req.method === "POST" && url.pathname === "/api/doctor/assign") {
    const session = getSession(req);
    if (!session || session.actor_type !== "staff") return send(res, 401, { error: "Staff authentication is required." });
    if (session.role !== "doctor") return send(res, 403, { error: "You are not authorised to access this resource." });
    if (!enforceCsrf(req, session)) return send(res, 403, { error: "The security token is invalid. Refresh and try again." });
    const data = await readJson(req);
    const visitId = typeof data.visitId === "string" ? data.visitId : "";
    if (!/^[0-9a-f-]{36}$/i.test(visitId)) return send(res, 400, { error: "A valid visit identifier is required." });
    const result = db.prepare(`
      UPDATE patient_visits SET assigned_doctor_id = ?, status = 'Consultation in progress'
      WHERE id = ? AND (assigned_doctor_id = ? OR (status = 'Awaiting doctor' AND assigned_doctor_id IS NULL))
    `).run(session.actor_id, visitId, session.actor_id);
    if (!result.changes) return send(res, 404, { error: "Visit not found or no longer available." });
    audit(session, "doctor.visit.assigned", "patient_visit", visitId);
    return send(res, 200, { status: "Consultation in progress" });
  }

  return send(res, 404, { error: "Not found." });
}

function staticFile(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return send(res, 400, { error: "Invalid path." });
  }
  const relativePath = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const filePath = path.resolve(PUBLIC_DIR, relativePath);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return send(res, 404, { error: "Not found." });
  }
  if (!["GET", "HEAD"].includes(req.method)) return send(res, 405, { error: "Method not allowed." });
  res.writeHead(200, {
    ...securityHeaders(),
    "Content-Type": MIME_TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream"
  });
  if (req.method === "HEAD") return res.end();
  return fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/healthz" && req.method === "GET") return send(res, 200, { ok: true });
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    return staticFile(req, res, url.pathname);
  } catch (error) {
    const requestId = crypto.randomUUID();
    if (!res.headersSent) {
      const status = error.status || 500;
      send(res, status, {
        error: status === 500
          ? `The request failed unexpectedly. Please check the server logs using reference ${requestId}.`
          : error.message
      });
    } else {
      res.destroy();
    }
    if (!error.status) {
      console.error("LlamaCare request failed.", {
        requestId,
        code: typeof error.code === "string" ? error.code : "UNKNOWN",
        message: error.message
      });
    }
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`LlamaCare local preview listening on 127.0.0.1:${server.address().port}`);
});

function close() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", close);
process.on("SIGTERM", close);
