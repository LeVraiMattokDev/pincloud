// Jetons d'API personnels.
//
// Un jeton s'authentifie comme son propriétaire sur /api (en-tête
// `Authorization: Bearer <jeton>`). Il ne donne pas plus de droits que le
// compte : l'autorisation reste portée par getServerAccess et les vérifications
// d'API existantes.
//
// Le jeton en clair n'est montré QU'UNE FOIS, à la création. La base ne
// conserve que son SHA-256 : ni un dump, ni un accès en lecture à la table ne
// permettent de reconstituer un jeton utilisable.
const crypto = require("crypto");
const { query } = require("../config/database");

const TOKEN_BYTES = 24; // 48 caractères hex, ~192 bits d'entropie
const PREFIX = "pcl_";
const MAX_TOKENS_PER_USER = 20;

function hashToken(token) {
    return crypto.createHash("sha256").update(token, "utf8").digest("hex");
}

// Génère un jeton, l'enregistre (haché) et renvoie le jeton EN CLAIR une seule
// fois. Le format est `pcl_` + hex : le préfixe aide à le reconnaître dans un
// fichier de config et à le filtrer d'un log.
async function createToken(userId, name) {
    const cleanName = String(name || "").trim().slice(0, 100) || "Jeton API";

    // Plafond par compte : un jeton fuité se révoque, mais on évite qu'un
    // compte compromis en crée des milliers.
    const count = await query(
        "SELECT COUNT(*)::int AS n FROM api_tokens WHERE user_id = $1 AND revoked_at IS NULL",
        [userId]
    );
    if (count.rows[0].n >= MAX_TOKENS_PER_USER) {
        return { ok: false, reason: "too_many" };
    }

    const secret = crypto.randomBytes(TOKEN_BYTES).toString("hex");
    const token = `${PREFIX}${secret}`;
    const tokenHash = hashToken(token);
    // Préfixe affiché : `pcl_` + 6 caractères. Assez pour reconnaître un jeton,
    // trop peu pour aider à le deviner.
    const tokenPrefix = token.slice(0, PREFIX.length + 6);

    const result = await query(
        `INSERT INTO api_tokens (user_id, name, token_prefix, token_hash)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, token_prefix, created_at`,
        [userId, cleanName, tokenPrefix, tokenHash]
    );

    return { ok: true, token, record: result.rows[0] };
}

// Résout un jeton en son propriétaire, ou null. Met à jour last_used_at au
// passage (utile pour repérer un jeton dormant à révoquer).
//
// Comparaison par hash indexé : pas de balayage, et rien de secret ne transite
// en clair vers la base au-delà du hash.
async function resolveToken(token) {
    if (typeof token !== "string" || !token.startsWith(PREFIX)) return null;
    const tokenHash = hashToken(token);
    const result = await query(
        `UPDATE api_tokens
         SET last_used_at = NOW()
         WHERE token_hash = $1 AND revoked_at IS NULL
         RETURNING user_id, id`,
        [tokenHash]
    );
    if (result.rowCount === 0) return null;
    return { userId: result.rows[0].user_id, tokenId: result.rows[0].id };
}

async function listTokens(userId) {
    const result = await query(
        `SELECT id, name, token_prefix, last_used_at, created_at, revoked_at
         FROM api_tokens
         WHERE user_id = $1
         ORDER BY (revoked_at IS NULL) DESC, created_at DESC`,
        [userId]
    );
    return result.rows;
}

// Révoque un jeton du propriétaire. La contrainte user_id empêche de révoquer
// le jeton d'autrui. Idempotent : révoquer un jeton déjà révoqué ne fait rien.
async function revokeToken(userId, tokenId) {
    const result = await query(
        `UPDATE api_tokens SET revoked_at = NOW()
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
         RETURNING id`,
        [tokenId, userId]
    );
    return result.rowCount > 0;
}

// Extrait le jeton d'un en-tête Authorization: Bearer.
function tokenFromRequest(req) {
    const header = req.headers && req.headers.authorization;
    if (typeof header !== "string") return null;
    const m = header.match(/^Bearer\s+(\S+)$/i);
    return m ? m[1] : null;
}

module.exports = {
    createToken,
    resolveToken,
    listTokens,
    revokeToken,
    tokenFromRequest,
    MAX_TOKENS_PER_USER,
};
