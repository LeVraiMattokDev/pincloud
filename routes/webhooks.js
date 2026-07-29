const express = require("express");
const stripeLib = require("../lib/stripe");
const { markInvoicePaid, getInvoiceById } = require("../lib/billing");
const { fulfillPendingDeployment } = require("../lib/deploy");
const { renewServerFromInvoice } = require("../lib/expiry");

const router = express.Router();

// POST /webhooks/stripe
// Monté avec express.raw() dans server.js AVANT express.json() et la protection CSRF :
// Stripe a besoin du corps brut pour vérifier la signature.
router.post("/stripe", async (req, res) => {
    const signature = req.headers["stripe-signature"];
    if (!signature) {
        return res.status(400).send("Signature Stripe manquante.");
    }

    let event;
    try {
        event = await stripeLib.constructWebhookEvent(req.body, signature);
    } catch (err) {
        console.error("[Stripe webhook] Signature invalide :", err.message);
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    try {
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
        }
        // Répondre 200 même pour les événements non gérés
        return res.status(200).json({ received: true });
    } catch (err) {
        console.error("[Stripe webhook] Erreur de traitement :", err);
        // 500 : Stripe retentera, ce qui permet de rejouer un déploiement échoué
        return res.status(500).send("Erreur interne du webhook.");
    }
});

module.exports = router;
