const { query, pool } = require("../config/database");
const { getCurrency } = require("./currency");

function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}${month}${day}`;
}

function addDays(date, days) {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
}

async function generateInvoiceNumber(date = new Date()) {
    const datePrefix = `INV-${formatDate(date)}-`;
    const startOfDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const endOfDay = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);

    const result = await query(
        `SELECT COUNT(*) AS count FROM invoices
         WHERE created_at >= $1 AND created_at < $2`,
        [startOfDay, endOfDay]
    );

    const count = parseInt(result.rows[0].count, 10) + 1;
    const suffix = String(count).padStart(4, "0");
    return `${datePrefix}${suffix}`;
}

async function createInvoice({ userId, serverId = null, amount, currency = null, description = "", items = [], dueDays = 14, pendingDeployment = null }) {
    if (!userId || amount === undefined || amount === null) {
        throw new Error("userId et amount sont requis pour créer une facture.");
    }

    // Le défaut était « CHF » en dur, alors que la boutique peut tourner en EUR.
    // Stripe encaisse dans la devise de la facture : un appelant qui oublie ce
    // champ ferait facturer une devise différente de celle affichée au client.
    const resolvedCurrency = currency || (await getCurrency());

    const invoiceNumber = await generateInvoiceNumber();
    const dueDate = addDays(new Date(), dueDays);
    const itemsJson = JSON.stringify(items);
    const pendingDeploymentValue = pendingDeployment || null;

    const result = await query(
        `INSERT INTO invoices (
            user_id, server_id, invoice_number, amount, currency, status,
            description, items, due_date, paid_at, created_at, pending_deployment
        ) VALUES ($1, $2, $3, $4, $5, 'unpaid', $6, $7, $8, NULL, NOW(), $9)
        RETURNING *`,
        [userId, serverId, invoiceNumber, amount, resolvedCurrency, description, itemsJson, dueDate, pendingDeploymentValue]
    );

    console.log("[createInvoice] Created invoice with pending_deployment:", result.rows[0].pending_deployment);
    return result.rows[0];
}

async function getInvoiceById(id) {
    const result = await query(
        `SELECT i.*, u.name AS user_name, u.email AS user_email
         FROM invoices i
         JOIN users u ON u.id = i.user_id
         WHERE i.id = $1`,
        [id]
    );
    return result.rows[0] || null;
}

async function getInvoiceByServerId(serverId) {
    const result = await query(
        `SELECT * FROM invoices WHERE server_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [serverId]
    );
    return result.rows[0] || null;
}

async function getInvoicesByUser(userId) {
    const result = await query(
        `SELECT * FROM invoices WHERE user_id = $1 ORDER BY created_at DESC`,
        [userId]
    );
    return result.rows;
}

async function getAllInvoices() {
    const result = await query(
        `SELECT i.*, u.name AS user_name, u.email AS user_email
         FROM invoices i
         JOIN users u ON u.id = i.user_id
         ORDER BY i.created_at DESC`
    );
    return result.rows;
}

async function markInvoicePaid(id) {
    const result = await query(
        `UPDATE invoices SET status = 'paid', paid_at = NOW() WHERE id = $1 AND status = 'unpaid' RETURNING *`,
        [id]
    );
    return result.rows[0] || null;
}

async function cancelInvoice(id) {
    const result = await query(
        `UPDATE invoices SET status = 'cancelled' WHERE id = $1 AND status = 'unpaid' RETURNING *`,
        [id]
    );
    return result.rows[0] || null;
}

// Réclame (atomiquement) les données de déploiement en attente d'une facture.
// Seul le premier appelant (webhook ou page success) reçoit les données ;
// les suivants obtiennent null, ce qui évite un double déploiement.
async function claimPendingDeployment(id) {
    // Récupère la valeur AVANT de la mettre à NULL pour éviter les doubles déploiements
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const select = await client.query(
            "SELECT pending_deployment FROM invoices WHERE id = $1 AND server_id IS NULL AND pending_deployment IS NOT NULL FOR UPDATE",
            [id]
        );
        if (select.rows.length === 0) {
            await client.query("ROLLBACK");
            return null;
        }
        const pending = select.rows[0].pending_deployment;
        await client.query(
            "UPDATE invoices SET pending_deployment = NULL WHERE id = $1",
            [id]
        );
        await client.query("COMMIT");
        return pending;
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

// Restaure les données de déploiement si la création du serveur a échoué
async function restorePendingDeployment(id, pendingDeployment) {
    await query(
        `UPDATE invoices SET pending_deployment = $2
         WHERE id = $1 AND server_id IS NULL`,
        [id, JSON.stringify(pendingDeployment)]
    );
}

// Lie une facture au serveur créé après paiement
async function setInvoiceServer(id, serverId) {
    const result = await query(
        `UPDATE invoices SET server_id = $2 WHERE id = $1 RETURNING *`,
        [id, serverId]
    );
    return result.rows[0] || null;
}

// --- Idempotence des événements Stripe ---
// Enregistre l'événement pour garantir qu'il n'est traité qu'une seule fois.
// Retourne true si l'événement est nouveau (à traiter), false s'il a déjà été traité.
// Si la table n'existe pas encore (migration db/add-stripe-event-idempotency.sql
// non appliquée), on n'empêche pas le traitement mais on prévient dans les logs.
async function claimStripeEvent(eventId, eventType) {
    if (!eventId) return true;
    try {
        const result = await query(
            `INSERT INTO stripe_events (id, type) VALUES ($1, $2)
             ON CONFLICT (id) DO NOTHING
             RETURNING id`,
            [String(eventId), String(eventType || "")]
        );
        return result.rowCount > 0;
    } catch (err) {
        if (err && err.code === "42P01") {
            console.warn(
                "[Stripe] Table stripe_events absente : protection anti-rejeu inactive. " +
                "Applique la migration db/add-stripe-event-idempotency.sql."
            );
            return true;
        }
        throw err;
    }
}

// Libère un événement réclamé dont le traitement a échoué, afin que la
// nouvelle tentative de Stripe puisse être traitée normalement.
async function releaseStripeEvent(eventId) {
    if (!eventId) return;
    try {
        await query("DELETE FROM stripe_events WHERE id = $1", [String(eventId)]);
    } catch (err) {
        if (!err || err.code !== "42P01") {
            console.error("[Stripe] Impossible de libérer l'événement :", err.message);
        }
    }
}

async function getActivePromoCode(code, offerSlug = null) {
    if (!code) return null;
    const result = await query(
        `SELECT * FROM promo_codes
         WHERE UPPER(code) = UPPER($1)
           AND active = true
           AND (valid_from IS NULL OR valid_from <= NOW())
           AND (valid_to IS NULL OR valid_to >= NOW())
           AND (max_uses IS NULL OR used_count < max_uses)
           AND (applicable_offer_slug IS NULL OR applicable_offer_slug = $2)`,
        [code.trim(), offerSlug]
    );
    return result.rows[0] || null;
}

// L'incrémentation revalide les conditions dans la requête elle-même : la
// validation par getActivePromoCode() a lieu avant le tunnel de paiement, donc
// N commandes concurrentes pouvaient toutes valider le même code à usage unique
// et dépasser max_uses. Renvoie null si le code a été épuisé entre-temps.
async function incrementPromoUsage(code) {
    const result = await query(
        `UPDATE promo_codes SET used_count = used_count + 1
         WHERE UPPER(code) = UPPER($1)
           AND active = true
           AND (valid_from IS NULL OR valid_from <= NOW())
           AND (valid_to IS NULL OR valid_to >= NOW())
           AND (max_uses IS NULL OR used_count < max_uses)
         RETURNING *`,
        [code.trim()]
    );
    if (result.rows.length === 0) {
        console.warn(`[Billing] Code promo "${code.trim()}" épuisé ou expiré au moment de l'incrémentation.`);
        return null;
    }
    return result.rows[0];
}

module.exports = {
    createInvoice,
    getInvoiceById,
    getInvoiceByServerId,
    getInvoicesByUser,
    getAllInvoices,
    markInvoicePaid,
    cancelInvoice,
    getActivePromoCode,
    incrementPromoUsage,
    claimStripeEvent,
    releaseStripeEvent,
    claimPendingDeployment,
    restorePendingDeployment,
    setInvoiceServer,
};
