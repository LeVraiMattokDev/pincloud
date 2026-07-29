const express = require("express");
const bcrypt = require("bcryptjs");
const { body, param, validationResult } = require("express-validator");
const { query } = require("../config/database");
const { requireAuth } = require("../middleware/auth");
const { buildDeploymentInvoice, buildRenewalInvoice, fulfillPendingDeployment, computeExtraResources } = require("../lib/deploy");
const { getContentValue } = require("../lib/content");
const { getInvoicesByUser, getInvoiceById, getInvoiceByServerId, getActivePromoCode, markInvoicePaid, createInvoice, cancelInvoice } = require("../lib/billing");
const { generateInvoicePdf } = require("../lib/pdf");
const { withExpiry, renewServerFromInvoice } = require("../lib/expiry");
const stripeLib = require("../lib/stripe");
const ptero = require("../lib/pterodactyl");

const router = express.Router();
// requireAuth limité aux préfixes privés pour ne pas intercepter les 404 publiques
router.use(["/dashboard", "/profile", "/deploy", "/servers", "/invoices"], requireAuth);

// Libellé d'unité d'une option-slider (les sliders RAM/stockage sont en Go)
function optionUnitLabel(resourceType, value) {
    switch (resourceType) {
        case "ram": return "Go RAM";
        case "storage": return "Go stockage";
        case "cpu": return "% CPU";
        case "backup": return value > 1 ? "slots de backup" : "slot de backup";
        case "database": return value > 1 ? "slots de base de données" : "slot de base de données";
        default: return "unité" + (value > 1 ? "s" : "");
    }
}

// GET /dashboard
router.get("/dashboard", async (req, res, next) => {
    try {
        const serversResult = await query(
            `SELECT s.*, l.name AS location_name, l.flag AS location_flag
             FROM servers s
             LEFT JOIN locations l ON l.id = s.location_id
             WHERE s.user_id = $1
             ORDER BY s.created_at DESC`,
            [req.session.userId]
        );

        // Fetch real Pterodactyl status for each server (parallel)
        const servers = await Promise.all(
            serversResult.rows.map(async (server) => {
                // expiry : échéance de l'abonnement + temps restant, affichés sur la carte
                const base = withExpiry(server);
                if (ptero.isConfigured() && server.pterodactyl_uuid) {
                    try {
                        const status = await ptero.getServerStatus(server.pterodactyl_uuid);
                        return {
                            ...base,
                            ptero_status: status.current_state,
                            ptero_resources: status.resources,
                        };
                    } catch (e) {
                        return { ...base, ptero_status: null, ptero_resources: null };
                    }
                }
                return { ...base, ptero_status: null, ptero_resources: null };
            })
        );

        res.render("dashboard", {
            title: "PinCloud - Tableau de bord",
            servers,
        });
    } catch (err) {
        next(err);
    }
});

// GET /profile
router.get("/profile", async (req, res, next) => {
    try {
        const result = await query(
            `SELECT id, email, name, role, active, phone, address, city, postal_code, country, company, vat_number, created_at
             FROM users WHERE id = $1`,
            [req.session.userId]
        );
        res.render("profile", {
            title: "PinCloud - Mon profil",
            account: result.rows[0],
            error: req.session.profileError || null,
            success: req.session.profileSuccess || null,
        });
        delete req.session.profileError;
        delete req.session.profileSuccess;
    } catch (err) {
        next(err);
    }
});

// POST /profile
router.post(
    "/profile",
    [
        body("phone").trim().notEmpty().withMessage("Le numéro de téléphone est requis."),
        body("address").trim().notEmpty().withMessage("L'adresse est requise."),
        body("city").trim().notEmpty().withMessage("La ville est requise."),
        body("postal_code").trim().notEmpty().withMessage("Le code postal est requis."),
        body("country").trim().notEmpty().withMessage("Le pays est requis."),
    ],
    async (req, res, next) => {
        // Réponse JSON pour les appels AJAX depuis l'onglet Profil du dashboard
        const wantsJson = req.xhr || (req.headers.accept || "").includes("application/json");

        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            if (wantsJson) return res.status(400).json({ error: errors.array()[0].msg });
            req.session.profileError = errors.array()[0].msg;
            return res.redirect("/profile");
        }

        const { phone, address, city, postal_code, country, company, vat_number } = req.body;
        try {
            await query(
                `UPDATE users SET
                    phone = $1, address = $2, city = $3, postal_code = $4, country = $5,
                    company = $6, vat_number = $7
                 WHERE id = $8`,
                [phone, address, city, postal_code, country, company || null, vat_number || null, req.session.userId]
            );
            if (wantsJson) return res.json({ ok: true, message: "Profil mis à jour." });
            req.session.profileSuccess = "Profil mis à jour.";
            res.redirect("/profile");
        } catch (err) {
            next(err);
        }
    }
);

// POST /profile/email
router.post(
    "/profile/email",
    [
        body("email").isEmail().normalizeEmail().withMessage("Adresse email invalide."),
        body("password").notEmpty().withMessage("Le mot de passe actuel est requis."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.profileError = errors.array()[0].msg;
            return res.redirect("/profile");
        }

        const { email, password } = req.body;
        try {
            const userResult = await query("SELECT * FROM users WHERE id = $1", [req.session.userId]);
            const user = userResult.rows[0];
            if (!user || !(await bcrypt.compare(password, user.password_hash))) {
                req.session.profileError = "Mot de passe incorrect.";
                return res.redirect("/profile");
            }

            const existing = await query("SELECT id FROM users WHERE email = $1 AND id <> $2", [email, req.session.userId]);
            if (existing.rows.length > 0) {
                req.session.profileError = "Cette adresse email est déjà utilisée.";
                return res.redirect("/profile");
            }

            await query("UPDATE users SET email = $1 WHERE id = $2", [email, req.session.userId]);
            req.session.userEmail = email;
            req.session.profileSuccess = "Email mis à jour.";
            res.redirect("/profile");
        } catch (err) {
            next(err);
        }
    }
);

// POST /profile/password
router.post(
    "/profile/password",
    [
        body("current_password").notEmpty().withMessage("Le mot de passe actuel est requis."),
        body("new_password").isLength({ min: 8 }).withMessage("Le nouveau mot de passe doit faire au moins 8 caractères."),
        body("new_password_confirm").custom((value, { req }) => {
            if (value !== req.body.new_password) throw new Error("Les mots de passe ne correspondent pas.");
            return true;
        }),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.profileError = errors.array()[0].msg;
            return res.redirect("/profile");
        }

        const { current_password, new_password } = req.body;
        try {
            const userResult = await query("SELECT * FROM users WHERE id = $1", [req.session.userId]);
            const user = userResult.rows[0];
            if (!user || !(await bcrypt.compare(current_password, user.password_hash))) {
                req.session.profileError = "Mot de passe actuel incorrect.";
                return res.redirect("/profile");
            }

            const hash = await bcrypt.hash(new_password, 12);
            await query("UPDATE users SET password_hash = $1 WHERE id = $2", [hash, req.session.userId]);
            req.session.profileSuccess = "Mot de passe mis à jour.";
            res.redirect("/profile");
        } catch (err) {
            next(err);
        }
    }
);

// POST /deploy : crée la facture + session Stripe, le serveur n'est créé qu'après paiement
router.post(
    "/deploy",
    [
        body("offer_slug").trim().notEmpty().withMessage("Une offre est requise."),
        body("location_id").isInt().withMessage("Une localisation est requise."),
        body("server_name").trim().notEmpty().withMessage("Un nom de serveur est requis."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/configurer");
        }

        const { offer_slug, server_name, promo_code } = req.body;
        const location_id = parseInt(req.body.location_id, 10);
        const months = parseInt(req.body.months, 10) || 1;

        try {
            const offerResult = await query(`
                SELECT o.*, c.name AS category_name
                FROM offers o
                JOIN categories c ON c.id = o.category_id
                WHERE o.slug = $1 AND o.active = true AND c.active = true
            `, [offer_slug]);
            if (offerResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Offre invalide." };
                return res.redirect("/configurer");
            }
            const offer = offerResult.rows[0];

            const periodResult = await query(
                "SELECT * FROM billing_periods WHERE months = $1 AND active = true",
                [months]
            );
            if (periodResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Durée de facturation invalide." };
                return res.redirect("/configurer");
            }
            const period = periodResult.rows[0];

            const locationResult = await query(`
                SELECT l.* FROM locations l
                JOIN offer_locations ol ON ol.location_id = l.id
                WHERE ol.offer_id = $1 AND l.id = $2 AND l.active = true
            `, [offer.id, location_id]);
            if (locationResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Cette localisation n'est pas disponible pour cette offre." };
                return res.redirect("/configurer");
            }
            const location = locationResult.rows[0];

            const promoCode = promo_code && promo_code.trim() ? promo_code.trim() : null;
            if (promoCode) {
                const promo = await getActivePromoCode(promoCode, offer.slug);
                if (!promo) {
                    req.session.flash = { type: "error", message: "Code promo invalide, expiré ou non applicable à cette offre." };
                    return res.redirect("/configurer");
                }
            }

            const extras = [];

            // Options supplémentaires de la catégorie de l'offre (sliders) : chaque
            // option active de la catégorie peut recevoir une valeur via le champ
            // option_<id>. La valeur est validée (min/max/step) et le prix
            // recalculé depuis la base (jamais du client).
            const optionsResult = await query(
                "SELECT * FROM offer_options WHERE category_id = $1 AND active = true ORDER BY order_index, id",
                [offer.category_id]
            );
            for (const opt of optionsResult.rows) {
                const raw = req.body["option_" + opt.id];
                if (raw === undefined || raw === null || raw === "") continue;

                const value = parseInt(raw, 10);
                const min = parseInt(opt.min_value, 10) || 0;
                const max = parseInt(opt.max_value, 10) || 0;
                const step = parseInt(opt.step_value, 10) || 1;
                if (
                    !Number.isInteger(value) ||
                    value < min ||
                    value > max ||
                    (value - min) % step !== 0
                ) {
                    req.session.flash = { type: "error", message: `Valeur invalide pour l'option "${opt.name}".` };
                    return res.redirect("/configurer");
                }
                if (value === 0) continue;

                const pricePerUnit = parseFloat(opt.price_per_unit) || 0;
                const price = Math.round(value * pricePerUnit * 100) / 100;
                extras.push({
                    type: opt.type || "addon",
                    name: `${opt.name} (+${value} ${optionUnitLabel(opt.resource_type, value)})`,
                    price,
                    resource_type: opt.resource_type || "addon",
                    value,
                });
            }

            // Ressources supplémentaires (RAM, stockage, CPU, backups) ajoutées
            // aux ressources de base de l'offre lors du déploiement.
            const extraResources = computeExtraResources(extras);

            // Calcule le montant exact qui sera payé (remises durée + promo incluses).
            // Tout est recalculé côté serveur : période validée via billing_periods,
            // code promo via promo_codes, options via offer_options.
            const pricing = await buildDeploymentInvoice({
                offer,
                extras,
                months: period.months,
                durationDiscountPercent: parseFloat(period.discount_percent),
                promoCode,
            });

            // Paiement gratuit : le montant calculé côté serveur est 0, on crée la
            // facture directement payée et on déploie, sans aucune session Stripe.
            if (pricing.amount <= 0) {
                console.log("[Free deploy] Creating invoice for amount 0", {
                    offer: offer.slug,
                    location: location.id,
                    extrasCount: extras.length,
                    extraResources,
                });
                const pendingDeployment = {
                    offer_slug: offer.slug,
                    location_id: location.id,
                    server_name,
                    months: period.months,
                    extras,
                    extra_resources: extraResources,
                    promo_code: promoCode,
                };
                console.log("[Free deploy] pendingDeployment:", pendingDeployment);
                const invoice = await createInvoice({
                    userId: req.session.userId,
                    amount: pricing.amount,
                    currency: pricing.currency,
                    description: pricing.description,
                    items: pricing.items,
                    dueDays: 14,
                    pendingDeployment,
                });
                console.log("[Free deploy] Invoice created:", { id: invoice.id, pending_deployment: invoice.pending_deployment });

                const paidInvoice = await markInvoicePaid(invoice.id);
                console.log("[Free deploy] Invoice paid", { invoiceId: invoice.id, paid: !!paidInvoice });
                try {
                    const result = await fulfillPendingDeployment(paidInvoice || invoice);
                    console.log("[Free deploy] Deployment result", result ? { serverId: result.server?.id, invoiceId: result.invoice?.id } : null);
                    req.session.flash = {
                        type: "success",
                        message: `Ton serveur est déployé. Facture à 0 ${pricing.currency}, aucun paiement requis.`,
                    };
                    return res.redirect("/dashboard");
                } catch (deployErr) {
                    console.error("[Free deploy] Error", deployErr);
                    req.session.flash = {
                        type: "error",
                        message: deployErr.message && deployErr.message.includes("Pterodactyl")
                            ? "Le déploiement a échoué car Pterodactyl n'est pas configuré. Contacte le support."
                            : "Le déploiement a échoué. Contacte le support avec ta facture.",
                    };
                    return res.redirect(`/invoices/${invoice.id}`);
                }
            }

            await stripeLib.ensureConfig();
            if (!stripeLib.isConfigured()) {
                req.session.flash = { type: "error", message: "Le paiement en ligne n'est pas configuré." };
                return res.redirect("/configurer");
            }

            // Facture en attente de paiement, avec les données nécessaires au déploiement
            const invoice = await createInvoice({
                userId: req.session.userId,
                amount: pricing.amount,
                currency: pricing.currency,
                description: pricing.description,
                items: pricing.items,
                dueDays: 14,
                pendingDeployment: {
                    offer_slug: offer.slug,
                    location_id: location.id,
                    server_name,
                    months: period.months,
                    extras,
                    extra_resources: extraResources,
                    promo_code: promoCode,
                },
            });

            const baseUrl = `${req.protocol}://${req.get("host")}`;
            const session = await stripeLib.createCheckoutSession({
                invoice,
                user: { email: req.session.userEmail, name: req.session.userName },
                successUrl: `${baseUrl}/deploy/success?invoice_id=${invoice.id}&session_id={CHECKOUT_SESSION_ID}`,
                cancelUrl: `${baseUrl}/deploy/cancel?invoice_id=${invoice.id}`,
            });

            return res.redirect(303, session.url);
        } catch (err) {
            console.error("Deploy error", err);
            req.session.flash = { type: "error", message: err.message || "Erreur lors du déploiement." };
            return res.redirect("/configurer");
        }
    }
);

// GET /deploy/success : confirmation après paiement Stripe, déclenche le déploiement
router.get("/deploy/success", async (req, res, next) => {
    const invoiceId = parseInt(req.query.invoice_id, 10);
    if (!Number.isInteger(invoiceId)) {
        req.session.flash = { type: "error", message: "Facture invalide." };
        return res.redirect("/invoices");
    }

    try {
        let invoice = await getInvoiceById(invoiceId);
        if (!invoice || invoice.user_id !== req.session.userId) {
            return res.status(404).render("error", {
                title: "Facture non trouvée",
                message: "Cette facture n'existe pas ou ne t'appartient pas.",
                user: res.locals.user,
            });
        }

        // Le webhook fait foi en production ; cette vérification couvre son délai.
        const sessionId = typeof req.query.session_id === "string" ? req.query.session_id : "";
        await stripeLib.ensureConfig();
        if (invoice.status === "unpaid" && sessionId && stripeLib.isConfigured()) {
            try {
                const session = await stripeLib.retrieveCheckoutSession(sessionId);
                if (
                    session.payment_status === "paid" &&
                    session.metadata &&
                    String(session.metadata.invoice_id) === String(invoice.id)
                ) {
                    const updated = await markInvoicePaid(invoice.id);
                    if (updated) {
                        invoice = updated;
                        await renewServerFromInvoice(updated);
                    }
                }
            } catch (e) {
                console.error("Stripe session retrieve error", e);
            }
        }

        if (invoice.status === "paid") {
            if (invoice.server_id) {
                req.session.flash = { type: "success", message: "Paiement confirmé, ton serveur est déjà déployé." };
                return res.redirect("/dashboard");
            }
            try {
                await fulfillPendingDeployment(invoice);
                req.session.flash = { type: "success", message: "Paiement confirmé, ton serveur est en cours de déploiement." };
                return res.redirect("/dashboard");
            } catch (deployErr) {
                console.error("Deploy after payment error", deployErr);
                req.session.flash = {
                    type: "error",
                    message: "Paiement confirmé, mais le déploiement a échoué. Contacte le support avec ta facture.",
                };
                return res.redirect(`/invoices/${invoice.id}`);
            }
        }

        // Paiement pas encore confirmé : on attend le webhook
        req.session.flash = {
            type: "info",
            message: "Ton paiement est en cours de confirmation. Le serveur sera déployé dès validation.",
        };
        return res.redirect(`/invoices/${invoice.id}`);
    } catch (err) {
        next(err);
    }
});

// GET /deploy/cancel : annulation du paiement Stripe, la facture est annulée
router.get("/deploy/cancel", async (req, res, next) => {
    const invoiceId = parseInt(req.query.invoice_id, 10);
    if (!Number.isInteger(invoiceId)) {
        req.session.flash = { type: "error", message: "Facture invalide." };
        return res.redirect("/configurer");
    }

    try {
        const invoice = await getInvoiceById(invoiceId);
        if (invoice && invoice.user_id === req.session.userId && invoice.status === "unpaid") {
            await cancelInvoice(invoice.id);
        }
        req.session.flash = { type: "info", message: "Paiement annulé. Tu peux recommencer quand tu veux." };
        return res.redirect("/configurer");
    } catch (err) {
        next(err);
    }
});

// GET /servers/:id
router.get(
    "/servers/:id",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/dashboard");
        }

        try {
            const result = await query(
                `SELECT s.*, l.name AS location_name, l.flag AS location_flag
                 FROM servers s
                 JOIN locations l ON l.id = s.location_id
                 WHERE s.id = $1 AND s.user_id = $2`,
                [req.params.id, req.session.userId]
            );
            if (result.rows.length === 0) {
                return res.status(404).render("error", {
                    title: "Serveur non trouvé",
                    message: "Ce serveur n'existe pas ou ne t'appartient pas.",
                    user: res.locals.user,
                });
            }

            const server = withExpiry(result.rows[0]);
            let pteroStatus = null;
            let pteroError = null;
            let eggs = [];
            let eggsError = null;
            let invoice = null;

            try {
                invoice = await getInvoiceByServerId(server.id);
            } catch (e) {
                console.error("Invoice load error", e);
            }

            // Durées proposées dans le bloc "Renouveler l'abonnement"
            const periodsResult = await query(
                "SELECT * FROM billing_periods WHERE active = true ORDER BY order_index, months"
            );

            try {
                const eggsResult = await query(
                    `SELECT oe.pterodactyl_egg_id, oe.name
                     FROM offer_eggs oe
                     JOIN offers o ON o.id = oe.offer_id
                     WHERE o.slug = $1
                     ORDER BY oe.order_index ASC, oe.name ASC`,
                    [server.offer_slug]
                );
                eggs = eggsResult.rows;
            } catch (e) {
                eggsError = e.message;
            }

            let pteroLimits = null;
            await ptero.ensureConfig();
            if (ptero.isConfigured() && server.pterodactyl_server_id) {
                try {
                    pteroLimits = await ptero.getServerLimits(server.pterodactyl_server_id);
                } catch (e) {
                    console.error("Ptero limits load error", e);
                }
            }

            await ptero.ensureConfig();
            if (ptero.isConfigured() && server.pterodactyl_uuid) {
                try {
                    pteroStatus = await ptero.getServerStatus(server.pterodactyl_uuid);
                } catch (e) {
                    pteroError = e.message;
                }
            }

            res.render("server", {
                title: `PinCloud - ${server.name}`,
                server,
                invoice,
                pteroStatus,
                pteroError,
                eggs,
                eggsError,
                billingPeriods: periodsResult.rows,
                offerLimits: pteroLimits,
                panelUrl: ptero.getPanelUrl(server.pterodactyl_uuid),
            });
        } catch (err) {
            next(err);
        }
    }
);

// POST /servers/:id/power
router.post(
    "/servers/:id/power",
    [
        param("id").isInt().withMessage("ID invalide."),
        body("signal").isIn(["start", "stop", "restart", "kill"]).withMessage("Action invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/dashboard");
        }

        try {
            const result = await query("SELECT * FROM servers WHERE id = $1 AND user_id = $2", [
                req.params.id,
                req.session.userId,
            ]);
            if (result.rows.length === 0) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/dashboard");
            }

            const server = result.rows[0];
            if (!server.pterodactyl_uuid) {
                req.session.flash = { type: "error", message: "Ce serveur n'est pas lié à Pterodactyl." };
                return res.redirect(`/servers/${req.params.id}`);
            }

            await ptero.sendPowerAction(server.pterodactyl_uuid, req.body.signal);
            req.session.flash = { type: "success", message: `Action "${req.body.signal}" envoyée.` };
            return res.redirect(`/servers/${req.params.id}`);
        } catch (err) {
            console.error("Power action error", err);
            req.session.flash = { type: "error", message: err.message || "Erreur lors de l'action." };
            return res.redirect(`/servers/${req.params.id}`);
        }
    }
);

// POST /servers/:id/renew : renouvelle l'abonnement d'un serveur.
// Crée une facture liée au serveur puis redirige vers Stripe ; l'échéance est
// prolongée à la confirmation du paiement (voir renewServerFromInvoice).
router.post(
    "/servers/:id/renew",
    [
        param("id").isInt().withMessage("ID invalide."),
        body("months").isInt({ min: 1 }).withMessage("Durée invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/servers/${req.params.id}`);
        }

        try {
            const serverResult = await query(
                "SELECT * FROM servers WHERE id = $1 AND user_id = $2",
                [req.params.id, req.session.userId]
            );
            if (serverResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/dashboard");
            }
            const server = serverResult.rows[0];

            // La durée demandée doit être une période de facturation active
            const periodResult = await query(
                "SELECT * FROM billing_periods WHERE months = $1 AND active = true",
                [parseInt(req.body.months, 10)]
            );
            if (periodResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Durée de renouvellement invalide." };
                return res.redirect(`/servers/${server.id}`);
            }
            const period = periodResult.rows[0];

            const pricing = await buildRenewalInvoice({
                server,
                months: period.months,
                durationDiscountPercent: parseFloat(period.discount_percent),
            });

            const invoice = await createInvoice({
                userId: req.session.userId,
                serverId: server.id,
                amount: pricing.amount,
                currency: pricing.currency,
                description: pricing.description,
                items: pricing.items,
                dueDays: 14,
            });

            // Renouvellement gratuit (offre à 0) : on valide sans passer par Stripe
            if (pricing.amount <= 0) {
                const paidInvoice = await markInvoicePaid(invoice.id);
                if (paidInvoice) await renewServerFromInvoice(paidInvoice);
                req.session.flash = { type: "success", message: `Serveur renouvelé pour ${period.name}.` };
                return res.redirect(`/servers/${server.id}`);
            }

            await stripeLib.ensureConfig();
            if (!stripeLib.isConfigured()) {
                req.session.flash = {
                    type: "error",
                    message: `Le paiement en ligne n'est pas configuré. Facture ${invoice.invoice_number} créée, contacte le support pour la régler.`,
                };
                return res.redirect(`/invoices/${invoice.id}`);
            }

            const baseUrl = `${req.protocol}://${req.get("host")}`;
            const session = await stripeLib.createCheckoutSession({
                invoice,
                user: { email: req.session.userEmail, name: req.session.userName },
                successUrl: `${baseUrl}/invoices/${invoice.id}/success?session_id={CHECKOUT_SESSION_ID}`,
                cancelUrl: `${baseUrl}/invoices/${invoice.id}/cancel`,
            });

            return res.redirect(303, session.url);
        } catch (err) {
            console.error("Renew error", err);
            req.session.flash = { type: "error", message: err.message || "Erreur lors du renouvellement." };
            return res.redirect(`/servers/${req.params.id}`);
        }
    }
);

// POST /servers/:id/reinstall
router.post(
    "/servers/:id/reinstall",
    [
        param("id").isInt().withMessage("ID invalide."),
        body("egg_id").isInt().withMessage("Egg invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/servers/${req.params.id}`);
        }

        try {
            const result = await query("SELECT * FROM servers WHERE id = $1 AND user_id = $2", [
                req.params.id,
                req.session.userId,
            ]);
            if (result.rows.length === 0) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/dashboard");
            }

            const server = result.rows[0];
            if (!server.pterodactyl_server_id) {
                req.session.flash = { type: "error", message: "Ce serveur n'est pas lié à Pterodactyl." };
                return res.redirect(`/servers/${req.params.id}`);
            }

            const offerResult = await query("SELECT * FROM offers WHERE slug = $1", [server.offer_slug]);
            const offer = offerResult.rows[0];
            if (!offer) {
                req.session.flash = { type: "error", message: "Offre introuvable pour ce serveur." };
                return res.redirect(`/servers/${req.params.id}`);
            }

            const eggId = parseInt(req.body.egg_id, 10);
            const eggResult = await query(
                "SELECT * FROM offer_eggs WHERE offer_id = $1 AND pterodactyl_egg_id = $2",
                [offer.id, eggId]
            );
            if (eggResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Cet egg n'est pas disponible pour cette offre." };
                return res.redirect(`/servers/${req.params.id}`);
            }

            await ptero.ensureConfig();
            const nestId = offer.pterodactyl_nest_id || ptero.getDefaultNestId();

            await ptero.updateServerEgg(server.pterodactyl_server_id, nestId, eggId);
            await ptero.reinstallServer(server.pterodactyl_server_id);

            req.session.flash = {
                type: "success",
                message: "Réinstallation lancée avec le nouvel egg. Toutes les données du serveur seront effacées.",
            };
            return res.redirect(`/servers/${req.params.id}`);
        } catch (err) {
            console.error("Reinstall error", err);
            req.session.flash = { type: "error", message: err.message || "Erreur lors de la réinstallation." };
            return res.redirect(`/servers/${req.params.id}`);
        }
    }
);

// ---------------------- FILE MANAGER ----------------------

async function getUserServer(req, res, idParam) {
    const id = parseInt(idParam, 10);
    const result = await query("SELECT * FROM servers WHERE id = $1 AND user_id = $2", [
        id,
        req.session.userId,
    ]);
    if (result.rows.length === 0) {
        req.session.flash = { type: "error", message: "Serveur introuvable." };
        res.redirect("/dashboard");
        return null;
    }
    const server = result.rows[0];
    if (!server.pterodactyl_uuid) {
        req.session.flash = { type: "error", message: "Ce serveur n'est pas lié à Pterodactyl." };
        res.redirect(`/servers/${id}`);
        return null;
    }
    return { id, server };
}

// GET /servers/:id/files
router.get("/servers/:id/files", async (req, res, next) => {
    try {
        const data = await getUserServer(req, res, req.params.id);
        if (!data) return;
        const { id, server } = data;

        const directory = (req.query.dir || "/").toString();
        let files = [];
        let filesError = null;

        await ptero.ensureConfig();
        if (ptero.isConfigured()) {
            try {
                files = await ptero.listFiles(server.pterodactyl_uuid, directory);
            } catch (e) {
                filesError = e.message;
            }
        } else {
            filesError = "Pterodactyl n'est pas configuré.";
        }

        res.render("files", {
            title: `PinCloud - Fichiers ${server.name}`,
            server,
            directory,
            files,
            filesError,
            editFile: null,
            fileContent: null,
            panelUrl: ptero.getPanelUrl(server.pterodactyl_uuid),
        });
    } catch (err) {
        next(err);
    }
});

// GET /servers/:id/files/edit
router.get("/servers/:id/files/edit", async (req, res, next) => {
    try {
        const data = await getUserServer(req, res, req.params.id);
        if (!data) return;
        const { id, server } = data;

        const filePath = (req.query.file || "").toString();
        const directory = (req.query.dir || "/").toString();
        let fileContent = "";
        let filesError = null;

        if (ptero.isConfigured() && filePath) {
            try {
                fileContent = await ptero.getFileContents(server.pterodactyl_uuid, filePath);
            } catch (e) {
                filesError = e.message;
            }
        }

        res.render("files", {
            title: `PinCloud - Éditer ${filePath}`,
            server,
            directory,
            files: [],
            filesError,
            editFile: filePath,
            fileContent,
            panelUrl: ptero.getPanelUrl(server.pterodactyl_uuid),
        });
    } catch (err) {
        next(err);
    }
});

// POST /servers/:id/files/save
router.post("/servers/:id/files/save", async (req, res, next) => {
    try {
        const data = await getUserServer(req, res, req.params.id);
        if (!data) return;
        const { id, server } = data;

        const { file_path, content, dir } = req.body;
        if (!file_path) {
            req.session.flash = { type: "error", message: "Chemin du fichier manquant." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir || "/")}`);
        }

        await ptero.writeFile(server.pterodactyl_uuid, file_path, content || "");
        req.session.flash = { type: "success", message: "Fichier sauvegardé." };
        return res.redirect(`/servers/${id}/files/edit?file=${encodeURIComponent(file_path)}&dir=${encodeURIComponent(dir || "/")}`);
    } catch (err) {
        console.error("File save error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors de la sauvegarde." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// POST /servers/:id/files/delete
router.post("/servers/:id/files/delete", async (req, res, next) => {
    try {
        const data = await getUserServer(req, res, req.params.id);
        if (!data) return;
        const { id, server } = data;

        const { file, dir } = req.body;
        if (!file) {
            req.session.flash = { type: "error", message: "Fichier manquant." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir || "/")}`);
        }

        await ptero.deleteFiles(server.pterodactyl_uuid, dir || "/", [file]);
        req.session.flash = { type: "success", message: "Fichier supprimé." };
        return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir || "/")}`);
    } catch (err) {
        console.error("File delete error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors de la suppression." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// POST /servers/:id/files/rename
router.post("/servers/:id/files/rename", async (req, res, next) => {
    try {
        const data = await getUserServer(req, res, req.params.id);
        if (!data) return;
        const { id, server } = data;

        const { from, to, dir } = req.body;
        if (!from || !to) {
            req.session.flash = { type: "error", message: "Noms manquants." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir || "/")}`);
        }

        await ptero.renameFile(server.pterodactyl_uuid, dir || "/", from, to);
        req.session.flash = { type: "success", message: "Fichier renommé." };
        return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir || "/")}`);
    } catch (err) {
        console.error("File rename error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors du renommage." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// POST /servers/:id/files/mkdir
router.post("/servers/:id/files/mkdir", async (req, res, next) => {
    try {
        const data = await getUserServer(req, res, req.params.id);
        if (!data) return;
        const { id, server } = data;

        const { name, dir } = req.body;
        if (!name) {
            req.session.flash = { type: "error", message: "Nom du dossier manquant." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir || "/")}`);
        }

        await ptero.createDirectory(server.pterodactyl_uuid, dir || "/", name);
        req.session.flash = { type: "success", message: "Dossier créé." };
        return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir || "/")}`);
    } catch (err) {
        console.error("Mkdir error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors de la création du dossier." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// POST /servers/:id/files/pull
router.post("/servers/:id/files/pull", async (req, res, next) => {
    try {
        const data = await getUserServer(req, res, req.params.id);
        if (!data) return;
        const { id, server } = data;

        const { url, file_name, dir } = req.body;
        if (!url || !file_name) {
            req.session.flash = { type: "error", message: "URL ou nom de fichier manquant." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir || "/")}`);
        }

        await ptero.pullFile(server.pterodactyl_uuid, dir || "/", url, file_name);
        req.session.flash = { type: "success", message: "Fichier téléchargé." };
        return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir || "/")}`);
    } catch (err) {
        console.error("Pull error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors du téléchargement." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// ---------------------- INVOICES ----------------------

// GET /invoices
router.get("/invoices", async (req, res, next) => {
    try {
        const invoices = await getInvoicesByUser(req.session.userId);
        res.render("invoices", {
            title: "PinCloud - Mes factures",
            invoices,
        });
    } catch (err) {
        next(err);
    }
});

// GET /invoices/:id
router.get(
    "/invoices/:id",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/invoices");
        }

        try {
            const invoice = await getInvoiceById(req.params.id);
            if (!invoice || invoice.user_id !== req.session.userId) {
                return res.status(404).render("error", {
                    title: "Facture non trouvée",
                    message: "Cette facture n'existe pas ou ne t'appartient pas.",
                    user: res.locals.user,
                });
            }
            res.render("invoice", {
                title: `Facture ${invoice.invoice_number}`,
                invoice,
            });
        } catch (err) {
            next(err);
        }
    }
);

// GET /invoices/:id/pdf
router.get(
    "/invoices/:id/pdf",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/invoices");
        }

        try {
            const invoice = await getInvoiceById(req.params.id);
            if (!invoice || invoice.user_id !== req.session.userId) {
                return res.status(404).render("error", {
                    title: "Facture non trouvée",
                    message: "Cette facture n'existe pas ou ne t'appartient pas.",
                    user: res.locals.user,
                });
            }

            const userResult = await query("SELECT * FROM users WHERE id = $1", [invoice.user_id]);
            const pdfBuffer = await generateInvoicePdf(invoice, userResult.rows[0], invoice.items || []);

            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Disposition", `attachment; filename="${invoice.invoice_number}.pdf"`);
            res.send(pdfBuffer);
        } catch (err) {
            next(err);
        }
    }
);

// ---------------------- STRIPE PAYMENT ----------------------

// Helper : récupère la facture si elle appartient à l'utilisateur courant
async function getOwnInvoice(req, res) {
    const invoice = await getInvoiceById(req.params.id);
    if (!invoice || invoice.user_id !== req.session.userId) {
        res.status(404).render("error", {
            title: "Facture non trouvée",
            message: "Cette facture n'existe pas ou ne t'appartient pas.",
            user: res.locals.user,
        });
        return null;
    }
    return invoice;
}

// POST /invoices/:id/pay : crée une session Stripe Checkout et redirige
router.post(
    "/invoices/:id/pay",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/invoices");
        }

        try {
            const invoice = await getOwnInvoice(req, res);
            if (!invoice) return;

            if (invoice.status !== "unpaid") {
                req.session.flash = { type: "error", message: "Cette facture n'est pas payable." };
                return res.redirect(`/invoices/${invoice.id}`);
            }

            await stripeLib.ensureConfig();
            if (!stripeLib.isConfigured()) {
                req.session.flash = { type: "error", message: "Le paiement en ligne n'est pas configuré." };
                return res.redirect(`/invoices/${invoice.id}`);
            }

            const baseUrl = `${req.protocol}://${req.get("host")}`;
            const session = await stripeLib.createCheckoutSession({
                invoice,
                user: { email: invoice.user_email, name: invoice.user_name },
                successUrl: `${baseUrl}/invoices/${invoice.id}/success?session_id={CHECKOUT_SESSION_ID}`,
                cancelUrl: `${baseUrl}/invoices/${invoice.id}/cancel`,
            });

            return res.redirect(303, session.url);
        } catch (err) {
            console.error("Stripe checkout error", err);
            req.session.flash = { type: "error", message: "Impossible de créer la session de paiement." };
            return res.redirect(`/invoices/${req.params.id}`);
        }
    }
);

// GET /invoices/:id/success : confirmation après paiement Stripe
router.get(
    "/invoices/:id/success",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/invoices");
        }

        try {
            let invoice = await getOwnInvoice(req, res);
            if (!invoice) return;

            // Si la facture est encore impayée, on confirme le paiement auprès de Stripe
            // (le webhook fait foi en production ; ceci couvre le délai du webhook).
            const sessionId = typeof req.query.session_id === "string" ? req.query.session_id : "";
            await stripeLib.ensureConfig();
            if (invoice.status === "unpaid" && sessionId && stripeLib.isConfigured()) {
                try {
                    const session = await stripeLib.retrieveCheckoutSession(sessionId);
                    if (
                        session.payment_status === "paid" &&
                        session.metadata &&
                        String(session.metadata.invoice_id) === String(invoice.id)
                    ) {
                        const updated = await markInvoicePaid(invoice.id);
                        if (updated) {
                            invoice = updated;
                            // Renouvellement : prolonge l'échéance du serveur facturé.
                            await renewServerFromInvoice(updated);
                        }
                    }
                } catch (e) {
                    console.error("Stripe session retrieve error", e);
                }
            }

            // Facture liée à un déploiement en attente : on déploie si pas déjà fait
            // (idempotent grâce au claim atomique dans fulfillPendingDeployment).
            if (invoice.status === "paid" && !invoice.server_id && invoice.pending_deployment) {
                try {
                    await fulfillPendingDeployment(invoice);
                } catch (e) {
                    console.error("Deploy after payment error", e);
                }
            }

            res.render("payment-success", {
                title: `Paiement confirmé - Facture ${invoice.invoice_number}`,
                invoice,
            });
        } catch (err) {
            next(err);
        }
    }
);

// GET /invoices/:id/cancel : annulation du paiement Stripe
router.get(
    "/invoices/:id/cancel",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/invoices");
        }

        try {
            const invoice = await getOwnInvoice(req, res);
            if (!invoice) return;

            res.render("payment-cancel", {
                title: `Paiement annulé - Facture ${invoice.invoice_number}`,
                invoice,
            });
        } catch (err) {
            next(err);
        }
    }
);

module.exports = router;

