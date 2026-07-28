const { query, pool } = require("../config/database");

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

async function createInvoice({ userId, serverId = null, amount, currency = "CHF", description = "", items = [], dueDays = 14, pendingDeployment = null }) {
    if (!userId || amount === undefined || amount === null) {
        throw new Error("userId et amount sont requis pour créer une facture.");
    }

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
        [userId, serverId, invoiceNumber, amount, currency, description, itemsJson, dueDate, pendingDeploymentValue]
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

async function incrementPromoUsage(code) {
    const result = await query(
        `UPDATE promo_codes SET used_count = used_count + 1 WHERE UPPER(code) = UPPER($1) RETURNING *`,
        [code.trim()]
    );
    return result.rows[0] || null;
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
    claimPendingDeployment,
    restorePendingDeployment,
    setInvoiceServer,
};
