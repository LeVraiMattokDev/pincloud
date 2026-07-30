require("dotenv").config();
const Stripe = require("stripe");
const { getSettings } = require("./settings");

const SETTING_KEYS = {
    secretKey: "STRIPE_SECRET_KEY",
    publishableKey: "STRIPE_PUBLISHABLE_KEY",
    webhookSecret: "STRIPE_WEBHOOK_SECRET",
    currency: "STRIPE_CURRENCY",
};

// Cache de configuration : initialisé depuis process.env, enrichi par la table settings
const config = {
    secretKey: process.env.STRIPE_SECRET_KEY || "",
    publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || "",
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || "",
    currency: (process.env.STRIPE_CURRENCY || "chf").toLowerCase(),
};

let configLoaded = false;
let configPromise = null;

// Recharge la config depuis la table settings (fallback sur process.env)
async function refreshConfig() {
    const stored = await getSettings(Object.values(SETTING_KEYS));
    config.secretKey = stored[SETTING_KEYS.secretKey] || process.env.STRIPE_SECRET_KEY || "";
    config.publishableKey = stored[SETTING_KEYS.publishableKey] || process.env.STRIPE_PUBLISHABLE_KEY || "";
    config.webhookSecret = stored[SETTING_KEYS.webhookSecret] || process.env.STRIPE_WEBHOOK_SECRET || "";
    config.currency = (stored[SETTING_KEYS.currency] || process.env.STRIPE_CURRENCY || "chf").toLowerCase();
    configLoaded = true;
}

async function ensureConfig() {
    if (configLoaded) return;
    if (!configPromise) {
        configPromise = refreshConfig().catch((err) => {
            console.error("Impossible de charger la config Stripe depuis settings", err.message);
        });
    }
    await configPromise;
}

function isConfigured() {
    return Boolean(config.secretKey);
}

function getPublishableKey() {
    return config.publishableKey;
}

function stripeClient() {
    if (!config.secretKey) {
        throw new Error("Stripe n'est pas configuré (clé secrète manquante).");
    }
    return new Stripe(config.secretKey);
}

// Stripe attend les montants en centimes
function toMinorUnits(amount) {
    return Math.round(parseFloat(amount) * 100);
}

// La devise facturée doit être celle de la facture : sinon une facture en EUR
// pouvait être encaissée en CHF (ou l'inverse) et le montant réellement payé
// ne correspondait plus au montant dû.
function resolveCurrency(invoiceCurrency) {
    const currency = String(invoiceCurrency || "").trim().toLowerCase();
    if (/^[a-z]{3}$/.test(currency)) return currency;
    return config.currency || "chf";
}

async function createCheckoutSession({ invoice, user, successUrl, cancelUrl }) {
    await ensureConfig();
    const stripe = stripeClient();

    const unitAmount = toMinorUnits(invoice.amount);
    if (!Number.isFinite(unitAmount) || unitAmount <= 0) {
        throw new Error("Montant de facture invalide pour Stripe.");
    }

    const session = await stripe.checkout.sessions.create({
        mode: "payment",
        customer_email: user && user.email ? user.email : undefined,
        line_items: [
            {
                quantity: 1,
                price_data: {
                    currency: resolveCurrency(invoice.currency),
                    unit_amount: unitAmount,
                    product_data: {
                        name: `Facture ${invoice.invoice_number}`,
                        description: invoice.description || undefined,
                    },
                },
            },
        ],
        metadata: {
            invoice_id: String(invoice.id),
            user_id: String(invoice.user_id),
        },
        payment_intent_data: {
            metadata: {
                invoice_id: String(invoice.id),
                user_id: String(invoice.user_id),
            },
        },
        success_url: successUrl,
        cancel_url: cancelUrl,
    });

    return session;
}

async function retrieveCheckoutSession(sessionId) {
    await ensureConfig();
    const stripe = stripeClient();
    return stripe.checkout.sessions.retrieve(sessionId);
}

async function constructWebhookEvent(payload, signature) {
    await ensureConfig();
    if (!config.webhookSecret) {
        throw new Error("STRIPE_WEBHOOK_SECRET n'est pas configuré.");
    }
    // Sans corps brut, la signature ne peut pas être vérifiée : on refuse
    // plutôt que de risquer de traiter un événement non authentifié.
    if (!Buffer.isBuffer(payload)) {
        throw new Error("Corps brut (Buffer) requis pour vérifier la signature Stripe.");
    }
    const stripe = stripeClient();
    return stripe.webhooks.constructEvent(payload, signature, config.webhookSecret);
}

module.exports = {
    ensureConfig,
    refreshConfig,
    isConfigured,
    getPublishableKey,
    createCheckoutSession,
    retrieveCheckoutSession,
    constructWebhookEvent,
};
