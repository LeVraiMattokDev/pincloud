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
    // Anti-rejeu des webhooks Stripe. Ce fichier existait depuis l'audit mais
    // devait être lancé à la main : tant que la table manquait,
    // claimStripeEvent() se contentait d'un avertissement et laissait passer
    // l'événement. Un webhook rejoué pouvait donc déclencher un double
    // déploiement ou un double crédit. Enregistré ici, l'oubli n'est plus
    // possible.
    "add-stripe-event-idempotency.sql",
    "add-monitoring.sql",
    "add-auto-renewal.sql",
    "add-two-factor.sql",
    // Compteur de numérotation par journée. Le suffixe des numéros de facture
    // était dérivé d'un COUNT(*) sur une colonne UNIQUE : collisions sous
    // concurrence, et blocage total de la facturation jusqu'à minuit dès qu'une
    // facture du jour était supprimée.
    "fix-invoice-numbering.sql",
    // Adresse de connexion et notification de déploiement différée.
    "add-deployment-notification.sql",
];

async function runMigrations() {
    for (const file of MIGRATIONS) {
        const sql = fs.readFileSync(path.join(__dirname, "..", "db", file), "utf-8");
        await query(sql);
    }
    return MIGRATIONS.length;
}

module.exports = { runMigrations, MIGRATIONS };
