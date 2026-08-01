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
const { applyPaidOfferChange } = require("../lib/offerchange");
const { savePaymentMethod } = require("../lib/autorenew");

const router = express.Router();

// Événements Stripe qui confirment un encaissement effectif.
// checkout.session.completed peut arriver avec payment_status = 'unpaid'
// (moyens de paiement asynchrones : prélèvement SEPA, virement, etc.) :
// dans ce cas le paiement est confirmé plus tard par async_payment_succeeded.
const PAID_STATUSES = ["paid", "no_payment_required"];

// Vérifie que le montant réellement encaissé correspond bien à la facture.
//
// Une divergence de devise entre la session et la facture faisait auparavant
// SAUTER le contrôle de montant : le contrôle se désactivait précisément quand
// quelque chose d'anormal se produisait. La tolérance visait les sessions
// créées avant l'alignement des devises ; elle n'a plus lieu d'être, puisque
// createCheckoutSession impose désormais la devise de la facture
// (resolveCurrency). Une divergence signale donc un incident, et on refuse.
//
// Conséquence assumée : la facture reste impayée et n'est pas traitée
// automatiquement. C'est le bon sens de l'échec pour de l'argent — un admin
// peut toujours la solder à la main après vérification.
function isAmountConsistent(session, invoice) {
    const expectedCents = Math.round(parseFloat(invoice.amount) * 100);
    if (!Number.isFinite(expectedCents)) return false;

    const sessionCurrency = (session.currency || "").toLowerCase();
    const invoiceCurrency = (invoice.currency || "").toLowerCase();
    if (sessionCurrency && invoiceCurrency && sessionCurrency !== invoiceCurrency) {
        console.error(
            `[Stripe webhook] Devise différente (session ${sessionCurrency} / facture ${invoiceCurrency}) ` +
            `pour la facture ${invoice.id} : traitement refusé.`
        );
        return false;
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

    const paidNow = await markInvoicePaid(invoice.id);
    console.log(`[Stripe webhook] Facture ${invoice.id} marquée comme payée (session ${session.id}).`);

    // markInvoicePaid ne renvoie une facture que sur la transition impayée -> payée :
    // le renouvellement n'est donc appliqué qu'une seule fois, même si la page
    // /success a déjà confirmé le paiement.
    if (paidNow) {
        await renewServerFromInvoice(paidNow);
        // Changement de gamme payé. Réclamation atomique côté offerchange :
        // si la page /success a déjà appliqué, cet appel ne fait rien.
        await applyPaidOfferChange(paidNow);
    }

    // Déploiement différé : le serveur n'est créé qu'après paiement confirmé.
    // fulfillPendingDeployment est idempotent (claim atomique) : si la page
    // /deploy/success a déjà déployé, cet appel ne fait rien.
    const fresh = await getInvoiceById(invoice.id);
    if (fresh && fresh.status === "paid" && !fresh.server_id && fresh.pending_deployment) {
        await fulfillPendingDeployment(fresh);
        console.log(`[Stripe webhook] Serveur déployé pour la facture ${fresh.id}.`);
    }
}

// Enregistre le moyen de paiement utilisé, quand le client a demandé le
// renouvellement automatique.
//
// Deux chemins mènent ici : une session « payment » avec
// setup_future_usage (paiement + enregistrement), et une session « setup »
// (enregistrement seul, depuis le profil). Les deux finissent sur le même
// UPDATE, qui est idempotent.
//
// Ne lève jamais : un échec d'enregistrement de carte ne doit pas faire
// répondre 500 à Stripe, ce qui ferait rejouer tout le traitement du paiement.
async function handleSavedPaymentMethod(session) {
    try {
        const userId = session.metadata && (session.metadata.pincloud_user_id || session.metadata.user_id);
        if (!userId || !session.customer) return;

        let paymentMethodId = null;

        if (session.setup_intent) {
            const intent = typeof session.setup_intent === "string"
                ? await stripeLib.retrieveSetupIntent(session.setup_intent)
                : session.setup_intent;
            if (intent && intent.status === "succeeded" && intent.payment_method) {
                paymentMethodId = typeof intent.payment_method === "string"
                    ? intent.payment_method
                    : intent.payment_method.id;
            }
        } else if (session.payment_intent) {
            const intent = await stripeLib.retrievePaymentIntent(
                typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent.id
            );
            // Seulement si la carte a bien été enregistrée pour un usage
            // ultérieur : sinon Stripe refusera le prélèvement hors session.
            if (intent && intent.setup_future_usage && intent.payment_method) {
                paymentMethodId = typeof intent.payment_method === "string"
                    ? intent.payment_method
                    : intent.payment_method.id;
            }
        }

        if (!paymentMethodId) return;

        const summary = await stripeLib.getPaymentMethodSummary(paymentMethodId);
        await savePaymentMethod(userId, {
            customerId: typeof session.customer === "string" ? session.customer : session.customer.id,
            paymentMethodId: summary.id,
            brand: summary.brand,
            last4: summary.last4,
            exp: summary.exp,
        });
        console.log(`[Stripe webhook] Moyen de paiement enregistré pour l'utilisateur ${userId}.`);
    } catch (err) {
        console.error("[Stripe webhook] Enregistrement du moyen de paiement impossible :", err.message);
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
        if (
            event.type === "checkout.session.completed" ||
            event.type === "checkout.session.async_payment_succeeded"
        ) {
            const session = event.data.object;

            // Session « setup » : aucun paiement, seulement une carte à
            // enregistrer. handleCheckoutSession n'a rien à y faire, elle
            // exigerait un invoice_id qui n'existe pas.
            if (session.mode === "setup") {
                await handleSavedPaymentMethod(session);
            } else {
                await handleCheckoutSession(session);
                await handleSavedPaymentMethod(session);
            }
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
