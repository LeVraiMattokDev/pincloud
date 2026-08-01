const express = require("express");
const rateLimit = require("express-rate-limit");
const { body, param, validationResult } = require("express-validator");
const { query } = require("../config/database");
const { getInvoicesByUser, getInvoiceByServerId } = require("../lib/billing");
const { withExpiry } = require("../lib/expiry");
const ptero = require("../lib/pterodactyl");
const accessLib = require("../lib/access");
const { getServerAccess, listUserServers } = accessLib;
const apitokens = require("../lib/apitokens");

const router = express.Router();

// Authentification de l'API, deux voies :
//   1. session (le navigateur, cookie) — comme le reste du site ;
//   2. jeton personnel en en-tête `Authorization: Bearer pcl_...`.
// L'identité résolue est posée sur req.authUserId, seule source lue ensuite :
// le reste de l'API n'a pas à savoir par quelle voie l'appelant s'est
// authentifié. 401 JSON (pas de redirection HTML) dans tous les cas d'échec.
router.use(async (req, res, next) => {
    try {
        if (req.session && req.session.userId) {
            req.authUserId = req.session.userId;
            return next();
        }
        const token = apitokens.tokenFromRequest(req);
        if (token) {
            const resolved = await apitokens.resolveToken(token);
            if (resolved) {
                req.authUserId = resolved.userId;
                req.viaApiToken = true;
                return next();
            }
        }
        return res.status(401).json({ error: "Non authentifié." });
    } catch (err) {
        console.error("[API] Résolution de l'authentification impossible :", err.message);
        return res.status(500).json({ error: "Erreur interne du serveur." });
    }
});

function firstError(req) {
    const errors = validationResult(req);
    return errors.isEmpty() ? null : errors.array()[0].msg;
}

// Limitation de débit par compte (et non par IP) sur les actions coûteuses
// relayées vers Pterodactyl ou écrivant en base.
function apiLimiter({ windowMs, max, message }) {
    return rateLimit({
        windowMs,
        max,
        standardHeaders: true,
        legacyHeaders: false,
        keyGenerator: (req) => (req.authUserId ? `u${req.authUserId}` : `ip${req.ip}`),
        handler: (req, res) => res.status(429).json({ error: message }),
    });
}

const powerLimiter = apiLimiter({
    windowMs: 5 * 60 * 1000,
    max: 30,
    message: "Trop d'actions sur ce serveur. Réessaie dans quelques minutes.",
});

const reinstallLimiter = apiLimiter({
    windowMs: 60 * 60 * 1000,
    max: 5,
    message: "Trop de réinstallations demandées. Réessaie dans une heure.",
});

const filesLimiter = apiLimiter({
    windowMs: 5 * 60 * 1000,
    max: 120,
    message: "Trop de requêtes sur les fichiers. Réessaie dans quelques minutes.",
});

const messageLimiter = apiLimiter({
    windowMs: 10 * 60 * 1000,
    max: 20,
    message: "Trop de messages envoyés. Réessaie dans quelques minutes.",
});

// Normalise un chemin fourni par le client : octets nuls supprimés, antislashs
// convertis, segments vides / "." / ".." retirés, pour que le chemin résolu
// reste sous la racine du serveur de jeu.
function normalizePteroPath(input) {
    const segments = String(input === undefined || input === null ? "" : input)
        .replace(/\0/g, "")
        .replace(/\\/g, "/")
        .split("/")
        .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
    return "/" + segments.join("/");
}

// Contexte d'accès d'une route serveur de l'API.
// Même modèle que routes/client.js, mais en JSON : l'autorisation est portée
// par la requête SQL de getServerAccess, et les actions réservées au
// propriétaire répondent 403 au lieu d'un flash + redirection.
const OWNER_ONLY_MESSAGE = "Cette action est réservée au propriétaire du serveur.";

async function loadServerAccess(req, res, options = {}) {
    const { ownerOnly = false, permission = null } = options;

    const access = await getServerAccess(req.params.id, req.authUserId);
    if (!access) {
        res.status(404).json({ error: "Serveur introuvable." });
        return null;
    }
    if (ownerOnly && access.role !== "owner") {
        res.status(403).json({ error: OWNER_ONLY_MESSAGE });
        return null;
    }
    // Même modèle de permissions granulaires que côté navigateur : un jeton
    // n'accorde jamais plus que le compte. Un collaborateur restreint est
    // refusé ici aussi, sinon l'API contournerait ses permissions.
    if (permission && !accessLib.can(access, permission)) {
        res.status(403).json({ error: "Tu n'as pas la permission d'effectuer cette action sur ce serveur." });
        return null;
    }
    return access;
}

// GET /api/servers — serveurs du client : les siens et ceux qui lui sont
// partagés, chacun avec son rôle.
router.get("/servers", async (req, res) => {
    try {
        const servers = await listUserServers(req.authUserId);
        res.json({ servers: withExpiry(servers) });
    } catch (err) {
        console.error("API /servers error", err);
        res.status(500).json({ error: "Erreur interne du serveur." });
    }
});

// GET /api/servers/:id — détail d'un serveur (avec état Pterodactyl)
router.get(
    "/servers/:id",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res) => {
        const errMsg = firstError(req);
        if (errMsg) return res.status(400).json({ error: errMsg });

        try {
            // Fiche lisible par le propriétaire comme par les collaborateurs.
            const access = await loadServerAccess(req, res);
            if (!access) return;

            const isOwner = access.role === "owner";
            const server = withExpiry(access.server);
            let pteroStatus = null;
            let pteroError = null;
            let eggs = [];
            let invoice = null;

            // La facture relève de la facturation : elle n'est pas exposée aux
            // collaborateurs, qui n'ont aucun accès aux documents comptables.
            if (isOwner) {
                try {
                    invoice = await getInvoiceByServerId(server.id);
                } catch (e) {
                    console.error("API invoice load error", e);
                }
            }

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
                console.error("API eggs load error", e);
            }

            await ptero.ensureConfig();
            if (ptero.isConfigured() && server.pterodactyl_uuid) {
                try {
                    pteroStatus = await ptero.getServerStatus(server.pterodactyl_uuid);
                } catch (e) {
                    pteroError = e.message;
                }
            }

            res.json({
                server,
                invoice,
                pteroStatus,
                pteroError,
                eggs,
                role: access.role,
            });
        } catch (err) {
            console.error("API /servers/:id error", err);
            res.status(500).json({ error: "Erreur interne du serveur." });
        }
    }
);

// POST /api/servers/:id/power — action power (start/stop/restart/kill)
router.post(
    "/servers/:id/power",
    powerLimiter,
    [
        param("id").isInt().withMessage("ID invalide."),
        body("signal").isIn(["start", "stop", "restart", "kill"]).withMessage("Action invalide."),
    ],
    async (req, res) => {
        const errMsg = firstError(req);
        if (errMsg) return res.status(400).json({ error: errMsg });

        try {
            // Alimentation : relève de la permission « console ».
            const access = await loadServerAccess(req, res, { permission: "console" });
            if (!access) return;

            const server = access.server;
            if (!server.pterodactyl_uuid) {
                return res.status(400).json({ error: "Ce serveur n'est pas lié à Pterodactyl." });
            }

            await ptero.sendPowerAction(server.pterodactyl_uuid, req.body.signal);
            res.json({ ok: true, message: `Action "${req.body.signal}" envoyée.` });
        } catch (err) {
            console.error("API power action error", err);
            res.status(500).json({ error: err.message || "Erreur lors de l'action." });
        }
    }
);

// POST /api/servers/:id/reinstall — changement d'egg + réinstallation
router.post(
    "/servers/:id/reinstall",
    reinstallLimiter,
    [
        param("id").isInt().withMessage("ID invalide."),
        body("egg_id").isInt().withMessage("Egg invalide."),
    ],
    async (req, res) => {
        const errMsg = firstError(req);
        if (errMsg) return res.status(400).json({ error: errMsg });

        try {
            // Propriétaire seul : le changement d'egg réinstalle le serveur et
            // efface toutes ses données ; c'est au titulaire de l'assumer.
            const access = await loadServerAccess(req, res, { ownerOnly: true });
            if (!access) return;

            const server = access.server;
            if (!server.pterodactyl_server_id) {
                return res.status(400).json({ error: "Ce serveur n'est pas lié à Pterodactyl." });
            }

            const offerResult = await query("SELECT * FROM offers WHERE slug = $1", [server.offer_slug]);
            const offer = offerResult.rows[0];
            if (!offer) {
                return res.status(400).json({ error: "Offre introuvable pour ce serveur." });
            }

            const eggId = parseInt(req.body.egg_id, 10);
            const eggResult = await query(
                "SELECT * FROM offer_eggs WHERE offer_id = $1 AND pterodactyl_egg_id = $2",
                [offer.id, eggId]
            );
            if (eggResult.rows.length === 0) {
                return res.status(400).json({ error: "Cet egg n'est pas disponible pour cette offre." });
            }

            await ptero.ensureConfig();
            const nestId = offer.pterodactyl_nest_id || ptero.getDefaultNestId();

            await ptero.updateServerEgg(server.pterodactyl_server_id, nestId, eggId);
            await ptero.reinstallServer(server.pterodactyl_server_id);

            res.json({
                ok: true,
                message: "Réinstallation lancée avec le nouvel egg. Toutes les données du serveur seront effacées.",
            });
        } catch (err) {
            console.error("API reinstall error", err);
            res.status(500).json({ error: err.message || "Erreur lors de la réinstallation." });
        }
    }
);

// GET /api/servers/:id/files?dir=/ — liste des fichiers d'un dossier
router.get(
    "/servers/:id/files",
    filesLimiter,
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res) => {
        const errMsg = firstError(req);
        if (errMsg) return res.status(400).json({ error: errMsg });

        try {
            // Gestionnaire de fichiers : relève de la permission « fichiers ».
            const access = await loadServerAccess(req, res, { permission: "files" });
            if (!access) return;

            const server = access.server;
            if (!server.pterodactyl_uuid) {
                return res.status(400).json({ error: "Ce serveur n'est pas lié à Pterodactyl." });
            }

            const directory = normalizePteroPath(req.query.dir);

            await ptero.ensureConfig();
            if (!ptero.isConfigured()) {
                return res.status(503).json({ error: "Pterodactyl n'est pas configuré." });
            }

            const files = await ptero.listFiles(server.pterodactyl_uuid, directory);
            res.json({ directory, files });
        } catch (err) {
            console.error("API files error", err);
            res.status(500).json({ error: err.message || "Erreur lors du listage des fichiers." });
        }
    }
);

// GET /api/invoices — liste des factures du client
router.get("/invoices", async (req, res) => {
    try {
        const invoices = await getInvoicesByUser(req.authUserId);
        res.json({ invoices });
    } catch (err) {
        console.error("API /invoices error", err);
        res.status(500).json({ error: "Erreur interne du serveur." });
    }
});

// GET /api/tickets — liste des tickets du client
router.get("/tickets", async (req, res) => {
    try {
        const result = await query(
            `SELECT t.*,
                    (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id AND m.is_internal = false) AS message_count
             FROM tickets t
             WHERE t.user_id = $1
             ORDER BY t.updated_at DESC`,
            [req.authUserId]
        );
        res.json({ tickets: result.rows });
    } catch (err) {
        console.error("API /tickets error", err);
        res.status(500).json({ error: "Erreur interne du serveur." });
    }
});

// GET /api/tickets/:id — conversation d'un ticket
router.get(
    "/tickets/:id",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res) => {
        const errMsg = firstError(req);
        if (errMsg) return res.status(400).json({ error: errMsg });

        try {
            const ticketResult = await query(
                "SELECT * FROM tickets WHERE id = $1 AND user_id = $2",
                [req.params.id, req.authUserId]
            );
            if (ticketResult.rows.length === 0) {
                return res.status(404).json({ error: "Ce ticket n'existe pas ou ne t'appartient pas." });
            }

            const messagesResult = await query(
                `SELECT m.*, u.name AS user_name, u.role AS user_role
                 FROM ticket_messages m
                 JOIN users u ON u.id = m.user_id
                 WHERE m.ticket_id = $1 AND m.is_internal = false
                 ORDER BY m.created_at ASC`,
                [req.params.id]
            );

            res.json({ ticket: ticketResult.rows[0], messages: messagesResult.rows });
        } catch (err) {
            console.error("API /tickets/:id error", err);
            res.status(500).json({ error: "Erreur interne du serveur." });
        }
    }
);

// POST /api/tickets/:id/messages — répondre à un ticket
router.post(
    "/tickets/:id/messages",
    messageLimiter,
    [
        param("id").isInt().withMessage("ID invalide."),
        body("message").trim().notEmpty().withMessage("Le message est requis.")
            .isLength({ max: 5000 }).withMessage("Le message ne peut pas dépasser 5000 caractères."),
    ],
    async (req, res) => {
        const errMsg = firstError(req);
        if (errMsg) return res.status(400).json({ error: errMsg });

        try {
            const ticketResult = await query(
                "SELECT id, status FROM tickets WHERE id = $1 AND user_id = $2",
                [req.params.id, req.authUserId]
            );
            if (ticketResult.rows.length === 0) {
                return res.status(404).json({ error: "Ticket introuvable." });
            }
            if (ticketResult.rows[0].status === "closed") {
                return res.status(400).json({ error: "Ce ticket est fermé. Crée un nouveau ticket si besoin." });
            }

            await query(
                "INSERT INTO ticket_messages (ticket_id, user_id, message, is_internal) VALUES ($1, $2, $3, false)",
                [req.params.id, req.authUserId, req.body.message.trim()]
            );

            // Une réponse du client rouvre un ticket résolu
            const newStatus = ticketResult.rows[0].status === "resolved" ? "open" : ticketResult.rows[0].status;
            await query(
                "UPDATE tickets SET status = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3",
                [newStatus, req.params.id, req.authUserId]
            );

            res.json({ ok: true, message: "Message envoyé.", status: newStatus });
        } catch (err) {
            console.error("API ticket message error", err);
            res.status(500).json({ error: "Erreur interne du serveur." });
        }
    }
);

// GET /api/profile — données du profil pour le formulaire de l'onglet
router.get("/profile", async (req, res) => {
    try {
        const result = await query(
            `SELECT id, email, name, role, phone, address, city, postal_code, country, company, vat_number, created_at
             FROM users WHERE id = $1`,
            [req.authUserId]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: "Compte introuvable." });
        }
        res.json({ account: result.rows[0] });
    } catch (err) {
        console.error("API /profile error", err);
        res.status(500).json({ error: "Erreur interne du serveur." });
    }
});

module.exports = router;
