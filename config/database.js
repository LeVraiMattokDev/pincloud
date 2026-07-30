require("dotenv").config();
const { Pool } = require("pg");

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
    console.error("[Configuration] DATABASE_URL est manquant. Démarrage interrompu.");
    process.exit(1);
}

const isProduction = process.env.NODE_ENV === "production";
const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(connectionString);

// TLS vers PostgreSQL. `rejectUnauthorized: false` accepte n'importe quel
// certificat : un attaquant en position de MITM sur le lien applicatif <-> base
// peut se faire passer pour la base et lire/altérer tout le trafic SQL (dont les
// hashs de mots de passe et les sessions). On valide donc le certificat par
// défaut ; les hébergeurs à certificat auto-signé peuvent désactiver la
// vérification explicitement via DATABASE_SSL_REJECT_UNAUTHORIZED=false.
const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== "false";

const pool = new Pool({
    connectionString,
    ssl: isProduction && !isLocal ? { rejectUnauthorized } : false,
    max: parseInt(process.env.DATABASE_POOL_MAX, 10) || 10,
    // Sans timeouts, une base injoignable ou une requête bloquée immobilise les
    // connexions du pool jusqu'à épuisement : l'application ne répond plus.
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
    statement_timeout: 30000,
});

// Erreur sur un client inactif (coupure réseau, redémarrage de la base).
// L'ancien process.exit(-1) transformait le moindre incident réseau en arrêt
// complet du service : le pool sait remplacer un client mort, on se contente
// de journaliser.
pool.on("error", (err) => {
    console.error("Unexpected PostgreSQL error", err);
});

module.exports = {
    pool,
    query: (text, params) => pool.query(text, params),
};
