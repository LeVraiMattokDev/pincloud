const fs = require("fs");
const path = require("path");
const { query } = require("../config/database");

// Migrations de schéma appliquées au démarrage du serveur.
//
// Uniquement des fichiers ADDITIFS et IDEMPOTENTS (ADD COLUMN IF NOT EXISTS,
// CREATE INDEX IF NOT EXISTS...) : ils sont rejoués à chaque démarrage.
// N'ajoute jamais db/init.sql ici, il commence par des DROP TABLE.
const MIGRATIONS = [
    "add-server-expiry.sql",
    "add-server-collaborators.sql",
    "fix-sovereignty-location.sql",
    "add-email-templates.sql",
    "add-email-verification.sql",
    "add-password-reset.sql",
    "add-ticket-signatures.sql",
    "add-referral-credits.sql",
];

async function runMigrations() {
    for (const file of MIGRATIONS) {
        const sql = fs.readFileSync(path.join(__dirname, "..", "db", file), "utf-8");
        await query(sql);
    }
    return MIGRATIONS.length;
}

module.exports = { runMigrations, MIGRATIONS };
