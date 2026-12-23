"use strict";

const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

async function main() {
    if (!process.env.DATABASE_URL) {
        throw new Error("Set DATABASE_URL to the managed PostgreSQL connection string before migrating.");
    }

    const pool = new Pool({
        connectionString: process.env.DATABASE_URL,
        ssl: { rejectUnauthorized: true },
        max: 1,
        connectionTimeoutMillis: 5000
    });

    try {
        const client = await pool.connect();
        try {
            await client.query("BEGIN");
            await client.query(`
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    version TEXT PRIMARY KEY,
                    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `);
            const migrations = fs.readdirSync(path.join(__dirname, "..", "migrations"))
                .filter(name => /^\d+_[a-z0-9_-]+\.sql$/i.test(name))
                .sort();
            const applied = await client.query("SELECT version FROM schema_migrations");
            const appliedVersions = new Set(applied.rows.map(row => row.version));
            const pending = migrations.filter(name => !appliedVersions.has(name.replace(/\.sql$/i, "")));
            for (const filename of pending) {
                const version = filename.replace(/\.sql$/i, "");
                const sql = fs.readFileSync(path.join(__dirname, "..", "migrations", filename), "utf8");
                await client.query(sql);
                await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [version]);
                console.log(`Applied migration ${version}. No existing rows were deleted.`);
            }
            await client.query("COMMIT");
            if (!pending.length) console.log("All database migrations are already applied.");
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
    } finally {
        await pool.end();
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
