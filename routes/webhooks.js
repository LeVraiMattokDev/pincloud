const express = require("express");
const stripeLib = require("../lib/stripe");
const {
    markInvoicePaid,
    getInvoiceById,
    claimStripeEvent,
    releaseStripeEvent,
} = require("../lib/billing");
const { fulfillPendingDeployment } = require("../lib/deploy");
const { renewServerFromInvoice } = require("../lib/expiry");

const router = express.Router();

// Événements Stripe qui confirment un encaissement effectif.
// checkout.session.completed peut arriver avec payment_status = 'unpaid'
// (moyens de paiement asynchrones : prélèvement SEPA, virement, etc.) :
// dans ce cas le paiement est confirmé plus tard par async_payment_succeeded.
const PAID_STATUSES = ["paid", "no_payment_required"];

// Vérifie que le montant réellement encaissé correspond bien à la facture.
// On ne compare que si la devise de la session est celle de la facture
// (les sessions créées avant l'alignement des devises ne sont pas bloquées).
function isAmountConsistent(session, invoice) {
    const expectedCents = Math.round(parseFloat(invoice.amount) * 100);
    if (!Number.isFinite(expectedCents)) return false;

    const sessionCurrency = (session.currency || "").toLowerCase();
    const invoiceCurrency = (invoice.currency || "").toLowerCase();
    if (sessionCurrency && invoiceCurrency && sessionCurrency !== invoiceCurrency) {
        console.warn(
            `[Stripe webhook] Devise différente (session ${sessionCurrency} / facture ${invoiceCurrency}) ` +
            `pour la facture ${invoice.id} : contrôle du montant ignoré.`
        );
        return true;
    }

    // amount_total absent (événement sans montant) : rien à comparer
    if (session.amount_total === null || session.amount_total === undefined) return true;
    const paidCents = Number(session.amount_total);
    if (!Number.isFinite(paidCents)) return true;
    return paidCents >= expectedCents;
}

// Traite une session Checkout confirmée payée.
async function handleCheckoutSession(session) {
    const invoiceId = session.metadata && session.metadata.invoice_id;
    if (!invoiceId) {
        console.warn(`[Stripe webhook] Session sans invoice_id (session ${session.id}).`);
        return;
    }

    // Le paiement doit être réellement encaissé : sans ce contrôle, un moyen de
    // paiement asynchrone (virement, prélèvement) permettrait de faire marquer
    // la facture payée et de déployer un serveur avant tout encaissement.
    if (!PAID_STATUSES.includes(session.payment_status)) {
        console.warn(
            `[Stripe webhook] Session ${session.id} ignorée : payment_status = ${session.payment_status}.`
        );
        return;
    }

    // Les métadonnées Stripe ne font pas autorité : la facture et son montant
    // sont relus en base et comparés au montant réellement encaissé.
    const invoice = await getInvoiceById(invoiceId);
    if (!invoice) {
        console.warn(`[Stripe webhook] Facture ${invoiceId} introuvable (session ${session.id}).`);
        return;
    }

    if (session.metadata.user_id && String(session.metadata.user_id) !== String(invoice.user_id)) {
        console.error(
            `[Stripe webhook] Incohérence user_id pour la facture ${invoice.id} (session ${session.id}) : traitement refusé.`
        );
        return;
    }

    if (!isAmountConsistent(session, invoice)) {
        console.error(
            `[Stripe webhook] Montant encaissé (${session.amount_total}) inférieur au montant attendu ` +
            `pour la facture ${invoice.id} : traitement refusé.`
        );
        return;
    }

    await markInvoicePaid(invoice.id);
    console.log(`[Stripe webhook] Facture ${invoice.id} marquée comme payée (session ${session.id}).`);

    // Déploiement différé : le serveur n'est créé qu'après paiement confirmé.
    // fulfillPendingDeployment est idempotent (claim atomique) : si la page
    // /deploy/success a déjà déployé, cet appel ne fait rien.
    const fresh = await getInvoiceById(invoice.id);
    if (fresh && fresh.status === "paid" && !fresh.server_id && fresh.pending_deployment) {
        await fulfillPendingDeployment(fresh);
        console.log(`[Stripe webhook] Serveur déployé pour la facture ${fresh.id}.`);
    }
}

// POST /webhooks/stripe
// Monté avec express.raw() dans server.js AVANT express.json() et la protection CSRF :
// Stripe a besoin du corps brut pour vérifier la signature.
router.post("/stripe", async (req, res) => {
    const signature = req.headers["stripe-signature"];
    if (!signature) {
        return res.status(400).send("Signature Stripe manquante.");
    }

    // Le corps DOIT être le Buffer brut : si un body parser l'a déjà transformé,
    // la signature ne peut pas être vérifiée et on refuse la requête.
    if (!Buffer.isBuffer(req.body)) {
        console.error("[Stripe webhook] Corps non brut : vérification de signature impossible.");
        return res.status(400).send("Corps de requête invalide.");
    }

    let event;
    try {
        event = await stripeLib.constructWebhookEvent(req.body, signature);
    } catch (err) {
        console.error("[Stripe webhook] Signature invalide :", err.message);
        return res.status(400).send("Webhook Error: signature invalide.");
    }

    // Anti-rejeu : un même événement n'est traité qu'une seule fois.
    let claimed = false;
    try {
        claimed = await claimStripeEvent(event.id, event.type);
    } catch (err) {
        console.error("[Stripe webhook] Erreur d'idempotence :", err.message);
        return res.status(500).send("Erreur interne du webhook.");
    }
    if (!claimed) {
        console.warn(`[Stripe webhook] Événement ${event.id} déjà traité, ignoré.`);
        return res.status(200).json({ received: true, duplicate: true });
    }

    try {
<<<<<<< HEAD
        if (
            event.type === "checkout.session.completed" ||
            event.type === "checkout.session.async_payment_succeeded"
        ) {
            await handleCheckoutSession(event.data.object);
=======
        if (event.type === "checkout.session.completed") {
            const session = event.data.object;
            const invoiceId = session.metadata && session.metadata.invoice_id;
            if (invoiceId) {
                // markInvoicePaid ne renvoie une facture que sur la transition
                // impayée -> payée : le renouvellement n'est donc appliqué qu'une fois,
                // même si la page /success a déjà confirmé le paiement.
                const paidNow = await markInvoicePaid(invoiceId);
                console.log(`[Stripe webhook] Facture ${invoiceId} marquée comme payée (session ${session.id}).`);
                if (paidNow) {
                    await renewServerFromInvoice(paidNow);
                }

                // Déploiement différé : le serveur n'est créé qu'après paiement confirmé.
                // fulfillPendingDeployment est idempotent (claim atomique) : si la page
                // /deploy/success a déjà déployé, cet appel ne fait rien.
                const invoice = await getInvoiceById(invoiceId);
                if (invoice && invoice.status === "paid" && !invoice.server_id && invoice.pending_deployment) {
                    await fulfillPendingDeployment(invoice);
                    console.log(`[Stripe webhook] Serveur déployé pour la facture ${invoiceId}.`);
                }
            } else {
                console.warn(`[Stripe webhook] checkout.session.completed sans invoice_id (session ${session.id}).`);
            }
>>>>>>> b66866eef1dde43623a75fa5ffde713594c86b73
        }
        // Répondre 200 même pour les événements non gérés
        return res.status(200).json({ received: true });
    } catch (err) {
        console.error("[Stripe webhook] Erreur de traitement :", err.message);
        // On libère l'événement pour que la nouvelle tentative de Stripe soit traitée
        await releaseStripeEvent(event.id);
        // 500 : Stripe retentera, ce qui permet de rejouer un déploiement échoué
        return res.status(500).send("Erreur interne du webhook.");
    }
});

module.exports = router;
