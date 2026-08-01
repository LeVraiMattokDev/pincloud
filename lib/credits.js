// Solde de crédit et parrainage.
//
// Modèle : users.credit_balance est le solde qui fait foi, credit_transactions
// est le grand livre qui l'explique. Les deux sont toujours écrits dans la même
// transaction — un solde sans ligne de journal serait de l'argent sans origine.
//
// Le solde dénormalisé n'est pas une optimisation : il permet de débiter
// atomiquement avec
//     UPDATE users SET credit_balance = credit_balance - $x
//      WHERE id = $u AND credit_balance >= $x
// Deux paiements simultanés ne peuvent donc pas dépenser deux fois le même
// crédit ; le second voit zéro ligne modifiée et repart sans crédit.

const { query, pool } = require("../config/database");
const { getCurrency } = require("./currency");

function round(value) {
    return Math.round((parseFloat(value) || 0) * 100) / 100;
}

async function getBalance(userId) {
    const result = await query("SELECT credit_balance FROM users WHERE id = $1", [userId]);
    return result.rows[0] ? round(result.rows[0].credit_balance) : 0;
}

async function listTransactions(userId, limit = 50) {
    const result = await query(
        `SELECT t.*, p.code AS promo_code, r.name AS referred_name, i.invoice_number
         FROM credit_transactions t
         LEFT JOIN promo_codes p ON p.id = t.promo_code_id
         LEFT JOIN users r ON r.id = t.referred_user_id
         LEFT JOIN invoices i ON i.id = t.invoice_id
         WHERE t.user_id = $1
         ORDER BY t.created_at DESC, t.id DESC
         LIMIT $2`,
        [userId, Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200)]
    );
    return result.rows;
}

// Les deux bases de calcul possibles d'une récompense en pourcentage.
//
// serviceValue — prix du service commandé : lignes « offre » et « option »,
//   pour toute la période, avant toute remise. C'est « la valeur du service ».
//
// paidValue — total après remises, mais AVANT déduction du crédit de
//   l'acheteur : un filleul qui paie avec son propre crédit ne doit pas
//   réduire la part du parrain.
//
// L'écart est décisif : avec un code à -100 %, paidValue vaut zéro, donc une
// récompense en pourcentage aussi. Le choix appartient à l'admin, par code.
function serviceValueFromItems(items) {
    const list = Array.isArray(items) ? items : [];
    const total = list
        .filter((item) => item && (item.type === "offer" || item.type === "extra"))
        .reduce((sum, item) => sum + (parseFloat(item.price) || 0), 0);
    return Math.max(round(total), 0);
}

function paidValueFromItems(items) {
    const list = Array.isArray(items) ? items : [];
    const total = list
        .filter((item) => item && item.type !== "credit")
        .reduce((sum, item) => sum + (parseFloat(item.price) || 0), 0);
    return Math.max(round(total), 0);
}

// Montant de la récompense d'un code, pour les lignes d'une facture donnée.
// Renvoie 0 si le code n'est pas un code de parrainage.
function computeReward(promo, items) {
    if (!promo || !promo.owner_user_id || !promo.reward_type) return 0;
    const value = parseFloat(promo.reward_value) || 0;
    if (value <= 0) return 0;

    if (promo.reward_type !== "percent") return round(value);

    // Défaut « service » : c'est la lecture naturelle d'un pourcentage de
    // parrainage, et la seule qui donne un résultat non nul sur un code à
    // forte remise. Les codes créés avant l'ajout de la colonne ont
    // reward_basis à NULL et retombent donc ici.
    const base = promo.reward_basis === "paid"
        ? paidValueFromItems(items)
        : serviceValueFromItems(items);

    return Math.max(round((base * value) / 100), 0);
}

// Crédite le parrain après une commande payée avec son code.
//
// Trois garde-fous :
//   - auto-parrainage refusé : on ne se crédite pas en utilisant son propre code ;
//   - idempotence garantie en base par uniq_referral_reward_per_invoice, pas
//     seulement par la réclamation atomique du déploiement ;
//   - jamais d'exception vers l'appelant : un échec de crédit ne doit pas faire
//     échouer un déploiement déjà payé.
//
// Renvoie { granted, amount, reason }.
async function grantReferralCredit({ promo, invoice, buyerUserId }) {
    if (!promo || !promo.owner_user_id) return { granted: false, reason: "not_a_referral_code" };
    if (!invoice || !invoice.id) return { granted: false, reason: "no_invoice" };

    if (String(promo.owner_user_id) === String(buyerUserId)) {
        console.warn(`[Parrainage] Auto-parrainage refusé : code ${promo.code}, utilisateur ${buyerUserId}.`);
        return { granted: false, reason: "self_referral" };
    }

    const amount = computeReward(promo, invoice.items);
    if (amount <= 0) {
        // Trace explicite : une récompense nulle sur un code de parrainage
        // actif est presque toujours une erreur de configuration (pourcentage
        // sur base « payé » avec une remise de 100 %, ou valeur à zéro).
        console.warn(
            `[Parrainage] Récompense nulle pour le code ${promo.code} sur la facture ` +
            `${invoice.invoice_number || invoice.id} : type=${promo.reward_type}, ` +
            `valeur=${promo.reward_value}, base=${promo.reward_basis || "service"}, ` +
            `service=${serviceValueFromItems(invoice.items)}, payé=${paidValueFromItems(invoice.items)}.`
        );
        return { granted: false, reason: "zero_reward" };
    }

    const currency = invoice.currency || (await getCurrency());
    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        // ON CONFLICT DO NOTHING sur l'index partiel : une seconde tentative
        // pour la même facture n'insère rien et ne crédite donc rien.
        const inserted = await client.query(
            `INSERT INTO credit_transactions
                 (user_id, amount, currency, type, description, promo_code_id, invoice_id, referred_user_id)
             VALUES ($1, $2, $3, 'referral', $4, $5, $6, $7)
             ON CONFLICT DO NOTHING
             RETURNING id`,
            [
                promo.owner_user_id,
                amount,
                currency,
                `Parrainage — code ${promo.code} utilisé sur la facture ${invoice.invoice_number || invoice.id}`,
                promo.id,
                invoice.id,
                buyerUserId || null,
            ]
        );

        if (inserted.rowCount === 0) {
            await client.query("ROLLBACK");
            return { granted: false, reason: "already_granted" };
        }

        await client.query(
            "UPDATE users SET credit_balance = credit_balance + $1 WHERE id = $2",
            [amount, promo.owner_user_id]
        );
        await client.query("COMMIT");
        return { granted: true, amount, currency, ownerUserId: promo.owner_user_id };
    } catch (err) {
        await client.query("ROLLBACK");
        console.error("[Parrainage] Crédit impossible :", err.message);
        return { granted: false, reason: "error", error: err.message };
    } finally {
        client.release();
    }
}

// Déduit le crédit disponible d'une facture impayée.
//
// La facture est verrouillée (FOR UPDATE) le temps de l'opération : son montant
// et ses lignes changent, et deux paiements simultanés de la même facture ne
// doivent pas la réduire deux fois.
//
// Renvoie { invoice, applied }. applied vaut 0 si le solde est nul, si la
// facture n'est pas payable, ou si la course a été perdue — jamais d'erreur
// bloquante pour un simple bonus.
async function applyCreditToInvoice({ invoiceId, userId }) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const invoiceResult = await client.query(
            "SELECT * FROM invoices WHERE id = $1 AND user_id = $2 AND status = 'unpaid' FOR UPDATE",
            [invoiceId, userId]
        );
        const invoice = invoiceResult.rows[0];
        if (!invoice) {
            await client.query("ROLLBACK");
            return { invoice: null, applied: 0, reason: "not_payable" };
        }

        const userResult = await client.query(
            "SELECT credit_balance FROM users WHERE id = $1 FOR UPDATE",
            [userId]
        );
        const balance = round(userResult.rows[0] && userResult.rows[0].credit_balance);
        const amount = round(invoice.amount);
        const applied = round(Math.min(balance, amount));

        if (applied <= 0) {
            await client.query("ROLLBACK");
            return { invoice, applied: 0, reason: balance <= 0 ? "no_balance" : "nothing_to_pay" };
        }

        await client.query(
            "UPDATE users SET credit_balance = credit_balance - $1 WHERE id = $2",
            [applied, userId]
        );
        await client.query(
            `INSERT INTO credit_transactions (user_id, amount, currency, type, description, invoice_id)
             VALUES ($1, $2, $3, 'spend', $4, $5)`,
            [
                userId,
                -applied,
                invoice.currency,
                `Crédit utilisé sur la facture ${invoice.invoice_number}`,
                invoice.id,
            ]
        );

        // La ligne de crédit rejoint les lignes de facture : la déduction reste
        // lisible sur la facture et le PDF, et orderValueFromItems() sait
        // l'exclure du calcul des récompenses.
        const items = Array.isArray(invoice.items) ? invoice.items.slice() : [];
        items.push({
            type: "credit",
            name: "Crédit de parrainage utilisé",
            price: -applied,
            currency: invoice.currency,
        });

        const updated = await client.query(
            "UPDATE invoices SET amount = $2, items = $3 WHERE id = $1 RETURNING *",
            [invoice.id, round(amount - applied), JSON.stringify(items)]
        );

        await client.query("COMMIT");
        return { invoice: updated.rows[0], applied };
    } catch (err) {
        await client.query("ROLLBACK");
        console.error("[Crédit] Application impossible :", err.message);
        return { invoice: null, applied: 0, reason: "error", error: err.message };
    } finally {
        client.release();
    }
}

// Rend au client le crédit déduit d'une facture qui ne sera jamais payée.
// Appelé depuis cancelInvoice() : c'est le seul point de passage d'une
// annulation, quelle qu'en soit l'origine.
//
// La restitution défait exactement ce qu'avait fait applyCreditToInvoice : le
// solde remonte, mais la facture doit aussi retrouver son montant d'origine et
// perdre sa ligne « Crédit … utilisé ». Sans ça, une facture annulée restait
// affichée à son montant réduit avec une déduction que plus rien ne finance —
// visible dans la liste des factures et dans le PDF. Les deux moitiés sont
// écrites dans la même transaction : un solde rendu sans facture remise à jour
// (ou l'inverse) serait un écart comptable.
//
// Idempotent par uniq_credit_refund_per_invoice.
async function refundInvoiceCredit(invoiceId) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const spent = await client.query(
            `SELECT user_id, currency, COALESCE(SUM(-amount), 0) AS total
             FROM credit_transactions
             WHERE invoice_id = $1 AND type = 'spend'
             GROUP BY user_id, currency`,
            [invoiceId]
        );
        if (spent.rows.length === 0) {
            await client.query("ROLLBACK");
            return { refunded: 0, reason: "nothing_spent" };
        }

        const row = spent.rows[0];
        const amount = round(row.total);
        if (amount <= 0) {
            await client.query("ROLLBACK");
            return { refunded: 0, reason: "nothing_spent" };
        }

        const inserted = await client.query(
            `INSERT INTO credit_transactions (user_id, amount, currency, type, description, invoice_id)
             VALUES ($1, $2, $3, 'refund', $4, $5)
             ON CONFLICT DO NOTHING
             RETURNING id`,
            [row.user_id, amount, row.currency, `Crédit restitué (facture annulée)`, invoiceId]
        );
        if (inserted.rowCount === 0) {
            await client.query("ROLLBACK");
            return { refunded: 0, reason: "already_refunded" };
        }

        await client.query(
            "UPDATE users SET credit_balance = credit_balance + $1 WHERE id = $2",
            [amount, row.user_id]
        );

        // Remise en état de la facture. Verrouillée le temps de l'opération,
        // pour la même raison qu'à l'application du crédit : son montant et ses
        // lignes changent.
        const invoiceResult = await client.query(
            "SELECT id, amount, items FROM invoices WHERE id = $1 FOR UPDATE",
            [invoiceId]
        );
        const invoice = invoiceResult.rows[0];
        if (invoice) {
            const items = Array.isArray(invoice.items) ? invoice.items : [];
            const kept = items.filter((item) => !item || item.type !== "credit");
            // Le montant est recalculé à partir des lignes réellement retirées,
            // pas du total restitué : c'est ce qui garantit que la facture reste
            // égale à la somme de ses lignes, même si les deux venaient à
            // diverger.
            const removed = items
                .filter((item) => item && item.type === "credit")
                .reduce((sum, item) => sum + (parseFloat(item.price) || 0), 0);

            if (kept.length !== items.length) {
                if (round(-removed) !== amount) {
                    console.warn(
                        `[Crédit] Facture ${invoiceId} : lignes de crédit à ${round(-removed)} ` +
                        `mais ${amount} restitué. Le montant est recalculé sur les lignes.`
                    );
                }
                await client.query(
                    "UPDATE invoices SET amount = $2, items = $3 WHERE id = $1",
                    [invoice.id, round(round(invoice.amount) - removed), JSON.stringify(kept)]
                );
            }
        }

        await client.query("COMMIT");
        return { refunded: amount, userId: row.user_id };
    } catch (err) {
        await client.query("ROLLBACK");
        console.error("[Crédit] Restitution impossible :", err.message);
        return { refunded: 0, reason: "error", error: err.message };
    } finally {
        client.release();
    }
}

// Ajustement manuel par un administrateur (geste commercial, correction).
// Un débit ne peut pas rendre le solde négatif : la clause WHERE le refuse.
async function adminAdjust({ userId, amount, description, adminUserId }) {
    const delta = round(amount);
    if (!delta) return { ok: false, reason: "zero_amount" };

    const currency = await getCurrency();
    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const updated = await client.query(
            `UPDATE users SET credit_balance = credit_balance + $1
             WHERE id = $2 AND credit_balance + $1 >= 0
             RETURNING credit_balance`,
            [delta, userId]
        );
        if (updated.rowCount === 0) {
            await client.query("ROLLBACK");
            return { ok: false, reason: "insufficient_balance" };
        }

        await client.query(
            `INSERT INTO credit_transactions (user_id, amount, currency, type, description)
             VALUES ($1, $2, $3, 'admin', $4)`,
            [userId, delta, currency, description || `Ajustement manuel (admin #${adminUserId || "?"})`]
        );
        await client.query("COMMIT");
        return { ok: true, balance: round(updated.rows[0].credit_balance) };
    } catch (err) {
        await client.query("ROLLBACK");
        console.error("[Crédit] Ajustement impossible :", err.message);
        return { ok: false, reason: "error", error: err.message };
    } finally {
        client.release();
    }
}

// Codes de parrainage d'un utilisateur, avec ce qu'ils lui ont rapporté.
async function listOwnedCodes(userId) {
    const result = await query(
        `SELECT p.*,
                COALESCE(SUM(t.amount) FILTER (WHERE t.type = 'referral'), 0) AS earned,
                COUNT(t.id) FILTER (WHERE t.type = 'referral')               AS rewarded_uses
         FROM promo_codes p
         LEFT JOIN credit_transactions t ON t.promo_code_id = p.id AND t.user_id = p.owner_user_id
         WHERE p.owner_user_id = $1
         GROUP BY p.id
         ORDER BY p.created_at DESC`,
        [userId]
    );
    return result.rows;
}

module.exports = {
    getBalance,
    listTransactions,
    listOwnedCodes,
    computeReward,
    serviceValueFromItems,
    paidValueFromItems,
    grantReferralCredit,
    applyCreditToInvoice,
    refundInvoiceCredit,
    adminAdjust,
};
