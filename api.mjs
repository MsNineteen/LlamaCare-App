import crypto from "node:crypto";
import { promisify } from "node:util";
import pg from "pg";
import patientAuth from "../../private/patient-auth.js";
import clinicScheduling from "../../private/clinic-scheduling.js";

const { Pool } = pg;
const pbkdf2 = promisify(crypto.pbkdf2);
const SESSION_COOKIE = "llamacare_session";
const CSRF_COOKIE = "llamacare_csrf";
const IDLE_MS = 30 * 60 * 1000;
const ABSOLUTE_MS = 8 * 60 * 60 * 1000;
const PASSWORD_ITERATIONS = 210000;
const MAX_BODY_BYTES = 100000;
const pool = process.env.DATABASE_URL
    ? new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: { rejectUnauthorized: true },
        max: 1,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 10000
    })
    : null;

function headers(extra = {}) {
    return {
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        ...extra
    };
}

function json(status, body, extraHeaders = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: headers({ "Content-Type": "application/json; charset=utf-8", ...extraHeaders })
    });
}

function sha256(value) {
    return crypto.createHash("sha256").update(value).digest("hex");
}

function safeEqualHex(left, right) {
    const first = Buffer.from(left || "", "hex");
    const second = Buffer.from(right || "", "hex");
    return first.length > 0 && first.length === second.length && crypto.timingSafeEqual(first, second);
}

function parseCookies(request) {
    const result = {};
    for (const part of (request.headers.get("cookie") || "").split(";")) {
        const index = part.indexOf("=");
        if (index < 0) continue;
        try {
            result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
        } catch {
            result[part.slice(0, index).trim()] = "";
        }
    }
    return result;
}

function appendCookie(response, name, value, options = {}) {
    const attributes = [
        `${name}=${encodeURIComponent(value)}`,
        "Path=/",
        "Secure",
        "SameSite=Strict",
        `Max-Age=${options.maxAge ?? Math.floor(ABSOLUTE_MS / 1000)}`
    ];
    if (options.httpOnly) attributes.push("HttpOnly");
    response.headers.append("Set-Cookie", attributes.join("; "));
}

function setSessionCookies(response, token, csrfToken) {
    appendCookie(response, SESSION_COOKIE, token, { httpOnly: true });
    appendCookie(response, CSRF_COOKIE, csrfToken);
}

function clearSessionCookies(response) {
    appendCookie(response, SESSION_COOKIE, "", { httpOnly: true, maxAge: 0 });
    appendCookie(response, CSRF_COOKIE, "", { maxAge: 0 });
}

function validateOrigin(request) {
    const origin = request.headers.get("origin");
    const host = request.headers.get("x-forwarded-host") ||
        request.headers.get("host") || new URL(request.url).host;
    if (!origin || !host) return false;
    try {
        return new URL(origin).host.toLowerCase() === host.toLowerCase();
    } catch {
        return false;
    }
}

async function readJson(request) {
    const declaredLength = Number(request.headers.get("content-length") || 0);
    if (declaredLength > MAX_BODY_BYTES) {
        throw Object.assign(new Error("Request body exceeds the allowed size."), { status: 413 });
    }
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
        throw Object.assign(new Error("Request body exceeds the allowed size."), { status: 413 });
    }
    try {
        const data = text ? JSON.parse(text) : {};
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
        return data;
    } catch {
        throw Object.assign(new Error("Request body must contain valid JSON."), { status: 400 });
    }
}

function validEmail(value) {
    return typeof value === "string" && value.length <= 254 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validText(value, maxLength, allowEmpty = true) {
    return typeof value === "string" && value.length <= maxLength &&
        (allowEmpty || value.trim().length > 0);
}

function publicPatient(row) {
    return {
        id: row.id,
        name: [row.name, row.surname].filter(Boolean).join(" "),
        surname: row.surname || "",
        email: row.email,
        language: row.language || "en-ZA",
        gender: row.gender || "",
        location: row.location || "",
        dateOfBirth: row.date_of_birth || ""
    };
}

function mapVisit(row) {
    return {
        id: row.id,
        sessionType: row.visit_type,
        answers: {
            q1: row.symptom_description || "",
            q2: row.duration || "",
            q3: row.worsening || "",
            q4: row.pain_severity == null ? "" : String(row.pain_severity),
            q5: row.medication || "",
            q6: row.allergies ? row.allergies.split(", ").filter(Boolean) : [],
            q7: row.chronic_conditions || ""
        },
        summary: row.summary || "",
        status: row.status,
        submittedAt: row.submitted_at,
        language: row.language || "en-ZA"
    };
}

async function consumeRateLimit(ip, route, maximum) {
    const now = Date.now();
    const windowStart = Math.floor(now / 60000) * 60000;
    const keyHash = sha256(`${ip || "unknown"}:${route}`);
    const result = await pool.query(`
        INSERT INTO api_rate_limits (key_hash, window_start, requests)
        VALUES ($1, $2, 1)
        ON CONFLICT (key_hash, window_start) DO UPDATE
          SET requests = api_rate_limits.requests + 1
        RETURNING requests
    `, [keyHash, windowStart]);
    await pool.query("DELETE FROM api_rate_limits WHERE window_start < $1", [now - 10 * 60000]);
    return result.rows[0].requests <= maximum;
}

async function consumePhoneRateLimit(phone, maximum = 3) {
    const now = Date.now();
    const windowStart = Math.floor(now / 60000) * 60000;
    const keyHash = patientAuth.hashOtp("sms-rate-limit", `${windowStart}:${phone}`);
    const result = await pool.query(`
        INSERT INTO api_rate_limits (key_hash, window_start, requests)
        VALUES ($1, $2, 1)
        ON CONFLICT (key_hash, window_start) DO UPDATE
          SET requests = api_rate_limits.requests + 1
        RETURNING requests
    `, [keyHash, windowStart]);
    return result.rows[0].requests <= maximum;
}

async function readSession(request) {
    const token = parseCookies(request)[SESSION_COOKIE];
    if (!token || token.length > 256) return null;
    const tokenHash = sha256(token);
    const now = Date.now();
    const result = await pool.query(`
        SELECT token_hash, csrf_hash, actor_type, actor_id, role, expires_at, absolute_expires_at
        FROM app_sessions WHERE token_hash = $1
    `, [tokenHash]);
    const session = result.rows[0];
    if (!session) return null;
    if (now >= Number(session.expires_at) || now >= Number(session.absolute_expires_at)) {
        await pool.query("DELETE FROM app_sessions WHERE token_hash = $1", [tokenHash]);
        return null;
    }
    session.expires_at = Math.min(now + IDLE_MS, Number(session.absolute_expires_at));
    await pool.query("UPDATE app_sessions SET expires_at = $1 WHERE token_hash = $2", [session.expires_at, tokenHash]);
    return session;
}

async function createSession(client, actorType, actor) {
    const token = crypto.randomBytes(32).toString("base64url");
    const csrfToken = crypto.randomBytes(32).toString("base64url");
    const now = Date.now();
    await client.query(`
        INSERT INTO app_sessions
          (token_hash, csrf_hash, actor_type, actor_id, role, created_at, expires_at, absolute_expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [sha256(token), sha256(csrfToken), actorType, String(actor.id), actor.role,
        now, now + IDLE_MS, now + ABSOLUTE_MS]);
    return { token, csrfToken };
}

async function issuePatientOtp(purpose, data, patientId = null) {
    await pool.query("DELETE FROM patient_auth_challenges WHERE expires_at <= $1", [Date.now()]);
    const challenge = crypto.randomBytes(32).toString("base64url");
    const challengeHash = sha256(challenge);
    const code = patientAuth.createOtp();
    await pool.query(`
        INSERT INTO patient_auth_challenges
          (challenge_hash, purpose, patient_id, name, surname, identifier_hash,
           identifier_type, phone, language, code_hash, expires_at, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
    `, [challengeHash, purpose, patientId, data.name || null, data.surname || null,
        data.identifierHash, data.identifierType, data.phone, data.language || "en-ZA",
        patientAuth.hashOtp(challengeHash, code), Date.now() + 5 * 60 * 1000, Date.now()]);
    try {
        await patientAuth.sendOtp(data.phone, code);
    } catch (error) {
        await pool.query("DELETE FROM patient_auth_challenges WHERE challenge_hash = $1", [challengeHash]);
        throw error;
    }
    return challenge;
}

async function audit(client, session, action, targetType, targetId) {
    await client.query(`
        INSERT INTO audit_logs (id, actor_type, actor_id, action, target_type, target_id, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [crypto.randomUUID(), session.actor_type, session.actor_id, action, targetType, targetId, new Date().toISOString()]);
}

async function checkCsrf(request, session) {
    const cookies = parseCookies(request);
    const header = request.headers.get("x-csrf-token");
    return Boolean(
        session && header && cookies[CSRF_COOKIE] === header &&
        sha256(header) === session.csrf_hash && validateOrigin(request)
    );
}

async function withTransaction(callback) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await callback(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

function normalisePath(request) {
    const pathname = new URL(request.url).pathname;
    const apiIndex = pathname.lastIndexOf("/api/");
    return apiIndex >= 0 ? pathname.slice(apiIndex) : pathname;
}

async function handle(request, context) {
    if (!pool) return json(503, { error: "Persistent database is not configured. Set DATABASE_URL and run the database migration." });
    const path = normalisePath(request);
    const method = request.method.toUpperCase();
    const route = `${method} ${path}`;
    const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
    if (isMutation && !validateOrigin(request)) {
        return json(403, { error: "This request must come from the same site." });
    }
    if (path.startsWith("/api/") && !await consumeRateLimit(context.ip, route, isMutation ? 10 : 120)) {
        return json(429, { error: "Too many requests. Please wait before trying again." }, { "Retry-After": "60" });
    }

   if (method === "POST" && path === "/api/patient/register") {
        const data = await readJson(request);
        const name = typeof data.name === "string" ? data.name.trim() : "";
        const surname = typeof data.surname === "string" ? data.surname.trim() : "";
        const identifierType = data.identifierType;
        const identifier = patientAuth.normalizeIdentifier(identifierType, data.identifier);
        const phone = typeof data.phone === "string" ? data.phone.trim() : "";
        const language = typeof data.language === "string" ? data.language : "en-ZA";
        if (name.length < 2 || name.length > 80 || surname.length < 2 || surname.length > 80 ||
            !identifier || !patientAuth.isValidPhone(phone) || !patientAuth.isValidLanguage(language)) {
            return json(400, { error: "Enter a valid first name, surname, South African ID or passport number, and phone number." });
        }
        const identifierHash = patientAuth.hashIdentifier(identifierType, identifier);
        const existing = await pool.query("SELECT id FROM patients WHERE identifier_hash = $1", [identifierHash]);
        if (existing.rowCount) return json(409, { error: "An account with this identifier already exists." });

        const now = new Date().toISOString();
        let patient;
        let session;
        try {
            const created = await withTransaction(async client => {
                const inserted = await client.query(`
                    INSERT INTO patients
                      (name, surname, identifier_hash, identifier_type, phone, phone_verified_at,
                       language, created_at, role, status)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'patient', 'active')
                    RETURNING id, name, surname, email, language, gender, location, date_of_birth
                `, [name, surname, identifierHash, identifierType, phone, now, language, now]);
                const createdPatient = inserted.rows[0];
                const createdSession = await createSession(client, "patient", {
                    id: createdPatient.id, role: "patient"
                });
                await audit(client, { actor_type: "patient", actor_id: String(createdPatient.id) },
                    "patient.register", "patient", String(createdPatient.id));
                return { patient: createdPatient, session: createdSession };
            });
            patient = created.patient;
            session = created.session;
        } catch (error) {
            if (error.code === "23505") {
                return json(409, { error: "An account with this identifier already exists." });
            }
            throw error;
        }

        const response = json(201, { patient: publicPatient(patient), csrfToken: session.csrfToken });
        setSessionCookies(response, session.token, session.csrfToken);
        return response;
    }

    if (method === "POST" && path === "/api/patient/login") {
        const data = await readJson(request);
        const name = typeof data.name === "string" ? data.name.trim() : "";
        const surname = typeof data.surname === "string" ? data.surname.trim() : "";
        const identifierType = data.identifierType;
        const identifier = patientAuth.normalizeIdentifier(identifierType, data.identifier);
        const language = typeof data.language === "string" ? data.language : null;
        if (name.length < 2 || name.length > 80 || surname.length < 2 || surname.length > 80 ||
            !identifier || (language && !patientAuth.isValidLanguage(language))) {
            return json(400, { error: "Enter your first name, surname, and valid ID or passport number." });
        }
        const identifierHash = patientAuth.hashIdentifier(identifierType, identifier);
        const result = await pool.query(`
            SELECT id, name, surname, phone, language, status
            FROM patients
            WHERE lower(name) = lower($1) AND lower(surname) = lower($2)
              AND identifier_hash = $3 AND phone_verified_at IS NOT NULL
        `, [name, surname, identifierHash]);
        const patient = result.rows[0];
        if (patient && patient.status === "active" && patient.phone) {
            if (!await consumePhoneRateLimit(patient.phone)) {
                return json(429, { error: "Too many verification messages. Please wait before trying again." }, { "Retry-After": "60" });
            }
            const challenge = await issuePatientOtp("login", {
                identifierHash, identifierType, phone: patient.phone, language: language || patient.language
            }, patient.id);
            return json(202, {
                challenge,
                message: "If the details match an active account, a code has been sent to its verified phone."
            });
        }
        return json(202, {
            challenge: crypto.randomBytes(32).toString("base64url"),
            message: "If the details match an active account, a code has been sent to its verified phone."
        });
    }

    if (method === "POST" && path === "/api/patient/otp/verify") {
        const data = await readJson(request);
        const challenge = typeof data.challenge === "string" ? data.challenge : "";
        const code = typeof data.code === "string" ? data.code.trim() : "";
        if (!/^[A-Za-z0-9_-]{40,64}$/.test(challenge) || !/^\d{6}$/.test(code)) {
            return json(400, { error: "Enter the verification code sent to your phone." });
        }
        const challengeHash = sha256(challenge);
        const result = await pool.query(
            "SELECT * FROM patient_auth_challenges WHERE challenge_hash = $1",
            [challengeHash]
        );
        const pending = result.rows[0];
        if (!pending || Number(pending.expires_at) <= Date.now() || pending.attempts >= 5) {
            await pool.query("DELETE FROM patient_auth_challenges WHERE challenge_hash = $1", [challengeHash]);
            return json(401, { error: "The verification code is invalid or expired. Request a new code." });
        }
        if (!safeEqualHex(patientAuth.hashOtp(challengeHash, code), pending.code_hash)) {
            const attempts = pending.attempts + 1;
            if (attempts >= 5) {
                await pool.query("DELETE FROM patient_auth_challenges WHERE challenge_hash = $1", [challengeHash]);
            } else {
                await pool.query(
                    "UPDATE patient_auth_challenges SET attempts = $1 WHERE challenge_hash = $2",
                    [attempts, challengeHash]
                );
            }
            return json(401, { error: "The verification code is invalid or expired. Request a new code." });
        }

        let patient;
        let session;
        if (pending.purpose === "register") {
            try {
                const created = await withTransaction(async client => {
                    const inserted = await client.query(`
                        INSERT INTO patients
                          (name, surname, identifier_hash, identifier_type, phone, phone_verified_at,
                           language, created_at, role, status)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'patient', 'active')
                        RETURNING id, name, surname, email, language, gender, location, date_of_birth
                    `, [pending.name, pending.surname, pending.identifier_hash, pending.identifier_type,
                        pending.phone, new Date().toISOString(), pending.language, new Date().toISOString()]);
                    const createdPatient = inserted.rows[0];
                    const createdSession = await createSession(client, "patient", {
                        id: createdPatient.id, role: "patient"
                    });
                    await client.query(
                        "DELETE FROM patient_auth_challenges WHERE challenge_hash = $1",
                        [challengeHash]
                    );
                    await audit(client, { actor_type: "patient", actor_id: String(createdPatient.id) },
                        "patient.register", "patient", String(createdPatient.id));
                    return { patient: createdPatient, session: createdSession };
                });
                patient = created.patient;
                session = created.session;
            } catch (error) {
                if (error.code === "23505") {
                    await pool.query("DELETE FROM patient_auth_challenges WHERE challenge_hash = $1", [challengeHash]);
                    return json(409, { error: "An account with this identifier already exists." });
                }
                throw error;
            }
        } else {
            const found = await pool.query(`
                SELECT id, name, surname, email, language, gender, location, date_of_birth, role, status
                FROM patients WHERE id = $1 AND status = 'active' AND phone_verified_at IS NOT NULL
            `, [pending.patient_id]);
            patient = found.rows[0];
            await pool.query("DELETE FROM patient_auth_challenges WHERE challenge_hash = $1", [challengeHash]);
            if (!patient) return json(401, { error: "The verification code is invalid or expired. Request a new code." });
            session = await withTransaction(async client => {
                if (pending.language) {
                    await client.query("UPDATE patients SET language = $1 WHERE id = $2", [pending.language, patient.id]);
                    patient.language = pending.language;
                }
                const created = await createSession(client, "patient", { id: patient.id, role: "patient" });
                await audit(client, { actor_type: "patient", actor_id: String(patient.id) },
                    "patient.login", "patient", String(patient.id));
                return created;
            });
        }
        const response = json(200, {
            patient: publicPatient(patient),
            csrfToken: session.csrfToken
        });
        setSessionCookies(response, session.token, session.csrfToken);
        return response;
    }

    if (method === "POST" && path === "/api/staff/login") {
        const data = await readJson(request);
        const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
        const password = typeof data.password === "string" ? data.password : "";
        if (!validEmail(email) || password.length > 256) return json(400, { error: "Enter a valid email and password." });
        const result = await pool.query(`
            SELECT id, name, email, password_salt, password_hash, password_iterations, role, active
            FROM staff_accounts WHERE email = $1
        `, [email]);
        const staff = result.rows[0];
        const salt = staff?.password_salt || "llamacare-invalid-login-salt";
        const expected = staff?.password_hash || "00".repeat(32);
        const actual = (await pbkdf2(password, salt,
            staff?.password_iterations || PASSWORD_ITERATIONS, 32, "sha256")).toString("hex");
        const actualBuffer = Buffer.from(actual, "hex");
        const expectedBuffer = Buffer.from(expected, "hex");
        const validHash = actualBuffer.length === expectedBuffer.length &&
            crypto.timingSafeEqual(actualBuffer, expectedBuffer);
        if (!staff || !staff.active || !validHash) return json(401, { error: "Email or password is incorrect." });
        const session = await withTransaction(async client => {
            const created = await createSession(client, "staff", { id: staff.id, role: staff.role });
            await audit(client, { actor_type: "staff", actor_id: String(staff.id) },
                "staff.login", "staff", String(staff.id));
            return created;
        });
        const response = json(200, {
            staff: { id: staff.id, name: staff.name, email: staff.email, role: staff.role },
            csrfToken: session.csrfToken
        });
        setSessionCookies(response, session.token, session.csrfToken);
        return response;
    }

    const logoutMatch = path.match(/^\/api\/(patient|staff)\/logout$/);
    if (method === "POST" && logoutMatch) {
        const session = await readSession(request);
        if (!session || session.actor_type !== logoutMatch[1] || !await checkCsrf(request, session)) {
            const response = json(401, { error: "The session is invalid or has expired." });
            clearSessionCookies(response);
            return response;
        }
        await withTransaction(async client => {
            await audit(client, session, `${session.actor_type}.logout`, session.actor_type, session.actor_id);
            await client.query("DELETE FROM app_sessions WHERE token_hash = $1", [session.token_hash]);
        });
        const response = json(200, { ok: true });
        clearSessionCookies(response);
        return response;
    }

    if (method === "GET" && path === "/api/staff/me") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication required." });
        const result = await pool.query(`
            SELECT id, name, email, role FROM staff_accounts WHERE id = $1 AND active = 1
        `, [session.actor_id]);
        const staff = result.rows[0];
        const csrfToken = parseCookies(request)[CSRF_COOKIE] || "";
        if (!staff || !csrfToken || sha256(csrfToken) !== session.csrf_hash) {
            return json(401, { error: "Staff authentication required." });
        }
        return json(200, { staff, csrfToken });
    }

    if (method === "GET" && path === "/api/patient/me") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        const result = await pool.query(`
            SELECT id, name, surname, email, language, gender, location, date_of_birth
            FROM patients WHERE id = $1 AND status = 'active'
        `, [session.actor_id]);
        const patient = result.rows[0];
        if (!patient) return json(401, { error: "Authentication required." });
        let csrfToken = parseCookies(request)[CSRF_COOKIE];
        if (!csrfToken || sha256(csrfToken) !== session.csrf_hash) {
            csrfToken = crypto.randomBytes(32).toString("base64url");
            await pool.query("UPDATE app_sessions SET csrf_hash = $1 WHERE token_hash = $2",
                [sha256(csrfToken), session.token_hash]);
        }
        const response = json(200, { patient: publicPatient(patient), csrfToken });
        setSessionCookies(response, parseCookies(request)[SESSION_COOKIE], csrfToken);
        return response;
    }

    if (method === "PATCH" && path === "/api/patient/me") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const updates = [];
        if (Object.prototype.hasOwnProperty.call(data, "dateOfBirth")) {
            const dateOfBirth = typeof data.dateOfBirth === "string" ? data.dateOfBirth : "";
            const birthDate = new Date(`${dateOfBirth}T00:00:00Z`);
            if (Number.isNaN(birthDate.getTime()) || birthDate > new Date()) {
                return json(400, { error: "Enter a valid date of birth that is not in the future." });
            }
            updates.push({ column: "date_of_birth", value: dateOfBirth });
        }
        if (Object.prototype.hasOwnProperty.call(data, "phone")) {
            const phone = typeof data.phone === "string" ? data.phone.trim() : "";
            if (phone && (phone.length < 7 || phone.length > 30 || !/^[+0-9 ()-]+$/.test(phone))) {
                return json(400, { error: "Enter a valid phone number." });
            }
            updates.push({ column: "phone", value: phone || null });
        }
        if (!updates.length) return json(400, { error: "Provide a supported profile field to update." });
        const values = updates.map(update => update.value);
        values.push(session.actor_id);
        const setClause = updates.map((update, index) => `${update.column} = $${index + 1}`).join(", ");
        await withTransaction(async client => {
            await client.query(`UPDATE patients SET ${setClause} WHERE id = $${values.length}`, values);
            await audit(client, session, "patient.profile.updated", "patient", session.actor_id);
        });
        return json(200, { ok: true });
    }

    if (method === "POST" && path === "/api/patient/visits") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const pain = Number(data.painSeverity);
        const allergies = Array.isArray(data.allergies) ? data.allergies.join(", ") : data.allergies;
        if (!validText(data.reason, 5000, false) || !Number.isInteger(pain) || pain < 1 || pain > 10 ||
            !validText(data.visitType || "Consultation", 30, false) ||
            !validText(data.duration || "", 200) || !validText(data.worsening || "", 200) ||
            !validText(data.medication || "", 500) || !validText(allergies || "", 500) ||
            !validText(data.chronicConditions || "", 500) || !validText(data.language || "en-ZA", 12)) {
            return json(400, { error: "Complete the required visit fields using the indicated limits." });
        }
        const id = crypto.randomUUID();
        const submittedAt = new Date().toISOString();
        const visitType = data.visitType || "Consultation";
        await withTransaction(async client => {
            await client.query(`
                INSERT INTO patient_visits
                  (id, patient_id, visit_type, symptom_description, duration, worsening, pain_severity,
                   medication, allergies, chronic_conditions, language, status, submitted_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Awaiting nurse assessment', $12)
            `, [id, session.actor_id, visitType, data.reason.trim(),
                data.duration || "", data.worsening || "", pain, data.medication || "",
                allergies || "", data.chronicConditions || "", data.language || "en-ZA", submittedAt]);
            await client.query(`
                INSERT INTO clinic_queue_entries (id, patient_id, visit_id, queue_type, reason, entered_at)
                VALUES ($1, $2, $3, 'consultation', $4, $5)
            `, [crypto.randomUUID(), session.actor_id, id, visitType, submittedAt]);
            await audit(client, session, "visit.submitted", "patient_visit", id);
        });
        return json(201, { visitId: id, status: "Awaiting nurse assessment" });
    }

    if (method === "GET" && path === "/api/clinic") {
        const result = await pool.query(`
            SELECT clinic_name, location, opening_hours
            FROM clinic_settings WHERE id = 1
        `);
        const clinic = result.rows[0];
        if (!clinic) return json(200, { clinic: null });
        return json(200, {
            clinic: {
                name: clinic.clinic_name,
                location: clinic.location,
                openingHours: typeof clinic.opening_hours === "string"
                    ? JSON.parse(clinic.opening_hours) : clinic.opening_hours,
                timeZone: clinicScheduling.TIME_ZONE
            }
        });
    }

    if (method === "GET" && path === "/api/patient/appointment-slots") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        const result = await pool.query(`
            SELECT s.id, s.starts_at, s.duration_minutes, s.service_name, s.recommended,
                   staff.name AS staff_name, staff.role AS staff_role
            FROM appointment_slots s
            JOIN staff_accounts staff ON staff.id = s.staff_id AND staff.active = 1
            WHERE s.status = 'open' AND s.starts_at > NOW()
              AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = s.id)
            ORDER BY s.starts_at
            LIMIT 100
        `);
        return json(200, { slots: result.rows });
    }

    if (method === "GET" && path === "/api/patient/appointments") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        const result = await pool.query(`
            SELECT a.id, a.status, a.checked_in_at, a.is_on_time, a.queue_type,
                   s.id AS slot_id, s.starts_at, s.duration_minutes, s.service_name, s.recommended,
                   staff.name AS staff_name, staff.role AS staff_role,
                   q.status AS queue_status
            FROM appointments a
            JOIN appointment_slots s ON s.id = a.slot_id
            JOIN staff_accounts staff ON staff.id = s.staff_id
            LEFT JOIN clinic_queue_entries q ON q.appointment_id = a.id
            WHERE a.patient_id = $1 AND (s.starts_at >= NOW() - INTERVAL '24 hours' OR a.status = 'checked_in')
            ORDER BY s.starts_at
            LIMIT 50
        `, [session.actor_id]);
        return json(200, { appointments: result.rows });
    }

    if (method === "POST" && path === "/api/patient/appointments") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const slotId = typeof data.slotId === "string" ? data.slotId : "";
        if (!/^[0-9a-f-]{36}$/i.test(slotId)) return json(400, { error: "Choose an available appointment time." });
        const appointmentId = crypto.randomUUID();
        try {
            await pool.query(`
                INSERT INTO appointments (id, patient_id, slot_id, booked_by_type, booked_by_id, created_at)
                SELECT $1, $2, s.id, 'patient', $2, $4
                FROM appointment_slots s
                WHERE s.id = $3 AND s.status = 'open' AND s.starts_at > NOW()
                  AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = s.id)
            `, [appointmentId, session.actor_id, slotId, new Date().toISOString()]);
        } catch (error) {
            if (error.code === "23505") return json(409, { error: "That appointment time was just booked." });
            throw error;
        }
        const created = await pool.query("SELECT id FROM appointments WHERE id = $1", [appointmentId]);
        if (!created.rowCount) return json(409, { error: "That appointment time is no longer available." });
        await audit(pool, session, "appointment.booked", "appointment", appointmentId);
        return json(201, { appointmentId });
    }

    const appointmentCheckinMatch = path.match(/^\/api\/patient\/appointments\/([0-9a-f-]{36})\/check-in$/i);
    if (method === "POST" && appointmentCheckinMatch) {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const appointmentId = appointmentCheckinMatch[1];
        const outcome = await withTransaction(async client => {
            const result = await client.query(`
                SELECT a.id, a.status, a.queue_type, a.is_on_time, s.starts_at, s.service_name
                FROM appointments a
                JOIN appointment_slots s ON s.id = a.slot_id
                WHERE a.id = $1 AND a.patient_id = $2
                FOR UPDATE OF a
            `, [appointmentId, session.actor_id]);
            const appointment = result.rows[0];
            if (!appointment) return { error: "Appointment not found." };
            if (appointment.status === "checked_in") {
                return { queueType: appointment.queue_type, isOnTime: appointment.is_on_time };
            }
            if (appointment.status !== "booked") return { error: "This appointment has already been checked in." };
            const now = new Date();
            const startsAt = new Date(appointment.starts_at);
            if (!clinicScheduling.isSameClinicDay(now, startsAt)) return { error: "Check-in is available on the appointment day." };
            if (now.getTime() < startsAt.getTime() - 60 * 60 * 1000) return { error: "Check-in opens one hour before the appointment." };
            const { isOnTime, queueType } = clinicScheduling.classifyAppointmentArrival(now, startsAt);
            const checkedInAt = now.toISOString();
            await client.query(`
                UPDATE appointments SET status = 'checked_in', checked_in_at = $1, is_on_time = $2, queue_type = $3
                WHERE id = $4
            `, [checkedInAt, isOnTime, queueType, appointmentId]);
            const queueEntryId = crypto.randomUUID();
            await client.query(`
                INSERT INTO clinic_queue_entries (id, patient_id, appointment_id, queue_type, reason, entered_at)
                VALUES ($1, $2, $3, $4, $5, $6)
            `, [queueEntryId, session.actor_id, appointmentId, queueType, appointment.service_name, checkedInAt]);
            await audit(client, session, "appointment.checked_in", "appointment", appointmentId);
            return { queueType, isOnTime, queueEntryId };
        });
        if (outcome.error) return json(409, { error: outcome.error });
        return json(200, outcome);
    }

    if (method === "GET" && path === "/api/staff/clinic") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        if (session.role !== "doctor") return json(403, { error: "You are not authorised to access this resource." });
        const result = await pool.query("SELECT clinic_name, location, opening_hours FROM clinic_settings WHERE id = 1");
        const clinic = result.rows[0];
        if (!clinic) return json(200, { clinic: null });
        return json(200, {
            clinic: {
                name: clinic.clinic_name,
                location: clinic.location,
                openingHours: typeof clinic.opening_hours === "string"
                    ? JSON.parse(clinic.opening_hours) : clinic.opening_hours,
                timeZone: clinicScheduling.TIME_ZONE
            }
        });
    }

    if (method === "POST" && path === "/api/staff/clinic") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        if (session.role !== "doctor") return json(403, { error: "You are not authorised to access this resource." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const clinicName = typeof data.clinicName === "string" ? data.clinicName.trim() :
            typeof data.name === "string" ? data.name.trim() : "";
        const location = typeof data.location === "string" ? data.location.trim() : "";
        const timeZone = typeof data.timeZone === "string" ? data.timeZone : clinicScheduling.TIME_ZONE;
        const openingHours = clinicScheduling.normalizeClinicHours(data.openingHours);
        if (clinicName.length < 2 || !validText(clinicName, 120, false) ||
            location.length < 2 || !validText(location, 240, false) ||
            timeZone !== clinicScheduling.TIME_ZONE || !openingHours) {
            return json(400, { error: "Enter a clinic name, location and valid South African clinic hours." });
        }
        await pool.query(`
            INSERT INTO clinic_settings (id, clinic_name, location, opening_hours, updated_by, updated_at)
            VALUES (1, $1, $2, $3::jsonb, $4, $5)
            ON CONFLICT (id) DO UPDATE SET clinic_name = EXCLUDED.clinic_name,
                location = EXCLUDED.location, opening_hours = EXCLUDED.opening_hours,
                updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at
        `, [clinicName, location, JSON.stringify(openingHours), session.actor_id, new Date().toISOString()]);
        await audit(pool, session, "clinic.settings.updated", "clinic", "1");
        return json(200, { status: "saved" });
    }

    if (method === "GET" && path === "/api/staff/appointment-slots") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        const result = await pool.query(`
            SELECT s.id, s.service_name, s.starts_at, s.duration_minutes, s.recommended, s.status,
                   staff.name AS staff_name, staff.role AS staff_role,
                   patient.name AS patient_name, patient.surname AS patient_surname
            FROM appointment_slots s JOIN staff_accounts staff ON staff.id = s.staff_id
            LEFT JOIN appointments a ON a.slot_id = s.id AND a.status <> 'cancelled'
            LEFT JOIN patients patient ON patient.id = a.patient_id
            WHERE s.starts_at >= NOW() - INTERVAL '24 hours'
            ORDER BY s.starts_at LIMIT 200
        `);
        return json(200, { slots: result.rows.map(slot => ({
            ...slot,
            recommended: Boolean(slot.recommended),
            available: !slot.patient_name
        })) });
    }

    if (method === "POST" && path === "/api/staff/appointment-slots") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        if (!["doctor", "nurse"].includes(session.role)) return json(403, { error: "Only clinical staff may publish appointment availability." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const startsAt = typeof data.startsAt === "string" ? Date.parse(data.startsAt) : NaN;
        const durationMinutes = Number(data.durationMinutes);
        const serviceName = typeof data.serviceName === "string" ? data.serviceName.trim() : "";
        const recommended = data.recommended === true;
        const clinicResult = await pool.query("SELECT opening_hours FROM clinic_settings WHERE id = 1");
        const hours = clinicResult.rows[0]?.opening_hours;
        if (!Number.isFinite(startsAt) || startsAt <= Date.now() ||
            !Number.isInteger(durationMinutes) || durationMinutes < 10 || durationMinutes > 120 ||
            serviceName.length < 2 || !validText(serviceName, 80, false) || !hours) {
            return json(400, { error: "Choose a future time within clinic hours, a service and a duration between 10 and 120 minutes." });
        }
        const clinicHours = clinicScheduling.normalizeClinicHours(typeof hours === "string" ? JSON.parse(hours) : hours);
        if (!clinicHours || !clinicScheduling.slotFitsClinicHours(startsAt, durationMinutes, clinicHours)) {
            return json(400, { error: "This time is outside the configured clinic opening hours." });
        }
        const slotId = crypto.randomUUID();
        const created = await withTransaction(async client => {
            await client.query("SELECT id FROM staff_accounts WHERE id = $1 FOR UPDATE", [session.actor_id]);
            const existing = await client.query(`
                SELECT starts_at, duration_minutes FROM appointment_slots
                WHERE staff_id = $1 AND status = 'open'
            `, [session.actor_id]);
            if (existing.rows.some(slot => startsAt < Date.parse(slot.starts_at) + slot.duration_minutes * 60000 &&
                Date.parse(slot.starts_at) < startsAt + durationMinutes * 60000)) return false;
            await client.query(`
                INSERT INTO appointment_slots
                  (id, service_name, starts_at, duration_minutes, staff_id, recommended, status, created_at, created_by)
                VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $5)
            `, [slotId, serviceName, new Date(startsAt).toISOString(), durationMinutes, session.actor_id, recommended, new Date().toISOString()]);
            await audit(client, session, "appointment.slot.published", "appointment_slot", slotId);
            return true;
        });
        if (!created) return json(409, { error: "That time overlaps another slot in your schedule." });
        return json(201, { slotId });
    }

    if (method === "POST" && path === "/api/staff/patient-lookup") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const identifierType = data.identifierType === "sa_id" ? "sa_id" : data.identifierType === "passport" ? "passport" : "";
        const identifier = patientAuth.normalizeIdentifier(identifierType, data.identifier);
        if (!identifier) {
            return json(400, { error: "Enter a valid South African ID or passport number." });
        }
        const result = await pool.query(`
            SELECT id, name, surname FROM patients
            WHERE identifier_hash = $1 AND phone_verified_at IS NOT NULL AND status = 'active'
        `, [patientAuth.hashIdentifier(identifierType, identifier)]);
        const patient = result.rows[0];
        if (!patient) return json(404, { error: "No verified patient account was found for those details." });
        await audit(pool, session, "patient.appointment.lookup", "patient", String(patient.id));
        return json(200, { patient: { id: patient.id, name: [patient.name, patient.surname].filter(Boolean).join(" ") } });
    }

    if (method === "POST" && path === "/api/staff/appointments") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const slotId = typeof data.slotId === "string" ? data.slotId : "";
        const patientId = typeof data.patientId === "number" || typeof data.patientId === "string" ? String(data.patientId) : "";
        if (!/^[0-9a-f-]{36}$/i.test(slotId) || !/^\d+$/.test(patientId)) {
            return json(400, { error: "Choose a verified patient and available appointment time." });
        }
        const appointmentId = crypto.randomUUID();
        try {
            await pool.query(`
                INSERT INTO appointments (id, patient_id, slot_id, booked_by_type, booked_by_id, created_at)
                SELECT $1, p.id, s.id, 'staff', $4, $5
                FROM patients p CROSS JOIN appointment_slots s
                WHERE p.id = $2 AND p.status = 'active' AND p.phone_verified_at IS NOT NULL
                  AND s.id = $3 AND s.status = 'open' AND s.starts_at > NOW()
                  AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = s.id)
            `, [appointmentId, patientId, slotId, session.actor_id, new Date().toISOString()]);
        } catch (error) {
            if (error.code === "23505") return json(409, { error: "That appointment time was just booked." });
            throw error;
        }
        const created = await pool.query("SELECT id FROM appointments WHERE id = $1", [appointmentId]);
        if (!created.rowCount) return json(409, { error: "The patient or appointment time is no longer available." });
        await audit(pool, session, "appointment.booked.for_patient", "appointment", appointmentId);
        return json(201, { appointmentId });
    }

    if (method === "GET" && path === "/api/staff/queue") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        const result = await pool.query(`
            SELECT q.id, q.queue_type, q.reason, q.entered_at,
                   concat_ws(' ', p.name, p.surname) AS patient_name,
                   staff.name AS staff_name, staff.role AS staff_role
            FROM clinic_queue_entries q
            JOIN patients p ON p.id = q.patient_id
            LEFT JOIN appointments a ON a.id = q.appointment_id
            LEFT JOIN appointment_slots s ON s.id = a.slot_id
            LEFT JOIN staff_accounts staff ON staff.id = s.staff_id
            WHERE q.status = 'waiting'
            ORDER BY CASE q.queue_type WHEN 'appointment' THEN 0 ELSE 1 END, q.entered_at
        `);
        return json(200, { queue: result.rows });
    }

    if (method === "GET" && path === "/api/patient/visits") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        const result = await pool.query(`
            SELECT id, visit_type, symptom_description, duration, worsening, pain_severity,
                   medication, allergies, chronic_conditions, language, status, submitted_at, summary
            FROM patient_visits WHERE patient_id = $1 ORDER BY submitted_at DESC
        `, [session.actor_id]);
        return json(200, { visits: result.rows.map(mapVisit) });
    }

    const summaryMatch = path.match(/^\/api\/patient\/visits\/([0-9a-f-]{36})$/i);
    if (method === "PATCH" && summaryMatch) {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        if (!validText(data.summary, 5000, false)) return json(400, { error: "A summary of up to 5,000 characters is required." });
        const result = await pool.query(
            "UPDATE patient_visits SET summary = $1 WHERE id = $2 AND patient_id = $3",
            [data.summary.trim(), summaryMatch[1], session.actor_id]
        );
        if (!result.rowCount) return json(404, { error: "Visit not found." });
        await audit(pool, session, "visit.summary.updated", "patient_visit", summaryMatch[1]);
        return json(200, { ok: true });
    }

    if (method === "GET" && path === "/api/patient/surgery-booking") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        const result = await pool.query(`
            SELECT procedure_name, surgery_iso, doctor_name, status
            FROM surgery_bookings WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 1
        `, [session.actor_id]);
        return json(200, { booking: result.rows[0] || null });
    }

    if (method === "POST" && path === "/api/patient/recovery-surveys") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "patient") return json(401, { error: "Authentication required." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        if (!data.answers || typeof data.answers !== "object" || Array.isArray(data.answers) ||
            Object.keys(data.answers).length > 20 ||
            Object.values(data.answers).some(value => !["low", "medium", "high"].includes(value))) {
            return json(400, { error: "Survey answers must contain up to 20 validated selections." });
        }
        const id = crypto.randomUUID();
        const submittedAt = new Date().toISOString();
        await withTransaction(async client => {
            await client.query(
                "INSERT INTO recovery_surveys (id, patient_id, answers, submitted_at) VALUES ($1, $2, $3::jsonb, $4)",
                [id, session.actor_id, JSON.stringify(data.answers), submittedAt]
            );
            await audit(client, session, "recovery_survey.submitted", "recovery_survey", id);
        });
        return json(201, { id, submittedAt });
    }

    if (method === "GET" && path === "/api/reception/dashboard") {
        const session = await readSession(request);
        if (!session || !["receptionist", "nurse", "doctor"].includes(session.role)) {
            return json(403, { error: "Staff authentication is required." });
        }
        const result = await pool.query(`
            SELECT
              COUNT(*) FILTER (WHERE status = 'Check-in started') AS started,
              COUNT(*) FILTER (WHERE status IN ('Information submitted', 'Awaiting nurse assessment')) AS completed,
              COUNT(*) FILTER (WHERE status = 'Awaiting nurse assessment') AS "awaitingNurse"
            FROM patient_visits
        `);
        return json(200, { stats: result.rows[0] });
    }

    if (method === "GET" && path === "/api/nurse/visits") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        if (!["nurse", "doctor"].includes(session.role)) return json(403, { error: "You are not authorised to access this resource." });
        const result = await pool.query(`
            SELECT v.id, v.patient_id, p.name AS patient_name, v.visit_type, v.symptom_description,
                   v.duration, v.worsening, v.pain_severity, v.medication, v.allergies,
                   v.chronic_conditions, v.status, v.submitted_at
            FROM patient_visits v JOIN patients p ON p.id = v.patient_id
            WHERE v.status = 'Awaiting nurse assessment' OR v.assigned_nurse_id = $1
            ORDER BY v.submitted_at DESC
        `, [session.actor_id]);
        await audit(pool, session, "nurse.visits.view", "patient_visit_queue", null);
        return json(200, { visits: result.rows });
    }

    if (method === "POST" && path === "/api/nurse/assessment") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        if (session.role !== "nurse") return json(403, { error: "You are not authorised to access this resource." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const visitId = typeof data.visitId === "string" ? data.visitId : "";
        const assessment = typeof data.assessment === "string" ? data.assessment.trim() : "";
        if (!/^[0-9a-f-]{36}$/i.test(visitId) || !validText(assessment, 5000, false) ||
            !["routine", "urgent-clinical-review", "emergency"].includes(data.priority)) {
            return json(400, { error: "Visit, assessment and a validated clinical priority are required." });
        }
        const result = await withTransaction(async client => {
            const visit = await client.query("SELECT id FROM patient_visits WHERE id = $1", [visitId]);
            if (!visit.rowCount) return null;
            await client.query(`
                INSERT INTO clinical_assessments
                  (id, visit_id, nurse_id, assessment, priority, status, created_at)
                VALUES ($1, $2, $3, $4, $5, 'completed', $6)
            `, [crypto.randomUUID(), visitId, session.actor_id, assessment, data.priority, new Date().toISOString()]);
            await client.query(
                "UPDATE patient_visits SET status = 'Awaiting doctor', assigned_nurse_id = $1 WHERE id = $2",
                [session.actor_id, visitId]
            );
            await audit(client, session, "nurse.assessment.completed", "patient_visit", visitId);
            return true;
        });
        if (!result) return json(404, { error: "Visit not found." });
        return json(200, { status: "Awaiting doctor" });
    }

    if (method === "GET" && path === "/api/doctor/visits") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        if (session.role !== "doctor") return json(403, { error: "You are not authorised to access this resource." });
        const result = await pool.query(`
            SELECT v.*, p.name AS patient_name,
              (SELECT ca.assessment FROM clinical_assessments ca WHERE ca.visit_id = v.id ORDER BY ca.created_at DESC LIMIT 1) AS assessment,
              (SELECT ca.priority FROM clinical_assessments ca WHERE ca.visit_id = v.id ORDER BY ca.created_at DESC LIMIT 1) AS priority
            FROM patient_visits v JOIN patients p ON p.id = v.patient_id
            WHERE v.assigned_doctor_id = $1 OR (v.status = 'Awaiting doctor' AND v.assigned_doctor_id IS NULL)
            ORDER BY v.submitted_at DESC
        `, [session.actor_id]);
        await audit(pool, session, "doctor.visits.view", "patient_visit_queue", null);
        return json(200, { visits: result.rows });
    }

    if (method === "POST" && path === "/api/doctor/assign") {
        const session = await readSession(request);
        if (!session || session.actor_type !== "staff") return json(401, { error: "Staff authentication is required." });
        if (session.role !== "doctor") return json(403, { error: "You are not authorised to access this resource." });
        if (!await checkCsrf(request, session)) return json(403, { error: "The security token is invalid. Refresh and try again." });
        const data = await readJson(request);
        const visitId = typeof data.visitId === "string" ? data.visitId : "";
        if (!/^[0-9a-f-]{36}$/i.test(visitId)) return json(400, { error: "A valid visit identifier is required." });
        const result = await pool.query(`
            UPDATE patient_visits SET assigned_doctor_id = $1, status = 'Consultation in progress'
            WHERE id = $2 AND (assigned_doctor_id = $1 OR (status = 'Awaiting doctor' AND assigned_doctor_id IS NULL))
            RETURNING id
        `, [session.actor_id, visitId]);
        if (!result.rowCount) return json(404, { error: "Visit not found or no longer available." });
        await audit(pool, session, "doctor.visit.assigned", "patient_visit", visitId);
        return json(200, { status: "Consultation in progress" });
    }

    return json(404, { error: "Not found." });
}

export default async (request, context) => {
    const requestId = crypto.randomUUID();
    try {
        return await handle(request, context);
    } catch (error) {
        const code = typeof error.code === "string" ? error.code : "";
        const databaseConnectionFailure =
            code.startsWith("08") ||
            [
                "ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT",
                "EHOSTUNREACH", "ENETUNREACH", "57P01", "57P03", "53300",
                "28P01", "28000", "3D000",
                "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
                "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"
            ].includes(code);
        const status = error.status || (error.code === "42P01" || databaseConnectionFailure ? 503 : 500);
        if (status === 503 && error.code === "42P01") {
            console.error("LlamaCare database migrations are not applied.");
            return json(503, { error: "The database schema is not ready. Run npm run db:migrate." });
        }
        if (databaseConnectionFailure) {
            console.error("LlamaCare persistent database connection failed.", { requestId, code });
            return json(503, {
                error: "The persistent database is unavailable. Check the preview DATABASE_URL, database access and TLS settings, then run npm run db:migrate. Retry registration after the database is healthy."
            });
        }
        if (!error.status) {
            console.error("LlamaCare API request failed.", { requestId, code: code || "UNKNOWN", message: error.message });
        }
        return json(status, {
            error: error.status
                ? error.message
                : `The request failed unexpectedly. Please check the server logs using reference ${requestId}.`
        });
    }
};
