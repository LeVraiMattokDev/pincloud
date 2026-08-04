const express = require("express");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const { body, validationResult } = require("express-validator");
const { query } = require("../config/database");
const { requireGuest } = require("../middleware/auth");
const { getSetting } = require("../lib/settings");
const mailer = require("../lib/mailer");
const verification = require("../lib/verification");
const twofactor = require("../lib/twofactor");
const panelpassword = require("../lib/panelpassword");
const { SUPPORTED_LOCALES, DEFAULT_LOCALE, isSupported } = require("../lib/i18n");

const router = express.Router();

// Normalise une langue reçue d'un formulaire : renvoie une valeur sûre de
// SUPPORTED_LOCALES, avec repli sur le défaut. Empêche qu'un champ falsifié
// n'écrive n'importe quoi dans users.language (la contrainte CHECK en base
// refuserait de toute façon, mais on préfère un repli propre à un 500).
function normalizeLanguage(value) {
    return isSupported(value) ? value : DEFAULT_LOCALE;
}

// Cible de redirection après un changement de langue : on ne suit le Referer
// que s'il est de MÊME ORIGINE, et on n'en garde que le chemin. Sans ce filtre,
// /language/:locale?… serait une redirection ouverte (l'attaquant choisit le
// Referer). En cas de doute, retour à l'accueil.
function sameSiteRedirect(req) {
    const referer = req.get("Referer");
    if (!referer) return "/";
    try {
        const url = new URL(referer);
        if (url.host === req.get("Host")) {
            return url.pathname + url.search;
        }
    } catch (err) {
        // Referer illisible : on ignore.
    }
    return "/";
}

// GET /language/:locale — bascule de langue (comme la bascule de thème).
// Volontairement un simple lien GET : fonctionne sans JavaScript et respecte la
// CSP (aucun script inline). Pose le cookie « locale » (1 an) ET
// req.session.locale ; si un utilisateur est connecté, met aussi à jour
// users.language pour que le choix le suive d'un appareil à l'autre.
router.get("/language/:locale", async (req, res) => {
    const locale = req.params.locale;
    if (!isSupported(locale)) {
        // Langue inconnue : on ne pose rien et on revient à l'accueil.
        return res.redirect("/");
    }

    // httpOnly:false assumé : cohérent avec le choix de thème (côté client) et
    // sans enjeu de sécurité (une préférence de langue n'est pas un secret).
    res.cookie("locale", locale, {
        maxAge: 365 * 24 * 60 * 60 * 1000, // 1 an
        httpOnly: false,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
    });

    if (req.session) req.session.locale = locale;

    if (req.session && req.session.userId) {
        try {
            await query("UPDATE users SET language = $1 WHERE id = $2", [locale, req.session.userId]);
        } catch (err) {
            console.error("[Langue] Mise à jour de users.language impossible :", err.message);
        }
    }

    const target = sameSiteRedirect(req);
    // On attend la sauvegarde de session pour que req.session.locale soit
    // persisté avant que la page suivante ne le lise.
    if (req.session) {
        return req.session.save(() => res.redirect(target));
    }
    return res.redirect(target);
});

// Hash factice (coût 12, comme les vrais) utilisé quand l'email est inconnu.
// Sans lui, la réponse est immédiate pour un compte inexistant et ~200 ms plus
// lente pour un compte existant : l'écart suffit à énumérer les comptes.
const DUMMY_PASSWORD_HASH = "$2a$12$8RyEsuC8nHwS5zkTOaSYQOmG91EUonoPaCUrkLJ6d1/obG6MyzBT6";

// bcrypt ne prend en compte que les 72 premiers octets : au-delà, deux mots de
// passe différents partageant ce préfixe sont interchangeables.
const MAX_PASSWORD_LENGTH = 72;

const UNVERIFIED_LOGIN_MESSAGE =
    "Ton adresse email n'est pas encore confirmée. Ouvre le lien reçu par email, " +
    "ou demande l'envoi d'un nouveau lien de vérification.";

// Régénère l'identifiant de session puis y réinstalle l'identité. Sans cette
// étape, un identifiant de session posé à l'avance par un attaquant reste
// valable après la connexion de la victime (session fixation).
function startSession(req, identity, callback) {
    req.session.regenerate((err) => {
        if (err) return callback(err);

        Object.assign(req.session, identity);
        req.session.csrfToken = null; // nouveau token généré à la requête suivante

        req.session.save(callback);
    });
}

// ---------------------- URL PUBLIQUE ----------------------
// Les liens envoyés par e-mail ne doivent JAMAIS être construits à partir de
// req.get("host") : cet en-tête est fourni par le client. Un attaquant qui
// déclenche un envoi avec un Host falsifié ferait parvenir à la victime un lien
// de vérification pointant vers son propre site d'hameçonnage — le jeton lui
// serait remis par la victime elle-même.
//
// Ordre de résolution : réglage en base (modifiable depuis l'admin), puis
// variable d'environnement, puis repli local.
function sanitizeBaseUrl(value) {
    const raw = String(value || "").trim();
    if (!raw) return null;
    let parsed;
    try {
        parsed = new URL(raw);
    } catch (err) {
        return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}`;
}

async function getBaseUrl() {
    let stored = null;
    try {
        stored = await getSetting("APP_BASE_URL", "");
    } catch (err) {
        console.error("[Auth] Lecture de APP_BASE_URL impossible :", err.message);
    }

    return (
        sanitizeBaseUrl(stored) ||
        sanitizeBaseUrl(process.env.APP_BASE_URL) ||
        `http://localhost:${process.env.PORT || 3000}`
    );
}

// ---------------------- LIMITATION DE DÉBIT ----------------------
// Même esprit que les limiteurs de server.js : on ne compte que les requêtes
// mutantes, sauf pour les routes GET qui consomment un jeton.
const onlyMutations = (req) => req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS";

// Renvoi d'un lien de vérification : chaque appel réussi expédie un e-mail vers
// une adresse choisie par l'appelant. Limite volontairement très basse, c'est
// un outil de harcèlement (mail bombing) et un oracle d'existence de compte.
const resendLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 3,
    standardHeaders: true,
    legacyHeaders: false,
    skip: onlyMutations,
    message: "Trop de demandes d'envoi. Réessaie dans quelques minutes.",
});

// Demande de réinitialisation : même surface d'abus.
const forgotLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    skip: onlyMutations,
    message: "Trop de demandes de réinitialisation. Réessaie plus tard.",
});

// Consommation d'un jeton (vérification et réinitialisation) : un jeton de
// 256 bits n'est pas devinable, la limite borne surtout le coût côté serveur.
// Ici on compte AUSSI les GET, puisque /verifier/:token est mutant.
const tokenLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: "Trop de tentatives. Réessaie plus tard.",
});

// ---------------------- MOT DE PASSE ----------------------
// Règles communes à l'inscription et à la réinitialisation.
function passwordProblem(password, confirmation, email) {
    const value = String(password || "");
    const address = String(email || "").toLowerCase();

    if (value.length < 8) return "Le mot de passe doit faire au moins 8 caractères.";
    if (value.length > MAX_PASSWORD_LENGTH) {
        return `Le mot de passe ne doit pas dépasser ${MAX_PASSWORD_LENGTH} caractères.`;
    }
    if (address && (value.toLowerCase() === address || value.toLowerCase() === address.split("@")[0])) {
        return "Le mot de passe ne peut pas être ton adresse email.";
    }
    if (value !== String(confirmation || "")) return "Les mots de passe ne correspondent pas.";
    return null;
}

// ---------------------- ENVOIS ----------------------
// Prépare et envoie le lien de vérification. Renvoie le résultat de mailer
// ({ sent, reason }) : l'appelant décide quoi faire d'un échec.
async function sendVerificationEmail(user) {
    await mailer.ensureConfig();
    if (!mailer.isEnabled()) {
        return { sent: false, reason: "disabled" };
    }

    const token = await verification.createVerificationToken(user.id);
    const baseUrl = await getBaseUrl();

    try {
        return await mailer.sendTemplate("account.verify", user.email, {
            client_name: user.name,
            client_email: user.email,
            verify_url: `${baseUrl}/verifier/${token}`,
        });
    } catch (err) {
        console.error("[Auth] Envoi du lien de vérification impossible :", err.message);
        return { sent: false, reason: "error" };
    }
}

// ---------------------- CONNEXION ----------------------

// GET /login
router.get("/login", requireGuest, (req, res) => {
    res.render("login", { title: "Connexion", error: null, values: {} });
});

// POST /login
router.post(
    "/login",
    requireGuest,
    [
        body("email").isEmail().normalizeEmail().withMessage("Adresse email invalide."),
        body("password").notEmpty().withMessage("Le mot de passe est requis."),
    ],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).render("login", {
                title: "Connexion",
                error: errors.array()[0].msg,
                values: req.body,
            });
        }

        const { email, password } = req.body;

        try {
            const result = await query("SELECT * FROM users WHERE email = $1", [email]);
            const user = result.rows[0];

            // Toujours exécuter un bcrypt.compare, même sans compte trouvé, pour
            // que le temps de réponse ne trahisse pas l'existence de l'email.
            const storedHash = user && user.password_hash ? user.password_hash : DUMMY_PASSWORD_HASH;
            const passwordMatches = await bcrypt.compare(password, storedHash);

            if (!user || !passwordMatches) {
                return res.status(401).render("login", {
                    title: "Connexion",
                    error: "Email ou mot de passe incorrect.",
                    values: req.body,
                });
            }

            if (!user.active) {
                return res.status(403).render("login", {
                    title: "Connexion",
                    error: "Ce compte est suspendu.",
                    values: req.body,
                });
            }

            // Adresse non confirmée : accès refusé. Le message n'est affiché
            // qu'après une vérification réussie du mot de passe, il ne révèle
            // donc rien de plus que ce que sait déjà le titulaire du compte.
            //
            // Les comptes admin/staff sont exemptés : ils ne passent jamais par
            // l'inscription publique (ils sont créés par le seed ou depuis
            // l'admin) et ne reçoivent donc pas d'e-mail de vérification. Sans
            // cette exemption, un compte interne créé sans email_verified_at
            // resterait verrouillé hors de son propre panel.
            const isStaffOrAdmin = user.role === "admin" || user.role === "staff";
            if (!isStaffOrAdmin && !verification.isVerified(user)) {
                return res.status(403).render("login", {
                    title: "Connexion",
                    error: UNVERIFIED_LOGIN_MESSAGE,
                    values: req.body,
                });
            }

            // Le mot de passe vient d'être prouvé, et c'est le seul instant où
            // il existe en clair : on en profite pour aligner dessus le compte
            // du panel de jeu, dont il est aussi le mot de passe SFTP. Sans
            // cela le client n'en connaît aucun qui fonctionne (voir
            // lib/panelpassword.js).
            //
            // Volontairement PAS attendu : un panel qui absorbe les paquets au
            // lieu de refuser la connexion ferait patienter 30 s (le délai
            // d'expiration d'axios) avant d'ouvrir une session qui, elle, n'a
            // aucun besoin de lui. La fonction ne lève jamais et journalise
            // ses propres échecs ; le compte non aligné sera repris à la
            // connexion suivante.
            panelpassword.syncPanelPassword(user, password);

            // Double authentification : le mot de passe est validé, mais la
            // session n'est PAS ouverte. On ne mémorise qu'une intention de
            // connexion, sans aucun droit, jusqu'à la saisie du code.
            if (twofactor.isEnabled(user)) {
                req.session.pendingTwoFactor = {
                    userId: user.id,
                    // Horodatage : une intention abandonnée ne doit pas rester
                    // valable indéfiniment dans un cookie de session.
                    at: Date.now(),
                };
                return res.redirect("/login/2fa");
            }

            return startSession(req, {
                userId: user.id,
                userEmail: user.email,
                userName: user.name,
                userRole: user.role,
                // Pose la locale de session depuis la langue du compte : dès la
                // première page après connexion, l'interface est dans la bonne
                // langue même avant que le cookie ne soit relu.
                locale: normalizeLanguage(user.language),
            }, (sessionErr) => {
                if (sessionErr) {
                    console.error("Session regenerate error", sessionErr);
                    return res.status(500).render("login", {
                        title: "Connexion",
                        error: "Une erreur est survenue. Réessaie plus tard.",
                        values: req.body,
                    });
                }
                return res.redirect(user.role === "admin" || user.role === "staff" ? "/admin" : "/dashboard");
            });
        } catch (err) {
            console.error("Login error", err);
            return res.status(500).render("login", {
                title: "Connexion",
                error: "Une erreur est survenue. Réessaie plus tard.",
                values: req.body,
            });
        }
    }
);

// ---------------------- DOUBLE AUTHENTIFICATION ----------------------
//
// Deuxième étape de la connexion. À ce stade le mot de passe a été validé mais
// aucune session n'est ouverte : req.session.pendingTwoFactor ne porte qu'un
// identifiant, sans le moindre droit.

// Une intention de connexion expire : un cookie de session abandonné sur un
// poste partagé ne doit pas rester utilisable des heures.
const PENDING_2FA_TTL_MS = 10 * 60 * 1000;

// Six chiffres, c'est un million de possibilités : sans limite, elles se
// parcourent. Le compteur porte sur l'IP ET sur le compte visé.
const twoFactorLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
        const pending = req.session && req.session.pendingTwoFactor;
        return `${req.ip}:${pending ? pending.userId : "anon"}`;
    },
    handler: (req, res) => {
        res.status(429).render("login-2fa", {
            title: "Vérification en deux étapes",
            error: "Trop de tentatives. Réessaie dans quelques minutes.",
            useRecovery: false,
        });
    },
});

function readPending(req) {
    const pending = req.session && req.session.pendingTwoFactor;
    if (!pending || !pending.userId) return null;
    if (!pending.at || Date.now() - pending.at > PENDING_2FA_TTL_MS) {
        delete req.session.pendingTwoFactor;
        return null;
    }
    return pending;
}

// GET /login/2fa
router.get("/login/2fa", requireGuest, (req, res) => {
    if (!readPending(req)) return res.redirect("/login");
    res.render("login-2fa", {
        title: "Vérification en deux étapes",
        error: null,
        useRecovery: req.query.secours === "1",
    });
});

// POST /login/2fa
router.post(
    "/login/2fa",
    requireGuest,
    twoFactorLimiter,
    [body("token").trim().notEmpty().withMessage("Le code est requis.")],
    async (req, res) => {
        const pending = readPending(req);
        if (!pending) {
            return res.redirect("/login");
        }

        const useRecovery = !!req.body.use_recovery;
        const fail = (message) =>
            res.status(401).render("login-2fa", {
                title: "Vérification en deux étapes",
                error: message,
                useRecovery,
            });

        const errors = validationResult(req);
        if (!errors.isEmpty()) return fail(errors.array()[0].msg);

        try {
            const result = await query("SELECT * FROM users WHERE id = $1", [pending.userId]);
            const user = result.rows[0];

            // Le compte a pu être suspendu ou son 2FA désactivé entre les deux
            // étapes : on revalide tout, la première étape ne fait pas foi.
            if (!user || !user.active || !twofactor.isEnabled(user)) {
                delete req.session.pendingTwoFactor;
                return res.redirect("/login");
            }

            const accepted = useRecovery
                ? await twofactor.consumeRecoveryCode(user.id, req.body.token)
                : await twofactor.verifyUserCode(user, req.body.token);

            if (!accepted) {
                return fail(useRecovery ? "Code de secours invalide ou déjà utilisé." : "Code incorrect.");
            }

            delete req.session.pendingTwoFactor;

            // Prévient quand la réserve s'épuise : découvrir qu'il n'en reste
            // aucun le jour où on perd son téléphone est trop tard.
            let remaining = null;
            if (useRecovery) {
                remaining = await twofactor.countUnusedRecoveryCodes(user.id);
            }

            return startSession(req, {
                userId: user.id,
                userEmail: user.email,
                userName: user.name,
                userRole: user.role,
                locale: normalizeLanguage(user.language),
            }, (sessionErr) => {
                if (sessionErr) {
                    console.error("Session regenerate error", sessionErr);
                    return fail("Une erreur est survenue. Réessaie plus tard.");
                }
                if (remaining !== null && remaining <= 2) {
                    req.session.flash = {
                        type: "error",
                        message: `Il ne te reste que ${remaining} code(s) de secours. Régénère-les depuis ton profil.`,
                    };
                }
                return res.redirect(user.role === "admin" || user.role === "staff" ? "/admin" : "/dashboard");
            });
        } catch (err) {
            console.error("2FA verify error", err);
            return fail("Une erreur est survenue. Réessaie plus tard.");
        }
    }
);

// ---------------------- INSCRIPTION ----------------------

// GET /register
router.get("/register", requireGuest, async (req, res) => {
    // La vérification par e-mail n'a lieu que si l'envoi est actif. Sans ça, le
    // compte est créé déjà vérifié et connecté : la page ne doit alors pas
    // promettre un e-mail de confirmation qui ne partira jamais.
    await mailer.ensureConfig();
    res.render("register", {
        title: "Inscription",
        error: null,
        values: {},
        emailVerification: mailer.isEnabled(),
    });
});

// POST /register
router.post(
    "/register",
    requireGuest,
    [
        // Les bornes de longueur reprennent la taille des colonnes (db/init.sql) :
        // sans elles, une saisie plus longue passait la validation puis
        // déclenchait un 500 opaque « value too long » côté PostgreSQL, en
        // perdant toute la saisie du visiteur.
        body("name").trim().notEmpty().withMessage("Le nom est requis.")
            .isLength({ max: 255 }).withMessage("Le nom ne peut pas dépasser 255 caractères."),
        body("email").isEmail().normalizeEmail().withMessage("Adresse email invalide.")
            .isLength({ max: 255 }).withMessage("L'adresse email ne peut pas dépasser 255 caractères."),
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
        body("password")
            .isLength({ min: 8 }).withMessage("Le mot de passe doit faire au moins 8 caractères.")
            .isLength({ max: MAX_PASSWORD_LENGTH }).withMessage(`Le mot de passe ne doit pas dépasser ${MAX_PASSWORD_LENGTH} caractères.`)
            .custom((value, { req }) => {
                const email = (req.body.email || "").toLowerCase();
                if (value.toLowerCase() === email || (email && value.toLowerCase() === email.split("@")[0])) {
                    throw new Error("Le mot de passe ne peut pas être ton adresse email.");
                }
                return true;
            }),
        body("password_confirm").custom((value, { req }) => {
            if (value !== req.body.password) throw new Error("Les mots de passe ne correspondent pas.");
            return true;
        }),
    ],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).render("register", {
                title: "Inscription",
                error: errors.array()[0].msg,
                values: req.body,
            });
        }

        const {
            name, email, password,
            phone, address, city, postal_code, country, company, vat_number,
        } = req.body;

        // Langue choisie à l'inscription : normalisée ('fr'/'en', défaut 'fr').
        const language = normalizeLanguage(req.body.language);

        try {
            const existing = await query("SELECT id FROM users WHERE email = $1", [email]);
            if (existing.rows.length > 0) {
                return res.status(400).render("register", {
                    title: "Inscription",
                    error: "Cette adresse email est déjà utilisée.",
                    values: req.body,
                });
            }

            const hash = await bcrypt.hash(password, 12);
            const result = await query(
                `INSERT INTO users (
                    email, password_hash, name, role, active,
                    phone, address, city, postal_code, country, company, vat_number, language
                ) VALUES ($1, $2, $3, 'client', true, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
                [email, hash, name, phone, address, city, postal_code, country, company || null, vat_number || null, language]
            );

            // Le rôle n'est jamais lu depuis req.body : il est figé à 'client'
            // dans la requête INSERT ci-dessus, une escalade par champ caché est
            // donc impossible.
            const userId = result.rows[0].id;

            // VÉRIFICATION TOUJOURS OBLIGATOIRE. Le compte est créé NON vérifié
            // (email_verified_at reste NULL) et AUCUNE session n'est ouverte,
            // quel que soit l'état de l'envoi d'e-mails :
            //   - envoi actif  : le lien de confirmation part maintenant ;
            //   - envoi coupé  : le compte reste en attente, un administrateur
            //     pourra le vérifier à la main (fiche utilisateur du panel).
            // Dans les deux cas la page verify-sent est affichée : on ne
            // contourne plus jamais la confirmation.
            const sent = await sendVerificationEmail({ id: userId, email, name });
            if (!sent.sent) {
                console.warn(
                    `[Auth] Compte ${email} créé en attente de vérification : envoi d'e-mail indisponible (${sent.reason}). ` +
                    "Un administrateur peut le vérifier manuellement depuis /admin, ou active MAIL_ENABLED + SMTP."
                );
            }

            // La locale suit le choix d'inscription pour la page verify-sent et
            // les suivantes, même sans session ouverte (cookie + session.locale).
            res.cookie("locale", language, {
                maxAge: 365 * 24 * 60 * 60 * 1000,
                httpOnly: false,
                sameSite: "lax",
                secure: process.env.NODE_ENV === "production",
                path: "/",
            });
            req.session.locale = language;

            return req.session.save(() =>
                res.render("verify-sent", { title: "Confirme ton adresse", email, mailEnabled: sent.sent })
            );
        } catch (err) {
            console.error("Register error", err);
            return res.status(500).render("register", {
                title: "Inscription",
                error: "Une erreur est survenue lors de l'inscription.",
                values: req.body,
            });
        }
    }
);

// ---------------------- VÉRIFICATION D'ADRESSE ----------------------

// GET /verifier/:token — consomme le lien reçu par e-mail.
// Volontairement pas de requireGuest : le jeton prouve la possession de
// l'adresse, il doit fonctionner quel que soit l'état de la session.
router.get("/verifier/:token", tokenLimiter, async (req, res) => {
    try {
        const outcome = await verification.consumeVerificationToken(req.params.token);
        if (!outcome.ok) {
            return res.status(400).render("verify-error", {
                title: "Lien invalide",
                reason: outcome.reason,
            });
        }

        const result = await query(
            "SELECT id, email, name, role, active FROM users WHERE id = $1",
            [outcome.userId]
        );
        const user = result.rows[0];
        if (!user) {
            return res.status(400).render("verify-error", { title: "Lien invalide", reason: "invalid" });
        }

        await verification.markVerified(user.id);

        if (!user.active) {
            // Compte suspendu : l'adresse est confirmée, mais on n'ouvre pas de
            // session (même règle qu'au login).
            return res.status(403).render("login", {
                title: "Connexion",
                error: "Ce compte est suspendu.",
                values: {},
            });
        }

        const baseUrl = await getBaseUrl();
        try {
            await mailer.sendTemplate("account.welcome", user.email, {
                client_name: user.name,
                client_email: user.email,
                dashboard_url: `${baseUrl}/dashboard`,
            });
        } catch (mailErr) {
            // L'accueil est cosmétique : jamais bloquant.
            console.error("[Auth] Envoi de l'e-mail de bienvenue impossible :", mailErr.message);
        }

        return startSession(req, {
            userId: user.id,
            userEmail: user.email,
            userName: user.name,
            userRole: user.role,
        }, (sessionErr) => {
            if (sessionErr) {
                console.error("Session regenerate error", sessionErr);
                return res.redirect("/login");
            }
            req.session.flash = { type: "success", message: "Ton adresse email est confirmée. Bienvenue !" };
            return req.session.save(() =>
                res.redirect(user.role === "admin" || user.role === "staff" ? "/admin" : "/dashboard")
            );
        });
    } catch (err) {
        console.error("Verify error", err);
        return res.status(500).render("verify-error", { title: "Lien invalide", reason: "invalid" });
    }
});

// GET /verification/renvoyer — page proposant de recevoir un nouveau lien.
// Réutilise verify-error, qui porte déjà le formulaire de renvoi.
router.get("/verification/renvoyer", (req, res) => {
    res.render("verify-error", { title: "Renvoyer le lien de confirmation", reason: "invalid" });
});

// POST /verification/renvoyer
// La réponse est strictement identique que le compte existe, soit déjà vérifié,
// ou n'existe pas : ce formulaire est public, il ne doit pas servir d'annuaire.
router.post(
    "/verification/renvoyer",
    resendLimiter,
    [body("email").isEmail().normalizeEmail().withMessage("Adresse email invalide.")],
    async (req, res) => {
        const errors = validationResult(req);
        const email = req.body.email;

        if (!errors.isEmpty()) {
            return res.status(400).render("verify-error", {
                title: "Renvoyer le lien de confirmation",
                reason: "invalid",
            });
        }

        try {
            const result = await query(
                "SELECT id, email, name, active, email_verified_at FROM users WHERE email = $1",
                [email]
            );
            const user = result.rows[0];

            if (user && user.active && !verification.isVerified(user)) {
                await sendVerificationEmail(user);
            }
        } catch (err) {
            console.error("Resend verification error", err);
        }

        return res.render("verify-sent", { title: "Confirme ton adresse", email });
    }
);

// ---------------------- MOT DE PASSE OUBLIÉ ----------------------

// GET /mot-de-passe-oublie
router.get("/mot-de-passe-oublie", requireGuest, (req, res) => {
    res.render("forgot-password", { title: "Mot de passe oublié", error: null, sent: false });
});

// POST /mot-de-passe-oublie
// Réponse identique quelle que soit l'adresse saisie : le formulaire est public
// et ne doit pas permettre de savoir si un compte existe.
router.post(
    "/mot-de-passe-oublie",
    requireGuest,
    forgotLimiter,
    [body("email").isEmail().normalizeEmail().withMessage("Adresse email invalide.")],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).render("forgot-password", {
                title: "Mot de passe oublié",
                error: errors.array()[0].msg,
                sent: false,
            });
        }

        const email = req.body.email;

        try {
            const result = await query(
                "SELECT id, email, name, active FROM users WHERE email = $1",
                [email]
            );
            const user = result.rows[0];

            if (user && user.active) {
                await mailer.ensureConfig();
                if (mailer.isEnabled()) {
                    const token = await verification.createResetToken(user.id);
                    const baseUrl = await getBaseUrl();
                    try {
                        await mailer.sendTemplate("account.password_reset", user.email, {
                            client_name: user.name,
                            client_email: user.email,
                            reset_url: `${baseUrl}/reinitialiser/${token}`,
                            expires_in: "1 heure",
                        });
                    } catch (mailErr) {
                        console.error("[Auth] Envoi du lien de réinitialisation impossible :", mailErr.message);
                    }
                } else {
                    // Rien à faire de plus : sans envoi d'e-mail, il n'existe pas
                    // de canal sûr pour transmettre le lien. On garde la réponse
                    // identique pour ne pas transformer l'indisponibilité en
                    // signal exploitable.
                    console.warn(
                        "[Auth] Demande de réinitialisation ignorée : envoi d'e-mails désactivé. " +
                        "Le mot de passe doit être réinitialisé depuis l'administration."
                    );
                }
            }
        } catch (err) {
            console.error("Forgot password error", err);
        }

        // Message honnête quand l'envoi d'e-mails est coupé : promettre un lien
        // qui ne partira jamais laisse le client attendre en vain. L'info ne
        // dépend pas de l'existence du compte (réglage global), elle ne rouvre
        // donc pas la porte à l'énumération.
        await mailer.ensureConfig();
        return res.render("forgot-password", {
            title: "Mot de passe oublié",
            error: null,
            sent: true,
            mailEnabled: mailer.isEnabled(),
        });
    }
);

// GET /reinitialiser/:token
router.get("/reinitialiser/:token", requireGuest, tokenLimiter, async (req, res) => {
    try {
        // Lecture sans consommation : le formulaire peut être resoumis après une
        // erreur de saisie.
        const outcome = await verification.peekResetToken(req.params.token);
        if (!outcome.ok) {
            return res.status(400).render("forgot-password", {
                title: "Mot de passe oublié",
                error: outcome.reason === "expired"
                    ? "Ce lien de réinitialisation a expiré. Demande-en un nouveau."
                    : "Ce lien de réinitialisation est invalide. Demande-en un nouveau.",
                sent: false,
            });
        }

        return res.render("reset-password", {
            title: "Nouveau mot de passe",
            error: null,
            token: req.params.token,
        });
    } catch (err) {
        console.error("Reset password page error", err);
        return res.status(500).render("forgot-password", {
            title: "Mot de passe oublié",
            error: "Une erreur est survenue. Réessaie plus tard.",
            sent: false,
        });
    }
});

// POST /reinitialiser/:token
router.post("/reinitialiser/:token", requireGuest, tokenLimiter, async (req, res) => {
    const token = req.params.token;

    const renderForm = (status, error) =>
        res.status(status).render("reset-password", { title: "Nouveau mot de passe", error, token });

    const expiredLink = (reason) =>
        res.status(400).render("forgot-password", {
            title: "Mot de passe oublié",
            error: reason === "expired"
                ? "Ce lien de réinitialisation a expiré. Demande-en un nouveau."
                : "Ce lien de réinitialisation est invalide. Demande-en un nouveau.",
            sent: false,
        });

    try {
        const peeked = await verification.peekResetToken(token);
        if (!peeked.ok) return expiredLink(peeked.reason);

        const userResult = await query("SELECT id, email FROM users WHERE id = $1", [peeked.userId]);
        const user = userResult.rows[0];
        if (!user) return expiredLink("invalid");

        // Mêmes règles qu'à l'inscription. Validées AVANT de consommer le jeton :
        // une faute de frappe ne doit pas obliger à redemander un lien.
        const problem = passwordProblem(req.body.password, req.body.password_confirm, user.email);
        if (problem) return renderForm(400, problem);

        const hash = await bcrypt.hash(req.body.password, 12);

        // Le jeton n'est brûlé qu'ici : usage unique, transactionnel. Deux
        // soumissions simultanées ne peuvent pas passer toutes les deux.
        const consumed = await verification.consumeResetToken(token);
        if (!consumed.ok) return expiredLink(consumed.reason);

        await query("UPDATE users SET password_hash = $2 WHERE id = $1", [consumed.userId, hash]);

        // Le compte du panel de jeu suit : c'est le même mot de passe qui sert
        // au SFTP. Sans cette ligne, un client qui réinitialise garde l'ancien
        // accès SFTP et ne comprend pas pourquoi son nouveau mot de passe est
        // refusé par FileZilla. Détaché, comme à la connexion : le panel ne
        // doit pas pouvoir retarder la réponse.
        const fullUser = await query("SELECT * FROM users WHERE id = $1", [consumed.userId]);
        panelpassword.syncPanelPassword(fullUser.rows[0], req.body.password);

        // Un mot de passe change parce qu'on soupçonne qu'il a fuité : toutes les
        // sessions ouvertes du compte sont révoquées, sinon l'intrus garde son
        // accès jusqu'à l'expiration du cookie.
        try {
            await query("DELETE FROM session WHERE sess ->> 'userId' = $1", [String(consumed.userId)]);
        } catch (dbErr) {
            console.error("Revoke sessions error", dbErr);
        }

        // Une adresse dont on prouve la maîtrise vaut confirmation : sans cela,
        // un compte jamais vérifié resterait bloqué après réinitialisation.
        await verification.markVerified(consumed.userId);

        req.session.flash = {
            type: "success",
            message: "Ton mot de passe a été changé. Tu peux te connecter.",
        };
        return req.session.save(() => res.redirect("/login"));
    } catch (err) {
        console.error("Reset password error", err);
        return renderForm(500, "Une erreur est survenue. Réessaie plus tard.");
    }
});

// POST /user-view/stop : fin de la « Vue utilisateur » (routes/admin.js,
// startUserView) — la session redevient celle de l'admin qui l'avait ouverte.
//
// Hors de /admin à dessein : tant que la bascule est active, la session porte
// le rôle du CLIENT et le routeur admin refuserait la requête — le retour doit
// rester possible précisément parce qu'on n'est plus admin.
router.post("/user-view/stop", (req, res) => {
    if (!req.session || !req.session.impersonatorId) {
        return res.redirect("/dashboard");
    }

    const viewedId = req.session.userId;
    req.session.userId = req.session.impersonatorId;
    delete req.session.impersonatorId;
    // Champs dérivés de l'identité : setUser les reconstruira depuis la base à
    // la prochaine requête, on ne laisse pas traîner ceux du client.
    delete req.session.userEmail;
    delete req.session.userName;
    delete req.session.userRole;
    // Affichages à usage unique nés pendant la bascule (identifiants de base
    // fraîchement créés) : ils appartiennent à la visite du compte client, pas
    // à la session admin qui reprend la main.
    delete req.session.newDatabase;
    delete req.session.flash;

    return res.redirect(`/admin/users/${viewedId}/edit`);
});

// POST /logout
router.post("/logout", (req, res) => {
    // Options identiques à celles du cookie de session : sans path/sameSite
    // correspondants, certains navigateurs ignorent la suppression et le cookie
    // continue d'être envoyé (la session est malgré tout détruite côté serveur).
    const clearOptions = {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
    };

    if (!req.session) {
        res.clearCookie("pincloud.sid", clearOptions);
        return res.redirect("/");
    }

    req.session.destroy((err) => {
        if (err) console.error("Logout error", err);
        res.clearCookie("pincloud.sid", clearOptions);
        res.redirect("/");
    });
});

module.exports = router;
