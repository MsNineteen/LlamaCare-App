"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const vm = require("node:vm");
const clinicScheduling = require("../private/clinic-scheduling");

const appointmentStart = Date.parse("2026-01-15T10:00:00.000Z");
assert.deepEqual(
    clinicScheduling.classifyAppointmentArrival(appointmentStart + 15 * 60 * 1000, appointmentStart),
    { isOnTime: true, queueType: "appointment" }
);
assert.deepEqual(
    clinicScheduling.classifyAppointmentArrival(appointmentStart + 15 * 60 * 1000 + 1, appointmentStart),
    { isOnTime: false, queueType: "consultation" }
);

const projectRoot = path.join(__dirname, "..");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "llamacare-test-"));
const databasePath = path.join(tempDir, "test.sqlite");
const server = spawn(process.execPath, [path.join(projectRoot, "server.js")], {
    cwd: projectRoot,
    env: {
        ...process.env,
        NODE_ENV: "test",
        PORT: "0",
        LLAMACARE_DB: databasePath,
        LLAMACARE_IDENTIFIER_KEY: "fictional-test-identifier-key-32chars"
    },
    stdio: ["ignore", "pipe", "pipe"]
});

let serverOutput = "";
let baseUrl;
let origin;

function waitForServer() {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Local test server did not start.")), 10000);
        server.stdout.on("data", chunk => {
            serverOutput += chunk.toString();
            const match = serverOutput.match(/127\.0\.0\.1:(\d+)/);
            if (match) {
                clearTimeout(timeout);
                baseUrl = `http://127.0.0.1:${match[1]}`;
                origin = baseUrl;
                resolve();
            }
        });
        server.stderr.on("data", chunk => {
            serverOutput += chunk.toString();
        });
        server.once("exit", code => {
            clearTimeout(timeout);
            reject(new Error(`Local test server exited before starting (${code}): ${serverOutput}`));
        });
    });
}

async function stopServer() {
    if (server.exitCode === null) {
        const exited = new Promise(resolve => server.once("exit", resolve));
        server.kill("SIGTERM");
        await exited;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
}

function cookiesFrom(response) {
    const values = response.headers.getSetCookie
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie") || ""];
    return {
        headers: values,
        cookie: values.map(value => value.split(";")[0]).join("; ")
    };
}

async function request(endpoint, options = {}) {
    const response = await fetch(baseUrl + endpoint, options);
    const text = await response.text();
    return {
        response,
        body: text && response.headers.get("content-type")?.includes("application/json")
            ? JSON.parse(text)
            : { text }
    };
}

async function assertNetlifyDatabaseConfigurationError() {
    const savedDatabaseUrl = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
        const apiUrl = pathToFileURL(path.join(projectRoot, "netlify", "functions", "api.mjs")).href;
        const { default: handler } = await import(apiUrl);
        const response = await handler(
            new Request("https://preview.example/api/patient/register", { method: "POST" }),
            { ip: "127.0.0.1" }
        );
        assert.equal(response.status, 503);
        const body = await response.json();
        assert.match(body.error, /Persistent database is not configured/);
        assert.match(body.error, /DATABASE_URL/);
    } finally {
        if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
        else process.env.DATABASE_URL = savedDatabaseUrl;
    }
}

async function register(name, surname, identifier, language = "en-ZA") {
    const registered = await request("/api/patient/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({
            name, surname, identifierType: "passport", identifier,
            phone: "+27820000001", language
        })
    });
    assert.equal(registered.response.status, 201);
    return { ...registered, ...cookiesFrom(registered.response), identifier };
}

async function run() {
    await assertNetlifyDatabaseConfigurationError();
    await waitForServer();

    const home = await request("/");
    assert.equal(home.response.status, 200);
    assert.match(home.response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.equal(home.response.headers.get("x-content-type-options"), "nosniff");

    const publicDir = path.join(projectRoot, "public");
    const dashboard = fs.readFileSync(path.join(publicDir, "dashboard2.html"), "utf8");
    const recovery = fs.readFileSync(path.join(publicDir, "careroom.html"), "utf8");
    const preparation = fs.readFileSync(path.join(publicDir, "pre-opprep.html"), "utf8");
    const summary = fs.readFileSync(path.join(publicDir, "patientsummary.html"), "utf8");
    const appointmentsPage = fs.readFileSync(path.join(publicDir, "appointments.html"), "utf8");
    const appointmentsScript = fs.readFileSync(path.join(publicDir, "appointments.js"), "utf8");
    const staffAppointmentsPage = fs.readFileSync(path.join(publicDir, "staff-appointments.html"), "utf8");
    const homepage = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
    const homepageStyles = fs.readFileSync(path.join(publicDir, "homepage.css"), "utf8");
    const doctorArtwork = fs.readFileSync(path.join(publicDir, "llamacare-doctor.svg"), "utf8");
    const staffPage = fs.readFileSync(path.join(publicDir, "staff-login.html"), "utf8");
    const supportedLanguages = ["English", "Afrikaans", "isiZulu", "isiXhosa", "Sepedi", "Sesotho", "Setswana", "siSwati", "isiNdebele", "itsonga", "Tshivenda"];
    assert.match(homepage, /href="login\.html"/);
    assert.match(homepage, /href="staff-login\.html"/);
    assert.match(homepage, /I am blind/);
    assert.match(homepage, /Sign Language Assistance/);
    assert.match(homepageStyles, /prefers-reduced-motion:\s*reduce/);
    assert.match(doctorArtwork, /light-brown-skinned doctor/i);
    assert.match(doctorArtwork, /prefers-reduced-motion:\s*reduce/);
    supportedLanguages.forEach(language => {
        assert.ok(fs.readFileSync(path.join(publicDir, "llamacare-core.js"), "utf8").includes(`"${language}"`), `${language} language option must exist`);
    });
    assert.doesNotMatch(staffPage, /name="role"|name="permissions"/i);
    console.log("PASS: homepage has accessible controls, all official language options, and patient/staff routes");
    assert.doesNotMatch(dashboard, /information is sent to the doctor|doctor will be with you shortly|15-20 minutes|id="queuePosition">#\d+/i);
    assert.match(dashboard, /does not notify clinicians/i);
    assert.doesNotMatch(recovery, /Sarah Miller|Milpark Hospital|May 22, 2025|automatically escalate|Llama AI Recommendations|Needs Improvement/i);
    assert.match(recovery, /does not monitor symptoms or notify a care team/i);
    assert.doesNotMatch(preparation, /gallstones|stop blood thinners|AI Model v3\.1|AI-Powered Explanations|Secure Database/i);
    assert.doesNotMatch(summary, /Sarah Miller|submitted to the doctor/i);
    console.log("PASS: public patient pages contain no fake appointment identities, clinical alerts, or sample triage claims");

    const storedPreferences = new Map([
        ["llamacare.account.test", "fictional account data"],
        ["patientData", "fictional patient data"],
        ["llamacare.session", "fictional session token"],
        ["llamacare.language", "af-ZA"],
        ["llamacare.theme", "dark"]
    ]);
    const localStorage = {
        get length() { return storedPreferences.size; },
        key(index) { return [...storedPreferences.keys()][index] || null; },
        getItem(key) { return storedPreferences.get(key) || null; },
        setItem(key, value) { storedPreferences.set(key, value); },
        removeItem(key) { storedPreferences.delete(key); }
    };
    const apiContext = {
        localStorage,
        window: {},
        Headers,
        fetch: async () => ({
            ok: false,
            status: 403,
            headers: { get: () => "text/html" },
            text: async () => "<!doctype html><title>Not Found</title>"
        })
    };
    vm.runInNewContext(fs.readFileSync(path.join(publicDir, "llamacare-core.js"), "utf8"), apiContext);
    assert.deepEqual([...storedPreferences.keys()].sort(), ["llamacare.language", "llamacare.theme"]);
    await assert.rejects(
        apiContext.window.LlamaCare.api("/api/patient/register", { method: "POST", body: "{}" }),
        /hosting platform blocked this API request \(HTTP 403\)/
    );
    apiContext.fetch = async () => ({
        ok: false,
        status: 405,
        headers: { get: () => "application/json" },
        text: async () => "{}"
    });
    await assert.rejects(
        apiContext.window.LlamaCare.api("/api/patient/register", { method: "POST", body: "{}" }),
        /not accepting POST requests \(HTTP 405\).*npm start.*Netlify API function/i
    );
    apiContext.fetch = async () => ({
        ok: false,
        status: 500,
        headers: { get: () => "application/json" },
        text: async () => "{}"
    });
    await assert.rejects(
        apiContext.window.LlamaCare.api("/api/patient/register", { method: "POST", body: "{}" }),
        /request failed \(HTTP 500\).*database configuration/i
    );
    function loadThemeController(initialTheme) {
        const values = new Map(initialTheme ? [["llamacare.theme", initialTheme]] : []);
        const classes = new Set();
        const storage = {
            getItem(key) { return values.get(key) || null; },
            setItem(key, value) { values.set(key, value); }
        };
        const document = {
            body: { classList: {
                toggle(name, enabled) {
                    if (enabled) classes.add(name);
                    else classes.delete(name);
                }
            } },
            querySelectorAll() { return []; },
            createElement() { return {}; },
            head: { appendChild() {} },
            addEventListener() {}
        };
        const window = {};
        vm.runInNewContext(
            fs.readFileSync(path.join(publicDir, "llamacare-ui.js"), "utf8"),
            { document, localStorage: storage, window }
        );
        return { classes, storage, window };
    }
    const defaultTheme = loadThemeController();
    assert.equal(defaultTheme.storage.getItem("llamacare.theme"), "dark");
    assert.ok(defaultTheme.classes.has("dark-mode"));
    defaultTheme.window.LlamaCareTheme.set(false);
    assert.equal(defaultTheme.storage.getItem("llamacare.theme"), "light");
    assert.ok(!defaultTheme.classes.has("dark-mode"));
    const savedLightTheme = loadThemeController("light");
    assert.ok(!savedLightTheme.classes.has("dark-mode"));
    console.log("PASS: legacy patient/session storage is cleared while theme and language preferences remain");
    console.log("PASS: dark theme is default and explicit theme selection persists");
    console.log("PASS: non-JSON API responses identify backend status without exposing response bodies");

    for (const privatePath of [
        "/server.js",
        "/package.json",
        "/tests/llamacare.test.js",
        "/migrations/001_initial.sql",
        "/private/data/llamacare.sqlite",
        "/llamacare.sqlite",
        "/.env"
    ]) {
        const result = await request(privatePath);
        assert.equal(result.response.status, 404, `${privatePath} must not be public`);
    }

    const now = Date.now();
    const lerato = await register("Lerato", "Test", `L${now}`, "zu-ZA");
    assert.equal(lerato.response.status, 201);
    assert.ok(lerato.headers.some(value => /HttpOnly/i.test(value) && /Secure/i.test(value) && /SameSite=Strict/i.test(value)));
    assert.ok(lerato.body.csrfToken);
    assert.equal(lerato.body.patient.name, "Lerato Test");
    assert.equal(lerato.body.patient.language, "zu-ZA");
    assert.equal(Object.prototype.hasOwnProperty.call(lerato.body.patient, "password_hash"), false);
    const csrfCookie = lerato.headers.find(value => value.startsWith("llamacare_csrf=")).split(";")[0];
    const leratoCookie = `${lerato.headers.find(value => value.startsWith("llamacare_session=")).split(";")[0]}; ${csrfCookie}`;

    const emmanuel = await register("Emmanuel", "Test", `E${now}`);
    assert.equal(emmanuel.response.status, 201);
    const emmanuelCsrfCookie = emmanuel.headers.find(value => value.startsWith("llamacare_csrf=")).split(";")[0];
    const emmanuelCookie = `${emmanuel.headers.find(value => value.startsWith("llamacare_session=")).split(";")[0]}; ${emmanuelCsrfCookie}`;
    const duplicateRegistration = await request("/api/patient/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({
            name: "Lerato", surname: "Test", identifierType: "passport",
            identifier: lerato.identifier, phone: "+27820000001"
        })
    });
    assert.equal(duplicateRegistration.response.status, 409);

    const db = new (require("node:sqlite").DatabaseSync)(databasePath);
    const storedPatient = db.prepare(`
        SELECT id_number, identifier_hash, phone_verified_at, password_salt, password_hash, phone
        FROM patients WHERE name = 'Lerato'
    `).get();
    assert.equal(storedPatient.id_number, null);
    assert.match(storedPatient.identifier_hash, /^[0-9a-f]{64}$/);
    assert.equal(storedPatient.phone_verified_at, null);
    assert.equal(storedPatient.phone, "+27820000001");
    assert.equal(storedPatient.password_salt, null);
    assert.equal(storedPatient.password_hash, null);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM patient_auth_challenges").get().count, 0);
    const staffId = `staff-${now}`;
    const staffPassword = "fictional-staff-test-password-2026";
    const staffSalt = "fictional-test-salt";
    const staffHash = require("node:crypto")
        .pbkdf2Sync(staffPassword, staffSalt, 210000, 32, "sha256")
        .toString("hex");
    db.prepare(`
        INSERT INTO staff_accounts
          (id, email, name, password_salt, password_hash, role, active, created_at, password_iterations)
        VALUES (?, ?, ?, ?, ?, 'nurse', 1, ?, 210000)
    `).run(staffId, `staff.${now}@example.test`, "Fictional Staff", staffSalt, staffHash, new Date().toISOString());
    const doctorId = `doctor-${now}`;
    db.prepare(`
        INSERT INTO staff_accounts
          (id, email, name, password_salt, password_hash, role, active, created_at, password_iterations)
        VALUES (?, ?, ?, ?, ?, 'doctor', 1, ?, 210000)
    `).run(doctorId, `doctor.${now}@example.test`, "Fictional Doctor", staffSalt, staffHash, new Date().toISOString());
    db.close();
    const staffLogin = await request("/api/staff/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ email: `staff.${now}@example.test`, password: staffPassword })
    });
    assert.equal(staffLogin.response.status, 200);
    assert.equal(staffLogin.body.staff.role, "nurse");
    assert.equal(Object.prototype.hasOwnProperty.call(staffLogin.body.staff, "password_hash"), false);
    const staffCookies = cookiesFrom(staffLogin.response);
    const staffMe = await request("/api/staff/me", { headers: { Cookie: staffCookies.cookie } });
    assert.equal(staffMe.response.status, 200);
    assert.equal(staffMe.body.staff.id, staffId);
    const doctorLogin = await request("/api/staff/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ email: `doctor.${now}@example.test`, password: staffPassword })
    });
    assert.equal(doctorLogin.response.status, 200);
    const doctorCookies = cookiesFrom(doctorLogin.response);
    const patientCannotLoginAsStaff = await request("/api/staff/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ email: `lerato.${now}@example.test`, password: "fictional-test-password-2026", role: "doctor" })
    });
    assert.equal(patientCannotLoginAsStaff.response.status, 401);

    const invalidVisit = await request("/api/patient/visits", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: leratoCookie,
            Origin: origin,
            "X-CSRF-Token": lerato.body.csrfToken
        },
        body: JSON.stringify({ reason: "Fictional test data", painSeverity: 99 })
    });
    assert.equal(invalidVisit.response.status, 400);

    const me = await request("/api/patient/me", { headers: { Cookie: leratoCookie } });
    assert.equal(me.response.status, 200);
    assert.equal(me.body.patient.name, "Lerato Test");

    const missingCsrf = await request("/api/patient/visits", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: leratoCookie, Origin: origin },
        body: JSON.stringify({ reason: "Fictional test data", painSeverity: 3 })
    });
    assert.equal(missingCsrf.response.status, 403);

    const crossOrigin = await request("/api/patient/visits", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: leratoCookie,
            Origin: "https://attacker.example",
            "X-CSRF-Token": lerato.body.csrfToken
        },
        body: JSON.stringify({ reason: "Fictional test data", painSeverity: 3 })
    });
    assert.equal(crossOrigin.response.status, 403);

    const visit = await request("/api/patient/visits", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: leratoCookie,
            Origin: origin,
            "X-CSRF-Token": lerato.body.csrfToken
        },
        body: JSON.stringify({
            visitType: "Consultation",
            reason: "Fictional test symptom",
            duration: "One day",
            worsening: "No",
            painSeverity: 3,
            medication: "None",
            allergies: ["None"],
            chronicConditions: "None",
            language: "en-ZA"
        })
    });
    assert.equal(visit.response.status, 201);
    const visitQueueDb = new (require("node:sqlite").DatabaseSync)(databasePath);
    const visitQueueEntry = visitQueueDb.prepare(
        "SELECT patient_id, visit_id, queue_type FROM clinic_queue_entries WHERE visit_id = ?"
    ).get(visit.body.visitId);
    assert.equal(String(visitQueueEntry.patient_id), String(lerato.body.patient.id));
    assert.equal(visitQueueEntry.queue_type, "consultation");
    visitQueueDb.close();

    const leratoVisits = await request("/api/patient/visits", { headers: { Cookie: leratoCookie } });
    const emmanuelVisits = await request("/api/patient/visits", { headers: { Cookie: emmanuelCookie } });
    assert.equal(leratoVisits.body.visits.length, 1);
    assert.equal(leratoVisits.body.visits[0].answers.q1, "Fictional test symptom");
    assert.equal(emmanuelVisits.body.visits.length, 0);

    const clinicSettings = await request("/api/staff/clinic", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: doctorCookies.cookie,
            Origin: origin,
            "X-CSRF-Token": doctorLogin.body.csrfToken
        },
        body: JSON.stringify({
            name: "Fictional Preview Clinic",
            location: "Development environment",
            openingHours: { openDays: [0, 1, 2, 3, 4, 5, 6], open: "00:00", close: "23:59" }
        })
    });
    assert.equal(clinicSettings.response.status, 200);
    const nurseClinicDenied = await request("/api/staff/clinic", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: staffCookies.cookie,
            Origin: origin,
            "X-CSRF-Token": staffLogin.body.csrfToken
        },
        body: JSON.stringify({
            name: "Unauthorized update",
            location: "Development environment",
            openingHours: { openDays: [1], open: "08:00", close: "17:00" }
        })
    });
    assert.equal(nurseClinicDenied.response.status, 403);

    const nextClinicDay = new Date(Date.now() + 48 * 60 * 60 * 1000);
    const clinicDate = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Africa/Johannesburg",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(nextClinicDay);
    const clinicDateParts = Object.fromEntries(clinicDate.map(part => [part.type, part.value]));
    const slotStart = new Date(Date.UTC(
        Number(clinicDateParts.year),
        Number(clinicDateParts.month) - 1,
        Number(clinicDateParts.day),
        10,
        0
    ) - 2 * 60 * 60 * 1000).toISOString();
    const slot = await request("/api/staff/appointment-slots", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: staffCookies.cookie,
            Origin: origin,
            "X-CSRF-Token": staffLogin.body.csrfToken
        },
        body: JSON.stringify({
            serviceName: "Fictional family planning service",
            startsAt: slotStart,
            durationMinutes: 30,
            recommended: true
        })
    });
    assert.equal(slot.response.status, 201);
    const outsideHours = await request("/api/staff/appointment-slots", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: staffCookies.cookie,
            Origin: origin,
            "X-CSRF-Token": staffLogin.body.csrfToken
        },
        body: JSON.stringify({
            serviceName: "Fictional after-hours service",
            startsAt: new Date(Date.UTC(
                Number(clinicDateParts.year),
                Number(clinicDateParts.month) - 1,
                Number(clinicDateParts.day),
                23,
                45
            ) - 2 * 60 * 60 * 1000).toISOString(),
            durationMinutes: 30
        })
    });
    assert.equal(outsideHours.response.status, 400);
    const availableSlots = await request("/api/patient/appointment-slots", { headers: { Cookie: leratoCookie } });
    assert.equal(availableSlots.body.slots.length, 1);
    assert.equal(availableSlots.body.slots[0].id, slot.body.slotId);
    const bookedAppointment = await request("/api/patient/appointments", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: leratoCookie,
            Origin: origin,
            "X-CSRF-Token": lerato.body.csrfToken
        },
        body: JSON.stringify({ slotId: slot.body.slotId })
    });
    assert.equal(bookedAppointment.response.status, 201);
    const otherPatientAppointments = await request("/api/patient/appointments", { headers: { Cookie: emmanuelCookie } });
    assert.equal(otherPatientAppointments.body.appointments.length, 0);
    const patientAppointments = await request("/api/patient/appointments", { headers: { Cookie: leratoCookie } });
    assert.equal(patientAppointments.body.appointments.length, 1);
    assert.equal(patientAppointments.body.appointments[0].service_name, "Fictional family planning service");
    const duplicateBooking = await request("/api/patient/appointments", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: emmanuelCookie,
            Origin: origin,
            "X-CSRF-Token": emmanuel.body.csrfToken
        },
        body: JSON.stringify({ slotId: slot.body.slotId })
    });
    assert.equal(duplicateBooking.response.status, 409);
    const earlyCheckin = await request(`/api/patient/appointments/${bookedAppointment.body.appointmentId}/check-in`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: leratoCookie,
            Origin: origin,
            "X-CSRF-Token": lerato.body.csrfToken
        },
        body: JSON.stringify({})
    });
    assert.equal(earlyCheckin.response.status, 409);
    const secondSlot = await request("/api/staff/appointment-slots", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: staffCookies.cookie,
            Origin: origin,
            "X-CSRF-Token": staffLogin.body.csrfToken
        },
        body: JSON.stringify({
            serviceName: "Fictional follow-up",
            startsAt: new Date(Date.UTC(
                Number(clinicDateParts.year),
                Number(clinicDateParts.month) - 1,
                Number(clinicDateParts.day),
                11,
                0
            ) - 2 * 60 * 60 * 1000).toISOString(),
            durationMinutes: 30
        })
    });
    assert.equal(secondSlot.response.status, 201);
    const patientLookup = await request("/api/staff/patient-lookup", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: staffCookies.cookie,
            Origin: origin,
            "X-CSRF-Token": staffLogin.body.csrfToken
        },
        body: JSON.stringify({ identifierType: "passport", identifier: emmanuel.identifier })
    });
    assert.equal(patientLookup.response.status, 200);
    const assistedBooking = await request("/api/staff/appointments", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: staffCookies.cookie,
            Origin: origin,
            "X-CSRF-Token": staffLogin.body.csrfToken
        },
        body: JSON.stringify({ patientId: patientLookup.body.patient.id, slotId: secondSlot.body.slotId })
    });
    assert.equal(assistedBooking.response.status, 201);
    const emmanuelOwnAppointments = await request("/api/patient/appointments", { headers: { Cookie: emmanuelCookie } });
    assert.equal(emmanuelOwnAppointments.body.appointments.length, 1);
    assert.equal(emmanuelOwnAppointments.body.appointments[0].service_name, "Fictional follow-up");
    const crossPatientCheckin = await request(`/api/patient/appointments/${bookedAppointment.body.appointmentId}/check-in`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Cookie: emmanuelCookie,
            Origin: origin,
            "X-CSRF-Token": emmanuel.body.csrfToken
        },
        body: JSON.stringify({})
    });
    assert.equal(crossPatientCheckin.response.status, 404);
    const patientCannotViewStaffQueue = await request("/api/staff/queue", { headers: { Cookie: leratoCookie } });
    assert.equal(patientCannotViewStaffQueue.response.status, 401);
    const staffQueue = await request("/api/staff/queue", { headers: { Cookie: staffCookies.cookie } });
    assert.equal(staffQueue.body.queue.length, 1);
    assert.equal(staffQueue.body.queue[0].patient_name, "Lerato Test");

    const updateSummary = await request(`/api/patient/visits/${visit.body.visitId}`, {
        method: "PATCH",
        headers: {
            "Content-Type": "application/json",
            Cookie: leratoCookie,
            Origin: origin,
            "X-CSRF-Token": lerato.body.csrfToken
        },
        body: JSON.stringify({ summary: "Fictional private summary" })
    });
    assert.equal(updateSummary.response.status, 200);

    const patientLogin = await request("/api/patient/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({
            name: "Lerato", surname: "Test", identifierType: "passport",
            identifier: lerato.identifier, language: "af-ZA"
        })
    });
    assert.equal(patientLogin.response.status, 200);
    assert.equal(patientLogin.body.patient.name, "Lerato Test");
    assert.equal(patientLogin.body.patient.language, "af-ZA");
    assert.ok(cookiesFrom(patientLogin.response).headers.some(value => /HttpOnly/i.test(value)));
    const wrongIdentityLogin = await request("/api/patient/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({
            name: "Lerato", surname: "Other", identifierType: "passport",
            identifier: lerato.identifier, language: "af-ZA"
        })
    });
    assert.equal(wrongIdentityLogin.response.status, 401);
    const patientLoginCookies = cookiesFrom(patientLogin.response);
    const loggedInPatient = await request("/api/patient/me", {
        headers: { Cookie: patientLoginCookies.cookie }
    });
    assert.equal(loggedInPatient.response.status, 200);
    assert.equal(loggedInPatient.body.patient.name, "Lerato Test");

    const registrationPage = fs.readFileSync(path.join(publicDir, "registration.html"), "utf8");
    const loginPage = fs.readFileSync(path.join(publicDir, "login.html"), "utf8");
    const loginStyles = fs.readFileSync(path.join(publicDir, "login.css"), "utf8");
    const loginScript = fs.readFileSync(path.join(publicDir, "login.js"), "utf8");
    const registerScript = fs.readFileSync(path.join(publicDir, "register.js"), "utf8");
    assert.match(registrationPage, /id="surname"/);
    assert.match(registrationPage, /id="identifierType"/);
    assert.match(registrationPage, /id="phone"/);
    assert.doesNotMatch(registrationPage, /id="password"/);
    assert.match(registrationPage, /id="otpSection" hidden/);
    assert.doesNotMatch(registerScript, /otpCode|registerResend|challenge|verification code/i);
    assert.match(registrationPage, /SMS verification will be added later/i);
    assert.match(loginPage, /id="name"/);
    assert.match(loginPage, /id="surname"/);
    assert.match(loginPage, /id="identifier"/);
    assert.doesNotMatch(loginPage, /id="password"/);
    assert.doesNotMatch(loginPage, /otpCode|resendCode|one-time sign-in code|SMS code/i);
    assert.match(loginPage, /id="loginSubmit"[^>]*>Login</);
    assert.match(loginScript, /\/api\/patient\/login/);
    assert.doesNotMatch(loginScript, /\/api\/patient\/otp\/verify|otpCode|challenge/);
    assert.match(loginPage, /Care that starts with understanding/);
    assert.match(loginPage, /Enter your details to sign in/);
    assert.doesNotMatch(loginPage, /id="phone"/);
    assert.match(loginStyles, /prefers-reduced-motion:\s*reduce/);
    assert.match(loginStyles, /welcome-panel/);
    assert.match(registrationPage, /<button[^>]*type="submit"[^>]*>Register</);
    assert.match(registerScript, /\/api\/patient\/register/);
    assert.doesNotMatch(registerScript, /otpCode|registerResend|challenge|verification code/i);
    assert.match(appointmentsPage, /Your appointments/);
    assert.match(appointmentsScript, /Confirm these details and check in/);
    assert.match(staffAppointmentsPage, /Publish appointment availability/);
    assert.match(staffAppointmentsPage, /Book for an existing patient/);
    assert.doesNotMatch(appointmentsPage + staffAppointmentsPage, /Sarah Miller|Lerato Test|Emmanuel Test/);
    assert.match(fs.readFileSync(path.join(publicDir, "waitmate.html"), "utf8"), /appointmentBtn\.addEventListener\('click', \(\) => \{\s*window\.location\.href = 'appointments\.html'/);
    console.log("PASS: appointment and restricted staff scheduling screens use live, session-scoped data");
    const invalidSaId = await request("/api/patient/register", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({
            name: "Fictional", surname: "Person", identifierType: "sa_id",
            identifier: "1234567890123", phone: "+27820000002"
        })
    });
    assert.equal(invalidSaId.response.status, 400);

    const logout = await request("/api/patient/logout", {
        method: "POST",
        headers: {
            Cookie: leratoCookie,
            Origin: origin,
            "X-CSRF-Token": lerato.body.csrfToken
        }
    });
    assert.equal(logout.response.status, 200);
    assert.ok(logout.response.headers.getSetCookie().some(value => /Max-Age=0/.test(value)));
    const afterLogout = await request("/api/patient/me", { headers: { Cookie: leratoCookie } });
    assert.equal(afterLogout.response.status, 401);

    const staffCsrfCookie = staffCookies.headers.find(value => value.startsWith("llamacare_csrf=")).split(";")[0];
    const staffLogout = await request("/api/staff/logout", {
        method: "POST",
        headers: {
            Cookie: `${staffCookies.headers.find(value => value.startsWith("llamacare_session=")).split(";")[0]}; ${staffCsrfCookie}`,
            Origin: origin,
            "X-CSRF-Token": staffLogin.body.csrfToken
        }
    });
    assert.equal(staffLogout.response.status, 200);
    const staffAfterLogout = await request("/api/staff/me", { headers: { Cookie: staffCookies.cookie } });
    assert.equal(staffAfterLogout.response.status, 401);

    let rateLimited;
    for (let index = 0; index < 11; index++) {
        rateLimited = await request("/api/not-found", {
            method: "POST",
            headers: { Origin: origin }
        });
    }
    assert.equal(rateLimited.response.status, 429);

    console.log("PASS: public server serves frontend files only and applies security headers");
    console.log("PASS: server sessions use Secure, HttpOnly, SameSite cookies and enforce CSRF/origin checks");
    console.log("PASS: input validation, patient-scoped visits, and rate limiting are enforced");
    console.log("PASS: staff roles come from provisioned accounts and staff logout invalidates the session");
    console.log("PASS: patient logout invalidates the session and expires both cookies");
}

run()
    .catch(error => {
        console.error(error);
        process.exitCode = 1;
    })
    .finally(stopServer);
