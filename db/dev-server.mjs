import EmbeddedPostgres from "embedded-postgres";
import fs from "fs";
import path from "path";
import { spawn } from "child_process";

const DATA_DIR = path.resolve("data/db");

async function waitForPostgres(pg, retries = 30) {
    for (let i = 0; i < retries; i++) {
        try {
            const client = pg.getPgClient();
            await client.connect();
            await client.query("SELECT 1");
            await client.end();
            return;
        } catch (e) {
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
    }
    throw new Error("PostgreSQL n'a pas démarré à temps");
}

async function main() {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    const pg = new EmbeddedPostgres({
        databaseDir: DATA_DIR,
        user: "pincloud_user",
        password: "pincloud_password",
        port: 5433,
        persistent: true,
        authMethod: "scram-sha-256",
    });

    const isInitialised = fs.existsSync(path.join(DATA_DIR, "PG_VERSION"));
    if (!isInitialised) {
        console.log("Initialisation de PostgreSQL...");
        await pg.initialise();
    }

    console.log("Démarrage de PostgreSQL...");
    await pg.start();

    try {
        await pg.createDatabase("pincloud_db");
    } catch (e) {
        if (!e.message || !e.message.includes("already exists")) {
            console.warn("Note:", e.message);
        }
    }

    await waitForPostgres(pg);
    console.log("PostgreSQL prêt sur le port 5433");

    process.env.DATABASE_URL = "postgresql://pincloud_user:pincloud_password@localhost:5433/pincloud_db";

    const server = spawn("node", ["--watch", "server.js"], {
        stdio: "inherit",
        env: process.env,
    });

    const shutdown = async () => {
        console.log("\nArrêt du serveur et de PostgreSQL...");
        server.kill("SIGTERM");
        try {
            await pg.stop();
        } catch (e) {
            // ignore
        }
        process.exit(0);
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    server.on("exit", async (code) => {
        console.log("Serveur arrêté.");
        try {
            await pg.stop();
        } catch (e) {
            // ignore
        }
        process.exit(code || 0);
    });
}

main().catch((err) => {
    console.error("Erreur", err);
    process.exit(1);
});
