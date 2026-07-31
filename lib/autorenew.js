// Renouvellement automatique.
//
// Le client enregistre sa carte au moment d'un paiement (ou depuis son
// profil), active le renouvellement sur un serveur, et la passe ci-dessous
// débite hors session quelques jours avant l'échéance.
//
// Pas d'abonnement Stripe : les factures PinCloud restent la source unique de
// vérité. Un abonnement créerait une seconde comptabilité, avec ses propres
// montants et ses propres prorata, à réconcilier en permanence avec la nôtre.
//
// Trois garanties portées par la base plutôt que par le code :
//   - uniq_auto_renewal_per_invoice : une facture n'est jamais débitée deux
//     fois, même si deux passes se chevauchent ;
//   - la clé d'idempotence Stripe, dérivée de l'identifiant de facture ;
//   - markInvoicePaid ne renvoie une ligne que sur la transition impayée →
//     payée, donc le serveur n'est prolongé qu'une fois.

const { query, pool } = require("../config/database");
const stripeLib = require("./stripe");
const { createInvoice, getBaseUrl, sendMailSafe, fireAndForget, markInvoicePaid } = require("./billing");
const { buildRenewalInvoice } = require("./deploy");
const { renewServerFromInvoice } = require("./expiry");
const { getSetting } = require("./settings");

// Combien de jours avant l'échéance on tente le prélèvement. Assez tôt pour
// qu'un échec laisse le temps de réagir (relance, changement de carte) avant
// la suspension, assez tard pour ne pas facturer un mois d'avance.
const DEFAULT_LEAD_DAYS = 3;

async function getLeadDays() {
    try {
        const raw = await getSetting("AUTO_RENEW_LEAD_DAYS", "");
        const value = parseInt(raw, 10);
        if (Number.isFinite(value) && value >= 1 && value <= 30) return value;
    } catch (e) {
        // Réglage indisponible : le défaut suffit.
    }
    return DEFAULT_LEAD_DAYS;
}

// Un échec ne doit pas être retenté à chaque passe : une carte refusée le
// restera, et chaque tentative coûte et alerte le client.
const RETRY_COOLDOWN_HOURS = 24;

// Serveurs éligibles à un renouvellement automatique.
//
// Conditions, toutes portées par le SQL :
//   - renouvellement activé et échéance connue ;
//   - échéance dans la fenêtre (ou déjà dépassée mais pas encore supprimée) ;
//   - le compte a bien une carte enregistrée ;
//   - pas de tentative récente ;
//   - aucune facture de renouvellement déjà impayée pour ce serveur — sinon on
//     empilerait les factures à chaque passe.
async function findRenewableServers(leadDays) {
    const result = await query(
        `SELECT s.*, u.email AS user_email, u.name AS user_name,
                u.stripe_customer_id, u.stripe_payment_method_id
         FROM servers s
         JOIN users u ON u.id = s.user_id
         WHERE s.auto_renew = true
           AND s.expires_at IS NOT NULL
           AND s.status <> 'deleted'
           AND u.active = true
           AND u.stripe_customer_id IS NOT NULL
           AND u.stripe_payment_method_id IS NOT NULL
           AND s.expires_at <= NOW() + make_interval(days => $1::int)
           AND (s.auto_renew_last_attempt_at IS NULL
                OR s.auto_renew_last_attempt_at < NOW() - make_interval(hours => $2::int))
           AND NOT EXISTS (
               SELECT 1 FROM invoices i
               WHERE i.server_id = s.id AND i.status = 'unpaid'
           )
         ORDER BY s.expires_at ASC`,
        [leadDays, RETRY_COOLDOWN_HOURS]
    );
    return result.rows;
}

async function markAttempt(serverId, error) {
    await query(
        "UPDATE servers SET auto_renew_last_attempt_at = NOW(), auto_renew_last_error = $2 WHERE id = $1",
        [serverId, error ? String(error).slice(0, 500) : null]
    );
}

// Réserve la tentative pour cette facture. L'index unique fait le travail :
// si une autre passe a déjà réservé, l'INSERT ne renvoie rien et on s'arrête.
async function claimAttempt({ invoiceId, serverId, userId }) {
    const result = await query(
        `INSERT INTO auto_renewal_attempts (invoice_id, server_id, user_id, status)
         VALUES ($1, $2, $3, 'pending')
         ON CONFLICT (invoice_id) DO NOTHING
         RETURNING id`,
        [invoiceId, serverId, userId]
    );
    return result.rows[0] || null;
}

async function settleAttempt(attemptId, status, { paymentIntentId = null, error = null } = {}) {
    await query(
        `UPDATE auto_renewal_attempts
         SET status = $2, payment_intent_id = $3, error = $4, settled_at = NOW()
         WHERE id = $1`,
        [attemptId, status, paymentIntentId, error ? String(error).slice(0, 1000) : null]
    );
}

// Notification d'échec : le client doit pouvoir agir avant la suspension.
async function notifyFailure(server, invoice, reason) {
    const baseUrl = await getBaseUrl();
    return sendMailSafe(
        "invoice.created",
        server.user_email,
        {
            client_name: server.user_name || "",
            invoice_number: invoice.invoice_number,
            amount: `${parseFloat(invoice.amount).toFixed(2)} ${invoice.currency}`,
            due_date: new Date(invoice.due_date).toLocaleDateString("fr-CH"),
            invoice_url: `${baseUrl}/invoices/${invoice.id}`,
            server_name: server.name,
            reason,
        },
        ` (échec du renouvellement automatique du serveur ${server.name})`
    );
}

// Renouvelle un serveur : construit la facture, débite, prolonge.
//
// Ne lève jamais : la passe traite plusieurs serveurs, l'échec de l'un ne doit
// pas empêcher les suivants.
async function renewOne(server) {
    const months = parseInt(server.months, 10) || 1;
    let invoice = null;

    try {
        // Remise durée applicable à cette période, comme pour un renouvellement
        // manuel : le tarif automatique ne doit pas être moins avantageux.
        const periodResult = await query(
            "SELECT discount_percent FROM billing_periods WHERE months = $1 AND active = true",
            [months]
        );
        const durationDiscountPercent = periodResult.rows[0]
            ? parseFloat(periodResult.rows[0].discount_percent) || 0
            : 0;

        const pricing = await buildRenewalInvoice({ server, months, durationDiscountPercent });

        invoice = await createInvoice({
            userId: server.user_id,
            serverId: server.id,
            amount: pricing.amount,
            currency: pricing.currency,
            description: pricing.description,
            items: pricing.items,
            dueDays: 7,
        });

        const attempt = await claimAttempt({
            invoiceId: invoice.id,
            serverId: server.id,
            userId: server.user_id,
        });
        if (!attempt) {
            console.warn(`[Renouvellement] Tentative déjà réservée pour la facture ${invoice.id}, passe ignorée.`);
            return { status: "skipped", reason: "already_claimed" };
        }

        // Une facture à 0 (offre gratuite, crédit déjà appliqué) n'a rien à
        // débiter : on la solde et on prolonge.
        if ((parseFloat(invoice.amount) || 0) <= 0) {
            const paid = await markInvoicePaid(invoice.id);
            if (paid) await renewServerFromInvoice(paid);
            await settleAttempt(attempt.id, "succeeded");
            await markAttempt(server.id, null);
            return { status: "succeeded", invoiceId: invoice.id, amount: 0 };
        }

        let intent;
        try {
            intent = await stripeLib.chargeInvoiceOffSession({
                invoice,
                customerId: server.stripe_customer_id,
                paymentMethodId: server.stripe_payment_method_id,
            });
        } catch (err) {
            // Stripe lève sur carte refusée comme sur authentification requise.
            // Les deux sont des échecs récupérables : la facture reste impayée
            // et le client reçoit un lien pour payer à la main.
            const code = (err && err.code) || (err && err.raw && err.raw.code) || "erreur";
            const decline = (err && err.decline_code) || "";
            const reason = code === "authentication_required"
                ? "Ta banque demande une authentification : le paiement doit être validé manuellement."
                : `Paiement refusé (${decline || code}).`;

            await settleAttempt(attempt.id, code === "authentication_required" ? "requires_action" : "failed", {
                paymentIntentId: err && err.raw && err.raw.payment_intent ? err.raw.payment_intent.id : null,
                error: `${code}${decline ? ` / ${decline}` : ""}: ${err.message}`,
            });
            await markAttempt(server.id, reason);
            fireAndForget(notifyFailure(server, invoice, reason), "échec de renouvellement automatique");

            console.warn(`[Renouvellement] Échec pour le serveur #${server.id} (facture ${invoice.id}) : ${code}.`);
            return { status: "failed", invoiceId: invoice.id, reason: code };
        }

        if (intent.status !== "succeeded") {
            const reason = `Paiement non abouti (${intent.status}).`;
            await settleAttempt(attempt.id, "failed", { paymentIntentId: intent.id, error: reason });
            await markAttempt(server.id, reason);
            fireAndForget(notifyFailure(server, invoice, reason), "échec de renouvellement automatique");
            return { status: "failed", invoiceId: invoice.id, reason: intent.status };
        }

        // Encaissé. markInvoicePaid ne renvoie une ligne que sur la transition
        // impayée → payée : le serveur n'est donc prolongé qu'une seule fois,
        // même si le webhook Stripe passe ici en même temps.
        const paid = await markInvoicePaid(invoice.id);
        if (paid) {
            await renewServerFromInvoice(paid);
        }
        await settleAttempt(attempt.id, "succeeded", { paymentIntentId: intent.id });
        await markAttempt(server.id, null);

        console.log(
            `[Renouvellement] Serveur #${server.id} (${server.name}) renouvelé automatiquement — ` +
            `facture ${invoice.invoice_number}, ${invoice.amount} ${invoice.currency}.`
        );
        return { status: "succeeded", invoiceId: invoice.id, amount: parseFloat(invoice.amount) };
    } catch (err) {
        console.error(`[Renouvellement] Erreur inattendue sur le serveur #${server.id} :`, err.message);
        await markAttempt(server.id, err.message).catch(() => {});
        return { status: "error", invoiceId: invoice ? invoice.id : null, reason: err.message };
    }
}

// Passe complète. Appelée au démarrage puis périodiquement.
async function runAutoRenewals() {
    await stripeLib.ensureConfig();
    if (!stripeLib.isConfigured()) {
        return { skipped: true, reason: "stripe_not_configured", succeeded: 0, failed: 0 };
    }

    const leadDays = await getLeadDays();
    let servers;
    try {
        servers = await findRenewableServers(leadDays);
    } catch (err) {
        // Migration pas encore appliquée : on ne fait pas planter le démarrage.
        if (err && err.code === "42703") {
            console.warn("[Renouvellement] Colonnes absentes, passe ignorée. Applique db/add-auto-renewal.sql.");
            return { skipped: true, reason: "schema", succeeded: 0, failed: 0 };
        }
        throw err;
    }

    if (servers.length === 0) return { succeeded: 0, failed: 0, total: 0 };

    let succeeded = 0;
    let failed = 0;
    // En série : chaque itération appelle Stripe, et une rafale parallèle de
    // prélèvements déclencherait la limitation de débit.
    for (const server of servers) {
        const result = await renewOne(server);
        if (result.status === "succeeded") succeeded++;
        else if (result.status !== "skipped") failed++;
    }

    console.log(`[Renouvellement] ${succeeded} réussi(s), ${failed} échec(s) sur ${servers.length} serveur(s) éligible(s).`);
    return { succeeded, failed, total: servers.length };
}

// --- Moyen de paiement du compte ---------------------------------------------

async function savePaymentMethod(userId, { customerId, paymentMethodId, brand, last4, exp }) {
    await query(
        `UPDATE users SET
            stripe_customer_id = $2,
            stripe_payment_method_id = $3,
            payment_method_brand = $4,
            payment_method_last4 = $5,
            payment_method_exp = $6
         WHERE id = $1`,
        [userId, customerId, paymentMethodId, brand, last4, exp]
    );
}

// Retire la carte du compte ET désactive le renouvellement automatique sur
// tous ses serveurs, dans la même transaction. Laisser auto_renew actif sans
// moyen de paiement promettrait un renouvellement qui ne peut plus avoir lieu.
async function removePaymentMethod(userId) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const current = await client.query(
            "SELECT stripe_payment_method_id FROM users WHERE id = $1 FOR UPDATE",
            [userId]
        );
        const paymentMethodId = current.rows[0] && current.rows[0].stripe_payment_method_id;

        await client.query(
            `UPDATE users SET stripe_payment_method_id = NULL, payment_method_brand = NULL,
                              payment_method_last4 = NULL, payment_method_exp = NULL
             WHERE id = $1`,
            [userId]
        );
        const disabled = await client.query(
            "UPDATE servers SET auto_renew = false WHERE user_id = $1 AND auto_renew = true RETURNING id",
            [userId]
        );
        await client.query("COMMIT");

        // Le détachement Stripe se fait hors transaction : un appel réseau ne
        // doit pas tenir un verrou de base ouvert.
        if (paymentMethodId) {
            await stripeLib.detachPaymentMethod(paymentMethodId).catch(() => {});
        }
        return { removed: !!paymentMethodId, autoRenewDisabled: disabled.rowCount };
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

function getPaymentMethodOf(user) {
    if (!user || !user.stripe_payment_method_id) return null;
    return {
        brand: user.payment_method_brand || "carte",
        last4: user.payment_method_last4 || "????",
        exp: user.payment_method_exp || null,
    };
}

module.exports = {
    DEFAULT_LEAD_DAYS,
    getLeadDays,
    findRenewableServers,
    renewOne,
    runAutoRenewals,
    savePaymentMethod,
    removePaymentMethod,
    getPaymentMethodOf,
};
