const express = require("express");
const stripeLib = require("../lib/stripe");
const { markInvoicePaid } = require("../lib/billing");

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
                await markInvoicePaid(invoiceId);
                console.log(`[Stripe webhook] Facture ${invoiceId} marquée comme payée (session ${session.id}).`);
            } else {
                console.warn(`[Stripe webhook] checkout.session.completed sans invoice_id (session ${session.id}).`);
            }
        }
        // Répondre 200 même pour les événements non gérés
        return res.status(200).json({ received: true });
    } catch (err) {
        console.error("[Stripe webhook] Erreur de traitement :", err);
        return res.status(500).send("Erreur interne du webhook.");
    }
});

module.exports = router;
