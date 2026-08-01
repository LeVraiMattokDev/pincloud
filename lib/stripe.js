require("dotenv").config();
const Stripe = require("stripe");
const { getSettings } = require("./settings");
const { getCurrency } = require("./currency");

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
    // Repli initial avant le premier chargement des réglages. « chf » était
    // écrit ici alors que lib/currency.js retombe sur EUR : les deux replis du
    // projet se contredisaient.
    currency: (process.env.STRIPE_CURRENCY || "eur").toLowerCase(),
};

let configLoaded = false;
let configPromise = null;

// Recharge la config depuis la table settings (fallback sur process.env)
async function refreshConfig() {
    const stored = await getSettings(Object.values(SETTING_KEYS));
    config.secretKey = stored[SETTING_KEYS.secretKey] || process.env.STRIPE_SECRET_KEY || "";
    config.publishableKey = stored[SETTING_KEYS.publishableKey] || process.env.STRIPE_PUBLISHABLE_KEY || "";
    config.webhookSecret = stored[SETTING_KEYS.webhookSecret] || process.env.STRIPE_WEBHOOK_SECRET || "";
    // Dernier repli : la devise de la boutique, pas une constante. Un réglage
    // STRIPE_CURRENCY vide ne doit pas encaisser dans une autre devise que
    // celle affichée au client.
    config.currency = (
        stored[SETTING_KEYS.currency] ||
        process.env.STRIPE_CURRENCY ||
        (await getCurrency()) ||
        "eur"
    ).toLowerCase();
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
    return config.currency || "eur";
}

// Client Stripe rattaché à un compte PinCloud. Réutilisé s'il existe déjà :
// un second client Stripe pour la même personne éparpillerait ses moyens de
// paiement entre deux fiches.
async function getOrCreateCustomer(user) {
    await ensureConfig();
    const stripe = stripeClient();

    if (user && user.stripe_customer_id) {
        try {
            const existing = await stripe.customers.retrieve(user.stripe_customer_id);
            if (existing && !existing.deleted) return existing.id;
        } catch (err) {
            // Client supprimé côté Stripe (ou clé changée de compte) : on en
            // recrée un plutôt que de laisser toute la facturation cassée.
            console.warn(`[Stripe] Client ${user.stripe_customer_id} introuvable, recréation :`, err.message);
        }
    }

    const created = await stripe.customers.create({
        email: user && user.email ? user.email : undefined,
        name: user && user.name ? user.name : undefined,
        metadata: { pincloud_user_id: String((user && user.id) || "") },
    });
    return created.id;
}

// Session Checkout en mode « setup » : aucun montant, la carte est simplement
// enregistrée. Sert à activer le renouvellement automatique sur un serveur
// existant, sans attendre le prochain paiement.
async function createSetupSession({ customerId, successUrl, cancelUrl, userId }) {
    await ensureConfig();
    const stripe = stripeClient();

    return stripe.checkout.sessions.create({
        mode: "setup",
        customer: customerId,
        // Indispensable : sans cette intention déclarée, la carte enregistrée
        // ne peut pas être débitée hors session par la suite.
        payment_method_types: ["card"],
        setup_intent_data: {
            usage: "off_session",
            metadata: { pincloud_user_id: String(userId || "") },
        },
        metadata: { pincloud_user_id: String(userId || ""), purpose: "save_card" },
        success_url: successUrl,
        cancel_url: cancelUrl,
    });
}

// Détails d'affichage d'un moyen de paiement : marque et 4 derniers chiffres.
// Aucune donnée de carte n'est stockée chez nous, seulement de quoi que le
// client reconnaisse la sienne.
async function getPaymentMethodSummary(paymentMethodId) {
    await ensureConfig();
    const stripe = stripeClient();
    const pm = await stripe.paymentMethods.retrieve(paymentMethodId);
    const card = pm && pm.card ? pm.card : null;
    return {
        id: pm.id,
        brand: card ? card.brand : null,
        last4: card ? card.last4 : null,
        exp: card ? `${String(card.exp_month).padStart(2, "0")}/${card.exp_year}` : null,
    };
}

async function retrieveSetupIntent(setupIntentId) {
    await ensureConfig();
    const stripe = stripeClient();
    return stripe.setupIntents.retrieve(setupIntentId);
}

async function retrievePaymentIntent(paymentIntentId) {
    await ensureConfig();
    const stripe = stripeClient();
    return stripe.paymentIntents.retrieve(paymentIntentId);
}

// Détache une carte du client Stripe. Appelé quand le client la retire depuis
// son profil : la laisser attachée signifierait qu'on peut encore la débiter.
async function detachPaymentMethod(paymentMethodId) {
    await ensureConfig();
    const stripe = stripeClient();
    try {
        await stripe.paymentMethods.detach(paymentMethodId);
        return true;
    } catch (err) {
        // Déjà détachée : le résultat voulu est atteint.
        console.warn("[Stripe] Détachement impossible :", err.message);
        return false;
    }
}

// Débit hors session d'une facture, avec le moyen de paiement enregistré.
//
// `off_session: true` indique à Stripe que le client n'est pas devant son
// écran : les cartes qui exigent une authentification renvoient alors une
// erreur `authentication_required` plutôt que d'attendre indéfiniment. On la
// traite comme un échec récupérable — le client reçoit un lien pour payer à la
// main.
//
// `idempotencyKey` : deux passes de maintenance qui se chevauchent ne doivent
// pas débiter deux fois. La clé est dérivée de la facture, donc stable.
async function chargeInvoiceOffSession({ invoice, customerId, paymentMethodId }) {
    await ensureConfig();
    const stripe = stripeClient();

    const amount = toMinorUnits(invoice.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error("Montant de facture invalide pour un prélèvement.");
    }

    return stripe.paymentIntents.create(
        {
            amount,
            currency: resolveCurrency(invoice.currency),
            customer: customerId,
            payment_method: paymentMethodId,
            off_session: true,
            confirm: true,
            description: `Renouvellement — facture ${invoice.invoice_number}`,
            metadata: {
                invoice_id: String(invoice.id),
                user_id: String(invoice.user_id),
                auto_renewal: "1",
            },
        },
        { idempotencyKey: `pincloud-autorenew-invoice-${invoice.id}` }
    );
}

async function createCheckoutSession({ invoice, user, successUrl, cancelUrl, saveCard = false, customerId = null }) {
    await ensureConfig();
    const stripe = stripeClient();

    const unitAmount = toMinorUnits(invoice.amount);
    if (!Number.isFinite(unitAmount) || unitAmount <= 0) {
        throw new Error("Montant de facture invalide pour Stripe.");
    }

    const session = await stripe.checkout.sessions.create({
        mode: "payment",
        // customer et customer_email s'excluent : Stripe refuse les deux
        // ensemble. Quand on rattache un client (pour enregistrer la carte),
        // c'est lui qui porte l'adresse.
        customer: customerId || undefined,
        customer_email: customerId ? undefined : (user && user.email ? user.email : undefined),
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
            // Enregistre la carte pour un débit ultérieur hors session. Sans
            // cette option, la carte utilisée ici n'est pas réutilisable.
            // Une seule clé payment_intent_data : la déclarer deux fois dans le
            // même littéral écraserait silencieusement la première.
            ...(saveCard ? { setup_future_usage: "off_session" } : {}),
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
    getOrCreateCustomer,
    createSetupSession,
    retrieveSetupIntent,
    retrievePaymentIntent,
    getPaymentMethodSummary,
    detachPaymentMethod,
    chargeInvoiceOffSession,
};
