const express = require("express");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const { body, param, validationResult } = require("express-validator");
const { query } = require("../config/database");
const { requireAuth } = require("../middleware/auth");
const { buildDeploymentInvoice, buildRenewalInvoice, fulfillPendingDeployment, computeExtraResources } = require("../lib/deploy");
const { getContentValue } = require("../lib/content");
const { getIntervalHours: getAutoBackupIntervalHours } = require("../lib/autobackup");
const { getInvoiceById, getInvoiceByServerId, getActivePromoCode, markInvoicePaid, createInvoice, cancelInvoice, getBaseUrl, INVOICE_VIEWS, INVOICE_SORTS, resolveInvoiceView, resolveInvoiceSort, searchInvoices, invoiceSummary } = require("../lib/billing");
const mailer = require("../lib/mailer");
const verification = require("../lib/verification");
const { generateToken: generateCsrfToken } = require("../middleware/csrf");
const { generateInvoicePdf } = require("../lib/pdf");
const { formatPrice, getCurrency } = require("../lib/currency");
const { getSetting } = require("../lib/settings");
const activity = require("../lib/activity");
const apitokens = require("../lib/apitokens");
const {
    getBalance: getCreditBalance,
    listTransactions: listCreditTransactions,
    listOwnedCodes: listReferralCodes,
    applyCreditToInvoice,
} = require("../lib/credits");
const { savePaymentMethod, removePaymentMethod, getPaymentMethodOf, getLeadDays } = require("../lib/autorenew");
const twofactor = require("../lib/twofactor");
const ticketsLib = require("../lib/tickets");
const { withExpiry, renewServerFromInvoice } = require("../lib/expiry");
const {
    listChangeableOffers,
    quoteOfferChange,
    requestOfferChange,
    applyPaidOfferChange,
    cancelPendingChange,
    getPendingChange,
} = require("../lib/offerchange");
const stripeLib = require("../lib/stripe");
const ptero = require("../lib/pterodactyl");
const accessLib = require("../lib/access");
const {
    getServerAccess,
    listUserServers,
    listCollaborators,
    addCollaborator,
    setCollaboratorPermissions,
    removeCollaborator,
} = require("../lib/access");

const router = express.Router();
// requireAuth limité aux préfixes privés pour ne pas intercepter les 404 publiques
router.use(["/dashboard", "/profile", "/deploy", "/servers", "/invoices", "/parrainage"], requireAuth);

// Fait tourner l'identifiant de session puis supprime les autres sessions du
// compte (table gérée par connect-pg-simple). À appeler après un changement de
// mot de passe ou d'email : sans ça, un cookie volé reste valide jusqu'à son
// expiration, ce qui vide de son sens le changement d'identifiants.
function rotateSession(req, successMessage, callback) {
    const userId = req.session.userId;
    const identity = {
        userId,
        userEmail: req.session.userEmail,
        userName: req.session.userName,
        userRole: req.session.userRole,
    };

    req.session.regenerate(async (err) => {
        if (err) return callback(err);

        Object.assign(req.session, identity);
        req.session.csrfToken = null; // nouveau token généré à la requête suivante
        req.session.profileSuccess = successMessage;

        try {
            await query(
                "DELETE FROM session WHERE sess ->> 'userId' = $1 AND sid <> $2",
                [String(userId), req.sessionID]
            );
        } catch (dbErr) {
            // Révocation best-effort : ne doit jamais faire échouer le changement.
            console.error("Revoke sessions error", dbErr);
        }

        req.session.save(callback);
    });
}

// Envoie un lien de confirmation d'adresse. Même contrat que son homologue de
// routes/auth.js (non exporté) : jamais d'exception, renvoie { sent, reason }
// pour que l'appelant puisse décider quoi faire quand l'envoi est indisponible.
async function sendEmailVerification(user) {
    try {
        await mailer.ensureConfig();
        if (!mailer.isEnabled()) return { sent: false, reason: "disabled" };

        const token = await verification.createVerificationToken(user.id);
        const baseUrl = await getBaseUrl();
        return await mailer.sendTemplate("account.verify", user.email, {
            client_name: user.name,
            client_email: user.email,
            verify_url: `${baseUrl}/verifier/${token}`,
        });
    } catch (err) {
        console.error("[Profil] Envoi du lien de vérification impossible :", err.message);
        return { sent: false, reason: "error" };
    }
}

// ---------------------- LIMITATION DE DÉBIT ----------------------
// Les actions coûteuses (création de serveur, actions Pterodactyl, écritures
// fichiers, sessions de paiement) sont limitées par compte, pas par IP, pour
// qu'un compte authentifié ne puisse pas les répéter en boucle.
function userKey(req) {
    return req.session && req.session.userId ? `u${req.session.userId}` : `ip${req.ip}`;
}

function clientLimiter({ windowMs, max, message, redirectTo }) {
    return rateLimit({
        windowMs,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: userKey,
        handler: (req, res) => {
            req.session.flash = { type: "error", message };
            return res.redirect(typeof redirectTo === "function" ? redirectTo(req) : redirectTo);
        },
    });
}

const deployLimiter = clientLimiter({
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: "Trop de déploiements demandés. Réessaie dans une heure.",
    redirectTo: "/configurer",
});

const payLimiter = clientLimiter({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: "Trop de tentatives de paiement. Réessaie plus tard.",
    redirectTo: (req) => `/invoices/${encodeURIComponent(req.params.id)}`,
});

const powerLimiter = clientLimiter({
    windowMs: 5 * 60 * 1000,
    max: 30,
    message: "Trop d'actions sur ce serveur. Réessaie dans quelques minutes.",
    redirectTo: (req) => `/servers/${encodeURIComponent(req.params.id)}`,
});

const reinstallLimiter = clientLimiter({
    windowMs: 60 * 60 * 1000,
    max: 5,
    message: "Trop de réinstallations demandées. Réessaie dans une heure.",
    redirectTo: (req) => `/servers/${encodeURIComponent(req.params.id)}`,
});

const filesLimiter = clientLimiter({
    windowMs: 5 * 60 * 1000,
    max: 60,
    message: "Trop d'opérations sur les fichiers. Réessaie dans quelques minutes.",
    redirectTo: (req) => `/servers/${encodeURIComponent(req.params.id)}/files`,
});

// Une sauvegarde consomme du disque et du temps CPU sur le nœud : on borne les
// créations, restaurations et suppressions.
const backupLimiter = clientLimiter({
    windowMs: 60 * 60 * 1000,
    max: 20,
    message: "Trop d'opérations de sauvegarde. Réessaie dans une heure.",
    redirectTo: (req) => `/servers/${encodeURIComponent(req.params.id)}#sauvegardes`,
});

// Régénérer le mot de passe SFTP écrit dans le panel et invalide l'accès
// précédent : c'est une action rare, on la borne largement en dessous de ce
// qu'un usage légitime demande.
const sftpPasswordLimiter = clientLimiter({
    windowMs: 60 * 60 * 1000,
    max: 5,
    message: "Trop de régénérations du mot de passe SFTP. Réessaie dans une heure.",
    redirectTo: (req) => `/servers/${encodeURIComponent(req.params.id)}#sftp`,
});

// Ajouts et retraits de collaborateurs : chaque ajout crée un sous-utilisateur
// sur le panel (et déclenche un email de sa part), d'où une limite par heure.
const collaboratorLimiter = clientLimiter({
    windowMs: 60 * 60 * 1000,
    max: 20,
    message: "Trop d'opérations sur les collaborateurs. Réessaie dans une heure.",
    redirectTo: (req) => `/servers/${encodeURIComponent(req.params.id)}#collaborateurs`,
});

// Chaque ouverture de console demande un jeton au panel. La limite est large
// (reconnexions et renouvellements de jeton sont normaux) mais bornée.
const consoleLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: userKey,
    handler: (req, res) =>
        res.status(429).json({ error: "Trop de connexions à la console. Réessaie dans quelques minutes." }),
});

// Chaque envoi de fichier demande une URL signée au panel. Réponse JSON, comme
// pour la console : filesLimiter redirige vers une page HTML, ce que l'appel
// AJAX de la zone d'envoi ne saurait pas interpréter.
const uploadUrlLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 40,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: userKey,
    handler: (req, res) =>
        res.status(429).json({ error: "Trop d'envois de fichiers. Réessaie dans quelques minutes." }),
});

// La vérification de code promo est un oracle : sans limite, on peut énumérer
// les codes valides. Réponse JSON (appel AJAX depuis /configurer).
const promoLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: userKey,
    handler: (req, res) =>
        res.status(429).json({
            valid: false,
            message: "Trop de vérifications de code promo. Réessaie dans quelques minutes.",
        }),
});

// ---------------------- CHEMINS DE FICHIERS ----------------------
// Normalise un chemin fourni par le client : octets nuls supprimés, antislashs
// convertis, segments vides / "." / ".." retirés. Le chemin résolu reste donc
// toujours sous la racine du serveur de jeu, quelle que soit l'entrée.
function normalizePteroPath(input) {
    const segments = String(input === undefined || input === null ? "" : input)
        .replace(/\0/g, "")
        .replace(/\\/g, "/")
        .split("/")
        .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
    return "/" + segments.join("/");
}

// Même normalisation, mais sous forme relative (sans "/" initial) : utilisée
// pour les noms passés à Pterodactyl avec une racine séparée. Renvoie "" si le
// nom ne contient rien d'exploitable après nettoyage.
function normalizePteroName(input) {
    return normalizePteroPath(input).replace(/^\//, "");
}

// N'autorise que des URL http(s) publiques pour le téléchargement distant
// effectué par le daemon Pterodactyl (prévention SSRF).
const PRIVATE_HOST_RE = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|169\.254(\.\d+){2}|\[?::1\]?|\[?f[cd][0-9a-f]{2}:.*|.*\.local|.*\.internal)$/i;

function isSafePullUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl));
    } catch (e) {
        return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    if (!host || PRIVATE_HOST_RE.test(host)) return false;
    return true;
}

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
        // Serveurs possédés ET serveurs partagés : chaque ligne porte sa colonne
        // `role` ("owner" / "collaborator") pour que la carte l'indique.
        const ownedAndSharedServers = await listUserServers(req.session.userId);

        // Fetch real Pterodactyl status for each server (parallel)
        const servers = await Promise.all(
            ownedAndSharedServers.map(async (server) => {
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
            `SELECT id, email, name, role, active, phone, address, city, postal_code, country, company, vat_number,
                    support_signature, stripe_payment_method_id, payment_method_brand, payment_method_last4,
                    payment_method_exp, totp_enabled, created_at
             FROM users WHERE id = $1`,
            [req.session.userId]
        );
        const account = result.rows[0];

        // Les valeurs à usage unique sont capturées PUIS retirées de la session
        // AVANT le rendu. Supprimer après res.render() arrive trop tard :
        // express-session sérialise la session pendant l'envoi de la réponse,
        // donc la suppression n'est pas enregistrée et les codes de secours
        // restaient affichés à chaque rechargement.
        const totpSetup = req.session.totpSetup || null;
        const recoveryCodes = req.session.recoveryCodes || null;
        const profileError = req.session.profileError || null;
        const profileSuccess = req.session.profileSuccess || null;
        // Jeton d'API tout juste créé : montré une seule fois, capturé PUIS
        // retiré de la session avant le rendu (même raison que les codes de
        // secours ci-dessus).
        const newApiToken = req.session.newApiToken || null;
        delete req.session.profileError;
        delete req.session.profileSuccess;
        delete req.session.recoveryCodes;
        delete req.session.newApiToken;

        // Récapitulatif de compte : ce que le client veut vérifier d'un coup
        // d'œil en arrivant. Une seule requête agrégée plutôt qu'un appel par
        // chiffre.
        const stats = await query(
            `SELECT
                (SELECT COUNT(*)::int FROM servers WHERE user_id = $1)                        AS servers,
                (SELECT COUNT(*)::int FROM invoices WHERE user_id = $1 AND status = 'unpaid') AS unpaid_invoices,
                (SELECT COUNT(*)::int FROM tickets  WHERE user_id = $1
                                                      AND status = ANY($2::text[]))           AS open_tickets`,
            [req.session.userId, ticketsLib.ACTIVE_STATUSES]
        );

        res.render("profile", {
            title: "PinCloud - Mon profil",
            account,
            stats: stats.rows[0],
            creditBalance: await getCreditBalance(req.session.userId),
            currency: await getCurrency(),
            paymentMethod: getPaymentMethodOf(account),
            // Écran d'activation en cours, et codes de secours fraîchement
            // générés : les deux ne transitent qu'une fois, par la session.
            totpSetup,
            recoveryCodes,
            recoveryCodesLeft: account && account.totp_enabled
                ? await twofactor.countUnusedRecoveryCodes(account.id)
                : 0,
            error: profileError,
            success: profileSuccess,
            apiTokens: await apitokens.listTokens(req.session.userId),
            newApiToken,
            apiTokenMax: apitokens.MAX_TOKENS_PER_USER,
        });
    } catch (err) {
        next(err);
    }
});

// POST /profile/api-tokens : crée un jeton d'API. Le jeton en clair n'est
// renvoyé qu'ici, via la session, pour un affichage unique.
router.post(
    "/profile/api-tokens",
    [body("name").optional({ checkFalsy: true }).trim().isLength({ max: 100 }).withMessage("Nom trop long.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.profileError = errors.array()[0].msg;
            return res.redirect("/profile#api");
        }
        try {
            const result = await apitokens.createToken(req.session.userId, req.body.name);
            if (!result.ok) {
                req.session.profileError = result.reason === "too_many"
                    ? `Tu as atteint la limite de ${apitokens.MAX_TOKENS_PER_USER} jetons actifs. Révoque-en un avant d'en créer un nouveau.`
                    : "Impossible de créer le jeton.";
                return res.redirect("/profile#api");
            }
            // Le jeton en clair transite une seule fois par la session, affiché
            // puis effacé au prochain rendu du profil.
            req.session.newApiToken = { token: result.token, name: result.record.name };
            req.session.profileSuccess = "Jeton créé. Copie-le maintenant : il ne sera plus affiché.";
            return res.redirect("/profile#api");
        } catch (err) {
            next(err);
        }
    }
);

// POST /profile/api-tokens/:id/revoke : révoque un jeton du compte.
router.post(
    "/profile/api-tokens/:id/revoke",
    [param("id").isInt().withMessage("Jeton invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.profileError = errors.array()[0].msg;
            return res.redirect("/profile#api");
        }
        try {
            const revoked = await apitokens.revokeToken(req.session.userId, req.params.id);
            req.session[revoked ? "profileSuccess" : "profileError"] = revoked
                ? "Jeton révoqué. Il ne fonctionne plus."
                : "Ce jeton est introuvable ou déjà révoqué.";
            return res.redirect("/profile#api");
        } catch (err) {
            next(err);
        }
    }
);

// POST /profile
router.post(
    "/profile",
    [
        // Bornes de longueur alignées sur les colonnes (db/init.sql) : une
        // valeur trop longue passait la validation puis levait un 500 opaque.
        body("phone").trim().notEmpty().withMessage("Le numéro de téléphone est requis.")
            .isLength({ max: 50 }).withMessage("Le téléphone ne peut pas dépasser 50 caractères."),
        body("address").trim().notEmpty().withMessage("L'adresse est requise.")
            .isLength({ max: 255 }).withMessage("L'adresse ne peut pas dépasser 255 caractères."),
        body("city").trim().notEmpty().withMessage("La ville est requise.")
            .isLength({ max: 100 }).withMessage("La ville ne peut pas dépasser 100 caractères."),
        body("postal_code").trim().notEmpty().withMessage("Le code postal est requis.")
            .isLength({ max: 20 }).withMessage("Le code postal ne peut pas dépasser 20 caractères."),
        body("country").trim().notEmpty().withMessage("Le pays est requis.")
            .isLength({ max: 100 }).withMessage("Le pays ne peut pas dépasser 100 caractères."),
        body("company").optional({ checkFalsy: true }).trim()
            .isLength({ max: 255 }).withMessage("La société ne peut pas dépasser 255 caractères."),
        body("vat_number").optional({ checkFalsy: true }).trim()
            .isLength({ max: 50 }).withMessage("Le numéro de TVA ne peut pas dépasser 50 caractères."),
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

// --- Double authentification -------------------------------------------------
//
// Trois routes : préparer (secret + QR), confirmer (exige un code valide),
// désactiver (exige le mot de passe). Le secret est écrit en base dès la
// préparation mais totp_enabled reste faux : rien ne change tant que le code
// n'est pas prouvé, donc un abandon en cours de route ne verrouille personne.

// POST /profile/2fa/setup
router.post("/profile/2fa/setup", async (req, res, next) => {
    try {
        const result = await query("SELECT id, email, totp_enabled FROM users WHERE id = $1", [req.session.userId]);
        const account = result.rows[0];
        if (!account) return res.redirect("/profile");
        if (account.totp_enabled) {
            req.session.profileError = "La double authentification est déjà active.";
            return res.redirect("/profile#securite");
        }

        const setup = await twofactor.beginSetup(account);
        // Le QR et le secret transitent par la session, pas par l'URL : une URL
        // se retrouve dans l'historique, les journaux du proxy et le Referer.
        req.session.totpSetup = { qr: setup.qr, secret: setup.secret };
        res.redirect("/profile#securite");
    } catch (err) {
        next(err);
    }
});

// POST /profile/2fa/confirm
router.post(
    "/profile/2fa/confirm",
    [body("token").trim().notEmpty().withMessage("Le code est requis.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.profileError = errors.array()[0].msg;
            return res.redirect("/profile#securite");
        }
        try {
            const result = await query("SELECT * FROM users WHERE id = $1", [req.session.userId]);
            const account = result.rows[0];
            if (!account || !account.totp_secret) {
                req.session.profileError = "Commence par préparer la double authentification.";
                return res.redirect("/profile#securite");
            }

            const outcome = await twofactor.confirmSetup(account, req.body.token);
            if (!outcome.ok) {
                req.session.profileError = "Code incorrect. Vérifie l'heure de ton téléphone et réessaie.";
                return res.redirect("/profile#securite");
            }

            delete req.session.totpSetup;
            // Les codes de secours ne sont montrés qu'une fois : ils sont
            // hachés en base, on ne peut pas les réafficher ensuite.
            req.session.recoveryCodes = outcome.recoveryCodes;
            req.session.profileSuccess = "Double authentification activée. Note tes codes de secours.";
            res.redirect("/profile#securite");
        } catch (err) {
            next(err);
        }
    }
);

// POST /profile/2fa/disable
//
// Exige le mot de passe : sans ça, une session volée suffirait à retirer
// précisément la protection qui devait la rendre inutile.
router.post(
    "/profile/2fa/disable",
    [body("password").notEmpty().withMessage("Le mot de passe est requis.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.profileError = errors.array()[0].msg;
            return res.redirect("/profile#securite");
        }
        try {
            const result = await query("SELECT id, password_hash FROM users WHERE id = $1", [req.session.userId]);
            const account = result.rows[0];
            if (!account || !(await bcrypt.compare(req.body.password, account.password_hash))) {
                req.session.profileError = "Mot de passe incorrect.";
                return res.redirect("/profile#securite");
            }

            await twofactor.disable(account.id);
            req.session.profileSuccess = "Double authentification désactivée.";
            res.redirect("/profile#securite");
        } catch (err) {
            next(err);
        }
    }
);

// POST /profile/2fa/recovery-codes : régénère le jeu complet.
router.post(
    "/profile/2fa/recovery-codes",
    [body("password").notEmpty().withMessage("Le mot de passe est requis.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.profileError = errors.array()[0].msg;
            return res.redirect("/profile#securite");
        }
        try {
            const result = await query("SELECT id, password_hash, totp_enabled FROM users WHERE id = $1", [req.session.userId]);
            const account = result.rows[0];
            if (!account || !account.totp_enabled) {
                req.session.profileError = "La double authentification n'est pas active.";
                return res.redirect("/profile#securite");
            }
            if (!(await bcrypt.compare(req.body.password, account.password_hash))) {
                req.session.profileError = "Mot de passe incorrect.";
                return res.redirect("/profile#securite");
            }

            req.session.recoveryCodes = await twofactor.regenerateRecoveryCodes(account.id);
            req.session.profileSuccess = "Nouveaux codes de secours. Les anciens ne fonctionnent plus.";
            res.redirect("/profile#securite");
        } catch (err) {
            next(err);
        }
    }
);

// --- Moyen de paiement enregistré et renouvellement automatique --------------

// POST /profile/payment-method : ouvre une session Stripe en mode « setup ».
// Aucun montant : la carte est simplement enregistrée pour les prélèvements à
// venir. C'est le seul moyen d'activer le renouvellement sur un serveur
// existant sans attendre le prochain paiement.
router.post("/profile/payment-method", payLimiter, async (req, res, next) => {
    try {
        await stripeLib.ensureConfig();
        if (!stripeLib.isConfigured()) {
            req.session.profileError = "Le paiement en ligne n'est pas configuré.";
            return res.redirect("/profile");
        }

        const userResult = await query(
            "SELECT id, email, name, stripe_customer_id FROM users WHERE id = $1",
            [req.session.userId]
        );
        const account = userResult.rows[0];
        if (!account) {
            req.session.profileError = "Compte introuvable.";
            return res.redirect("/profile");
        }

        const customerId = await stripeLib.getOrCreateCustomer(account);
        // Mémorisé tout de suite : si le client abandonne la session, on ne
        // recréera pas un second client Stripe à la tentative suivante.
        await query("UPDATE users SET stripe_customer_id = $2 WHERE id = $1", [account.id, customerId]);

        const baseUrl = `${req.protocol}://${req.get("host")}`;
        const session = await stripeLib.createSetupSession({
            customerId,
            userId: account.id,
            successUrl: `${baseUrl}/profile/payment-method/success?session_id={CHECKOUT_SESSION_ID}`,
            cancelUrl: `${baseUrl}/profile`,
        });
        return res.redirect(303, session.url);
    } catch (err) {
        console.error("[Carte] Session d'enregistrement impossible :", err.message);
        req.session.profileError = "Impossible d'ouvrir la page d'enregistrement de la carte.";
        return res.redirect("/profile");
    }
});

// GET /profile/payment-method/success : enregistre la carte après la session.
//
// Le webhook fait foi en production ; cette route couvre son délai pour que le
// client voie sa carte immédiatement. Les deux passent par savePaymentMethod,
// qui est idempotent (un simple UPDATE).
router.get("/profile/payment-method/success", async (req, res, next) => {
    const sessionId = typeof req.query.session_id === "string" ? req.query.session_id : "";
    if (!sessionId) return res.redirect("/profile");

    try {
        await stripeLib.ensureConfig();
        const session = await stripeLib.retrieveCheckoutSession(sessionId);

        // La session doit appartenir au compte connecté : sans ce contrôle,
        // un identifiant de session récupéré ailleurs rattacherait la carte
        // d'autrui à ce compte.
        const sessionUserId = session.metadata && session.metadata.pincloud_user_id;
        if (String(sessionUserId) !== String(req.session.userId)) {
            console.error(`[Carte] Session ${sessionId} refusée : utilisateur ${sessionUserId} ≠ ${req.session.userId}.`);
            req.session.profileError = "Cette session de paiement ne correspond pas à ton compte.";
            return res.redirect("/profile");
        }

        if (!session.setup_intent) {
            req.session.profileError = "La carte n'a pas été enregistrée.";
            return res.redirect("/profile");
        }

        const intent = typeof session.setup_intent === "string"
            ? await stripeLib.retrieveSetupIntent(session.setup_intent)
            : session.setup_intent;

        if (!intent || intent.status !== "succeeded" || !intent.payment_method) {
            req.session.profileError = "La carte n'a pas pu être validée.";
            return res.redirect("/profile");
        }

        const summary = await stripeLib.getPaymentMethodSummary(
            typeof intent.payment_method === "string" ? intent.payment_method : intent.payment_method.id
        );
        await savePaymentMethod(req.session.userId, {
            customerId: session.customer,
            paymentMethodId: summary.id,
            brand: summary.brand,
            last4: summary.last4,
            exp: summary.exp,
        });

        req.session.profileSuccess = "Carte enregistrée. Tu peux activer le renouvellement automatique sur tes serveurs.";
        return res.redirect("/profile#paiement");
    } catch (err) {
        console.error("[Carte] Enregistrement impossible :", err.message);
        req.session.profileError = "Impossible d'enregistrer la carte.";
        return res.redirect("/profile");
    }
});

// POST /profile/payment-method/delete
router.post("/profile/payment-method/delete", async (req, res, next) => {
    try {
        const result = await removePaymentMethod(req.session.userId);
        // removePaymentMethod renvoie removed:false quand il n'y avait aucune
        // carte à retirer. Annoncer « Carte retirée. » dans ce cas laisse croire
        // qu'un moyen de paiement enregistré vient d'être supprimé.
        if (!result.removed) {
            // Un serveur peut avoir gardé auto_renew alors que la carte a
            // disparu par ailleurs : la coupure a bien eu lieu, elle est dite.
            req.session.profileError = result.autoRenewDisabled > 0
                ? `Aucune carte n'est enregistrée sur ton compte. Le renouvellement automatique a été désactivé sur ${result.autoRenewDisabled} serveur(s).`
                : "Aucune carte n'est enregistrée sur ton compte.";
            return res.redirect("/profile#paiement");
        }
        req.session.profileSuccess = result.autoRenewDisabled > 0
            ? `Carte retirée. Le renouvellement automatique a été désactivé sur ${result.autoRenewDisabled} serveur(s).`
            : "Carte retirée.";
        res.redirect("/profile#paiement");
    } catch (err) {
        next(err);
    }
});

// POST /servers/:id/auto-renew : active ou coupe le renouvellement automatique.
//
// Propriétaire uniquement : un collaborateur gère le serveur, pas le compte
// bancaire de son propriétaire.
router.post(
    "/servers/:id/auto-renew",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/dashboard");
        }

        try {
            const access = await getServerAccess(req.params.id, req.session.userId);
            if (!access) {
                return res.status(404).render("error", {
                    title: "Serveur non trouvé",
                    message: "Ce serveur n'existe pas ou ne t'est pas partagé.",
                    user: res.locals.user,
                });
            }
            if (access.role !== "owner") {
                req.session.flash = { type: "error", message: "Seul le propriétaire gère le renouvellement." };
                return res.redirect(`/servers/${req.params.id}#abonnement`);
            }

            const enable = !!req.body.enable;

            // Activer sans carte enregistrée promettrait un renouvellement qui
            // ne peut pas avoir lieu.
            if (enable) {
                const card = await query(
                    "SELECT stripe_payment_method_id FROM users WHERE id = $1",
                    [req.session.userId]
                );
                if (!card.rows[0] || !card.rows[0].stripe_payment_method_id) {
                    req.session.flash = {
                        type: "error",
                        message: "Enregistre d'abord une carte depuis ton profil pour activer le renouvellement automatique.",
                    };
                    return res.redirect(`/servers/${req.params.id}#abonnement`);
                }
            }

            await query(
                "UPDATE servers SET auto_renew = $2, auto_renew_last_error = NULL WHERE id = $1 AND user_id = $3",
                [req.params.id, enable, req.session.userId]
            );

            req.session.flash = {
                type: "success",
                message: enable
                    ? "Renouvellement automatique activé. Tu seras débité quelques jours avant l'échéance."
                    : "Renouvellement automatique désactivé. Pense à renouveler à la main avant l'échéance.",
            };
            res.redirect(`/servers/${req.params.id}#abonnement`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /profile/signature
//
// Signature apposée aux réponses de support. Réservée à l'équipe : la clause
// `role IN ('admin', 'staff')` de l'UPDATE fait porter la règle par la base,
// et pas seulement par la garde en amont — un client qui poste directement sur
// cette route ne modifie aucune ligne.
const MAX_SIGNATURE_LENGTH = 1000;

router.post(
    "/profile/signature",
    [
        body("support_signature")
            .isLength({ max: MAX_SIGNATURE_LENGTH })
            .withMessage(`La signature ne peut pas dépasser ${MAX_SIGNATURE_LENGTH} caractères.`),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.profileError = errors.array()[0].msg;
            return res.redirect("/profile#signature");
        }

        if (req.session.userRole !== "admin" && req.session.userRole !== "staff") {
            req.session.profileError = "Seule l'équipe support dispose d'une signature.";
            return res.redirect("/profile");
        }

        // Une signature vide vaut « pas de signature » : on stocke NULL plutôt
        // qu'une chaîne vide, pour que la case à cocher de réponse sache qu'il
        // n'y a rien à apposer.
        const raw = (req.body.support_signature || "").trim();
        try {
            await query(
                "UPDATE users SET support_signature = $1 WHERE id = $2 AND role IN ('admin', 'staff')",
                [raw || null, req.session.userId]
            );
            req.session.profileSuccess = raw ? "Signature enregistrée." : "Signature supprimée.";
            res.redirect("/profile#signature");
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

            // Une adresse changée n'est plus une adresse confirmée : sans
            // remise à zéro de email_verified_at, un compte reste « vérifié »
            // sur une boîte que son titulaire n'a jamais prouvé posséder.
            //
            // ARBITRAGE (même règle qu'à l'inscription, routes/auth.js) : la
            // confirmation n'est exigée que si l'e-mail peut effectivement
            // partir. MAIL_ENABLED est à false par défaut ; exiger une
            // vérification sans canal pour l'envoyer enfermerait le client
            // dehors sur une adresse à laquelle personne n'écrira jamais. Le
            // jeton est donc créé et envoyé D'ABORD : on ne dé-vérifie le
            // compte que si le message est réellement parti. En cas d'échec,
            // le compte reste vérifié (comportement d'avant) et un
            // avertissement est tracé. Si le message part, la session est
            // fermée — /login refuse les comptes non vérifiés, un client qui
            // resterait connecté contournerait la confirmation qu'on vient
            // d'exiger — et /verification/renvoyer, affiché sous le message
            // d'erreur de /login, sert de filet si le lien se perd.
            const sent = await sendEmailVerification({ id: user.id, email, name: user.name });

            if (!sent.sent) {
                console.warn(
                    `[Profil] Vérification e-mail contournée pour ${email} : envoi indisponible (${sent.reason}). ` +
                    "Le compte reste vérifié — active MAIL_ENABLED et la configuration SMTP " +
                    "pour que le changement d'adresse impose une confirmation."
                );
                await verification.clearVerificationTokens(user.id).catch(() => {});
                return rotateSession(req, "Email mis à jour.", (sessionErr) => {
                    if (sessionErr) return next(sessionErr);
                    res.redirect("/profile");
                });
            }

            await query("UPDATE users SET email_verified_at = NULL WHERE id = $1", [user.id]);
            // Toutes les sessions du compte tombent, pas seulement celle-ci :
            // un cookie ouvert ailleurs rendrait la déconnexion cosmétique.
            await query("DELETE FROM session WHERE sess ->> 'userId' = $1", [String(user.id)]);

            return req.session.regenerate((sessionErr) => {
                if (sessionErr) return next(sessionErr);
                res.locals.user = null;
                res.locals.openTicketsCount = 0;
                res.locals.csrfToken = generateCsrfToken(req);
                return res.render("login", {
                    title: "Connexion",
                    error:
                        `Adresse mise à jour. Un lien de confirmation vient d'être envoyé à ${email} : ` +
                        "ouvre-le pour réactiver ton accès.",
                    values: { email },
                });
            });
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
        // Borne haute : bcrypt ignore au-delà de 72 octets, deux mots de passe
        // partageant ce préfixe seraient interchangeables.
        body("new_password").isLength({ min: 8, max: 72 }).withMessage("Le nouveau mot de passe doit faire entre 8 et 72 caractères."),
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
            return rotateSession(req, "Mot de passe mis à jour.", (sessionErr) => {
                if (sessionErr) return next(sessionErr);
                res.redirect("/profile");
            });
        } catch (err) {
            next(err);
        }
    }
);

// POST /promo/validate : vérifie un code promo et renvoie sa remise, pour que le
// récapitulatif de /configurer affiche le montant à payer sans avoir à déployer.
// Le code n'est PAS consommé ici : l'incrémentation reste faite au paiement, et
// buildDeploymentInvoice revalide tout côté serveur. La réponse est donc
// purement indicative et ne peut pas servir à obtenir une remise non méritée.
// Route publique : /configurer est accessible sans compte.
router.post("/promo/validate", promoLimiter, async (req, res) => {
    const code = typeof req.body.code === "string" ? req.body.code.trim() : "";
    const offerSlug = typeof req.body.offer_slug === "string" ? req.body.offer_slug.trim() : "";

    if (!code) {
        return res.json({ valid: false, message: "Saisis un code promo." });
    }
    // promo_codes.code est en VARCHAR(50) : au-delà, inutile d'interroger la base.
    if (code.length > 50) {
        return res.json({ valid: false, message: "Code promo invalide." });
    }

    try {
        const offerResult = await query(
            `SELECT o.slug FROM offers o
             JOIN categories c ON c.id = o.category_id
             WHERE o.slug = $1 AND o.active = true AND c.active = true`,
            [offerSlug]
        );
        if (offerResult.rows.length === 0) {
            return res.json({ valid: false, message: "Sélectionne d'abord une offre." });
        }

        const promo = await getActivePromoCode(code, offerResult.rows[0].slug);
        if (!promo) {
            // Message unique, qui ne distingue pas inexistant / expiré / épuisé :
            // sinon l'endpoint renseigne sur le catalogue de codes existants.
            return res.json({
                valid: false,
                message: "Code promo invalide, expiré ou non applicable à cette offre.",
            });
        }

        return res.json({
            valid: true,
            code: promo.code,
            discount_type: promo.discount_type,
            discount_value: parseFloat(promo.discount_value),
        });
    } catch (err) {
        console.error("[Promo] Erreur de validation :", err.message);
        return res.status(500).json({ valid: false, message: "Vérification impossible. Réessaie." });
    }
});

// POST /deploy : crée la facture + session Stripe, le serveur n'est créé qu'après paiement
router.post(
    "/deploy",
    deployLimiter,
    [
        body("offer_slug").trim().notEmpty().withMessage("Une offre est requise."),
        body("location_id").isInt().withMessage("Une localisation est requise."),
        // Le nom est borné à la taille de la colonne servers.name (VARCHAR(100)) :
        // au-delà, le serveur serait créé sur Pterodactyl puis l'INSERT échouerait,
        // laissant un serveur orphelin facturé à personne.
        body("server_name").trim().notEmpty().withMessage("Un nom de serveur est requis.")
            .isLength({ max: 100 }).withMessage("Le nom du serveur ne peut pas dépasser 100 caractères.")
            .matches(/^[^\u0000-\u001f\u007f]+$/).withMessage("Le nom du serveur contient des caractères invalides."),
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

            // La facture est créée dans tous les cas, y compris à 0 : c'est elle
            // qui porte les données de déploiement, et le crédit de parrainage
            // ne peut se déduire que d'une facture existante.
            let invoice = await createInvoice({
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

            // Crédit de parrainage : déduit ici, avant Stripe, pour que le
            // client ne paie que le reste. Il est restitué si la facture est
            // annulée (voir cancelInvoice). La déduction est atomique : deux
            // commandes simultanées ne peuvent pas dépenser le même solde.
            let creditApplied = 0;
            if (req.body.use_credit) {
                const credit = await applyCreditToInvoice({
                    invoiceId: invoice.id,
                    userId: req.session.userId,
                });
                if (credit.applied > 0) {
                    invoice = credit.invoice;
                    creditApplied = credit.applied;
                }
            }

            const amountDue = parseFloat(invoice.amount) || 0;

            // Rien à payer : offre gratuite, code promo à 100 % ou crédit
            // couvrant tout le montant. Pas de session Stripe du tout.
            if (amountDue <= 0) {
                console.log("[Free deploy] Facture sans reste à payer", {
                    invoiceId: invoice.id,
                    offer: offer.slug,
                    creditApplied,
                });
                const paidInvoice = await markInvoicePaid(invoice.id);
                try {
                    const result = await fulfillPendingDeployment(paidInvoice || invoice);

                    // fulfillPendingDeployment renvoie null sans lever d'erreur
                    // (facture déjà liée à un serveur, ou réclamation atomique
                    // perdue). Sans ce contrôle, on annonçait « Ton serveur est
                    // déployé » alors qu'aucun serveur n'avait été créé.
                    if (!result || !result.server) {
                        console.error("[Free deploy] Aucun serveur créé pour la facture", invoice.id);
                        req.session.flash = {
                            type: "error",
                            message: "Le déploiement n'a pas abouti. Contacte le support en indiquant la facture " + invoice.invoice_number + ".",
                        };
                        return res.redirect(`/invoices/${invoice.id}`);
                    }

                    // Sans Pterodactyl, le serveur n'existe qu'en base et reste
                    // « pending » : le dire plutôt que d'annoncer un serveur prêt.
                    req.session.flash = result.provisioned === false
                        ? {
                            type: "error",
                            message: "Ta commande est enregistrée, mais le serveur n'a pas pu être provisionné automatiquement. L'équipe prend le relais.",
                        }
                        : {
                            type: "success",
                            message: creditApplied > 0
                                ? `Ton serveur est déployé. ${formatPrice(creditApplied, pricing.currency)} de crédit ont couvert la totalité, aucun paiement requis.`
                                : `Ton serveur est déployé. Facture à 0 ${pricing.currency}, aucun paiement requis.`,
                        };
                    return res.redirect("/dashboard");
                } catch (deployErr) {
                    console.error("[Free deploy] Error", deployErr);
                    req.session.flash = {
                        type: "error",
                        message: deployErr.message && deployErr.message.includes("Pterodactyl")
                            ? "Le déploiement a échoué : l'infrastructure n'est pas joignable. Contacte le support."
                            : "Le déploiement a échoué. Contacte le support avec ta facture.",
                    };
                    return res.redirect(`/invoices/${invoice.id}`);
                }
            }

            await stripeLib.ensureConfig();
            if (!stripeLib.isConfigured()) {
                // Le crédit déjà déduit revient au client avec l'annulation.
                await cancelInvoice(invoice.id);
                req.session.flash = { type: "error", message: "Le paiement en ligne n'est pas configuré." };
                return res.redirect("/configurer");
            }

            // Renouvellement automatique demandé : on rattache la commande à un
            // client Stripe et on enregistre la carte pour les prélèvements à
            // venir. Le drapeau est repris après paiement, dans
            // pending_deployment, pour activer auto_renew sur le serveur créé.
            const wantsAutoRenew = !!req.body.auto_renew;
            let customerId = null;
            if (wantsAutoRenew) {
                const accountResult = await query(
                    "SELECT id, email, name, stripe_customer_id FROM users WHERE id = $1",
                    [req.session.userId]
                );
                customerId = await stripeLib.getOrCreateCustomer(accountResult.rows[0]);
                await query("UPDATE users SET stripe_customer_id = $2 WHERE id = $1", [req.session.userId, customerId]);
                await query(
                    `UPDATE invoices SET pending_deployment = pending_deployment || '{"auto_renew": true}'::jsonb
                     WHERE id = $1 AND pending_deployment IS NOT NULL`,
                    [invoice.id]
                );
            }

            const baseUrl = `${req.protocol}://${req.get("host")}`;
            const session = await stripeLib.createCheckoutSession({
                invoice,
                user: { email: req.session.userEmail, name: req.session.userName },
                saveCard: wantsAutoRenew,
                customerId,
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
                        await applyPaidOfferChange(updated);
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

// Rendu de la fiche serveur telle que la voit UN utilisateur donné.
//
// `viewerId` est l'identité dont on calcule les droits : la session en usage
// normal, le propriétaire du serveur quand l'administration ouvre la « Vue
// utilisateur » (GET /admin/servers/:id/user-view). Le reste de la page dérive
// déjà de server.user_id — facture, moyen de paiement, crédit, accès SFTP —,
// donc rejouer le même code avec l'identité du propriétaire suffit à obtenir
// exactement son écran, sans dupliquer 250 lignes de chargement qui
// divergeraient à la première évolution.
//
// `adminPreview` ne change AUCUNE donnée : il ne fait que passer le drapeau à
// la vue (bandeau + contenu inerte) et neutraliser les affichages à usage
// unique de la session — voir plus bas.
async function renderServerPage(req, res, { viewerId, adminPreview = false, previewOwner = null }) {
            // Fiche accessible au propriétaire comme aux collaborateurs ; c'est
            // le rôle qui décide de ce que la vue propose.
            const access = await getServerAccess(req.params.id, viewerId);
            if (!access) {
                return res.status(404).render("error", {
                    title: "Serveur non trouvé",
                    message: "Ce serveur n'existe pas ou ne t'est pas partagé.",
                    user: res.locals.user,
                });
            }

            const isOwner = access.role === "owner";
            const server = withExpiry(access.server);
            let pteroStatus = null;
            let pteroError = null;
            let eggs = [];
            let eggsError = null;
            let invoice = null;

            // La facture est celle du propriétaire : un collaborateur n'a aucun
            // accès à la facturation, on ne la charge donc même pas pour lui.
            if (isOwner) {
                try {
                    invoice = await getInvoiceByServerId(server.id);
                } catch (e) {
                    console.error("Invoice load error", e);
                }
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

            // Propriétaire du serveur : c'est sa carte qui sera débitée par le
            // renouvellement automatique, pas celle du visiteur.
            const ownerResult = await query(
                `SELECT id, stripe_payment_method_id, payment_method_brand, payment_method_last4, payment_method_exp
                 FROM users WHERE id = $1`,
                [server.user_id]
            );
            const owner = ownerResult.rows[0] || null;

            let pteroLimits = null;
            await ptero.ensureConfig();
            if (ptero.isConfigured() && server.pterodactyl_server_id) {
                try {
                    pteroLimits = await ptero.getServerLimits(server.pterodactyl_server_id);
                } catch (e) {
                    console.error("Ptero limits load error", e);
                }
            }

            let backups = [];
            let backupsError = null;
            let backupLimit = null;
            let autoBackupHours = 0;
            let startupVars = [];
            let consoleError = null;
            let schedules = [];
            let schedulesError = null;
            let databases = [];
            let databasesError = null;
            await ptero.ensureConfig();
            if (ptero.isConfigured() && server.pterodactyl_uuid) {
                try {
                    pteroStatus = await ptero.getServerStatus(server.pterodactyl_uuid);
                } catch (e) {
                    pteroError = e.message;
                }
                // Un échec de listage ne doit pas empêcher l'affichage de la page.
                try {
                    backups = await ptero.listBackups(server.pterodactyl_uuid);
                } catch (e) {
                    backupsError = e.message;
                }
                // Nombre de slots : sans lui, le client ne comprend pas pourquoi
                // une sauvegarde en remplace une autre.
                try {
                    backupLimit = await ptero.getBackupLimit(server.pterodactyl_uuid);
                } catch (e) {
                    backupLimit = null;
                }
                try {
                    startupVars = await ptero.getStartupVariables(server.pterodactyl_uuid);
                } catch (e) {
                    startupVars = [];
                }
                // Tâches planifiées et bases de données : un échec de listage
                // ne doit pas empêcher l'affichage du reste de la page.
                try {
                    schedules = await ptero.listSchedules(server.pterodactyl_uuid);
                } catch (e) {
                    schedulesError = e.message;
                }
                if (access.role === "owner") {
                    try {
                        databases = await ptero.listDatabases(server.pterodactyl_uuid);
                    } catch (e) {
                        databasesError = e.message;
                    }
                }
                try {
                    autoBackupHours = await getAutoBackupIntervalHours();
                } catch (e) {
                    autoBackupHours = 0;
                }

                // La console se connecte au démon Wings du nœud, dont l'hôte
                // diffère du panel et change d'un nœud à l'autre : on le
                // découvre ici pour l'autoriser dans la CSP de cette page.
                try {
                    const socketInfo = await ptero.getConsoleSocket(server.pterodactyl_uuid);
                    allowDaemonOrigin(res, ptero.originOf(socketInfo.socket));
                } catch (e) {
                    consoleError = e.message;
                }
            }

            // ---------------------- ACCÈS SFTP ----------------------
            // L'hôte et le port du nœud ne sont connus que du panel, et
            // l'identifiant SFTP s'écrit « <utilisateur panel>.<identifiant> ».
            // Le compte panel concerné est celui du propriétaire du serveur :
            // c'est lui qui porte l'accès SFTP (d'où la régénération du mot de
            // passe réservée au propriétaire).
            let sftp = null;
            let sftpError = null;
            if (ptero.isConfigured() && server.pterodactyl_uuid) {
                try {
                    const ownerResult = await query("SELECT email FROM users WHERE id = $1", [server.user_id]);
                    const ownerEmail = ownerResult.rows[0] ? ownerResult.rows[0].email : null;
                    const details = await ptero.getServerDetails(server.pterodactyl_uuid);
                    if (details && details.sftp && details.identifier && ownerEmail) {
                        sftp = {
                            host: details.sftp.ip,
                            port: details.sftp.port,
                            username: `${pteroUsernameFromEmail(ownerEmail)}.${details.identifier}`,
                        };
                    } else {
                        // Serveur encore en installation : le panel n'expose pas
                        // encore d'accès SFTP.
                        sftpError = "Les accès SFTP ne sont pas encore disponibles pour ce serveur.";
                    }
                } catch (e) {
                    // Un panel injoignable ne doit pas faire tomber la fiche.
                    sftpError = e.message;
                }
            }

            // Motif « flash » : le mot de passe SFTP en clair n'est gardé que le
            // temps d'une redirection et disparaît dès qu'il a été affiché une
            // fois. Il n'est stocké nulle part ailleurs en clair.
            //
            // En « Vue utilisateur » on n'y touche pas : la session est celle de
            // l'ADMIN, pas du propriétaire. Le lire brûlerait l'affichage unique
            // d'un mot de passe que l'admin vient de générer pour son propre
            // serveur, et l'afficherait ici sur la fiche de quelqu'un d'autre.
            const sftpPassword = adminPreview ? null : (req.session.sftpPassword || null);
            if (!adminPreview) delete req.session.sftpPassword;

            // ---------------------- COLLABORATEURS ----------------------
            // listCollaborators ne filtre pas sur le propriétaire : c'est ici
            // qu'on décide de ne pas exposer la liste des invités (donc leurs
            // emails) à un collaborateur, qui ne peut de toute façon pas la
            // modifier.
            let collaborators = [];
            let collaboratorsError = null;
            if (isOwner) {
                try {
                    collaborators = await listCollaborators(server.id);
                } catch (e) {
                    collaboratorsError = e.message;
                }
            }

            // ---------------------- CHANGEMENT DE GAMME ----------------------
            // Réservé au propriétaire : l'opération engage le prix du contrat.
            // Chaque offre proposée est chiffrée par la MÊME fonction que celle
            // qui facturera : le montant affiché ne peut pas différer du montant
            // prélevé.
            let offerChoices = [];
            let currentOffer = null;
            let pendingOfferChange = null;
            // Crédit du propriétaire, pour le rappeler au moment de renouveler :
            // un client oubliait qu'il avait un avoir à dépenser.
            let creditBalance = 0;
            let serverActivity = [];
            if (isOwner) {
                try {
                    creditBalance = await getCreditBalance(server.user_id);
                    serverActivity = await activity.forServer(server.id, 30);
                    const changeable = await listChangeableOffers(server);
                    currentOffer = changeable.current;
                    pendingOfferChange = await getPendingChange(server.id);
                    offerChoices = await Promise.all(
                        changeable.offers.map(async (offer) => ({
                            offer,
                            quote: await quoteOfferChange({ server, targetSlug: offer.slug }),
                        }))
                    );
                } catch (e) {
                    console.error("Offer change list error", e);
                }
            }

            res.render("server", {
                title: `PinCloud - ${server.name}`,
                server,
                invoice,
                currentOffer,
                offerChoices,
                pendingOfferChange,
                creditBalance,
                autoRenewLeadDays: await getLeadDays(),
                serverActivity,
                activityLabel: activity.actionLabel,
                // Permissions du visiteur : un collaborateur ne voit que les
                // onglets de ses domaines. Le propriétaire a tout à true.
                serverPerms: access.perms,
                collabPermissions: accessLib.COLLAB_PERMISSIONS,
                collabPermissionLabels: accessLib.COLLAB_PERMISSION_LABELS,
                pteroStatus,
                pteroError,
                eggs,
                eggsError,
                billingPeriods: periodsResult.rows,
                offerLimits: pteroLimits,
                backups,
                backupsError,
                backupLimit,
                autoBackupHours,
                startupVars,
                consoleError,
                // "owner" ou "collaborator" : la vue masque ce qui est réservé
                // au propriétaire plutôt que de laisser buter sur un refus.
                serverRole: access.role,
                sftp,
                sftpError,
                sftpPassword,
                collaborators,
                collaboratorsError,
                // La console n'a de sens que si le serveur est réellement lié au panel.
                consoleEnabled: ptero.isConfigured() && Boolean(server.pterodactyl_uuid),
                // Carte du PROPRIÉTAIRE du serveur, pas du visiteur : c'est
                // elle qui sera débitée. Un collaborateur ne voit de toute
                // façon pas le bloc, mais la donnée doit être juste.
                paymentMethod: getPaymentMethodOf(owner),
                schedules,
                schedulesError,
                databases,
                databasesError,
                // Identifiants de la base tout juste créée : affichés une seule
                // fois puis retirés de la session. Le mot de passe n'est jamais
                // stocké de notre côté, le panel ne le renvoie qu'à la création.
                // Même raison qu'au-dessus de ne pas y toucher en « Vue
                // utilisateur » : la session est celle de l'admin.
                newDatabase: adminPreview ? null : (req.session.newDatabase || null),
                // Lus par la vue pour poser le bandeau et rendre le contenu
                // inerte. Passés dans les données de rendu et non via
                // res.locals : ejs-mate n'expose pas res.locals sous `locals`,
                // et la vue lirait undefined.
                adminPreview,
                previewOwner,
            });
            if (!adminPreview) delete req.session.newDatabase;
}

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
            await renderServerPage(req, res, { viewerId: req.session.userId });
        } catch (err) {
            next(err);
        }
    }
);

// POST /servers/:id/power
router.post(
    "/servers/:id/power",
    powerLimiter,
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
            // Exploitation courante : ouverte aux collaborateurs.
            const context = await loadServerContext(req, res, { permission: "console" });
            if (!context) return;

            await ptero.sendPowerAction(context.server.pterodactyl_uuid, req.body.signal);
            await activity.log({ req, serverId: context.server.id, serverName: context.server.name, action: "server.power", detail: req.body.signal });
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
            // Propriétaire seul : le renouvellement crée une facture au nom du
            // titulaire du serveur et engage un paiement. Un collaborateur n'a
            // aucun lien contractuel avec l'abonnement.
            // requireUuid = false : un serveur pas encore provisionné doit
            // pouvoir être renouvelé.
            const context = await loadServerContext(req, res, { ownerOnly: true, requireUuid: false });
            if (!context) return;
            const server = context.server;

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

// POST /servers/:id/change-offer : montée ou descente en gamme.
//
// Propriétaire seul, comme le renouvellement : l'opération change le prix
// récurrent de l'abonnement. Un collaborateur gère le serveur, pas le contrat.
router.post(
    "/servers/:id/change-offer",
    [
        param("id").isInt().withMessage("ID invalide."),
        body("offer_slug").trim().notEmpty().withMessage("Offre invalide.").isLength({ max: 255 }),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/servers/${req.params.id}`);
        }

        try {
            const context = await loadServerContext(req, res, { ownerOnly: true, requireUuid: false });
            if (!context) return;
            const server = context.server;

            const result = await requestOfferChange({
                server,
                targetSlug: req.body.offer_slug,
                userId: req.session.userId,
            });

            if (!result.ok) {
                req.session.flash = { type: "error", message: result.error };
                return res.redirect(`/servers/${server.id}#offre`);
            }

            await activity.log({
                req, serverId: server.id, serverName: server.name,
                action: "server.offer_change_requested",
                detail: `${result.kind === "downgrade" ? "descente" : "montée"} vers ${result.quote.target.name}`,
            });

            // Descente en gamme : appliquée sur-le-champ, rien à encaisser.
            if (result.kind === "downgrade") {
                req.session.flash = {
                    type: "success",
                    message:
                        `Ton serveur passe à « ${result.quote.target.name} ». ` +
                        `Ton prochain renouvellement sera facturé ${formatPrice(result.quote.monthlyAfter, result.quote.currency)} par mois.` +
                        (result.applied && !result.applied.panelUpdated && server.pterodactyl_server_id
                            ? " Les nouvelles limites seront appliquées au panel sous peu."
                            : ""),
                };
                return res.redirect(`/servers/${server.id}#offre`);
            }

            // Montée en gamme : à payer avant application.
            const invoice = result.invoice;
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
            console.error("Change offer error", err);
            req.session.flash = { type: "error", message: err.message || "Erreur lors du changement d'offre." };
            return res.redirect(`/servers/${req.params.id}#offre`);
        }
    }
);

// POST /servers/:id/change-offer/cancel : abandonne une montée en gamme non
// payée. Libère l'emplacement unique pour en demander une autre.
router.post(
    "/servers/:id/change-offer/cancel",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/servers/${req.params.id}`);
        }

        try {
            const context = await loadServerContext(req, res, { ownerOnly: true, requireUuid: false });
            if (!context) return;

            const cancelled = await cancelPendingChange(context.server.id);
            // La facture correspondante est annulée elle aussi : la laisser
            // impayée ferait relancer le client pour un changement abandonné.
            if (cancelled && cancelled.invoice_id) {
                await cancelInvoice(cancelled.invoice_id);
            }
            req.session.flash = {
                type: cancelled ? "success" : "error",
                message: cancelled
                    ? "Demande de changement d'offre annulée."
                    : "Aucune demande de changement d'offre en attente.",
            };
            return res.redirect(`/servers/${context.server.id}#offre`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /servers/:id/cancel : résiliation immédiate par le propriétaire.
//
// Action irréversible : le serveur, ses fichiers et ses sauvegardes sont
// détruits tout de suite. Réservée au propriétaire (elle engage le contrat) et
// protégée par une confirmation : le client doit ressaisir le nom exact du
// serveur. Sans cette route, se débarrasser d'un serveur imposait de couper le
// renouvellement auto et d'attendre l'expiration, ou d'ouvrir un ticket.
//
// Pas de remboursement de la période déjà réglée : c'est le client qui décide
// de partir avant l'échéance, et l'interface l'annonce clairement — même
// principe que la descente de gamme.
router.post(
    "/servers/:id/cancel",
    [
        param("id").isInt().withMessage("ID invalide."),
        body("confirm_name").trim().notEmpty().withMessage("Confirmation requise."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/servers/${req.params.id}#resiliation`);
        }

        try {
            const context = await loadServerContext(req, res, { ownerOnly: true, requireUuid: false });
            if (!context) return;
            const server = context.server;

            // Confirmation forte : le nom ressaisi doit correspondre exactement.
            // Barrière volontaire contre le clic accidentel sur une action
            // irréversible.
            if (req.body.confirm_name.trim() !== server.name) {
                req.session.flash = {
                    type: "error",
                    message: "Le nom saisi ne correspond pas. Le serveur n'a pas été résilié.",
                };
                return res.redirect(`/servers/${server.id}#resiliation`);
            }

            // Factures impayées relevées AVANT la suppression : invoices.server_id
            // est ON DELETE SET NULL, une fois le serveur parti plus rien ne les
            // relie à lui.
            const pendingInvoices = await query(
                "SELECT id FROM invoices WHERE server_id = $1 AND status = 'unpaid'",
                [server.id]
            );

            // Une demande de changement de gamme en attente n'a plus d'objet.
            await cancelPendingChange(server.id);

            // Journalisé AVANT le DELETE : ensuite server_id passe à NULL
            // (ON DELETE SET NULL), le nom conservé dans le detail garde l'entrée
            // lisible.
            await activity.log({ req, serverId: server.id, serverName: server.name, action: "server.cancelled", detail: "résiliation par le client" });
            await query("DELETE FROM servers WHERE id = $1", [server.id]);

            // Pterodactyl après la base : irréversible, on ne le déclenche
            // qu'une fois la suppression validée en base.
            if (server.pterodactyl_server_id && ptero.isConfigured()) {
                try {
                    await ptero.deleteServer(server.pterodactyl_server_id);
                } catch (e) {
                    console.error("Pterodactyl delete error (résiliation client)", e);
                }
            }

            // Factures impayées annulées : le serveur n'existe plus, rien n'est
            // dû. cancelInvoice restitue le crédit de parrainage qui y avait été
            // déduit (un UPDATE direct le ferait disparaître de la comptabilité).
            for (const inv of pendingInvoices.rows) {
                await cancelInvoice(inv.id);
            }

            req.session.flash = {
                type: "success",
                message: `Le serveur « ${server.name} » a été résilié et supprimé. Toute facture impayée le concernant a été annulée.`,
            };
            return res.redirect("/dashboard");
        } catch (err) {
            console.error("Server cancel error", err);
            req.session.flash = { type: "error", message: "La résiliation a échoué. Réessaie ou contacte le support." };
            return res.redirect(`/servers/${req.params.id}#resiliation`);
        }
    }
);

// POST /servers/:id/reinstall
router.post(
    "/servers/:id/reinstall",
    reinstallLimiter,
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
            // Propriétaire seul : changer d'egg réinstalle le serveur et efface
            // toutes les données. Irréversible, donc réservé au titulaire.
            const context = await loadServerContext(req, res, { ownerOnly: true, requireUuid: false });
            if (!context) return;

            const server = context.server;
            if (!server.pterodactyl_server_id) {
                req.session.flash = { type: "error", message: "Ce serveur n'est pas encore provisionné." };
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
            await activity.log({ req, serverId: server.id, serverName: server.name, action: "server.reinstall", detail: `egg #${eggId}` });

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
// Toutes les routes /files/* sont ouvertes aux collaborateurs : le partage
// d'administration n'aurait aucun intérêt sans l'accès aux fichiers, et les
// sous-utilisateurs Pterodactyl reçoivent les permissions file.* correspondantes.

// Étend connect-src de la réponse en cours avec l'origine du démon Wings.
// helmet écrit l'en-tête avant que la route s'exécute, et l'hôte du nœud n'est
// connu qu'après l'appel au panel : on complète donc l'en-tête déjà posé.
// Deux pages en dépendent : la console (WebSocket vers le nœud) et le
// gestionnaire de fichiers (envoi du multipart vers le nœud).
function allowDaemonOrigin(res, origin) {
    if (!origin) return;
    const header = res.getHeader("Content-Security-Policy");
    if (typeof header !== "string" || header.includes(origin)) return;
    res.setHeader(
        "Content-Security-Policy",
        header.replace(/connect-src ([^;]*)/, (match, sources) => `connect-src ${sources} ${origin}`)
    );
}

// Message unique pour toutes les actions fermées aux collaborateurs : le refus
// doit être explicite (« tu n'as pas le droit ») et non un « serveur
// introuvable », qui laisserait croire à un bug.
const OWNER_ONLY_MESSAGE = "Cette action est réservée au propriétaire du serveur.";

// Contexte d'accès d'une route serveur rendue en HTML.
// L'autorisation vient de getServerAccess (contrainte portée par le SQL) :
//   - aucun accès          → « Serveur introuvable » + retour au tableau de bord
//   - ownerOnly + invité   → refus explicite + retour à la fiche serveur
//   - requireUuid          → refus si le serveur n'est pas encore lié au panel
// Retourne null quand la réponse a déjà été envoyée, sinon
// { id, server, role, isOwner }.
async function loadServerContext(req, res, options = {}) {
    const { ownerOnly = false, requireUuid = true, redirectTo = null, permission = null } = options;

    const access = await getServerAccess(req.params.id, req.session.userId);
    if (!access) {
        req.session.flash = { type: "error", message: "Serveur introuvable." };
        res.redirect("/dashboard");
        return null;
    }

    const id = access.server.id;
    const back = redirectTo || `/servers/${id}`;
    const isOwner = access.role === "owner";

    if (ownerOnly && !isOwner) {
        req.session.flash = { type: "error", message: OWNER_ONLY_MESSAGE };
        res.redirect(back);
        return null;
    }
    // Permission granulaire : le propriétaire passe toujours (can() le sait) ;
    // un collaborateur doit porter le drapeau. C'est le point d'application côté
    // serveur — masquer un onglet dans la vue ne suffit pas, un POST direct
    // doit être refusé ici.
    if (permission && !accessLib.can(access, permission)) {
        req.session.flash = { type: "error", message: "Tu n'as pas la permission d'effectuer cette action sur ce serveur." };
        res.redirect(back);
        return null;
    }
    if (requireUuid && !access.server.pterodactyl_uuid) {
        req.session.flash = { type: "error", message: "Ce serveur n'est pas encore provisionné." };
        res.redirect(back);
        return null;
    }

    return { id, server: access.server, role: access.role, isOwner, perms: access.perms, access };
}

// Nom d'utilisateur SFTP d'un compte panel : Pterodactyl le dérive de la partie
// locale de l'email, exactement comme createUser() le fait à la création du
// compte. Le suffixe est l'identifiant court du serveur.
function pteroUsernameFromEmail(email) {
    return String(email || "").split("@")[0].replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
}

// GET /servers/:id/console-token
// Renvoie un jeton WebSocket de courte durée pour la console. La clé API ne
// quitte jamais le serveur : le navigateur ne reçoit qu'un jeton propre à ce
// serveur, que Pterodactyl fait expirer au bout de quelques minutes.
// Console : ouverte aux collaborateurs (c'est le cœur de l'exploitation
// partagée). Réponse JSON, y compris pour les refus.
router.get("/servers/:id/console-token", consoleLimiter, async (req, res) => {
    try {
        const access = await getServerAccess(req.params.id, req.session.userId);
        if (!access) {
            return res.status(404).json({ error: "Serveur introuvable." });
        }
        // Un collaborateur sans la permission « console » ne reçoit pas de jeton.
        if (!accessLib.can(access, "console")) {
            return res.status(403).json({ error: "Tu n'as pas accès à la console de ce serveur." });
        }
        const uuid = access.server.pterodactyl_uuid;
        if (!uuid) {
            return res.status(409).json({ error: "Ce serveur n'est pas lié au panel." });
        }
        const socket = await ptero.getConsoleSocket(uuid);
        return res.json(socket);
    } catch (err) {
        console.error("[Console] Jeton indisponible :", err.message);
        return res.status(502).json({ error: "Console indisponible pour le moment." });
    }
});

// ---------------------- SAUVEGARDES ----------------------

// POST /servers/:id/backups : crée une sauvegarde
// Ouverte aux collaborateurs (le sous-utilisateur panel a bien backup.create).
router.post("/servers/:id/backups", backupLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, { permission: "backups", redirectTo: `/servers/${encodeURIComponent(req.params.id)}#sauvegardes` });
    if (!context) return;
    try {
        const name = typeof req.body.name === "string" ? req.body.name.trim().slice(0, 100) : "";
        await ptero.createBackup(context.server.pterodactyl_uuid, name);
        await activity.log({ req, serverId: context.server.id, serverName: context.server.name, action: "server.backup_created", detail: name || null });
        req.session.flash = { type: "success", message: "Sauvegarde lancée. Elle apparaîtra ici une fois terminée." };
    } catch (err) {
        // Cas courant : quota de slots atteint (l'option facturée fixe la limite).
        req.session.flash = { type: "error", message: "Sauvegarde impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#sauvegardes`);
});

// ---------------------- Tâches planifiées ----------------------
//
// Ouvertes aux collaborateurs : planifier un redémarrage relève de la gestion
// courante d'un serveur, pas de l'administration du compte. La suppression
// reste ouverte aussi — une tâche se recrée, contrairement à une sauvegarde.

const scheduleLimiter = clientLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: "Trop d'opérations sur les tâches planifiées. Réessaie dans quelques minutes.",
});

// POST /servers/:id/schedules
router.post("/servers/:id/schedules", scheduleLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, { permission: "schedules", redirectTo: `/servers/${encodeURIComponent(req.params.id)}#taches` });
    if (!context) return;
    try {
        // Action validée AVANT de créer le schedule. Sinon, une action refusée
        // (« backup » : les sauvegardes planifiées sont volontairement
        // interdites) faisait échouer createScheduleTask APRÈS la création du
        // schedule, laissant une tâche vide orpheline dans le panel.
        if (req.body.action && !ptero.SCHEDULE_ACTIONS.has(req.body.action)) {
            req.session.flash = {
                type: "error",
                message: "Action de tâche non autorisée. Les sauvegardes planifiées ne sont pas possibles ; utilise le bouton « Créer une sauvegarde ».",
            };
            return res.redirect(`/servers/${context.id}#taches`);
        }

        const schedule = await ptero.createSchedule(context.server.pterodactyl_uuid, {
            name: req.body.name,
            minute: req.body.minute,
            hour: req.body.hour,
            dayOfMonth: req.body.day_of_month,
            month: req.body.month,
            dayOfWeek: req.body.day_of_week,
            isActive: true,
            onlyWhenOnline: !!req.body.only_when_online,
        });

        // Une tâche planifiée sans action ne fait rien : on crée la première
        // dans la foulée, pour que le formulaire produise quelque chose
        // d'utilisable en une étape.
        if (req.body.action) {
            await ptero.createScheduleTask(context.server.pterodactyl_uuid, schedule.id, {
                action: req.body.action,
                payload: req.body.payload,
                timeOffset: 0,
            });
        }
        req.session.flash = { type: "success", message: "Tâche planifiée créée." };
    } catch (err) {
        req.session.flash = { type: "error", message: "Création impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#taches`);
});

// POST /servers/:id/schedules/:scheduleId/toggle
router.post("/servers/:id/schedules/:scheduleId/toggle", scheduleLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, { permission: "schedules", redirectTo: `/servers/${encodeURIComponent(req.params.id)}#taches` });
    if (!context) return;
    try {
        // L'API exige la définition complète sur une mise à jour : on relit la
        // tâche pour ne pas effacer son cron en ne renvoyant que l'état.
        const schedules = await ptero.listSchedules(context.server.pterodactyl_uuid);
        const schedule = schedules.find((s) => String(s.id) === String(req.params.scheduleId));
        if (!schedule) {
            req.session.flash = { type: "error", message: "Tâche introuvable." };
            return res.redirect(`/servers/${context.id}#taches`);
        }
        await ptero.toggleSchedule(context.server.pterodactyl_uuid, schedule.id, schedule, !schedule.is_active);
        req.session.flash = { type: "success", message: schedule.is_active ? "Tâche désactivée." : "Tâche activée." };
    } catch (err) {
        req.session.flash = { type: "error", message: "Modification impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#taches`);
});

// POST /servers/:id/schedules/:scheduleId/delete
router.post("/servers/:id/schedules/:scheduleId/delete", scheduleLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, { permission: "schedules", redirectTo: `/servers/${encodeURIComponent(req.params.id)}#taches` });
    if (!context) return;
    try {
        await ptero.deleteSchedule(context.server.pterodactyl_uuid, req.params.scheduleId);
        req.session.flash = { type: "success", message: "Tâche supprimée." };
    } catch (err) {
        req.session.flash = { type: "error", message: "Suppression impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#taches`);
});

// ---------------------- Bases de données ----------------------
//
// Propriétaire seul : une base contient les données du serveur, et son mot de
// passe donne un accès direct. Un collaborateur gère le serveur de jeu, pas
// ses accès de données.

const databaseLimiter = clientLimiter({
    windowMs: 60 * 60 * 1000,
    max: 15,
    message: "Trop d'opérations sur les bases de données. Réessaie dans un moment.",
});

// POST /servers/:id/databases
router.post("/servers/:id/databases", databaseLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, {
        ownerOnly: true,
        redirectTo: `/servers/${encodeURIComponent(req.params.id)}#bases`,
    });
    if (!context) return;
    try {
        const database = await ptero.createDatabase(context.server.pterodactyl_uuid, {
            name: req.body.name,
            remote: req.body.remote || "%",
        });
        // Le mot de passe n'est renvoyé qu'à la création. On le passe une seule
        // fois par la session — jamais stocké en base de notre côté — et la
        // page l'affiche puis l'oublie.
        req.session.newDatabase = {
            name: database.name,
            username: database.username,
            host: database.host,
            password: database.password,
        };
        await activity.log({ req, serverId: context.server.id, serverName: context.server.name, action: "server.database_created", detail: database && database.name ? database.name : null });
        req.session.flash = { type: "success", message: "Base de données créée. Note le mot de passe, il ne sera plus affiché." };
    } catch (err) {
        req.session.flash = { type: "error", message: "Création impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#bases`);
});

// POST /servers/:id/databases/:databaseId/rotate
router.post("/servers/:id/databases/:databaseId/rotate", databaseLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, {
        ownerOnly: true,
        redirectTo: `/servers/${encodeURIComponent(req.params.id)}#bases`,
    });
    if (!context) return;
    try {
        const password = await ptero.rotateDatabasePassword(context.server.pterodactyl_uuid, req.params.databaseId);
        req.session.newDatabase = { password, rotated: true };
        req.session.flash = { type: "success", message: "Mot de passe régénéré. Mets à jour la configuration de tes plugins." };
    } catch (err) {
        req.session.flash = { type: "error", message: "Régénération impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#bases`);
});

// POST /servers/:id/databases/:databaseId/delete
router.post("/servers/:id/databases/:databaseId/delete", databaseLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, {
        ownerOnly: true,
        redirectTo: `/servers/${encodeURIComponent(req.params.id)}#bases`,
    });
    if (!context) return;
    try {
        await ptero.deleteDatabase(context.server.pterodactyl_uuid, req.params.databaseId);
        await activity.log({ req, serverId: context.server.id, serverName: context.server.name, action: "server.database_deleted", detail: `base #${req.params.databaseId}` });
        req.session.flash = { type: "success", message: "Base de données supprimée." };
    } catch (err) {
        req.session.flash = { type: "error", message: "Suppression impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#bases`);
});

// POST /servers/:id/backups/:backupId/restore
// Ouverte aux collaborateurs (backup.restore fait partie de leurs permissions).
router.post("/servers/:id/backups/:backupId/restore", backupLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, { permission: "backups", redirectTo: `/servers/${encodeURIComponent(req.params.id)}#sauvegardes` });
    if (!context) return;
    try {
        await ptero.restoreBackup(context.server.pterodactyl_uuid, req.params.backupId);
        await activity.log({ req, serverId: context.server.id, serverName: context.server.name, action: "server.backup_restored", detail: `sauvegarde #${req.params.backupId}` });
        req.session.flash = { type: "success", message: "Restauration lancée. Le serveur redémarrera automatiquement." };
    } catch (err) {
        req.session.flash = { type: "error", message: "Restauration impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#sauvegardes`);
});

// POST /servers/:id/backups/:backupId/delete
// Propriétaire seul : la suppression d'une sauvegarde est destructive et
// définitive. Le sous-utilisateur Pterodactyl d'un collaborateur n'a
// volontairement pas la permission backup.delete ; on refuse donc ici aussi,
// avec un message clair, plutôt que de relayer une erreur du panel.
router.post("/servers/:id/backups/:backupId/delete", backupLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, {
        ownerOnly: true,
        redirectTo: `/servers/${encodeURIComponent(req.params.id)}#sauvegardes`,
    });
    if (!context) return;
    try {
        await ptero.deleteBackup(context.server.pterodactyl_uuid, req.params.backupId);
        await activity.log({ req, serverId: context.server.id, serverName: context.server.name, action: "server.backup_deleted", detail: `sauvegarde #${req.params.backupId}` });
        req.session.flash = { type: "success", message: "Sauvegarde supprimée." };
    } catch (err) {
        req.session.flash = { type: "error", message: "Suppression impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#sauvegardes`);
});

// GET /servers/:id/backups/:backupId/download
// Pterodactyl renvoie une URL signée de courte durée : on y redirige plutôt que
// de faire transiter l'archive par l'application.
// Ouverte aux collaborateurs (backup.download fait partie de leurs permissions).
router.get("/servers/:id/backups/:backupId/download", backupLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, { permission: "backups", redirectTo: `/servers/${encodeURIComponent(req.params.id)}#sauvegardes` });
    if (!context) return;
    try {
        const url = await ptero.getBackupDownloadUrl(context.server.pterodactyl_uuid, req.params.backupId);
        return res.redirect(url);
    } catch (err) {
        req.session.flash = { type: "error", message: "Téléchargement impossible : " + err.message };
        return res.redirect(`/servers/${context.id}#sauvegardes`);
    }
});

// POST /servers/:id/startup
// Variables de l'egg : version du jeu, fichier .jar… Propriétaire seul, comme
// la réinstallation, car un mauvais réglage peut rendre le serveur indémarrable.
router.post("/servers/:id/startup", filesLimiter, async (req, res, next) => {
    const context = await loadServerContext(req, res, { ownerOnly: true });
    if (!context) return;
    try {
        const current = await ptero.getStartupVariables(context.server.pterodactyl_uuid);
        let changed = 0;
        for (const variable of current) {
            if (!variable.editable) continue;
            const submitted = req.body["var_" + variable.key];
            if (submitted === undefined || String(submitted) === String(variable.value)) continue;
            await ptero.updateStartupVariable(context.server.pterodactyl_uuid, variable.key, submitted);
            changed++;
        }
        req.session.flash = changed > 0
            ? {
                type: "success",
                message: `${changed} variable(s) enregistrée(s). Lance une réinstallation pour que le changement prenne effet.`,
            }
            : { type: "success", message: "Aucune modification à enregistrer." };
    } catch (err) {
        req.session.flash = { type: "error", message: "Enregistrement impossible : " + err.message };
    }
    res.redirect(`/servers/${context.id}#demarrage`);
});

router.get("/servers/:id/files", async (req, res, next) => {
    try {
        const data = await loadServerContext(req, res, { permission: "files" });
        if (!data) return;
        const { id, server } = data;

        const directory = normalizePteroPath(req.query.dir);
        let files = [];
        let filesError = null;
        // L'envoi va du navigateur directement au démon Wings du nœud : sans son
        // origine dans connect-src, la requête est bloquée avant de partir. On la
        // découvre en demandant une URL d'envoi, comme la fiche serveur le fait
        // pour la console — l'URL elle-même est jetée, elle expire vite et une
        // fraîche est demandée au moment de l'envoi.
        let uploadReady = false;

        await ptero.ensureConfig();
        if (ptero.isConfigured()) {
            try {
                files = await ptero.listFiles(server.pterodactyl_uuid, directory);
            } catch (e) {
                filesError = e.message;
            }
            if (!filesError) {
                try {
                    const uploadUrl = await ptero.getUploadUrl(server.pterodactyl_uuid);
                    allowDaemonOrigin(res, ptero.originOf(uploadUrl));
                    uploadReady = true;
                } catch (e) {
                    console.error("[Fichiers] Origine d'envoi indisponible :", e.message);
                }
            }
        } else {
            filesError = "Le gestionnaire de fichiers est momentanément indisponible.";
        }

        res.render("files", {
            title: `PinCloud - Fichiers ${server.name}`,
            server,
            directory,
            files,
            filesError,
            editFile: null,
            fileContent: null,
            serverRole: data.role,
            uploadReady,
            uploadMaxBytes: ptero.MAX_UPLOAD_BYTES,
        });
    } catch (err) {
        next(err);
    }
});

// GET /servers/:id/files/edit
router.get("/servers/:id/files/edit", async (req, res, next) => {
    try {
        const data = await loadServerContext(req, res, { permission: "files" });
        if (!data) return;
        const { id, server } = data;

        const filePath = normalizePteroName(req.query.file) ? normalizePteroPath(req.query.file) : "";
        const directory = normalizePteroPath(req.query.dir);
        let fileContent = "";
        let filesError = null;

        await ptero.ensureConfig();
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
            serverRole: data.role,
            // La zone d'envoi n'est pas rendue en mode édition, mais la vue est
            // la même : les variables doivent exister.
            uploadReady: false,
            uploadMaxBytes: ptero.MAX_UPLOAD_BYTES,
        });
    } catch (err) {
        next(err);
    }
});

// POST /servers/:id/files/save
router.post("/servers/:id/files/save", filesLimiter, async (req, res, next) => {
    try {
        const data = await loadServerContext(req, res, { permission: "files" });
        if (!data) return;
        const { id, server } = data;

        const { content } = req.body;
        const dir = normalizePteroPath(req.body.dir);
        const filePath = normalizePteroPath(req.body.file_path);
        if (filePath === "/") {
            req.session.flash = { type: "error", message: "Chemin du fichier manquant ou invalide." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
        }

        await ptero.writeFile(server.pterodactyl_uuid, filePath, typeof content === "string" ? content : "");
        req.session.flash = { type: "success", message: "Fichier sauvegardé." };
        return res.redirect(`/servers/${id}/files/edit?file=${encodeURIComponent(filePath)}&dir=${encodeURIComponent(dir)}`);
    } catch (err) {
        console.error("File save error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors de la sauvegarde." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// POST /servers/:id/files/delete
router.post("/servers/:id/files/delete", filesLimiter, async (req, res, next) => {
    try {
        const data = await loadServerContext(req, res, { permission: "files" });
        if (!data) return;
        const { id, server } = data;

        const dir = normalizePteroPath(req.body.dir);
        const file = normalizePteroName(req.body.file);
        if (!file) {
            req.session.flash = { type: "error", message: "Fichier manquant ou invalide." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
        }

        await ptero.deleteFiles(server.pterodactyl_uuid, dir, [file]);
        req.session.flash = { type: "success", message: "Fichier supprimé." };
        return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
    } catch (err) {
        console.error("File delete error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors de la suppression." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// POST /servers/:id/files/rename
router.post("/servers/:id/files/rename", filesLimiter, async (req, res, next) => {
    try {
        const data = await loadServerContext(req, res, { permission: "files" });
        if (!data) return;
        const { id, server } = data;

        const dir = normalizePteroPath(req.body.dir);
        const from = normalizePteroName(req.body.from);
        const to = normalizePteroName(req.body.to);
        if (!from || !to) {
            req.session.flash = { type: "error", message: "Noms manquants ou invalides." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
        }

        await ptero.renameFile(server.pterodactyl_uuid, dir, from, to);
        req.session.flash = { type: "success", message: "Fichier renommé." };
        return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
    } catch (err) {
        console.error("File rename error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors du renommage." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// POST /servers/:id/files/mkdir
router.post("/servers/:id/files/mkdir", filesLimiter, async (req, res, next) => {
    try {
        const data = await loadServerContext(req, res, { permission: "files" });
        if (!data) return;
        const { id, server } = data;

        const dir = normalizePteroPath(req.body.dir);
        const name = normalizePteroName(req.body.name);
        if (!name) {
            req.session.flash = { type: "error", message: "Nom du dossier manquant ou invalide." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
        }

        await ptero.createDirectory(server.pterodactyl_uuid, dir, name);
        req.session.flash = { type: "success", message: "Dossier créé." };
        return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
    } catch (err) {
        console.error("Mkdir error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors de la création du dossier." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// POST /servers/:id/files/pull
router.post("/servers/:id/files/pull", filesLimiter, async (req, res, next) => {
    try {
        const data = await loadServerContext(req, res, { permission: "files" });
        if (!data) return;
        const { id, server } = data;

        const { url } = req.body;
        const dir = normalizePteroPath(req.body.dir);
        const fileName = normalizePteroName(req.body.file_name);
        if (!url || !fileName) {
            req.session.flash = { type: "error", message: "URL ou nom de fichier manquant." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
        }
        // Le téléchargement est effectué par le daemon : on n'accepte que des URL
        // http(s) publiques pour éviter qu'il serve de relais vers le réseau interne.
        if (!isSafePullUrl(url)) {
            req.session.flash = { type: "error", message: "URL invalide : seules les adresses http(s) publiques sont autorisées." };
            return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
        }

        await ptero.pullFile(server.pterodactyl_uuid, dir, url, fileName);
        req.session.flash = { type: "success", message: "Fichier téléchargé." };
        return res.redirect(`/servers/${id}/files?dir=${encodeURIComponent(dir)}`);
    } catch (err) {
        console.error("Pull error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors du téléchargement." };
        return res.redirect(`/servers/${req.params.id}/files`);
    }
});

// GET /servers/:id/files/upload-url
// Délivre une URL d'envoi signée, dossier de destination déjà inscrit dedans.
//
// Pterodactyl ne reçoit pas le fichier par son API : le panel signe un jeton de
// courte durée vers le démon Wings du nœud et c'est le navigateur qui y POSTe
// le multipart. PinCloud ne relaie donc pas les octets — il reste malgré tout
// le seul à décider *où* le fichier atterrit (le paramètre `directory` est
// ajouté ici, après normalisation) et *qui* a le droit d'envoyer.
//
// Ouverte aux collaborateurs comme le reste de /files/* : leur sous-utilisateur
// panel porte file.create, le jeton signé n'accorde donc rien de plus que ce
// qu'ils peuvent déjà faire. Un tiers n'a aucun accès et reçoit un 404.
// Réponse JSON, y compris pour les refus (la route est appelée en AJAX).
router.get("/servers/:id/files/upload-url", uploadUrlLimiter, async (req, res) => {
    try {
        const access = await getServerAccess(req.params.id, req.session.userId);
        if (!access) {
            return res.status(404).json({ error: "Serveur introuvable." });
        }
        // L'envoi de fichiers relève de la permission « fichiers ».
        if (!accessLib.can(access, "files")) {
            return res.status(403).json({ error: "Tu n'as pas accès aux fichiers de ce serveur." });
        }
        const uuid = access.server.pterodactyl_uuid;
        if (!uuid) {
            return res.status(409).json({ error: "Ce serveur n'est pas lié au panel." });
        }

        // Taille annoncée par le navigateur. Le vrai garde-fou reste le quota
        // disque appliqué par Wings à la réception : ce contrôle-ci évite
        // seulement de signer un jeton pour un envoi qu'on sait déjà refusé, et
        // rend le refus explicite plutôt que silencieux.
        const declaredSize = Number(req.query.size);
        if (Number.isFinite(declaredSize) && declaredSize > ptero.MAX_UPLOAD_BYTES) {
            const maxMo = Math.round(ptero.MAX_UPLOAD_BYTES / (1024 * 1024));
            return res.status(413).json({
                error: `Fichier trop volumineux : ${maxMo} Mo au maximum par envoi. Utilise le téléchargement depuis une URL ou le SFTP.`,
            });
        }

        const directory = normalizePteroPath(req.query.dir);
        const signed = new URL(await ptero.getUploadUrl(uuid));
        // Le dossier est inscrit côté serveur, jamais laissé au navigateur :
        // c'est le seul endroit où la normalisation anti-traversée s'applique.
        signed.searchParams.set("directory", directory);

        return res.json({ url: signed.toString(), directory, maxBytes: ptero.MAX_UPLOAD_BYTES });
    } catch (err) {
        // Le message d'erreur du panel porte le détail de l'appel HTTP : on le
        // journalise, mais le navigateur ne reçoit qu'une phrase lisible.
        console.error("[Fichiers] URL d'envoi indisponible :", err.message);
        return res.status(502).json({ error: "L'envoi de fichiers est indisponible pour le moment. Réessaie dans quelques minutes." });
    }
});

// ---------------------- ACCÈS SFTP ----------------------

// POST /servers/:id/sftp/password : régénère le mot de passe SFTP.
// Propriétaire seul : le SFTP s'appuie sur le compte panel du propriétaire du
// serveur, compte qui lui sert aussi pour tous ses autres serveurs. Un
// collaborateur qui pourrait le réinitialiser couperait l'accès du
// propriétaire partout d'un coup.
router.post(
    "/servers/:id/sftp/password",
    sftpPasswordLimiter,
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/dashboard");
        }

        // requireUuid = false : le mot de passe appartient au compte panel, pas
        // au serveur ; il peut être régénéré avant même le provisionnement.
        const context = await loadServerContext(req, res, {
            ownerOnly: true,
            requireUuid: false,
            redirectTo: `/servers/${encodeURIComponent(req.params.id)}#sftp`,
        });
        if (!context) return;
        const back = `/servers/${context.id}#sftp`;

        try {
            const userResult = await query("SELECT * FROM users WHERE id = $1", [req.session.userId]);
            const user = userResult.rows[0];
            if (!user || !user.pterodactyl_id) {
                req.session.flash = {
                    type: "error",
                    message:
                        "Ton compte n'a pas encore d'accès au panel de jeu : il est créé au premier déploiement. " +
                        "Contacte le support si ton serveur est déjà en ligne.",
                };
                return res.redirect(back);
            }

            const password = ptero.generateSftpPassword();
            await ptero.updateUserPassword(user.pterodactyl_id, user, password);

            // Le mot de passe en clair n'est jamais écrit en base : on n'en garde
            // qu'un hash bcrypt au même coût que lib/deploy.js.
            const passwordHash = await bcrypt.hash(password, 12);
            await query("UPDATE users SET pterodactyl_password = $1 WHERE id = $2", [passwordHash, user.id]);

            // Affichage unique : la session ne le porte que jusqu'au prochain
            // rendu de la fiche serveur, qui l'efface en le lisant.
            req.session.sftpPassword = password;
            await activity.log({ req, serverId: context.server.id, serverName: context.server.name, action: "server.sftp_password_reset" });
            req.session.flash = {
                type: "success",
                message: "Nouveau mot de passe SFTP généré. Note-le maintenant, il ne sera plus affiché.",
            };
            return res.redirect(back);
        } catch (err) {
            console.error("SFTP password error", err.message);
            req.session.flash = {
                type: "error",
                message: "Impossible de régénérer le mot de passe SFTP : " + err.message,
            };
            return res.redirect(back);
        }
    }
);

// ---------------------- COLLABORATEURS ----------------------

// Traduction des refus renvoyés par addCollaborator. Les libellés restent
// volontairement pauvres en information : ce formulaire ne doit pas servir à
// sonder l'existence des comptes PinCloud au-delà du strict nécessaire.
const COLLABORATOR_REASONS = {
    not_owner: OWNER_ONLY_MESSAGE,
    unknown_user: "Aucun compte PinCloud actif avec cet email. La personne doit d'abord créer un compte sur PinCloud.",
    is_owner: "Tu es déjà le propriétaire de ce serveur.",
    already: "Cette personne a déjà accès à ce serveur.",
};

// POST /servers/:id/collaborators : partage l'administration du serveur.
// Propriétaire seul : donner accès à son serveur revient à déléguer la console
// et les fichiers ; un invité ne doit pas pouvoir inviter à son tour, sinon la
// liste des accès échappe au titulaire.
router.post(
    "/servers/:id/collaborators",
    collaboratorLimiter,
    [
        param("id").isInt().withMessage("ID invalide."),
        body("email").trim()
            .notEmpty().withMessage("L'email du collaborateur est requis.")
            .isLength({ max: 255 }).withMessage("Adresse email trop longue.")
            .isEmail().withMessage("Adresse email invalide."),
    ],
    async (req, res, next) => {
        const back = `/servers/${encodeURIComponent(req.params.id)}#collaborateurs`;

        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(back);
        }

        const context = await loadServerContext(req, res, {
            ownerOnly: true,
            requireUuid: false,
            redirectTo: back,
        });
        if (!context) return;

        try {
            // Permissions cochées dans le formulaire (perm_console, perm_files…).
            // Aucune case = collaborateur sans domaine : légitime (accès en
            // lecture de la fiche), c'est le choix du propriétaire.
            const perms = accessLib.permsFromBody(req.body);
            const result = await addCollaborator(context.id, req.session.userId, req.body.email, perms);
            if (!result.ok) {
                req.session.flash = {
                    type: "error",
                    message: COLLABORATOR_REASONS[result.reason] || "Impossible d'ajouter ce collaborateur.",
                };
                return res.redirect(`/servers/${context.id}#collaborateurs`);
            }

            await ptero.ensureConfig();
            if (ptero.isConfigured() && context.server.pterodactyl_uuid) {
                try {
                    await ptero.createSubuser(
                        context.server.pterodactyl_uuid,
                        result.user.email,
                        ptero.COLLABORATOR_PERMISSIONS
                    );
                } catch (pteroErr) {
                    // Sans sous-utilisateur sur le panel, l'invité verrait le
                    // serveur dans PinCloud mais aucune action ne marcherait :
                    // on annule l'ajout en base plutôt que de laisser un accès
                    // à moitié créé.
                    await removeCollaborator(context.id, req.session.userId, result.user.id);
                    console.error("Collaborator subuser error", pteroErr.message);
                    req.session.flash = {
                        type: "error",
                        message:
                            "Le panel de jeu a refusé de créer l'accès de " + result.user.email +
                            " : l'ajout a été annulé. (" + pteroErr.message + ")",
                    };
                    return res.redirect(`/servers/${context.id}#collaborateurs`);
                }
                req.session.flash = {
                    type: "success",
                    message: `${result.user.email} peut désormais administrer ce serveur.`,
                };
            } else {
                // Serveur pas encore lié au panel : l'accès PinCloud est réel,
                // l'accès technique suivra le provisionnement.
                req.session.flash = {
                    type: "success",
                    message:
                        `${result.user.email} a désormais accès à ce serveur sur PinCloud. ` +
                        "Le serveur n'étant pas encore lié au panel de jeu, l'accès à la console et aux fichiers ne sera actif qu'ensuite.",
                };
            }
            await activity.log({ req, serverId: context.server.id, serverName: context.server.name, action: "server.collaborator_added", detail: result.user.email });
            return res.redirect(`/servers/${context.id}#collaborateurs`);
        } catch (err) {
            console.error("Add collaborator error", err.message);
            req.session.flash = { type: "error", message: "Impossible d'ajouter ce collaborateur : " + err.message };
            return res.redirect(`/servers/${context.id}#collaborateurs`);
        }
    }
);

// POST /servers/:id/collaborators/:userId/permissions : modifie les domaines
// d'un collaborateur. Propriétaire seul : un invité ne s'auto-attribue pas de
// droits (garanti aussi par la clause SQL de setCollaboratorPermissions).
router.post(
    "/servers/:id/collaborators/:userId/permissions",
    collaboratorLimiter,
    [
        param("id").isInt().withMessage("ID invalide."),
        param("userId").isInt().withMessage("Collaborateur invalide."),
    ],
    async (req, res, next) => {
        const back = `/servers/${encodeURIComponent(req.params.id)}#collaborateurs`;
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(back);
        }

        const context = await loadServerContext(req, res, { ownerOnly: true, requireUuid: false, redirectTo: back });
        if (!context) return;

        try {
            const perms = accessLib.permsFromBody(req.body);
            const updated = await setCollaboratorPermissions(context.id, req.session.userId, req.params.userId, perms);
            req.session.flash = updated
                ? { type: "success", message: "Permissions du collaborateur mises à jour." }
                : { type: "error", message: "Ce collaborateur n'a pas accès à ce serveur." };
            return res.redirect(back);
        } catch (err) {
            next(err);
        }
    }
);

// POST /servers/:id/collaborators/:userId/delete : retire un collaborateur.
// Propriétaire seul, pour la même raison que l'ajout : la liste des accès
// appartient au titulaire du serveur.
router.post(
    "/servers/:id/collaborators/:userId/delete",
    collaboratorLimiter,
    [
        param("id").isInt().withMessage("ID invalide."),
        param("userId").isInt().withMessage("Collaborateur invalide."),
    ],
    async (req, res, next) => {
        const back = `/servers/${encodeURIComponent(req.params.id)}#collaborateurs`;

        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(back);
        }

        const context = await loadServerContext(req, res, {
            ownerOnly: true,
            requireUuid: false,
            redirectTo: back,
        });
        if (!context) return;

        try {
            // L'email est relevé avant le retrait : c'est la seule clé qui
            // permette de retrouver le sous-utilisateur correspondant côté panel.
            let target = null;
            try {
                const current = await listCollaborators(context.id);
                target = current.find((c) => String(c.user_id) === String(req.params.userId)) || null;
            } catch (e) {
                console.error("List collaborators error", e.message);
            }

            const removed = await removeCollaborator(context.id, req.session.userId, req.params.userId);
            if (!removed) {
                req.session.flash = { type: "error", message: "Ce collaborateur n'a pas accès à ce serveur." };
                return res.redirect(`/servers/${context.id}#collaborateurs`);
            }
            await activity.log({ req, serverId: context.server.id, serverName: context.server.name, action: "server.collaborator_removed", detail: target ? target.email : `utilisateur #${req.params.userId}` });

            // Le panel est traité en « best effort » : l'accès PinCloud doit
            // disparaître dans tous les cas, sinon un panel indisponible
            // laisserait le collaborateur en place. L'échec est signalé pour que
            // le propriétaire puisse relancer l'opération.
            let pteroWarning = null;
            await ptero.ensureConfig();
            if (ptero.isConfigured() && context.server.pterodactyl_uuid) {
                if (!target) {
                    pteroWarning = "l'email du collaborateur n'a pas pu être relu";
                } else {
                    try {
                        const subusers = await ptero.listSubusers(context.server.pterodactyl_uuid);
                        const match = (subusers || []).find(
                            (s) => String(s.email || "").trim().toLowerCase() === String(target.email).trim().toLowerCase()
                        );
                        if (match) {
                            await ptero.deleteSubuser(context.server.pterodactyl_uuid, match.uuid);
                        }
                    } catch (pteroErr) {
                        console.error("Remove subuser error", pteroErr.message);
                        pteroWarning = pteroErr.message;
                    }
                }
            }

            req.session.flash = pteroWarning
                ? {
                    type: "error",
                    message:
                        "Accès PinCloud retiré, mais la suppression du compte sur le panel de jeu a échoué (" +
                        pteroWarning + "). Contacte le support pour couper aussi cet accès.",
                }
                : { type: "success", message: "Collaborateur retiré." };
            return res.redirect(`/servers/${context.id}#collaborateurs`);
        } catch (err) {
            console.error("Remove collaborator error", err.message);
            req.session.flash = { type: "error", message: "Impossible de retirer ce collaborateur : " + err.message };
            return res.redirect(`/servers/${context.id}#collaborateurs`);
        }
    }
);

// ---------------------- INVOICES ----------------------

// GET /invoices
//
// Onglets, recherche et tri vivent dans l'URL : la page reste utilisable sans
// JavaScript, et un lien vers « mes factures en retard » se partage tel quel.
// L'onglet par défaut est « À payer » — c'est la seule catégorie sur laquelle
// le client a quelque chose à faire.
const CLIENT_INVOICE_VIEWS = ["a-payer", "en-retard", "payees", "annulees", "toutes"];

router.get("/invoices", async (req, res, next) => {
    try {
        const view = resolveInvoiceView(req.query.vue, CLIENT_INVOICE_VIEWS);
        const sort = resolveInvoiceSort(req.query.tri);
        const search = (req.query.q || "").trim().slice(0, 100);

        const [list, summary, creditBalance, currency] = await Promise.all([
            searchInvoices({ userId: req.session.userId, view, search, sort }),
            invoiceSummary({ userId: req.session.userId, search }),
            getCreditBalance(req.session.userId),
            getCurrency(),
        ]);

        // Un client sans aucune facture impayée n'a rien à faire sur un onglet
        // vide : on le pose sur l'historique complet. Uniquement quand il n'a
        // rien demandé — un onglet choisi explicitement est respecté, même vide.
        if (!req.query.vue && summary.counts["a-payer"] === 0 && summary.counts.toutes > 0) {
            const params = new URLSearchParams({ vue: "toutes" });
            if (search) params.set("q", search);
            if (req.query.tri) params.set("tri", sort);
            return res.redirect(`/invoices?${params.toString()}`);
        }

        res.render("invoices", {
            title: "PinCloud - Mes factures",
            invoices: list.rows,
            views: INVOICE_VIEWS,
            viewKeys: CLIENT_INVOICE_VIEWS,
            sorts: INVOICE_SORTS,
            viewKey: view,
            sortKey: sort,
            search,
            counts: summary.counts,
            amounts: summary.amounts,
            creditBalance,
            currency,
        });
    } catch (err) {
        next(err);
    }
});

// GET /parrainage : solde de crédit, codes de parrainage et historique.
//
// Les codes ne sont pas créés ici : ils sont attribués par l'équipe depuis
// l'admin. Un client qui pourrait s'en créer un se parrainerait lui-même en
// boucle — le refus d'auto-parrainage dans grantReferralCredit couvre le cas
// direct, mais rien n'empêcherait deux comptes de se parrainer mutuellement.
router.get("/parrainage", async (req, res, next) => {
    try {
        const [balance, codes, transactions, currency] = await Promise.all([
            getCreditBalance(req.session.userId),
            listReferralCodes(req.session.userId),
            listCreditTransactions(req.session.userId, 100),
            getCurrency(),
        ]);
        res.render("parrainage", {
            title: "PinCloud - Parrainage",
            balance,
            codes,
            transactions,
            currency,
            flash: res.locals.flash,
        });
        delete req.session.flash;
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
            // Coordonnées de virement : proposées uniquement sur une facture
            // impayable en ligne, et seulement si l'admin les a renseignées.
            const bankDetails = invoice.status === "unpaid"
                ? (await getSetting("BANK_TRANSFER_DETAILS", "")).trim()
                : "";
            res.render("invoice", {
                title: `Facture ${invoice.invoice_number}`,
                invoice,
                creditBalance: await getCreditBalance(req.session.userId),
                bankDetails,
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
    payLimiter,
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

            if (invoice.status !== "unpaid") {
                req.session.flash = { type: "error", message: "Cette facture n'est pas payable." };
                return res.redirect(`/invoices/${invoice.id}`);
            }

            // Crédit de parrainage. Contrairement au tunnel de déploiement, la
            // facture n'est pas annulée si le client abandonne : le crédit
            // reste imputé dessus, la facture est simplement moins chère à la
            // prochaine tentative. Rien n'est perdu.
            let creditApplied = 0;
            if (req.body.use_credit) {
                const credit = await applyCreditToInvoice({
                    invoiceId: invoice.id,
                    userId: req.session.userId,
                });
                if (credit.applied > 0) {
                    invoice = Object.assign({}, invoice, credit.invoice);
                    creditApplied = credit.applied;
                }
            }

            // Crédit couvrant la totalité : la facture est soldée sans Stripe.
            if ((parseFloat(invoice.amount) || 0) <= 0) {
                const paid = await markInvoicePaid(invoice.id);
                if (paid) {
                    await renewServerFromInvoice(paid);
                    await applyPaidOfferChange(paid);
                    if (!paid.server_id && paid.pending_deployment) {
                        try {
                            await fulfillPendingDeployment(paid);
                        } catch (e) {
                            console.error("Deploy after credit payment error", e);
                        }
                    }
                }
                req.session.flash = {
                    type: "success",
                    message: `Facture soldée avec ${formatPrice(creditApplied, invoice.currency)} de crédit. Aucun paiement requis.`,
                };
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
                            // Changement de gamme : applique la nouvelle offre.
                            await applyPaidOfferChange(updated);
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

            // « Paiement confirmé » ne s'affiche que sur une facture réellement
            // payée. Stripe renvoie ici à la fin du tunnel, mais l'URL est aussi
            // atteignable directement, sans session_id, ou après un paiement qui
            // n'a jamais abouti : sans ce garde-fou la page annonçait un
            // encaissement sur une facture restée impayée. Même règle que
            // GET /deploy/success, qui attend le webhook plutôt que d'affirmer.
            if (invoice.status !== "paid") {
                req.session.flash = invoice.status === "cancelled"
                    ? { type: "error", message: "Cette facture a été annulée. Aucun paiement n'a été enregistré." }
                    : { type: "info", message: "Ton paiement est en cours de confirmation. La facture sera mise à jour dès validation." };
                return res.redirect(`/invoices/${invoice.id}`);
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

            // Miroir de /success : annoncer « Paiement annulé — aucun montant
            // n'a été débité » sur une facture déjà payée est faux, même si le
            // statut n'est pas touché. Le client est renvoyé vers sa facture,
            // qui dit la vérité.
            if (invoice.status === "paid") {
                req.session.flash = { type: "info", message: "Cette facture est déjà payée." };
                return res.redirect(`/invoices/${invoice.id}`);
            }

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
// Exposé pour la « Vue utilisateur » de l'administration
// (GET /admin/servers/:id/user-view, routes/admin.js) : elle rejoue ce rendu
// avec l'identité du propriétaire au lieu de reconstruire la page.
module.exports.renderServerPage = renderServerPage;

