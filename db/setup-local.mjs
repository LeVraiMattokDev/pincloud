import EmbeddedPostgres from "embedded-postgres";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const DATA_DIR = path.resolve("data/db");

async function setup() {
    if (fs.existsSync(DATA_DIR)) {
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });

    const pg = new EmbeddedPostgres({
        databaseDir: DATA_DIR,
        user: "pincloud_user",
        password: "pincloud_password",
        port: 5433,
        persistent: true,
        authMethod: "scram-sha-256",
    });

    await pg.initialise();
    await pg.start();
    await pg.createDatabase("pincloud_db");

    console.log("PostgreSQL démarré sur le port 5433");

    // Run init.sql and seed
    process.env.DATABASE_URL = "postgresql://pincloud_user:pincloud_password@localhost:5433/pincloud_db";

    console.log("Création des tables...");
    execSync("node db/run-sql.js db/init.sql", { stdio: "inherit" });

    console.log("Injection des données...");
    execSync("node db/seed.js", { stdio: "inherit" });

    await pg.stop();
    console.log("\nBase de données initialisée. Tu peux maintenant lancer :");
    console.log("  npm run db:start");
    console.log("  npm run dev");
}

setup().catch((err) => {
    console.error("Erreur lors de l'initialisation", err);
    process.exit(1);
});
