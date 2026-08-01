const express = require("express");
const rateLimit = require("express-rate-limit");
const { body, param, validationResult } = require("express-validator");
const { query } = require("../config/database");
const { requireAuth } = require("../middleware/auth");
const discord = require("../lib/discord");
const { getBaseUrl, sendMailSafe, fireAndForget } = require("../lib/billing");
const ticketsLib = require("../lib/tickets");

const router = express.Router();
router.use("/support", requireAuth);

// ticket_messages.message est un TEXT : la base accepte tout. La borne est
// fonctionnelle, pas structurelle — un message de plusieurs mégaoctets serait
// recopié dans une notification Discord et dans un e-mail.
const MAX_MESSAGE_LENGTH = 10000;

// Notification « réponse du support ».
//
// Le client ne doit pas être notifié de ses propres messages : on ne notifie
// que si l'auteur est un membre de l'équipe (users.role) ET qu'il n'est pas le
// propriétaire du ticket. Le rôle est relu en base à partir de l'identifiant de
// session — jamais pris dans le corps de la requête, qui est sous le contrôle
// de l'appelant.
async function notifyTicketReply(ticketId, authorUserId) {
    const authorResult = await query("SELECT id, role FROM users WHERE id = $1", [authorUserId]);
    const author = authorResult.rows[0];
    if (!author || !ticketsLib.isStaffRole(author.role)) return { sent: false, reason: "author_is_client" };

    const ticketResult = await query(
        `SELECT t.id, t.subject, t.user_id, u.name AS owner_name, u.email AS owner_email
         FROM tickets t
         JOIN users u ON u.id = t.user_id
         WHERE t.id = $1`,
        [ticketId]
    );
    const ticket = ticketResult.rows[0];
    if (!ticket) return { sent: false, reason: "unknown_ticket" };
    // Un membre de l'équipe qui écrit sur son propre ticket reste un client.
    if (String(ticket.user_id) === String(author.id)) return { sent: false, reason: "author_is_owner" };

    const baseUrl = await getBaseUrl();
    return sendMailSafe(
        "ticket.replied",
        ticket.owner_email,
        {
            client_name: ticket.owner_name || "",
            client_email: ticket.owner_email,
            ticket_subject: ticket.subject || `Ticket #${ticket.id}`,
            ticket_url: `${baseUrl}/support/${ticket.id}`,
        },
        ` (ticket #${ticket.id})`
    );
}

// Anti-spam : chaque ticket/message déclenche une notification Discord,
// on limite donc les écritures par compte.
const ticketLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 heure
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => String(req.session.userId || req.ip),
    handler: (req, res) => {
        req.session.flash = { type: "error", message: "Trop de tickets créés. Réessaie dans un moment." };
        res.redirect("/support");
    },
});

const messageLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => String(req.session.userId || req.ip),
    handler: (req, res) => {
        req.session.flash = { type: "error", message: "Trop de messages envoyés. Réessaie dans un moment." };
        res.redirect(`/support/${req.params.id}`);
    },
});

// GET /support
//
// Deux catégories : les tickets en cours et les archives (statut « fermé »).
// Un ticket résolu n'est pas archivé — le client peut encore y répondre, ce qui
// le rouvre (voir POST /support/:id/messages). La vue est choisie par ?vue=,
// donc navigable sans JavaScript et partageable.
router.get("/support", async (req, res, next) => {
    const view = req.query.vue === "archives" ? "archives" : "actifs";
    try {
        // Le dernier message public sert d'aperçu et indique qui a parlé en
        // dernier : c'est ce qui permet au client de voir d'un coup d'œil si
        // l'équipe a répondu. LATERAL plutôt que N sous-requêtes.
        const result = await query(
            `SELECT t.*,
                    (SELECT COUNT(*) FROM ticket_messages m
                      WHERE m.ticket_id = t.id AND m.is_internal = false) AS message_count,
                    lm.message      AS last_message,
                    lm.created_at   AS last_message_at,
                    lm.author_role  AS last_message_role,
                    lm.author_name  AS last_message_author
             FROM tickets t
             LEFT JOIN LATERAL (
                 SELECT m.message, m.created_at, u.role AS author_role, u.name AS author_name
                 FROM ticket_messages m
                 JOIN users u ON u.id = m.user_id
                 WHERE m.ticket_id = t.id AND m.is_internal = false
                 ORDER BY m.created_at DESC
                 LIMIT 1
             ) lm ON true
             WHERE t.user_id = $1
             ORDER BY t.updated_at DESC`,
            [req.session.userId]
        );

        // Le partitionnement se fait en mémoire : un client a rarement plus de
        // quelques dizaines de tickets, et les deux compteurs doivent de toute
        // façon être affichés sur les deux onglets.
        const archived = result.rows.filter((t) => ticketsLib.ARCHIVED_STATUSES.includes(t.status));
        const active = result.rows.filter((t) => !ticketsLib.ARCHIVED_STATUSES.includes(t.status));

        res.render("support", {
            title: "PinCloud - Support",
            view,
            tickets: view === "archives" ? archived : active,
            counts: { actifs: active.length, archives: archived.length },
            totalCount: result.rows.length,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// GET /support/new
router.get("/support/new", (req, res) => {
    res.render("support-new", {
        title: "PinCloud - Nouveau ticket",
        error: null,
        values: {},
    });
});

// POST /support
router.post(
    "/support",
    ticketLimiter,
    [
        // Bornes calées sur les colonnes réelles (information_schema) :
        //   tickets.subject          VARCHAR(255) → 255, sinon l'INSERT part en
        //                            « value too long » et le client reçoit un 500 ;
        //   ticket_messages.message  TEXT → pas de limite en base, la borne
        //                            n'est donc là que pour éviter qu'un envoi
        //                            démesuré ne parte en notification Discord
        //                            et en e-mail.
        body("subject").trim().notEmpty().withMessage("Le sujet est requis.")
            .isLength({ max: 255 }).withMessage("Le sujet ne peut pas dépasser 255 caractères."),
        body("priority").isIn(["low", "normal", "high", "urgent"]).withMessage("Priorité invalide."),
        body("message").trim().notEmpty().withMessage("Le message est requis.")
            .isLength({ max: MAX_MESSAGE_LENGTH }).withMessage(`Le message ne peut pas dépasser ${MAX_MESSAGE_LENGTH} caractères.`),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).render("support-new", {
                title: "PinCloud - Nouveau ticket",
                error: errors.array()[0].msg,
                values: req.body,
            });
        }

        const { subject, priority, message } = req.body;
        try {
            const ticketResult = await query(
                "INSERT INTO tickets (user_id, subject, priority) VALUES ($1, $2, $3) RETURNING id",
                [req.session.userId, subject.trim(), priority]
            );
            const ticketId = ticketResult.rows[0].id;

            await query(
                "INSERT INTO ticket_messages (ticket_id, user_id, message, is_internal) VALUES ($1, $2, $3, false)",
                [ticketId, req.session.userId, message.trim()]
            );

            // Notification Discord
            const ticket = { id: ticketId, subject: subject.trim(), priority, status: "open" };
            const user = { name: req.session.userName, email: req.session.userEmail };
            discord.notifyTicketCreated(ticket, user).catch((e) => console.error("Discord notify error", e));

            req.session.flash = { type: "success", message: "Ticket créé. Notre équipe te répondra rapidement." };
            res.redirect(`/support/${ticketId}`);
        } catch (err) {
            next(err);
        }
    }
);

// GET /support/:id
router.get(
    "/support/:id",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/support");
        }

        try {
            // Le nom du membre assigné est affiché au client (« pris en charge
            // par »). Seul le nom sort de la jointure : ni l'e-mail ni le rôle
            // de l'équipe n'ont à être exposés côté client.
            const ticketResult = await query(
                `SELECT t.*, a.name AS assigned_to_name
                 FROM tickets t
                 LEFT JOIN users a ON a.id = t.assigned_to_user_id
                 WHERE t.id = $1 AND t.user_id = $2`,
                [req.params.id, req.session.userId]
            );
            if (ticketResult.rows.length === 0) {
                return res.status(404).render("error", {
                    title: "Ticket non trouvé",
                    message: "Ce ticket n'existe pas ou ne t'appartient pas.",
                    user: res.locals.user,
                });
            }

            const messagesResult = await query(
                `SELECT m.*, u.name AS user_name, u.role AS user_role
                 FROM ticket_messages m
                 JOIN users u ON u.id = m.user_id
                 WHERE m.ticket_id = $1 AND m.is_internal = false
                 ORDER BY m.created_at ASC`,
                [req.params.id]
            );

            res.render("support-ticket", {
                title: `PinCloud - Ticket #${ticketResult.rows[0].id}`,
                ticket: ticketResult.rows[0],
                messages: messagesResult.rows,
                flash: res.locals.flash,
            });
            delete req.session.flash;
        } catch (err) {
            next(err);
        }
    }
);

// POST /support/:id/messages
router.post(
    "/support/:id/messages",
    messageLimiter,
    [
        param("id").isInt().withMessage("ID invalide."),
        body("message").trim().notEmpty().withMessage("Le message est requis.")
            .isLength({ max: MAX_MESSAGE_LENGTH }).withMessage(`Le message ne peut pas dépasser ${MAX_MESSAGE_LENGTH} caractères.`),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/support/${req.params.id}`);
        }

        try {
            const ticketResult = await query(
                "SELECT id, status, subject, priority FROM tickets WHERE id = $1 AND user_id = $2",
                [req.params.id, req.session.userId]
            );
            if (ticketResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Ticket introuvable." };
                return res.redirect("/support");
            }
            if (ticketResult.rows[0].status === "closed") {
                req.session.flash = { type: "error", message: "Ce ticket est fermé. Crée un nouveau ticket si besoin." };
                return res.redirect(`/support/${req.params.id}`);
            }

            await query(
                "INSERT INTO ticket_messages (ticket_id, user_id, message, is_internal) VALUES ($1, $2, $3, false)",
                [req.params.id, req.session.userId, req.body.message.trim()]
            );

            // Une réponse du client rouvre un ticket résolu
            const newStatus = ticketResult.rows[0].status === "resolved" ? "open" : ticketResult.rows[0].status;
            await query("UPDATE tickets SET status = $1, updated_at = NOW() WHERE id = $2", [newStatus, req.params.id]);

            // Notification Discord
            const ticket = { id: req.params.id, subject: ticketResult.rows[0].subject || "Ticket", priority: ticketResult.rows[0].priority || "normal", status: newStatus };
            const user = { name: req.session.userName, email: req.session.userEmail };
            discord.notifyTicketReplied(ticket, user, req.body.message.trim(), false).catch((e) => console.error("Discord notify error", e));

            // Notification e-mail : notifyTicketReply détermine le rôle de
            // l'auteur en base et ne notifie que le propriétaire d'un ticket
            // auquel l'équipe a répondu. Ici l'auteur est par construction le
            // propriétaire (le ticket est filtré sur user_id), donc rien ne
            // part : un client n'est jamais notifié de son propre message.
            // Détaché : un SMTP lent ne doit pas retarder la réponse HTTP.
            fireAndForget(
                notifyTicketReply(req.params.id, req.session.userId),
                "notification « réponse au ticket »"
            );

            req.session.flash = { type: "success", message: "Message envoyé." };
            res.redirect(`/support/${req.params.id}`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /support/:id/close : le client clôt son propre ticket.
//
// Il ne pouvait que « Répondre » : un ticket réglé restait ouvert côté équipe
// jusqu'à ce qu'elle le ferme. Le propriétaire peut désormais le clore lui-même.
// Un nouveau message le rouvrira (POST /support/:id/messages passe 'resolved' et
// 'open', mais refuse d'écrire sur un ticket 'closed' — le client recrée alors
// un ticket, ce que le message d'erreur lui indique déjà).
router.post(
    "/support/:id/close",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/support");
        }
        try {
            // Garde sur user_id : un client ne ferme que ses propres tickets.
            // Garde sur le statut : la clôture n'a lieu qu'une fois, et un ticket
            // déjà fermé n'est pas « refermé ».
            const result = await query(
                "UPDATE tickets SET status = 'closed', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status <> 'closed' RETURNING id",
                [req.params.id, req.session.userId]
            );
            req.session.flash = result.rowCount > 0
                ? { type: "success", message: "Ticket fermé. Tu peux en rouvrir un nouveau si besoin." }
                : { type: "error", message: "Ce ticket est introuvable ou déjà fermé." };
            return res.redirect(`/support/${req.params.id}`);
        } catch (err) {
            next(err);
        }
    }
);

module.exports = router;
// Exposé pour la réponse de l'équipe, qui passe par POST /admin/tickets/:id/messages
// (routes/admin.js) : une seule ligne y suffit pour brancher la notification.
module.exports.notifyTicketReply = notifyTicketReply;
