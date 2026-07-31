const crypto = require("crypto");
const { pool, query } = require("../config/database");

// Jetons à usage unique : vérification d'adresse e-mail et réinitialisation de
// mot de passe.
//
// Deux principes structurent ce module :
//   1. Le jeton en clair n'existe qu'en mémoire, le temps de construire l'URL
//      envoyée par e-mail. La base ne contient que son SHA-256 : une fuite de
//      la base (dump, sauvegarde, injection en lecture) ne permet donc pas de
//      prendre la main sur un compte. Même raisonnement que pour un mot de
//      passe — à la différence qu'un jeton aléatoire de 256 bits n'a pas besoin
//      d'un hash lent type bcrypt, il n'est pas devinable.
//   2. Un jeton est consommé (supprimé) dans une transaction : deux requêtes
//      simultanées ne peuvent pas l'utiliser toutes les deux.

const VERIFICATION_TABLE = "email_verification_tokens";
const RESET_TABLE = "password_reset_tokens";

const VERIFICATION_TTL_SECONDS = 24 * 60 * 60; // 24 heures
const RESET_TTL_SECONDS = 60 * 60; // 1 heure

// 32 octets aléatoires = 64 caractères hexadécimaux.
const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

function generateToken() {
    return crypto.randomBytes(32).toString("hex");
}

function hashToken(token) {
    return crypto.createHash("sha256").update(String(token), "utf8").digest("hex");
}

// Purge d'opportunité : évite d'accumuler indéfiniment des jetons morts sans
// imposer une tâche planifiée. Best-effort, un échec ne doit jamais empêcher
// l'émission d'un nouveau jeton.
async function purgeExpired(table) {
    try {
        await query(`DELETE FROM ${table} WHERE expires_at < NOW()`);
    } catch (err) {
        console.error(`[Verification] Purge de ${table} impossible :`, err.message);
    }
}

async function createToken(table, userId, ttlSeconds) {
    await purgeExpired(table);

    // Un seul jeton valable à la fois par utilisateur : demander un nouveau
    // lien invalide le précédent, sinon un lien intercepté resterait utilisable
    // jusqu'à son expiration naturelle.
    await query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);

    const token = generateToken();
    await query(
        `INSERT INTO ${table} (user_id, token_hash, expires_at)
         VALUES ($1, $2, NOW() + make_interval(secs => $3))`,
        [userId, hashToken(token), ttlSeconds]
    );
    return token;
}

// Renvoie { ok: true, userId } ou { ok: false, reason: "invalid" | "expired" }.
// Le jeton est supprimé dans tous les cas où il existait : usage unique, et un
// jeton expiré n'a aucune raison de rester en base.
async function consumeToken(table, token) {
    if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
        return { ok: false, reason: "invalid" };
    }

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await client.query(
            `SELECT id, user_id, expires_at > NOW() AS still_valid
             FROM ${table} WHERE token_hash = $1 FOR UPDATE`,
            [hashToken(token)]
        );

        if (result.rows.length === 0) {
            await client.query("ROLLBACK");
            return { ok: false, reason: "invalid" };
        }

        const row = result.rows[0];
        await client.query(`DELETE FROM ${table} WHERE id = $1`, [row.id]);
        await client.query("COMMIT");

        if (!row.still_valid) return { ok: false, reason: "expired" };
        return { ok: true, userId: row.user_id };
    } catch (err) {
        try {
            await client.query("ROLLBACK");
        } catch (rollbackErr) {
            console.error("[Verification] Rollback impossible :", rollbackErr.message);
        }
        throw err;
    } finally {
        client.release();
    }
}

// Lecture sans consommation : sert à afficher le formulaire de nouveau mot de
// passe sans brûler le jeton (le formulaire peut être resoumis après une erreur
// de saisie).
async function peekToken(table, token) {
    if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) {
        return { ok: false, reason: "invalid" };
    }

    const result = await query(
        `SELECT user_id, expires_at > NOW() AS still_valid
         FROM ${table} WHERE token_hash = $1`,
        [hashToken(token)]
    );

    if (result.rows.length === 0) return { ok: false, reason: "invalid" };
    if (!result.rows[0].still_valid) return { ok: false, reason: "expired" };
    return { ok: true, userId: result.rows[0].user_id };
}

// ---------------------- Vérification d'adresse ----------------------

function createVerificationToken(userId) {
    return createToken(VERIFICATION_TABLE, userId, VERIFICATION_TTL_SECONDS);
}

function consumeVerificationToken(token) {
    return consumeToken(VERIFICATION_TABLE, token);
}

// Retire les jetons de vérification d'un utilisateur sans en consommer un :
// utilisé quand le compte est finalement marqué vérifié par un autre chemin
// (envoi d'e-mail indisponible).
async function clearVerificationTokens(userId) {
    await query(`DELETE FROM ${VERIFICATION_TABLE} WHERE user_id = $1`, [userId]);
}

async function markVerified(userId) {
    const result = await query(
        `UPDATE users SET email_verified_at = NOW()
         WHERE id = $1 AND email_verified_at IS NULL
         RETURNING id`,
        [userId]
    );
    return result.rowCount > 0;
}

function isVerified(user) {
    return Boolean(user && user.email_verified_at);
}

// ---------------------- Réinitialisation ----------------------

function createResetToken(userId) {
    return createToken(RESET_TABLE, userId, RESET_TTL_SECONDS);
}

function consumeResetToken(token) {
    return consumeToken(RESET_TABLE, token);
}

function peekResetToken(token) {
    return peekToken(RESET_TABLE, token);
}

module.exports = {
    VERIFICATION_TTL_SECONDS,
    RESET_TTL_SECONDS,
    hashToken,
    createVerificationToken,
    consumeVerificationToken,
    clearVerificationTokens,
    markVerified,
    isVerified,
    createResetToken,
    consumeResetToken,
    peekResetToken,
};
