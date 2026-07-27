import EmbeddedPostgres from "embedded-postgres";
import fs from "fs";
import path from "path";

const DATA_DIR = path.resolve("data/db");

async function start() {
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
        await pg.initialise();
    }
    await pg.start();
    try {
        await pg.createDatabase("pincloud_db");
    } catch (e) {
        // Database may already exist
        if (!e.message || !e.message.includes("already exists")) {
            console.warn("Note:", e.message);
        }
    }

    console.log("PostgreSQL démarré sur le port 5433");
    console.log("DATABASE_URL=postgresql://pincloud_user:pincloud_password@localhost:5433/pincloud_db");
    console.log("Appuie sur Ctrl+C pour arrêter.");

    // Graceful shutdown
    const shutdown = async () => {
        console.log("\nArrêt de PostgreSQL...");
        try {
            await pg.stop();
        } catch (e) {
            // ignore
        }
        process.exit(0);
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    // Keep process alive
    setInterval(() => {}, 1 << 30);
}

start().catch((err) => {
    console.error("Erreur au démarrage de PostgreSQL", err);
    process.exit(1);
});
