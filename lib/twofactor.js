// Double authentification par TOTP (RFC 6238).
//
// Le secret n'est jamais stocké en clair : chiffré en AES-256-GCM avec une clé
// dérivée de SESSION_SECRET. Une fuite de la base ne suffit donc pas à générer
// les codes — ce qui est exactement le scénario où la double authentification
// doit tenir.
//
// Les codes de secours sont hachés en SHA-256 et consommés une seule fois, dans
// une transaction. Ils sont l'unique issue quand le téléphone est perdu : sans
// eux, activer le 2FA serait une façon élégante de se verrouiller dehors.

const crypto = require("crypto");
const { authenticator } = require("otplib");
const QRCode = require("qrcode");
const { query, pool } = require("../config/database");

const ISSUER = "PinCloud";

// Fenêtre de tolérance : un cran avant et après, soit ±30 secondes. Au-delà, on
// allonge la durée pendant laquelle un code intercepté reste utilisable.
authenticator.options = { window: 1 };

// --- Chiffrement du secret ---------------------------------------------------
// La clé est dérivée de SESSION_SECRET, déjà obligatoire et déjà contrôlé
// contre les valeurs faibles connues au démarrage (voir server.js). Un sel
// fixe et distinct évite qu'elle serve à autre chose.
function encryptionKey() {
    const secret = process.env.TOTP_ENCRYPTION_KEY || process.env.SESSION_SECRET;
    if (!secret) {
        throw new Error("SESSION_SECRET est requis pour chiffrer les secrets de double authentification.");
    }
    return crypto.scryptSync(secret, "pincloud-totp-v1", 32);
}

function encryptSecret(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    // v1 préfixe le format : si l'algorithme change un jour, on saura relire
    // l'ancien plutôt que de casser tous les comptes.
    return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

function decryptSecret(stored) {
    if (!stored) return null;
    const parts = String(stored).split(":");
    if (parts.length !== 4 || parts[0] !== "v1") return null;
    try {
        const decipher = crypto.createDecipheriv(
            "aes-256-gcm",
            encryptionKey(),
            Buffer.from(parts[1], "base64")
        );
        decipher.setAuthTag(Buffer.from(parts[2], "base64"));
        return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64")), decipher.final()]).toString("utf8");
    } catch (err) {
        // Clé changée, ou donnée altérée : on ne peut pas valider de code.
        console.error("[2FA] Déchiffrement du secret impossible :", err.message);
        return null;
    }
}

// --- Activation --------------------------------------------------------------

// Prépare un secret et son QR code. Rien n'est activé à ce stade : le secret
// est enregistré mais totp_enabled reste faux tant que l'utilisateur n'a pas
// prouvé qu'il sait générer un code.
async function beginSetup(user) {
    const secret = authenticator.generateSecret();
    const label = `${ISSUER}:${user.email}`;
    const uri = authenticator.keyuri(user.email, ISSUER, secret);

    await query(
        "UPDATE users SET totp_secret = $2, totp_enabled = false, totp_confirmed_at = NULL WHERE id = $1",
        [user.id, encryptSecret(secret)]
    );

    // Le QR est une image en data: URI, générée côté serveur : aucune requête
    // vers un service tiers, ce qui enverrait le secret à un inconnu.
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240 });
    return { secret, uri, qr, label };
}

function verifyCode(secret, token) {
    if (!secret || !token) return false;
    const clean = String(token).replace(/\s+/g, "");
    if (!/^\d{6}$/.test(clean)) return false;
    try {
        return authenticator.verify({ token: clean, secret });
    } catch (err) {
        return false;
    }
}

async function verifyUserCode(user, token) {
    const secret = decryptSecret(user && user.totp_secret);
    if (!secret) return false;
    return verifyCode(secret, token);
}

// Confirme l'activation : exige un code valide, puis génère les codes de
// secours. Ceux-ci sont renvoyés une seule fois, en clair.
async function confirmSetup(user, token) {
    const secret = decryptSecret(user.totp_secret);
    if (!secret) return { ok: false, reason: "no_secret" };
    if (!verifyCode(secret, token)) return { ok: false, reason: "invalid_code" };

    const codes = await regenerateRecoveryCodes(user.id, { activate: true });
    return { ok: true, recoveryCodes: codes };
}

async function disable(userId) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query(
            "UPDATE users SET totp_secret = NULL, totp_enabled = false, totp_confirmed_at = NULL WHERE id = $1",
            [userId]
        );
        await client.query("DELETE FROM user_recovery_codes WHERE user_id = $1", [userId]);
        await client.query("COMMIT");
        return true;
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

// --- Codes de secours --------------------------------------------------------

const RECOVERY_CODE_COUNT = 10;

function generateRecoveryCode() {
    // 10 caractères base32 sans voyelles ni caractères ambigus : lisibles à la
    // main, sans confusion 0/O ni 1/I/l.
    const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
    const bytes = crypto.randomBytes(10);
    let out = "";
    for (let i = 0; i < 10; i++) out += alphabet[bytes[i] % alphabet.length];
    return `${out.slice(0, 5)}-${out.slice(5)}`;
}

function hashRecoveryCode(code) {
    return crypto.createHash("sha256").update(String(code).toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("hex");
}

// Remplace le jeu complet. Les anciens codes sont supprimés : en régénérer
// laisserait sinon deux jeux valides en circulation.
async function regenerateRecoveryCodes(userId, { activate = false } = {}) {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("DELETE FROM user_recovery_codes WHERE user_id = $1", [userId]);
        for (const code of codes) {
            await client.query(
                "INSERT INTO user_recovery_codes (user_id, code_hash) VALUES ($1, $2) ON CONFLICT DO NOTHING",
                [userId, hashRecoveryCode(code)]
            );
        }
        if (activate) {
            await client.query(
                "UPDATE users SET totp_enabled = true, totp_confirmed_at = NOW() WHERE id = $1",
                [userId]
            );
        }
        await client.query("COMMIT");
        return codes;
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

// Consomme un code de secours. La clause `used_at IS NULL` dans l'UPDATE rend
// la consommation atomique : deux requêtes simultanées avec le même code n'en
// valident qu'une.
async function consumeRecoveryCode(userId, code) {
    const clean = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (clean.length !== 10) return false;

    const result = await query(
        `UPDATE user_recovery_codes SET used_at = NOW()
         WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
         RETURNING id`,
        [userId, hashRecoveryCode(clean)]
    );
    return result.rowCount > 0;
}

async function countUnusedRecoveryCodes(userId) {
    const result = await query(
        "SELECT COUNT(*)::int AS n FROM user_recovery_codes WHERE user_id = $1 AND used_at IS NULL",
        [userId]
    );
    return result.rows[0].n;
}

function isEnabled(user) {
    return Boolean(user && user.totp_enabled);
}

module.exports = {
    ISSUER,
    RECOVERY_CODE_COUNT,
    encryptSecret,
    decryptSecret,
    beginSetup,
    confirmSetup,
    verifyCode,
    verifyUserCode,
    disable,
    regenerateRecoveryCodes,
    consumeRecoveryCode,
    countUnusedRecoveryCodes,
    hashRecoveryCode,
    isEnabled,
};
