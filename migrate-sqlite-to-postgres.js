"use strict";

const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { Pool } = require("pg");

const tables = {
    patients: [
        "id", "name", "age", "gender", "id_number", "phone", "language", "created_at",
        "email", "password_salt", "password_hash", "role", "status", "password_iterations",
        "date_of_birth", "location"
    ],
    staff_accounts: [
        "id", "email", "name", "password_salt", "password_hash", "role", "active",
        "created_at", "password_iterations"
    ],
    patient_visits: [
        "id", "patient_id", "visit_type", "symptom_description", "duration", "worsening",
        "pain_severity", "medication", "allergies", "chronic_conditions", "language",
        "status", "submitted_at", "assigned_nurse_id", "assigned_doctor_id", "summary"
    ],
    clinical_assessments: [
        "id", "visit_id", "nurse_id", "assessment", "priority", "status", "created_at"
    ],
    audit_logs: [
        "id", "actor_type", "actor_id", "action", "target_type", "target_id", "created_at"
    ],
    surgery_bookings: [
        "id", "patient_id", "procedure_name", "surgery_iso", "doctor_name", "status", "created_at"
    ],
    waitmate_records: [
        "id", "patient_id", "reason", "duration", "severity", "actions_taken", "medication",
        "food_taken", "symptoms", "deteriorating", "special_attention", "timestamp"
    ],
    doctor_summaries: [
        "id", "patient_id", "waitmate_id", "summary_text", "risks", "preparation_status",
        "ai_keywords", "generated_pdf_path", "timestamp"
    ],
    recovery_surveys: ["id", "patient_id", "answers", "submitted_at"]
};

function quoteIdentifier(identifier) {
    if (!/^[a-z_]+$/.test(identifier)) throw new Error("Invalid migration column.");
    return `"${identifier}"`;
}

async function main() {
    const sqlitePath = process.env.LLAMACARE_DB ||
        path.join(__dirname, "..", "private", "data", "llamacare.sqlite");
    if (!fs.existsSync(sqlitePath)) throw new Error(`SQLite source file not found: ${sqlitePath}`);
    if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL before running the migration preview.");
    const apply = process.argv.includes("--apply");
    const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
    const postgres = new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: { rejectUnauthorized: true },
        max: 1,
        connectionTimeoutMillis: 5000
    });

    try {
        const client = await postgres.connect();
        try {
            const availableTables = new Set(sqlite.prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            ).all().map(row => row.name));
            const migrationPlan = [];
            for (const [table, requestedColumns] of Object.entries(tables)) {
                if (!availableTables.has(table)) continue;
                const availableColumns = new Set(
                    sqlite.prepare(`PRAGMA table_info("${table}")`).all().map(row => row.name)
                );
                const columns = requestedColumns.filter(column => availableColumns.has(column));
                const count = sqlite.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count;
                migrationPlan.push({ table, columns, count });
                console.log(`${table}: ${count} rows available for copy.`);
            }

            if (!apply) {
                console.log("Dry run only. Existing SQLite records remain untouched; pass --apply to copy rows.");
                return;
            }

            await client.query("BEGIN");
            for (const item of migrationPlan) {
                if (!item.count || !item.columns.length) continue;
                const columnsSql = item.columns.map(quoteIdentifier).join(", ");
                const placeholders = item.columns.map((_, index) => `$${index + 1}`).join(", ");
                const insert = `INSERT INTO "${item.table}" (${columnsSql}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
                const select = sqlite.prepare(`SELECT ${columnsSql} FROM "${item.table}"`);
                for (const row of select.iterate()) {
                    await client.query(insert, item.columns.map(column => row[column]));
                }
            }
            if (availableTables.has("patients")) {
                await client.query(`
                    SELECT setval(
                        pg_get_serial_sequence('patients', 'id'),
                        COALESCE((SELECT MAX(id) FROM patients), 1),
                        EXISTS (SELECT 1 FROM patients)
                    )
                `);
            }
            await client.query("COMMIT");
            console.log("Copy completed in one transaction. The original SQLite file was not modified.");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
    } finally {
        sqlite.close();
        await postgres.end();
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
