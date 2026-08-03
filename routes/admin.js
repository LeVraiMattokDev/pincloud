const express = require("express");
const bcrypt = require("bcryptjs");
const { body, param, validationResult } = require("express-validator");
const { pool, query } = require("../config/database");
const { requireAdmin, requireStaffOrAdmin } = require("../middleware/auth");
const { getContentBlocks } = require("../lib/content");
const { getInvoiceById, getInvoiceByServerId, markInvoicePaid, cancelInvoice, createInvoice, fireAndForget, INVOICE_VIEWS, INVOICE_SORTS, resolveInvoiceView, resolveInvoiceSort, searchInvoices, invoiceSummary } = require("../lib/billing");
const { deployServer, buildDeploymentInvoice, extrasFromInvoice, withMonthlyTotals } = require("../lib/deploy");
const { generateInvoicePdf, getInvoiceTemplate, saveInvoiceTemplate, buildInvoicePreviewHtml } = require("../lib/pdf");
const { getSettings, setSetting } = require("../lib/settings");
const { withExpiry, setServerExpiry, extendServerExpiry, renewServerFromInvoice } = require("../lib/expiry");
const { applyPaidOfferChange } = require("../lib/offerchange");
const { transferOwnership } = require("../lib/access");
const activity = require("../lib/activity");
const ptero = require("../lib/pterodactyl");
const stripeLib = require("../lib/stripe");
const discord = require("../lib/discord");
const mailer = require("../lib/mailer");
const { notifyTicketReply } = require("./support");

const { getCurrency } = require("../lib/currency");
const {
    listTransactions: listCreditTransactions,
    adminAdjust: adjustCredit,
} = require("../lib/credits");
const monitoring = require("../lib/monitoring");

const router = express.Router();
router.use(requireStaffOrAdmin);

// Devise d'affichage pour toutes les vues admin. Les libellés de prix étaient
// codés en dur à « CHF » alors que la boutique peut tourner en EUR : un admin
// saisissait un prix en croyant une devise et en facturait une autre.
router.use(async (req, res, next) => {
    try {
        res.locals.displayCurrency = await getCurrency();
    } catch (err) {
        res.locals.displayCurrency = "EUR";
    }
    next();
});

// Le staff n'a accès qu'aux sections : dashboard, tickets (complet),
// utilisateurs / factures / serveurs (lecture seule). Tout le reste exige le rôle admin.
router.use((req, res, next) => {
    if (req.session.userRole === "admin") return next();

    // Express matche les routes sans tenir compte de la casse ni du slash final :
    // la comparaison doit faire pareil, sinon "/users/new/" ou "/users/New"
    // contournent les exclusions ci-dessous.
    const path = (req.path || "").toLowerCase().replace(/\/+$/, "") || "/";
    const isDashboard = path === "/";
    const isTickets = path === "/tickets" || path.startsWith("/tickets/");
    const isInvoicesRead = (path === "/invoices" || path.startsWith("/invoices/")) && path !== "/invoices/new";
    const isUsersRead = (path === "/users" || path.startsWith("/users/")) && path !== "/users/new";
    const isServersRead = path === "/servers" || path.startsWith("/servers/");

    if (isDashboard || isTickets || (req.method === "GET" && (isInvoicesRead || isUsersRead || isServersRead))) {
        return next();
    }

    return res.status(403).render("error", {
        title: "Accès refusé",
        message: "Cette section est réservée aux administrateurs.",
        user: res.locals.user,
    });
});

// Helpers

// Supprime les sessions actives d'un utilisateur (table gérée par connect-pg-simple).
// Une suspension, une rétrogradation ou un changement de mot de passe doivent
// couper immédiatement les sessions déjà ouvertes du compte, sans attendre
// l'expiration du cookie (7 jours).
async function revokeUserSessions(userId) {
    try {
        await query("DELETE FROM session WHERE sess ->> 'userId' = $1", [String(userId)]);
    } catch (err) {
        console.error("Revoke sessions error", err);
    }
}

// Retire du contexte de rendu les colonnes sensibles de la table users
// (hash bcrypt, mot de passe Pterodactyl en clair) : aucune vue n'en a besoin.
function sanitizeUser(row) {
    if (!row) return row;
    const { password_hash, pterodactyl_password, ...safe } = row;
    return safe;
}

function handleValidationErrors(view, title, extraData = {}) {
    return async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            const data = {
                title,
                error: errors.array()[0].msg,
                values: req.body,
                user: res.locals.user,
                ...extraData,
            };
            if (typeof extraData === "function") {
                Object.assign(data, await extraData(req));
            }
            return res.status(400).render(view, data);
        }
        next();
    };
}

// Garde commune sur les identifiants d'URL. Sans elle, « /admin/offers/abc/edit »
// envoyait « abc » tel quel à PostgreSQL, qui répondait « invalid input syntax
// for type integer » : l'admin voyait une page 500 au lieu d'un message. Les
// routes serveurs/factures/tickets faisaient déjà ce contrôle à la main ; ce
// helper l'applique partout de la même façon.
//
// Renvoie un tableau de middlewares à étaler dans la déclaration de route :
//     router.get("/offers/:id/edit", ...validateId("/admin/offers"), handler)
function validateId(redirectTo, message = "Identifiant invalide.") {
    return [
        param("id").isInt({ min: 1 }).withMessage(message),
        (req, res, next) => {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                req.session.flash = { type: "error", message: errors.array()[0].msg };
                return res.redirect(redirectTo);
            }
            next();
        },
    ];
}

// Longueurs réelles des colonnes varchar concernées, relevées dans
// information_schema.columns. Elles ne valent pas toutes 255 : sans ces bornes,
// une saisie trop longue partait en base et remontait en 500
// (« value too long for type character varying(N) »).
const MAXLEN = {
    users: { name: 255, email: 255, phone: 50, address: 255, city: 100, postal_code: 20, country: 100, company: 255, vat_number: 50 },
    offers: { slug: 50, name: 100, bandwidth: 100 },
    offer_options: { name: 100 },
    locations: { code: 20, name: 100, description: 255, flag: 10 },
    categories: { slug: 50, name: 100, icon: 50 },
    promo_codes: { code: 50, applicable_offer_slug: 50 },
};

// Message uniforme pour les dépassements de longueur.
function tooLong(label, max) {
    return `${label} ne peut pas dépasser ${max} caractères.`;
}

// Traduit un rowCount à 0 en « introuvable » plutôt qu'en faux succès : une
// suppression sur un identifiant inexistant annonçait « supprimée » alors que
// rien n'avait été touché.
function deletionFlash(rowCount, successMessage, notFoundMessage) {
    return rowCount > 0
        ? { type: "success", message: successMessage }
        : { type: "error", message: notFoundMessage };
}

// Statuts de serveur qui alimentent le MRR : uniquement le service en cours.
// Voir le commentaire du tableau de bord pour le raisonnement.
const MRR_BILLABLE_STATUSES = ["running"];

// GET /admin
router.get("/", async (req, res, next) => {
    try {
        const [users, servers, offers, billable] = await Promise.all([
            // « Clients actifs » comptait COUNT(DISTINCT user_id) FROM servers,
            // ce qui ne mesurait pas ce que la tuile annonce : les clients actifs
            // sans serveur étaient exclus, et les comptes désactivés qui gardent
            // un serveur restaient comptés (désactiver un compte ne bougeait pas
            // le compteur). On compte donc les comptes clients actifs, ce qui
            // correspond au libellé ; le nombre de serveurs a déjà sa propre tuile.
            query("SELECT COUNT(*) AS count FROM users WHERE role = 'client' AND active = true"),
            query("SELECT COUNT(*) AS count FROM servers"),
            query("SELECT COUNT(*) AS count FROM offers WHERE active = true"),
            // Le MRR ne sommait que le prix des offres : les options souscrites
            // (RAM, stockage, sauvegardes…) n'étaient jamais comptées.
            //
            // Périmètre : seuls les serveurs en service produisent du revenu
            // récurrent. Étaient comptés à tort :
            //  - « suspended » : service coupé pour impayé ou expiration, plus
            //    rien n'est encaissé tant qu'il n'est pas réactivé ;
            //  - « pending » : jamais provisionné (mode dégradé sans Pterodactyl),
            //    donc pas encore facturable.
            // Suspendre un serveur à 30 €/mois ne changeait pas le MRR affiché.
            query(`SELECT s.id, o.price AS offer_price
                   FROM servers s
                   LEFT JOIN offers o ON o.slug = s.offer_slug
                   WHERE s.status = ANY($1)`, [MRR_BILLABLE_STATUSES]),
        ]);

        const withTotals = await withMonthlyTotals(billable.rows);
        const mrr = withTotals.reduce((sum, server) => sum + server.monthly_total, 0);
        const mrrExtras = withTotals.reduce((sum, server) => sum + server.extras_monthly, 0);

        res.render("admin/dashboard", {
            title: "PinCloud - Administration",
            active: "dashboard",
            stats: {
                users: users.rows[0].count,
                servers: servers.rows[0].count,
                offers: offers.rows[0].count,
                mrr: Math.round(mrr * 100) / 100,
                mrrExtras: Math.round(mrrExtras * 100) / 100,
            },
        });
    } catch (err) {
        next(err);
    }
});

// ---------------------- TICKETS ----------------------

// Onglets de la file de tickets. Le filtre SQL est fixé ici, jamais construit
// à partir de la requête : ?vue= ne sert qu'à choisir une entrée de cette table.
const TICKET_VIEWS = {
    "a-traiter": { label: "À traiter", statuses: ["open", "in_progress"] },
    resolus: { label: "Résolus", statuses: ["resolved"] },
    fermes: { label: "Fermés", statuses: ["closed"] },
    tous: { label: "Tous", statuses: null },
};

// Idem pour le tri : liste blanche d'expressions ORDER BY, pas d'interpolation.
const TICKET_SORTS = {
    recent: {
        label: "Activité récente",
        sql: "t.updated_at DESC",
    },
    priorite: {
        label: "Priorité",
        sql: `CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.updated_at DESC`,
    },
    attente: {
        // Les tickets où le client a parlé en dernier d'abord, du plus ancien
        // au plus récent : c'est la file d'attente réelle du support.
        label: "En attente de réponse",
        sql: "waiting_on_us DESC, t.updated_at ASC",
    },
    ancien: { label: "Plus anciens", sql: "t.created_at ASC" },
};

// GET /admin/tickets
router.get("/tickets", async (req, res, next) => {
    const viewKey = Object.prototype.hasOwnProperty.call(TICKET_VIEWS, req.query.vue) ? req.query.vue : "a-traiter";
    const sortKey = Object.prototype.hasOwnProperty.call(TICKET_SORTS, req.query.tri) ? req.query.tri : "recent";
    const search = (req.query.q || "").trim().slice(0, 100);
    const mineOnly = req.query.assigne === "moi";

    try {
        const conditions = [];
        const params = [];

        const statuses = TICKET_VIEWS[viewKey].statuses;
        if (statuses) {
            params.push(statuses);
            conditions.push(`t.status = ANY($${params.length})`);
        }
        // Un identifiant saisi tel quel (« 42 » ou « #42 ») cible aussi le
        // ticket correspondant, en plus de la recherche texte.
        const idSearch = /^#?\d+$/.test(search) ? parseInt(search.replace("#", ""), 10) : null;
        if (search) {
            params.push(`%${search}%`);
            const p = `$${params.length}`;
            let clause = `t.subject ILIKE ${p} OR u.name ILIKE ${p} OR u.email ILIKE ${p}`;
            if (idSearch) {
                params.push(idSearch);
                clause += ` OR t.id = $${params.length}`;
            }
            // Parenthésé : ce bloc est un OR au sein d'une liste de AND.
            conditions.push(`(${clause})`);
        }
        if (mineOnly) {
            params.push(req.session.userId);
            conditions.push(`t.assigned_to_user_id = $${params.length}`);
        }

        const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

        // `waiting_on_us` : le dernier message public vient-il du client ? C'est
        // l'information qui manquait le plus dans la file — un ticket « en
        // cours » dont l'équipe a déjà répondu n'appelle aucune action.
        const listQuery = `
            SELECT t.*, u.name AS user_name, u.email AS user_email,
                   a.name AS assigned_to_name,
                   (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
                   lm.message     AS last_message,
                   lm.created_at  AS last_message_at,
                   lm.author_name AS last_message_author,
                   lm.author_role AS last_message_role,
                   COALESCE(lm.author_role NOT IN ('admin', 'staff'), false) AS waiting_on_us
            FROM tickets t
            JOIN users u ON u.id = t.user_id
            LEFT JOIN users a ON a.id = t.assigned_to_user_id
            LEFT JOIN LATERAL (
                SELECT m.message, m.created_at, au.name AS author_name, au.role AS author_role
                FROM ticket_messages m
                JOIN users au ON au.id = m.user_id
                WHERE m.ticket_id = t.id AND m.is_internal = false
                ORDER BY m.created_at DESC
                LIMIT 1
            ) lm ON true
            ${where}
            ORDER BY ${TICKET_SORTS[sortKey].sql}
        `;

        // Les compteurs des onglets ignorent l'onglet courant mais respectent
        // la recherche : sinon on afficherait « Fermés (128) » alors qu'aucun
        // ne correspond au terme cherché.
        const countConditions = [];
        const countParams = [];
        if (search) {
            countParams.push(`%${search}%`);
            const p = `$${countParams.length}`;
            let clause = `(t.subject ILIKE ${p} OR u.name ILIKE ${p} OR u.email ILIKE ${p}`;
            if (idSearch) {
                countParams.push(idSearch);
                clause += ` OR t.id = $${countParams.length}`;
            }
            countConditions.push(`${clause})`);
        }
        if (mineOnly) {
            countParams.push(req.session.userId);
            countConditions.push(`t.assigned_to_user_id = $${countParams.length}`);
        }
        const countWhere = countConditions.length ? `WHERE ${countConditions.join(" AND ")}` : "";

        const [listResult, countResult] = await Promise.all([
            query(listQuery, params),
            query(
                `SELECT t.status, COUNT(*)::int AS n
                 FROM tickets t JOIN users u ON u.id = t.user_id
                 ${countWhere}
                 GROUP BY t.status`,
                countParams
            ),
        ]);

        const byStatus = {};
        let total = 0;
        countResult.rows.forEach((row) => {
            byStatus[row.status] = row.n;
            total += row.n;
        });
        const counts = {
            "a-traiter": (byStatus.open || 0) + (byStatus.in_progress || 0),
            resolus: byStatus.resolved || 0,
            fermes: byStatus.closed || 0,
            tous: total,
        };

        res.render("admin/tickets", {
            title: "Tickets - Admin",
            active: "tickets",
            tickets: listResult.rows,
            views: TICKET_VIEWS,
            sorts: TICKET_SORTS,
            viewKey,
            sortKey,
            search,
            mineOnly,
            counts,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

async function loadAdminTicket(req, res) {
    const ticketResult = await query(
        `SELECT t.*, u.name AS user_name, u.email AS user_email, a.name AS assigned_to_name
         FROM tickets t
         JOIN users u ON u.id = t.user_id
         LEFT JOIN users a ON a.id = t.assigned_to_user_id
         WHERE t.id = $1`,
        [req.params.id]
    );
    if (ticketResult.rows.length === 0) {
        req.session.flash = { type: "error", message: "Ticket introuvable." };
        res.redirect("/admin/tickets");
        return null;
    }

    const [messagesResult, staffResult, meResult] = await Promise.all([
        query(
            `SELECT m.*, u.name AS user_name, u.role AS user_role
             FROM ticket_messages m
             JOIN users u ON u.id = m.user_id
             WHERE m.ticket_id = $1
             ORDER BY m.created_at ASC`,
            [req.params.id]
        ),
        query("SELECT id, name, role FROM users WHERE role IN ('admin', 'staff') AND active = true ORDER BY name"),
        // Sa propre signature, pour l'aperçu sous le formulaire de réponse.
        query("SELECT support_signature FROM users WHERE id = $1", [req.session.userId]),
    ]);

    return {
        ticket: ticketResult.rows[0],
        messages: messagesResult.rows,
        staffUsers: staffResult.rows,
        mySignature: (meResult.rows[0] && meResult.rows[0].support_signature) || "",
    };
}

// GET /admin/tickets/:id
router.get(
    "/tickets/:id",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/tickets");
        }

        try {
            const data = await loadAdminTicket(req, res);
            if (!data) return;
            res.render("admin/ticket", {
                title: `Ticket #${data.ticket.id} - Admin`,
                active: "tickets",
                ...data,
                flash: res.locals.flash,
            });
            delete req.session.flash;
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/tickets/:id/messages
router.post(
    "/tickets/:id/messages",
    [
        param("id").isInt().withMessage("ID invalide."),
        // Même borne que côté client (routes/support.js) : ticket_messages.message
        // est en TEXT, donc rien ne casse en base, mais un message démesuré part
        // en notification Discord et par e-mail. La réponse de l'équipe emprunte
        // exactement les mêmes canaux que celle du client.
        body("message").trim().notEmpty().withMessage("Le message est requis.")
            .isLength({ max: 10000 }).withMessage("Le message ne peut pas dépasser 10000 caractères."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/tickets/${req.params.id}`);
        }

        const isInternal = !!req.body.is_internal;
        try {
            // subject et priority servent à la notification Discord plus bas :
            // sans eux, chaque alerte affichait « Ticket » / « normal ».
            const ticketResult = await query(
                "SELECT id, status, subject, priority FROM tickets WHERE id = $1",
                [req.params.id]
            );
            if (ticketResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Ticket introuvable." };
                return res.redirect("/admin/tickets");
            }

            // Signature : recopiée dans le message au moment de l'envoi, jamais
            // jointe à l'affichage. Un membre qui change sa signature ne doit
            // pas réécrire ce que le client a déjà reçu. Elle est relue en base
            // à partir de la session — le formulaire n'en transmet que la case
            // à cocher, pas le texte, qui serait sous le contrôle du client.
            // Une note interne ne porte pas de signature : elle ne quitte pas
            // l'espace admin.
            let signature = null;
            if (!isInternal && req.body.append_signature) {
                const meResult = await query("SELECT support_signature FROM users WHERE id = $1", [req.session.userId]);
                const raw = meResult.rows[0] && meResult.rows[0].support_signature;
                signature = raw && raw.trim() ? raw.trim() : null;
            }

            await query(
                "INSERT INTO ticket_messages (ticket_id, user_id, message, is_internal, signature) VALUES ($1, $2, $3, $4, $5)",
                [req.params.id, req.session.userId, req.body.message.trim(), isInternal, signature]
            );

            // Une réponse publique du staff passe le ticket en cours de traitement
            const newStatus = !isInternal && ticketResult.rows[0].status === "open" ? "in_progress" : ticketResult.rows[0].status;
            await query("UPDATE tickets SET status = $1, updated_at = NOW() WHERE id = $2", [newStatus, req.params.id]);

            // Notification Discord (seulement pour les réponses publiques, pas les notes internes)
            if (!isInternal) {
                const ticket = { id: req.params.id, subject: ticketResult.rows[0].subject || "Ticket", priority: ticketResult.rows[0].priority || "normal", status: newStatus };
                const user = { name: req.session.userName, email: req.session.userEmail };
                discord.notifyTicketReplied(ticket, user, req.body.message.trim(), true).catch((e) => console.error("Discord notify error", e));
                // Prévient le client par e-mail. C'est le seul endroit où
                // l'équipe répond : les routes de routes/support.js filtrent le
                // ticket sur user_id, l'auteur y est donc toujours le client.
                // Détaché : un SMTP lent ne doit pas retarder la réponse admin.
                fireAndForget(notifyTicketReply(req.params.id, req.session.userId), "notification « réponse au ticket »");
            }

            req.session.flash = { type: "success", message: isInternal ? "Note interne ajoutée." : "Réponse envoyée." };
            res.redirect(`/admin/tickets/${req.params.id}`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/tickets/:id/status
router.post(
    "/tickets/:id/status",
    [
        param("id").isInt().withMessage("ID invalide."),
        body("status").isIn(["open", "in_progress", "resolved", "closed"]).withMessage("Statut invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/tickets/${req.params.id}`);
        }

        try {
            const oldTicketResult = await query("SELECT status, subject, priority FROM tickets WHERE id = $1", [req.params.id]);
            const oldStatus = oldTicketResult.rows[0] ? oldTicketResult.rows[0].status : "unknown";

            const result = await query(
                "UPDATE tickets SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING id",
                [req.body.status, req.params.id]
            );

            // Notification Discord
            if (result.rows.length > 0) {
                const ticket = {
                    id: req.params.id,
                    subject: oldTicketResult.rows[0].subject || "Ticket",
                    priority: oldTicketResult.rows[0].priority || "normal",
                    status: req.body.status,
                };
                const user = { name: req.session.userName, email: req.session.userEmail };
                if (req.body.status === "closed") {
                    discord.notifyTicketClosed(ticket, user).catch((e) => console.error("Discord notify error", e));
                } else {
                    discord.notifyTicketUpdated(ticket, user, oldStatus).catch((e) => console.error("Discord notify error", e));
                }
            }

            req.session.flash = result.rows.length > 0
                ? { type: "success", message: "Statut mis à jour." }
                : { type: "error", message: "Ticket introuvable." };
            res.redirect(`/admin/tickets/${req.params.id}`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/tickets/:id/assign
router.post(
    "/tickets/:id/assign",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/tickets");
        }

        const assignedTo = req.body.assigned_to_user_id ? parseInt(req.body.assigned_to_user_id, 10) : null;
        try {
            if (assignedTo) {
                const staffResult = await query(
                    "SELECT id FROM users WHERE id = $1 AND role IN ('admin', 'staff') AND active = true",
                    [assignedTo]
                );
                if (staffResult.rows.length === 0) {
                    req.session.flash = { type: "error", message: "Ce membre de l'équipe est introuvable." };
                    return res.redirect(`/admin/tickets/${req.params.id}`);
                }
            }

            const result = await query(
                "UPDATE tickets SET assigned_to_user_id = $1, updated_at = NOW() WHERE id = $2 RETURNING id",
                [assignedTo, req.params.id]
            );
            req.session.flash = result.rows.length > 0
                ? { type: "success", message: "Assignation mise à jour." }
                : { type: "error", message: "Ticket introuvable." };
            res.redirect(`/admin/tickets/${req.params.id}`);
        } catch (err) {
            next(err);
        }
    }
);

// ---------------------- USERS ----------------------

// GET /admin/users
router.get("/users", async (req, res, next) => {
    try {
        const result = await query("SELECT * FROM users ORDER BY created_at DESC");
        res.render("admin/users", {
            title: "Utilisateurs - Admin",
            active: "users",
            users: result.rows.map(sanitizeUser),
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// GET /admin/users/new
router.get("/users/new", (req, res) => {
    res.render("admin/user-form", {
        title: "Nouvel utilisateur - Admin",
        active: "users",
        userEdit: null,
        error: null,
        values: {},
    });
});

// POST /admin/users
router.post(
    "/users",
    [
        body("name").trim().notEmpty().withMessage("Le nom est requis.")
            .isLength({ max: MAXLEN.users.name }).withMessage(tooLong("Le nom", MAXLEN.users.name)),
        body("email").isEmail().normalizeEmail().withMessage("Email invalide.")
            .isLength({ max: MAXLEN.users.email }).withMessage(tooLong("L'email", MAXLEN.users.email)),
        body("phone").trim().notEmpty().withMessage("Le téléphone est requis.")
            .isLength({ max: MAXLEN.users.phone }).withMessage(tooLong("Le téléphone", MAXLEN.users.phone)),
        body("address").trim().notEmpty().withMessage("L'adresse est requise.")
            .isLength({ max: MAXLEN.users.address }).withMessage(tooLong("L'adresse", MAXLEN.users.address)),
        body("city").trim().notEmpty().withMessage("La ville est requise.")
            .isLength({ max: MAXLEN.users.city }).withMessage(tooLong("La ville", MAXLEN.users.city)),
        body("postal_code").trim().notEmpty().withMessage("Le code postal est requis.")
            .isLength({ max: MAXLEN.users.postal_code }).withMessage(tooLong("Le code postal", MAXLEN.users.postal_code)),
        body("country").trim().notEmpty().withMessage("Le pays est requis.")
            .isLength({ max: MAXLEN.users.country }).withMessage(tooLong("Le pays", MAXLEN.users.country)),
        body("company").optional({ checkFalsy: true }).trim()
            .isLength({ max: MAXLEN.users.company }).withMessage(tooLong("La société", MAXLEN.users.company)),
        body("vat_number").optional({ checkFalsy: true }).trim()
            .isLength({ max: MAXLEN.users.vat_number }).withMessage(tooLong("Le numéro de TVA", MAXLEN.users.vat_number)),
        body("password").isLength({ min: 8 }).withMessage("Mot de passe trop court."),
        body("role").isIn(["client", "admin", "staff"]).withMessage("Rôle invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).render("admin/user-form", {
                title: "Nouvel utilisateur - Admin",
                active: "users",
                userEdit: null,
                error: errors.array()[0].msg,
                values: req.body,
                servers: [],
                invoices: [],
            });
        }

        const {
            name, email, password, role,
            phone, address, city, postal_code, country, company, vat_number,
        } = req.body;
        try {
            const existing = await query("SELECT id FROM users WHERE email = $1", [email]);
            if (existing.rows.length > 0) {
                return res.status(400).render("admin/user-form", {
                    title: "Nouvel utilisateur - Admin",
                    active: "users",
                    userEdit: null,
                    error: "Cet email est déjà utilisé.",
                    values: req.body,
                    servers: [],
                    invoices: [],
                });
            }

            const hash = await bcrypt.hash(password, 12);
            await query(
                `INSERT INTO users (
                    email, password_hash, name, role, active,
                    phone, address, city, postal_code, country, company, vat_number
                ) VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8, $9, $10, $11)`,
                [email, hash, name, role, phone, address, city, postal_code, country, company || null, vat_number || null]
            );

            req.session.flash = { type: "success", message: "Utilisateur créé." };
            res.redirect("/admin/users");
        } catch (err) {
            next(err);
        }
    }
);

// GET /admin/users/:id/edit
router.get("/users/:id/edit", ...validateId("/admin/users", "Utilisateur introuvable."), async (req, res, next) => {
    try {
        const id = parseInt(req.params.id, 10);
        const [userResult, serversResult, invoicesResult, offersResult, locationsResult, creditTransactions] = await Promise.all([
            query("SELECT * FROM users WHERE id = $1", [id]),
            query(`SELECT s.*, l.name AS location_name, l.flag AS location_flag
                   FROM servers s
                   LEFT JOIN locations l ON l.id = s.location_id
                   WHERE s.user_id = $1
                   ORDER BY s.created_at DESC`, [id]),
            query(`SELECT * FROM invoices WHERE user_id = $1 ORDER BY created_at DESC`, [id]),
            query("SELECT * FROM offers WHERE active = true ORDER BY order_index, name"),
            query("SELECT * FROM locations WHERE active = true ORDER BY order_index, name"),
            listCreditTransactions(id, 25),
        ]);
        if (userResult.rows.length === 0) {
            req.session.flash = { type: "error", message: "Utilisateur introuvable." };
            return res.redirect("/admin/users");
        }
        const flash = res.locals.flash;
        const safeUser = sanitizeUser(userResult.rows[0]);
        res.render("admin/user-form", {
            title: "Modifier utilisateur - Admin",
            active: "users",
            userEdit: safeUser,
            error: flash && flash.type === "error" ? flash.message : null,
            flash,
            values: safeUser,
            servers: serversResult.rows,
            invoices: invoicesResult.rows,
            offers: offersResult.rows,
            locations: locationsResult.rows,
            creditBalance: parseFloat(userResult.rows[0].credit_balance) || 0,
            creditTransactions,
        });
    } catch (err) {
        next(err);
    }
});

// POST /admin/users/:id/credit
//
// Ajustement manuel du solde (geste commercial, correction d'une récompense).
// Réservé aux administrateurs : le staff a accès aux tickets, pas à l'argent.
// Un débit qui rendrait le solde négatif est refusé par adminAdjust lui-même,
// dans la clause WHERE de l'UPDATE.
router.post(
    "/users/:id/credit",
    requireAdmin,
    [
        param("id").isInt().withMessage("ID invalide."),
        body("amount").isFloat().withMessage("Montant invalide."),
        body("description").optional().trim().isLength({ max: 255 })
            .withMessage("Le motif ne peut pas dépasser 255 caractères."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        const id = parseInt(req.params.id, 10);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/users/${id}/edit`);
        }

        const amount = Math.round(parseFloat(req.body.amount) * 100) / 100;
        if (!amount) {
            req.session.flash = { type: "error", message: "Le montant ne peut pas être nul." };
            return res.redirect(`/admin/users/${id}/edit`);
        }

        try {
            const target = await query("SELECT id FROM users WHERE id = $1", [id]);
            if (target.rows.length === 0) {
                req.session.flash = { type: "error", message: "Utilisateur introuvable." };
                return res.redirect("/admin/users");
            }

            const result = await adjustCredit({
                userId: id,
                amount,
                description: (req.body.description || "").trim() || null,
                adminUserId: req.session.userId,
            });

            req.session.flash = result.ok
                ? { type: "success", message: `Solde ajusté. Nouveau solde : ${result.balance}.` }
                : {
                    type: "error",
                    message: result.reason === "insufficient_balance"
                        ? "Ce débit rendrait le solde négatif."
                        : "L'ajustement a échoué.",
                };
            res.redirect(`/admin/users/${id}/edit`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/users/:id/assign-server
router.post(
    "/users/:id/assign-server",
    [
        param("id").isInt().withMessage("ID invalide."),
        body("offer_slug").trim().notEmpty().withMessage("Une offre est requise."),
        body("location_id").isInt().withMessage("Une localisation est requise."),
        body("server_name").trim().notEmpty().withMessage("Un nom de serveur est requis."),
    ],
    async (req, res, next) => {
        const id = parseInt(req.params.id, 10);
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/users/${id}/edit`);
        }

        const { offer_slug, server_name } = req.body;
        const location_id = parseInt(req.body.location_id, 10);

        try {
            const userResult = await query("SELECT * FROM users WHERE id = $1", [id]);
            const targetUser = userResult.rows[0];
            if (!targetUser || targetUser.role !== "client" || !targetUser.active) {
                req.session.flash = { type: "error", message: "Utilisateur introuvable ou compte client inactif." };
                return res.redirect(`/admin/users/${id}/edit`);
            }

            const offerResult = await query("SELECT * FROM offers WHERE slug = $1 AND active = true", [offer_slug]);
            if (offerResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Offre invalide." };
                return res.redirect(`/admin/users/${id}/edit`);
            }
            const offer = offerResult.rows[0];

            const locationResult = await query(
                `SELECT l.* FROM locations l
                 JOIN offer_locations ol ON ol.location_id = l.id
                 WHERE ol.offer_id = $1 AND l.id = $2 AND l.active = true`,
                [offer.id, location_id]
            );
            if (locationResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Cette localisation n'est pas disponible pour cette offre." };
                return res.redirect(`/admin/users/${id}/edit`);
            }
            const location = locationResult.rows[0];

            await deployServer({
                userId: id,
                serverName: server_name,
                offer,
                location,
            });

            req.session.flash = { type: "success", message: `Serveur "${server_name}" attribué à ${targetUser.name}.` };
            return res.redirect(`/admin/users/${id}/edit`);
        } catch (err) {
            console.error("Assign server error", err);
            req.session.flash = { type: "error", message: err.message || "Erreur lors de l'attribution." };
            return res.redirect(`/admin/users/${id}/edit`);
        }
    }
);

// ---------------------- SERVERS ----------------------

// GET /admin/servers
router.get("/servers", async (req, res, next) => {
    try {
        const result = await query(`
            SELECT s.*,
                   u.name AS user_name, u.email AS user_email,
                   o.name AS offer_name, o.price AS offer_price,
                   l.name AS location_name, l.flag AS location_flag,
                   (SELECT COUNT(*) FROM invoices i
                    WHERE i.server_id = s.id AND i.status = 'unpaid') AS unpaid_invoices
            FROM servers s
            JOIN users u ON u.id = s.user_id
            LEFT JOIN offers o ON o.slug = s.offer_slug
            LEFT JOIN locations l ON l.id = s.location_id
            ORDER BY s.created_at DESC
        `);
        res.render("admin/servers", {
            title: "Serveurs - Admin",
            active: "servers",
            servers: withExpiry(await withMonthlyTotals(result.rows)),
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// GET /admin/servers/:id
router.get(
    "/servers/:id",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/servers");
        }

        try {
            const [serverResult, invoicesResult, periodsResult, offerChangesResult, activityRows, eggsResult, ownerCandidatesResult] = await Promise.all([
                query(
                    // Ressources effectives = valeur propre au serveur si réglée,
                    // sinon héritée de l'offre (COALESCE). Les colonnes de l'offre
                    // sont aliasées pour ne pas entrer en collision avec les
                    // colonnes homonymes de servers ramenées par s.*.
                    `SELECT s.*,
                            u.name AS user_name, u.email AS user_email,
                            o.name AS offer_name, o.price AS offer_price,
                            l.name AS location_name, l.flag AS location_flag,
                            COALESCE(s.memory_mb, o.memory_mb)     AS res_memory_mb,
                            COALESCE(s.cpu_limit, o.cpu_limit)     AS res_cpu_limit,
                            COALESCE(s.disk_mb, o.disk_mb)         AS res_disk_mb,
                            COALESCE(s.swap_mb, o.swap_mb)         AS res_swap_mb,
                            COALESCE(s.io, o.io)                   AS res_io,
                            COALESCE(s.databases, o.databases)     AS res_databases,
                            COALESCE(s.backups, o.backups)         AS res_backups,
                            COALESCE(s.allocations, o.allocations) AS res_allocations
                     FROM servers s
                     JOIN users u ON u.id = s.user_id
                     LEFT JOIN offers o ON o.slug = s.offer_slug
                     LEFT JOIN locations l ON l.id = s.location_id
                     WHERE s.id = $1`,
                    [req.params.id]
                ),
                query("SELECT * FROM invoices WHERE server_id = $1 ORDER BY created_at DESC", [req.params.id]),
                query("SELECT * FROM billing_periods WHERE active = true ORDER BY order_index, months"),
                // Historique des changements de gamme : jusqu'ici invisible pour
                // l'exploitant, alors que ces opérations changent le prix
                // récurrent du serveur. Libellés d'offre joints pour l'affichage.
                query(
                    `SELECT c.*,
                            fo.name AS from_offer_name,
                            to_.name AS to_offer_name,
                            i.invoice_number, i.status AS invoice_status
                     FROM server_offer_changes c
                     LEFT JOIN offers fo ON fo.slug = c.from_offer_slug
                     LEFT JOIN offers to_ ON to_.slug = c.to_offer_slug
                     LEFT JOIN invoices i ON i.id = c.invoice_id
                     WHERE c.server_id = $1
                     ORDER BY c.created_at DESC`,
                    [req.params.id]
                ),
                activity.forServer(req.params.id, 50),
                // Eggs disponibles pour l'offre du serveur : proposés au choix
                // lors d'une réinstallation. Jointure via le slug de l'offre.
                query(
                    `SELECT oe.pterodactyl_egg_id, oe.name
                     FROM offer_eggs oe
                     JOIN offers o ON o.id = oe.offer_id
                     JOIN servers s ON s.offer_slug = o.slug
                     WHERE s.id = $1
                     ORDER BY oe.order_index, oe.name`,
                    [req.params.id]
                ),
                // Cibles possibles d'un transfert de propriété. Tous les comptes
                // actifs, pas seulement les clients : un serveur de test peut
                // légitimement appartenir à un compte staff ou admin.
                query("SELECT id, name, email, role FROM users WHERE active = true ORDER BY name"),
            ]);

            if (serverResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }

            const serverRow = serverResult.rows[0];

            await ptero.ensureConfig();
            const pteroConfigured = ptero.isConfigured();

            // État et limites en direct : uniquement quand le panel est joignable
            // et que le serveur est provisionné. Toute erreur (panel injoignable,
            // serveur en installation) dégrade en « indisponible » sans casser la
            // fiche — c'est une information d'appoint, pas le cœur de la page.
            let serverStatus = null;
            let serverLimits = null;
            if (pteroConfigured && serverRow.pterodactyl_uuid) {
                try {
                    serverStatus = await ptero.getServerStatus(serverRow.pterodactyl_uuid);
                } catch (e) {
                    console.error("Pterodactyl status error", e.message);
                }
            }
            if (pteroConfigured && serverRow.pterodactyl_server_id) {
                try {
                    serverLimits = await ptero.getServerLimits(serverRow.pterodactyl_server_id);
                } catch (e) {
                    console.error("Pterodactyl limits error", e.message);
                }
            }

            // Valeurs saisies et conservées après une erreur de validation du
            // formulaire de ressources (voir POST .../resources).
            const resourceForm = req.session.resourceForm || null;
            delete req.session.resourceForm;

            res.render("admin/server-detail", {
                title: `Serveur ${serverRow.name} - Admin`,
                active: "servers",
                server: withExpiry(await withMonthlyTotals(serverRow)),
                invoices: invoicesResult.rows,
                offerChanges: offerChangesResult.rows,
                activityRows,
                activityLabel: activity.actionLabel,
                billingPeriods: periodsResult.rows,
                offerEggs: eggsResult.rows,
                ownerCandidates: ownerCandidatesResult.rows,
                pteroConfigured,
                serverStatus,
                serverLimits,
                resourceForm,
                panelUrl: serverRow.pterodactyl_uuid
                    ? ptero.getPanelUrl(serverRow.pterodactyl_uuid)
                    : null,
                flash: res.locals.flash,
            });
            delete req.session.flash;
        } catch (err) {
            next(err);
        }
    }
);

// « Vue utilisateur » : la session BASCULE sur le compte du client.
//
// req.session.userId devient celui du client et impersonatorId retient qui est
// réellement aux commandes, pour le retour (POST /user-view/stop, routes/auth.js).
// setUser (middleware/auth.js) relit rôle et état en base à chaque requête :
// dès la redirection, navigation, droits et actions sont exactement ceux du
// client — voir ET agir, là où l'ancien aperçu inerte ne permettait ni l'un ni
// l'autre au-delà d'une seule page figée.
//
// Réservée aux comptes clients : basculer sur un compte staff ou admin
// reviendrait à exercer des droits d'administration sous une autre identité,
// en contournant sa 2FA. Un compte désactivé est refusé aussi : setUser
// couperait la session à la première requête, l'admin se retrouverait
// simplement déconnecté sans comprendre pourquoi.
//
// L'entrée est un POST (avec CSRF) : elle change l'état de la session, et le
// garde staff en tête de routeur ne laisse passer que les admins en écriture.
async function startUserView(req, res, target, { backTo, goTo }) {
    if (!target) {
        req.session.flash = { type: "error", message: "Utilisateur introuvable." };
        return res.redirect(backTo);
    }
    // L'admin est lui-même le compte visé (serveur de test à son nom) : sa
    // propre session voit déjà exactement cette page-là, autant y aller.
    if (target.id === req.session.userId) {
        return res.redirect(goTo);
    }
    if (target.role !== "client") {
        req.session.flash = { type: "error", message: "La vue utilisateur est réservée aux comptes clients." };
        return res.redirect(backTo);
    }
    if (!target.active) {
        req.session.flash = { type: "error", message: "Ce compte est désactivé : réactive-le avant d'ouvrir sa vue utilisateur." };
        return res.redirect(backTo);
    }

    // Consigné AVANT la bascule : l'acteur du journal doit être l'admin.
    activity.log({ req, action: "admin.user_view", detail: `Vue utilisateur ouverte sur ${target.email}` });

    req.session.impersonatorId = req.session.userId;
    req.session.userId = target.id;
    return res.redirect(goTo);
}

// POST /admin/servers/:id/user-view : bascule sur le compte du propriétaire et
// ouvre SA fiche serveur.
router.post(
    "/servers/:id/user-view",
    ...validateId("/admin/servers"),
    async (req, res, next) => {
        try {
            const result = await query(
                `SELECT u.id, u.email, u.name, u.role, u.active
                 FROM servers s JOIN users u ON u.id = s.user_id
                 WHERE s.id = $1`,
                [req.params.id]
            );
            if (result.rows.length === 0) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }
            await startUserView(req, res, result.rows[0], {
                backTo: `/admin/servers/${req.params.id}`,
                goTo: `/servers/${req.params.id}`,
            });
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/users/:id/user-view : bascule sur le compte depuis sa fiche, et
// ouvre son tableau de bord.
router.post(
    "/users/:id/user-view",
    ...validateId("/admin/users", "Utilisateur introuvable."),
    async (req, res, next) => {
        try {
            const result = await query(
                "SELECT id, email, name, role, active FROM users WHERE id = $1",
                [req.params.id]
            );
            await startUserView(req, res, result.rows[0] || null, {
                backTo: `/admin/users/${req.params.id}/edit`,
                goTo: "/dashboard",
            });
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/servers/:id/update-period : modifie la durée de facturation du serveur
router.post(
    "/servers/:id/update-period",
    [
        param("id").isInt().withMessage("ID invalide."),
        body("months").isInt({ min: 1 }).withMessage("Durée invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/servers/${req.params.id}`);
        }

        const months = parseInt(req.body.months, 10);
        try {
            const serverResult = await query("SELECT * FROM servers WHERE id = $1", [req.params.id]);
            const server = serverResult.rows[0];
            if (!server) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }

            // La nouvelle période doit exister et être active dans billing_periods
            const periodResult = await query(
                "SELECT * FROM billing_periods WHERE months = $1 AND active = true",
                [months]
            );
            if (periodResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Durée de facturation invalide." };
                return res.redirect(`/admin/servers/${server.id}`);
            }
            const period = periodResult.rows[0];

            await query("UPDATE servers SET months = $1 WHERE id = $2", [period.months, server.id]);

            // Recalcule la facture : on annule l'éventuelle facture impayée et on en
            // crée une nouvelle pour la nouvelle durée (sans code promo).
            const offerResult = await query("SELECT * FROM offers WHERE slug = $1", [server.offer_slug]);
            const offer = offerResult.rows[0];
            const lastInvoice = await getInvoiceByServerId(server.id);

            if (offer && lastInvoice) {
                // Extras mensuels reconstruits depuis la dernière facture
                const extras = extrasFromInvoice(lastInvoice);

                if (lastInvoice.status === "unpaid") {
                    await cancelInvoice(lastInvoice.id);
                }

                const pricing = await buildDeploymentInvoice({
                    offer,
                    extras,
                    months: period.months,
                    durationDiscountPercent: parseFloat(period.discount_percent),
                });

                const newInvoice = await createInvoice({
                    userId: server.user_id,
                    serverId: server.id,
                    amount: pricing.amount,
                    currency: pricing.currency,
                    description: pricing.description,
                    items: pricing.items,
                    dueDays: 14,
                });

                req.session.flash = {
                    type: "success",
                    message: `Durée passée à ${period.name}. Nouvelle facture ${newInvoice.invoice_number} créée (${parseFloat(newInvoice.amount).toFixed(2)} ${newInvoice.currency}).`,
                };
            } else {
                req.session.flash = { type: "success", message: `Durée passée à ${period.name}.` };
            }
            return res.redirect(`/admin/servers/${server.id}`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/servers/:id/expiry : modifie l'échéance d'un serveur.
// Trois modes : date précise (expires_at), ajout de N mois (add_months),
// ou suppression de l'échéance (clear = serveur sans limite de durée).
router.post(
    "/servers/:id/expiry",
    [
        param("id").isInt().withMessage("ID invalide."),
        body("expires_at").optional({ checkFalsy: true }).isISO8601().withMessage("Date d'échéance invalide."),
        body("add_months").optional({ checkFalsy: true }).isInt({ min: 1, max: 120 }).withMessage("Nombre de mois invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/servers/${req.params.id}`);
        }

        try {
            const serverResult = await query("SELECT * FROM servers WHERE id = $1", [req.params.id]);
            const server = serverResult.rows[0];
            if (!server) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }

            let updated = null;
            if (req.body.clear) {
                updated = await setServerExpiry(server.id, null);
                req.session.flash = {
                    type: "success",
                    message: `Échéance retirée : "${server.name}" n'expire plus.`,
                };
            } else if (req.body.add_months) {
                const months = parseInt(req.body.add_months, 10);
                updated = await extendServerExpiry(server.id, months);
                req.session.flash = {
                    type: "success",
                    message: `${months} mois ajouté(s) : échéance au ${new Date(updated.expires_at).toLocaleDateString("fr-CH")}.`,
                };
            } else if (req.body.expires_at) {
                const date = new Date(req.body.expires_at);
                if (Number.isNaN(date.getTime())) {
                    req.session.flash = { type: "error", message: "Date d'échéance invalide." };
                    return res.redirect(`/admin/servers/${server.id}`);
                }
                updated = await setServerExpiry(server.id, date);
                req.session.flash = {
                    type: "success",
                    message: `Échéance fixée au ${date.toLocaleDateString("fr-CH")}.`,
                };
            } else {
                req.session.flash = { type: "error", message: "Aucune échéance fournie." };
                return res.redirect(`/admin/servers/${server.id}`);
            }

            // Un serveur suspendu pour cause d'expiration redevient actif dès que
            // l'échéance repasse dans le futur (ou qu'elle est retirée).
            const stillExpired = updated && updated.expires_at && new Date(updated.expires_at) <= new Date();
            if (updated && server.status === "suspended" && !stillExpired) {
                if (server.pterodactyl_server_id && ptero.isConfigured()) {
                    try {
                        await ptero.unsuspendServer(server.pterodactyl_server_id);
                    } catch (e) {
                        console.error("Pterodactyl unsuspend error", e);
                    }
                }
                await query("UPDATE servers SET status = 'running' WHERE id = $1", [server.id]);
                req.session.flash.message += " Serveur réactivé.";
            }

            return res.redirect(`/admin/servers/${server.id}`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/servers/:id/suspend
//
// Ordre base d'abord, panel ensuite (comme la passe de maintenance) : la source
// de vérité côté PinCloud passe à « suspended » quoi qu'il arrive, et un échec
// du relais Pterodactyl est journalisé comme un écart sans faire échouer
// l'opération. Le statut « running » reste la valeur d'activité du service (voir
// la vue et le calcul du MRR) : on ne l'appelle pas « active ».
router.post(
    "/servers/:id/suspend",
    requireAdmin,
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/servers");
        }

        try {
            const serverResult = await query("SELECT * FROM servers WHERE id = $1", [req.params.id]);
            const server = serverResult.rows[0];
            if (!server) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }

            await query("UPDATE servers SET status = 'suspended' WHERE id = $1", [req.params.id]);

            let panelWarning = "";
            if (server.pterodactyl_server_id && ptero.isConfigured()) {
                try {
                    await ptero.suspendServer(server.pterodactyl_server_id);
                } catch (e) {
                    console.error("Pterodactyl suspend error", e);
                    panelWarning = " Attention : le panel n'a pas confirmé la suspension.";
                    await activity.log({ req, serverId: server.id, serverName: server.name, action: "admin.server.suspend", detail: `écart panel : ${e.message}` });
                }
            }

            await activity.log({ req, serverId: server.id, serverName: server.name, action: "admin.server.suspend", detail: "suspension" });
            req.session.flash = { type: panelWarning ? "error" : "success", message: `Serveur "${server.name}" suspendu.${panelWarning}` };
            res.redirect(`/admin/servers/${server.id}`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/servers/:id/unsuspend : réactive le serveur (statut « running »).
// Même ordre base-puis-panel que la suspension.
router.post(
    "/servers/:id/unsuspend",
    requireAdmin,
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/servers");
        }

        try {
            const serverResult = await query("SELECT * FROM servers WHERE id = $1", [req.params.id]);
            const server = serverResult.rows[0];
            if (!server) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }

            await query("UPDATE servers SET status = 'running' WHERE id = $1", [req.params.id]);

            let panelWarning = "";
            if (server.pterodactyl_server_id && ptero.isConfigured()) {
                try {
                    await ptero.unsuspendServer(server.pterodactyl_server_id);
                } catch (e) {
                    console.error("Pterodactyl unsuspend error", e);
                    panelWarning = " Attention : le panel n'a pas confirmé la réactivation.";
                    await activity.log({ req, serverId: server.id, serverName: server.name, action: "admin.server.unsuspend", detail: `écart panel : ${e.message}` });
                }
            }

            await activity.log({ req, serverId: server.id, serverName: server.name, action: "admin.server.unsuspend", detail: "réactivation" });
            req.session.flash = { type: panelWarning ? "error" : "success", message: `Serveur "${server.name}" réactivé.${panelWarning}` };
            res.redirect(`/admin/servers/${server.id}`);
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/servers/:id/power : alimentation (start/stop/restart/kill).
// Relais direct vers Pterodactyl, sans effet sur la base. Dégrade proprement
// quand le panel est absent ou le serveur pas encore provisionné.
router.post(
    "/servers/:id/power",
    requireAdmin,
    [
        param("id").isInt().withMessage("ID invalide."),
        body("signal").isIn(["start", "stop", "restart", "kill"]).withMessage("Action invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/servers/${req.params.id}`);
        }

        try {
            const serverResult = await query("SELECT * FROM servers WHERE id = $1", [req.params.id]);
            const server = serverResult.rows[0];
            if (!server) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }

            if (!ptero.isConfigured() || !server.pterodactyl_uuid) {
                req.session.flash = { type: "error", message: "Panel Pterodactyl indisponible ou serveur non provisionné : action impossible." };
                return res.redirect(`/admin/servers/${server.id}`);
            }

            await ptero.sendPowerAction(server.pterodactyl_uuid, req.body.signal);
            await activity.log({ req, serverId: server.id, serverName: server.name, action: "admin.server.power", detail: req.body.signal });
            req.session.flash = { type: "success", message: `Action "${req.body.signal}" envoyée.` };
            res.redirect(`/admin/servers/${server.id}`);
        } catch (err) {
            console.error("Admin power action error", err);
            req.session.flash = { type: "error", message: err.message || "Erreur lors de l'action d'alimentation." };
            res.redirect(`/admin/servers/${req.params.id}`);
        }
    }
);

// POST /admin/servers/:id/reinstall : réinstalle le serveur (perte de données).
// egg_id facultatif : s'il est fourni et valide pour l'offre, on change d'abord
// l'egg (updateServerEgg) avant de réinstaller.
router.post(
    "/servers/:id/reinstall",
    requireAdmin,
    [
        param("id").isInt().withMessage("ID invalide."),
        body("egg_id").optional({ checkFalsy: true }).isInt({ min: 1 }).withMessage("Egg invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/servers/${req.params.id}`);
        }

        try {
            const serverResult = await query("SELECT * FROM servers WHERE id = $1", [req.params.id]);
            const server = serverResult.rows[0];
            if (!server) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }

            if (!ptero.isConfigured() || !server.pterodactyl_server_id) {
                req.session.flash = { type: "error", message: "Panel Pterodactyl indisponible ou serveur non provisionné : réinstallation impossible." };
                return res.redirect(`/admin/servers/${server.id}`);
            }

            await ptero.ensureConfig();

            let eggDetail = "egg inchangé";
            const eggId = req.body.egg_id ? parseInt(req.body.egg_id, 10) : null;
            if (eggId) {
                const offerResult = await query("SELECT * FROM offers WHERE slug = $1", [server.offer_slug]);
                const offer = offerResult.rows[0];
                if (!offer) {
                    req.session.flash = { type: "error", message: "Offre introuvable pour ce serveur." };
                    return res.redirect(`/admin/servers/${server.id}`);
                }
                const eggResult = await query(
                    "SELECT * FROM offer_eggs WHERE offer_id = $1 AND pterodactyl_egg_id = $2",
                    [offer.id, eggId]
                );
                if (eggResult.rows.length === 0) {
                    req.session.flash = { type: "error", message: "Cet egg n'est pas disponible pour cette offre." };
                    return res.redirect(`/admin/servers/${server.id}`);
                }
                const nestId = offer.pterodactyl_nest_id || ptero.getDefaultNestId();
                await ptero.updateServerEgg(server.pterodactyl_server_id, nestId, eggId);
                eggDetail = `egg #${eggId}`;
            }

            await ptero.reinstallServer(server.pterodactyl_server_id);
            await activity.log({ req, serverId: server.id, serverName: server.name, action: "admin.server.reinstall", detail: eggDetail });
            req.session.flash = { type: "success", message: "Réinstallation lancée. Toutes les données du serveur seront effacées." };
            res.redirect(`/admin/servers/${server.id}`);
        } catch (err) {
            console.error("Admin reinstall error", err);
            req.session.flash = { type: "error", message: err.message || "Erreur lors de la réinstallation." };
            res.redirect(`/admin/servers/${req.params.id}`);
        }
    }
);

// Bornes des ressources : entiers ≥ 0, plafonds larges mais réels, pour écarter
// une faute de frappe (« 100000000 » Mo de RAM) sans brider un gros serveur.
// io est borné 10–1000 (poids de bloc I/O attendu par Pterodactyl).
const RESOURCE_FIELDS = [
    { key: "memory_mb", label: "RAM (Mo)", min: 0, max: 1048576 },
    { key: "cpu_limit", label: "CPU (%)", min: 0, max: 100000 },
    { key: "disk_mb", label: "Disque (Mo)", min: 0, max: 10485760 },
    { key: "swap_mb", label: "Swap (Mo)", min: 0, max: 1048576 },
    { key: "io", label: "IO", min: 10, max: 1000 },
    { key: "databases", label: "Bases", min: 0, max: 100 },
    { key: "backups", label: "Sauvegardes", min: 0, max: 100 },
    { key: "allocations", label: "Allocations", min: 0, max: 100 },
];

// POST /admin/servers/:id/resources : règle les limites propres au serveur.
// Écrit les colonnes de servers ET relaie vers Pterodactyl (updateServerBuild).
// Validation stricte : chaque champ doit être un entier dans ses bornes, sinon
// la saisie est conservée et réaffichée avec le message d'erreur.
router.post(
    "/servers/:id/resources",
    requireAdmin,
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/servers");
        }

        const redirectBack = `/admin/servers/${req.params.id}`;

        // Validation manuelle : on veut rejeter le décimal et le non-numérique
        // (parseInt("12abc") vaudrait 12), pas seulement borner.
        const values = {};
        const parsed = {};
        for (const field of RESOURCE_FIELDS) {
            const raw = req.body[field.key];
            values[field.key] = raw;
            if (raw === undefined || String(raw).trim() === "" || !/^-?\d+$/.test(String(raw).trim())) {
                req.session.resourceForm = { values, error: `${field.label} : entier requis.` };
                return res.redirect(redirectBack);
            }
            const n = parseInt(raw, 10);
            if (n < field.min || n > field.max) {
                req.session.resourceForm = { values, error: `${field.label} : valeur hors bornes (${field.min}–${field.max}).` };
                return res.redirect(redirectBack);
            }
            parsed[field.key] = n;
        }

        try {
            const serverResult = await query("SELECT * FROM servers WHERE id = $1", [req.params.id]);
            const server = serverResult.rows[0];
            if (!server) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }

            // Base d'abord : la source de vérité PinCloud enregistre les nouvelles
            // limites quoi qu'il arrive côté panel.
            await query(
                `UPDATE servers SET
                    memory_mb = $1, cpu_limit = $2, disk_mb = $3, swap_mb = $4,
                    io = $5, databases = $6, backups = $7, allocations = $8
                 WHERE id = $9`,
                [parsed.memory_mb, parsed.cpu_limit, parsed.disk_mb, parsed.swap_mb,
                 parsed.io, parsed.databases, parsed.backups, parsed.allocations, server.id]
            );

            let panelWarning = "";
            if (server.pterodactyl_server_id && ptero.isConfigured()) {
                try {
                    await ptero.updateServerBuild(server.pterodactyl_server_id, {
                        memoryMb: parsed.memory_mb,
                        cpuLimit: parsed.cpu_limit,
                        diskMb: parsed.disk_mb,
                        swapMb: parsed.swap_mb,
                        io: parsed.io,
                        databases: parsed.databases,
                        backups: parsed.backups,
                        allocations: parsed.allocations,
                    });
                } catch (e) {
                    console.error("Pterodactyl updateServerBuild error", e);
                    panelWarning = " Attention : le panel n'a pas confirmé les nouvelles limites.";
                }
            }

            await activity.log({
                req, serverId: server.id, serverName: server.name, action: "admin.server.resources",
                detail: `RAM ${parsed.memory_mb} Mo, CPU ${parsed.cpu_limit} %, disque ${parsed.disk_mb} Mo`,
            });
            req.session.flash = { type: panelWarning ? "error" : "success", message: `Ressources mises à jour.${panelWarning}` };
            res.redirect(redirectBack);
        } catch (err) {
            next(err);
        }
    }
);

// Compte Pterodactyl d'un client, créé à la volée s'il n'en a pas encore.
// Même logique que le déploiement (lib/deploy.js) : un client qui n'a jamais
// eu de serveur n'a pas de compte panel, et il en faut un pour lui attribuer
// celui qu'on lui transfère.
//
// ATTENTION au mot de passe généré ici : c'est celui du compte panel, donc
// AUSSI le mot de passe SFTP du client (routes/client.js le régénère via
// ptero.updateUserPassword, et servers.ejs l'affiche sous « Accès SFTP »).
// Au déploiement il est renvoyé à l'appelant et montré une fois au client ;
// ici il n'a personne à qui être montré — un admin ne doit pas voir le mot de
// passe du compte d'un client, qui vaut pour TOUS ses serveurs. On n'en garde
// donc que le hash et on signale `created` : l'appelant doit dire au nouveau
// propriétaire de générer le sien depuis la section « Accès SFTP » de sa fiche
// serveur, sinon il hérite d'un compte dont personne ne connaît le mot de passe.
async function ensurePteroAccount(user) {
    if (user.pterodactyl_id && user.pterodactyl_password) {
        return { id: user.pterodactyl_id, created: false };
    }
    const pteroUser = await ptero.getOrCreateUser(user);
    const generated = pteroUser._generatedPassword;
    const passwordHash = generated ? await bcrypt.hash(generated, 12) : null;
    await query(
        "UPDATE users SET pterodactyl_id = $1, pterodactyl_password = $2 WHERE id = $3",
        [pteroUser.id, passwordHash, user.id]
    );
    return { id: pteroUser.id, created: Boolean(generated) };
}

// POST /admin/servers/:id/owner : transfère le serveur à un autre compte.
//
// Deux mondes à tenir alignés : notre base (propriété, factures impayées,
// collaborateurs) et le panel Pterodactyl (compte auquel le serveur est
// rattaché). La base fait foi et passe en premier, dans une transaction ; le
// panel suit en meilleur effort. Si le panel refuse, le transfert reste acquis
// côté PinCloud et l'admin est prévenu explicitement — l'inverse (panel changé,
// base inchangée) serait bien pire : le client verrait le serveur disparaître
// de son espace tout en continuant à le payer.
router.post(
    "/servers/:id/owner",
    requireAdmin,
    [
        param("id").isInt({ min: 1 }).withMessage("ID invalide."),
        body("user_id").isInt({ min: 1 }).withMessage("Nouveau propriétaire invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/servers/${req.params.id}`);
        }

        const redirectBack = `/admin/servers/${req.params.id}`;
        try {
            const result = await transferOwnership(req.params.id, req.body.user_id);

            if (!result.ok) {
                const messages = {
                    unknown_server: "Serveur introuvable.",
                    unknown_user: "Compte destinataire introuvable ou désactivé.",
                    already_owner: "Ce compte est déjà propriétaire du serveur.",
                    bad_input: "Requête invalide.",
                };
                req.session.flash = { type: "error", message: messages[result.reason] || "Transfert impossible." };
                return res.redirect(result.reason === "unknown_server" ? "/admin/servers" : redirectBack);
            }

            const { server, previousOwner, newOwner, movedInvoices, wasCollaborator } = result;
            const from = previousOwner ? `${previousOwner.name} (${previousOwner.email})` : "compte supprimé";

            // Réalignement du panel. Les cas où il n'a PAS lieu sont annoncés
            // aussi clairement que les échecs : un « transfert réussi » tout vert
            // alors que le serveur appartient toujours à l'ancien compte côté
            // Pterodactyl est le pire des retours — l'exploitant croit l'opération
            // finie et découvre le problème par le client.
            let panelWarning = "";
            let sftpNotice = "";
            // ensureConfig() avant isConfigured() : sur un processus fraîchement
            // démarré la config vient de la table settings, pas de l'env, et le
            // test sortirait faux — le transfert paraîtrait complet alors que le
            // panel n'aurait rien reçu.
            await ptero.ensureConfig();

            if (!ptero.isConfigured()) {
                panelWarning =
                    " Le panel Pterodactyl n'est pas configuré : rien n'a été réattribué côté panel," +
                    " et aucun compte panel n'a été créé pour le nouveau propriétaire.";
            } else if (!server.pterodactyl_server_id) {
                panelWarning =
                    " Ce serveur n'est pas provisionné sur le panel (aucun ID Pterodactyl) :" +
                    " il n'y a rien à réattribuer côté panel.";
            } else {
                try {
                    const ownerRow = await query("SELECT * FROM users WHERE id = $1", [newOwner.id]);
                    const pteroAccount = await ensurePteroAccount(ownerRow.rows[0]);
                    if (pteroAccount.created) {
                        // Compte panel tout neuf : son mot de passe est aussi le
                        // mot de passe SFTP, et il n'a été montré à personne.
                        // Sans cette consigne le client ne peut pas se connecter
                        // en SFTP et ne sait pas pourquoi.
                        sftpNotice =
                            ` ${newOwner.name} n'avait pas encore de compte sur le panel : il vient d'être créé.` +
                            " Demande-lui de générer son mot de passe SFTP depuis « Accès SFTP » sur sa fiche serveur" +
                            " — c'est le mot de passe de son compte panel, il n'est affiché à personne d'autre.";
                    }
                    await ptero.updateServerOwner(server.pterodactyl_server_id, pteroAccount.id);
                } catch (e) {
                    console.error("Pterodactyl updateServerOwner error", e);
                    panelWarning =
                        " Attention : le panel n'a pas confirmé le changement de propriétaire" +
                        ` (${e.message}) — l'ancien compte y garde l'accès au serveur, à corriger à la main.`;
                }
            }

            await activity.log({
                req,
                serverId: server.id,
                serverName: server.name,
                action: "admin.server.owner_changed",
                detail: `Propriétaire : ${from} → ${newOwner.name} (${newOwner.email})`,
            });

            const details = [];
            if (movedInvoices > 0) {
                details.push(`${movedInvoices} facture${movedInvoices > 1 ? "s" : ""} impayée${movedInvoices > 1 ? "s" : ""} transférée${movedInvoices > 1 ? "s" : ""}`);
            }
            if (wasCollaborator) details.push("retiré de la liste des collaborateurs");

            req.session.flash = {
                type: panelWarning ? "error" : "success",
                message:
                    `Serveur transféré à ${newOwner.name} (${newOwner.email}).` +
                    (details.length ? ` ${details.join(", ")}.` : "") +
                    sftpNotice +
                    panelWarning,
            };
            res.redirect(redirectBack);
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/servers/:id/delete
router.post(
    "/servers/:id/delete",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/servers");
        }

        try {
            const serverResult = await query("SELECT * FROM servers WHERE id = $1", [req.params.id]);
            const server = serverResult.rows[0];
            if (!server) {
                req.session.flash = { type: "error", message: "Serveur introuvable." };
                return res.redirect("/admin/servers");
            }

            if (server.pterodactyl_server_id && ptero.isConfigured()) {
                try {
                    await ptero.deleteServer(server.pterodactyl_server_id);
                } catch (e) {
                    console.error("Pterodactyl delete error", e);
                }
            }

            await query("DELETE FROM servers WHERE id = $1", [req.params.id]);
            req.session.flash = { type: "success", message: `Serveur "${server.name}" supprimé.` };
            // Retour à la fiche utilisateur si l'action vient de là, sinon à la liste des serveurs
            const referer = req.get("Referer") || "";
            res.redirect(referer.includes("/admin/users/") ? `/admin/users/${server.user_id}/edit` : "/admin/servers");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/users/:id
router.post(
    "/users/:id",
    [
        param("id").isInt().withMessage("ID invalide."),
        // Mêmes bornes de longueur qu'à la création : sans elles, une valeur
        // plus longue que la colonne varchar partait telle quelle en base et
        // renvoyait un 500 opaque, en perdant toute la saisie de l'admin.
        body("name").trim().notEmpty().withMessage("Le nom est requis.")
            .isLength({ max: MAXLEN.users.name }).withMessage(tooLong("Le nom", MAXLEN.users.name)),
        body("email").isEmail().normalizeEmail().withMessage("Email invalide.")
            .isLength({ max: MAXLEN.users.email }).withMessage(tooLong("L'email", MAXLEN.users.email)),
        body("phone").trim().notEmpty().withMessage("Le téléphone est requis.")
            .isLength({ max: MAXLEN.users.phone }).withMessage(tooLong("Le téléphone", MAXLEN.users.phone)),
        body("address").trim().notEmpty().withMessage("L'adresse est requise.")
            .isLength({ max: MAXLEN.users.address }).withMessage(tooLong("L'adresse", MAXLEN.users.address)),
        body("city").trim().notEmpty().withMessage("La ville est requise.")
            .isLength({ max: MAXLEN.users.city }).withMessage(tooLong("La ville", MAXLEN.users.city)),
        body("postal_code").trim().notEmpty().withMessage("Le code postal est requis.")
            .isLength({ max: MAXLEN.users.postal_code }).withMessage(tooLong("Le code postal", MAXLEN.users.postal_code)),
        body("country").trim().notEmpty().withMessage("Le pays est requis.")
            .isLength({ max: MAXLEN.users.country }).withMessage(tooLong("Le pays", MAXLEN.users.country)),
        body("company").optional({ checkFalsy: true }).trim()
            .isLength({ max: MAXLEN.users.company }).withMessage(tooLong("La société", MAXLEN.users.company)),
        body("vat_number").optional({ checkFalsy: true }).trim()
            .isLength({ max: MAXLEN.users.vat_number }).withMessage(tooLong("Le numéro de TVA", MAXLEN.users.vat_number)),
        body("role").isIn(["client", "admin", "staff"]).withMessage("Rôle invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        const id = parseInt(req.params.id, 10);
        if (!errors.isEmpty()) {
            return res.status(400).render("admin/user-form", {
                title: "Modifier utilisateur - Admin",
                active: "users",
                userEdit: { id },
                error: errors.array()[0].msg,
                values: req.body,
                servers: [],
                invoices: [],
            });
        }

        const {
            name, email, role,
            phone, address, city, postal_code, country, company, vat_number, password,
        } = req.body;

        try {
            const existing = await query("SELECT id FROM users WHERE email = $1 AND id <> $2", [email, id]);
            if (existing.rows.length > 0) {
                return res.status(400).render("admin/user-form", {
                    title: "Modifier utilisateur - Admin",
                    active: "users",
                    userEdit: { id },
                    error: "Cet email est déjà utilisé.",
                    values: req.body,
                    servers: [],
                    invoices: [],
                });
            }

            const currentResult = await query("SELECT role FROM users WHERE id = $1", [id]);
            if (currentResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Utilisateur introuvable." };
                return res.redirect("/admin/users");
            }
            const currentRole = currentResult.rows[0].role;

            // Garde-fous : on ne se retire pas soi-même le rôle admin et on garde
            // toujours au moins un administrateur actif (sinon plus personne ne peut
            // administrer la plateforme sans accès direct à la base).
            if (currentRole === "admin" && role !== "admin") {
                let roleError = null;
                if (id === req.session.userId) {
                    roleError = "Tu ne peux pas retirer ton propre rôle administrateur.";
                } else {
                    const admins = await query(
                        "SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND active = true AND id <> $1",
                        [id]
                    );
                    if (parseInt(admins.rows[0].count, 10) === 0) {
                        roleError = "Il doit rester au moins un administrateur actif.";
                    }
                }
                if (roleError) {
                    return res.status(400).render("admin/user-form", {
                        title: "Modifier utilisateur - Admin",
                        active: "users",
                        userEdit: { id },
                        error: roleError,
                        values: req.body,
                        servers: [],
                        invoices: [],
                    });
                }
            }

            const updateFields = [
                name, email, role, phone, address, city, postal_code, country, company || null, vat_number || null, id,
            ];
            let passwordUpdate = "";
            if (password && password.length >= 8) {
                const hash = await bcrypt.hash(password, 12);
                updateFields.splice(10, 0, hash);
                passwordUpdate = ", password_hash = $11";
            }

            await query(
                `UPDATE users SET
                    name = $1, email = $2, role = $3,
                    phone = $4, address = $5, city = $6, postal_code = $7, country = $8,
                    company = $9, vat_number = $10${passwordUpdate}
                 WHERE id = $${passwordUpdate ? 12 : 11}`,
                updateFields
            );

            // Un changement de rôle ou de mot de passe doit invalider les sessions
            // déjà ouvertes du compte concerné (hors la sienne).
            if ((role !== currentRole || passwordUpdate) && id !== req.session.userId) {
                await revokeUserSessions(id);
            }

            req.session.flash = { type: "success", message: "Utilisateur mis à jour." };
            res.redirect("/admin/users");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/users/:id/toggle
router.post(
    "/users/:id/toggle",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/users");
        }

        const id = parseInt(req.params.id, 10);
        if (id === req.session.userId) {
            req.session.flash = { type: "error", message: "Tu ne peux pas suspendre ton propre compte." };
            return res.redirect("/admin/users");
        }

        try {
            const result = await query("UPDATE users SET active = NOT active WHERE id = $1 RETURNING active", [id]);
            // Suspendre un compte doit couper ses sessions en cours, sinon il conserve
            // ses droits (staff/admin inclus) jusqu'à expiration du cookie.
            if (result.rows[0] && result.rows[0].active === false) {
                await revokeUserSessions(id);
            }
            req.session.flash = { type: "success", message: "État utilisateur mis à jour." };
            res.redirect("/admin/users");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/users/:id/verification
//
// Bascule le statut de vérification de l'adresse e-mail (email_verified_at).
// Réservé aux administrateurs : la garde globale en tête de ce routeur bloque
// déjà le staff sur toute requête mutante de /users. C'est la porte de secours
// quand l'envoi d'e-mails est coupé — un admin valide alors le compte à la main.
router.post(
    "/users/:id/verification",
    ...validateId("/admin/users", "Utilisateur introuvable."),
    [body("action").isIn(["verify", "unverify"]).withMessage("Action invalide.")],
    async (req, res, next) => {
        const id = parseInt(req.params.id, 10);
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect(`/admin/users/${id}/edit`);
        }

        try {
            const exists = await query("SELECT id FROM users WHERE id = $1", [id]);
            if (exists.rows.length === 0) {
                req.session.flash = { type: "error", message: "Utilisateur introuvable." };
                return res.redirect("/admin/users");
            }

            if (req.body.action === "verify") {
                // COALESCE : ne réécrit pas l'horodatage d'un compte déjà vérifié.
                await query(
                    "UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = $1",
                    [id]
                );
                req.session.flash = { type: "success", message: "Adresse marquée comme vérifiée." };
            } else {
                await query("UPDATE users SET email_verified_at = NULL WHERE id = $1", [id]);
                req.session.flash = { type: "success", message: "Vérification retirée : le compte devra reconfirmer son adresse." };
            }

            res.redirect(`/admin/users/${id}/edit`);
        } catch (err) {
            next(err);
        }
    }
);

// ---------------------- OFFERS ----------------------

// GET /admin/offers
router.get("/offers", async (req, res, next) => {
    try {
        const result = await query(`
            SELECT
                o.*,
                c.name AS category_name,
                c.slug AS category_slug,
                COALESCE(
                    (SELECT ARRAY_AGG(ol.location_id ORDER BY ol.location_id)
                     FROM offer_locations ol
                     WHERE ol.offer_id = o.id),
                    ARRAY[]::INTEGER[]
                ) AS location_ids,
                COALESCE(
                    (SELECT ARRAY_AGG(l.name ORDER BY l.name)
                     FROM offer_locations ol
                     JOIN locations l ON l.id = ol.location_id
                     WHERE ol.offer_id = o.id),
                    ARRAY[]::VARCHAR[]
                ) AS location_names
            FROM offers o
            JOIN categories c ON c.id = o.category_id
            ORDER BY o.order_index, o.id
        `);
        res.render("admin/offers", {
            title: "Offres - Admin",
            active: "offers",
            offers: result.rows,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// GET /admin/offers/new
router.get("/offers/new", async (req, res, next) => {
    try {
        const [categories, locations] = await Promise.all([
            query("SELECT * FROM categories WHERE active = true ORDER BY order_index, name"),
            query("SELECT * FROM locations WHERE active = true ORDER BY order_index, name"),
        ]);
        await ptero.ensureConfig();
        res.render("admin/offer-form", {
            title: "Nouvelle offre - Admin",
            active: "offers",
            offer: null,
            error: null,
            values: {},
            categories: categories.rows,
            locations: locations.rows,
            selected_location_ids: [],
            eggs: [],
            pteroConfigured: ptero.isConfigured(),
            ...consumeFetchedEggs(req, null),
        });
    } catch (err) {
        next(err);
    }
});

// Récupère les eggs disponibles sur le serveur Pterodactyl et les stocke
// en session pour les afficher sous forme de cases à cocher dans le formulaire.
async function fetchEggsHandler(req, res, next) {
    const offerId = req.params.id ? parseInt(req.params.id, 10) : null;
    const redirectTo = offerId ? `/admin/offers/${offerId}/edit` : "/admin/offers/new";
    try {
        await ptero.ensureConfig();
        if (!ptero.isConfigured()) {
            req.session.flash = {
                type: "error",
                message: "Pterodactyl n'est pas configuré. Renseigne l'URL et la clé API dans les paramètres, ou ajoute les eggs manuellement.",
            };
            return res.redirect(redirectTo);
        }

        if (offerId) {
            const offerResult = await query("SELECT id FROM offers WHERE id = $1", [offerId]);
            if (offerResult.rows.length === 0) {
                req.session.flash = { type: "error", message: "Offre introuvable." };
                return res.redirect("/admin/offers");
            }
        }

        const nests = await ptero.listNests();
        if (nests.length === 0) {
            req.session.flash = { type: "error", message: "Aucun nest trouvé sur le serveur Pterodactyl." };
            return res.redirect(redirectTo);
        }

        // Nest demandé en query, sinon nest de l'offre, sinon nest par défaut, sinon premier nest
        let nestId = parseInt(req.query.nest_id, 10);
        if (Number.isNaN(nestId) && offerId) {
            const offerResult = await query("SELECT pterodactyl_nest_id FROM offers WHERE id = $1", [offerId]);
            nestId = offerResult.rows[0] ? offerResult.rows[0].pterodactyl_nest_id : NaN;
        }
        if (Number.isNaN(nestId) || !nests.some((nest) => nest.id === nestId)) {
            const defaultNestId = ptero.getDefaultNestId();
            nestId = nests.some((nest) => nest.id === defaultNestId) ? defaultNestId : nests[0].id;
        }

        const eggs = await ptero.getNestEggsWithDetails(nestId);
        req.session.fetchedEggs = {
            offerId,
            nestId,
            nests: nests.map((nest) => ({ id: nest.id, name: nest.name })),
            eggs,
        };
        req.session.flash = {
            type: "success",
            message: `${eggs.length} egg(s) récupéré(s) depuis le nest #${nestId}. Coche ceux à associer à l'offre puis enregistre.`,
        };
        res.redirect(redirectTo);
    } catch (err) {
        console.error("Fetch eggs error", err);
        req.session.flash = { type: "error", message: err.message || "Erreur lors de la récupération des eggs." };
        res.redirect(redirectTo);
    }
}

// GET /admin/offers/fetch-eggs (nouvelle offre)
router.get("/offers/fetch-eggs", fetchEggsHandler);

// GET /admin/offers/:id/fetch-eggs (offre existante)
router.get(
    "/offers/:id/fetch-eggs",
    [param("id").isInt().withMessage("ID invalide.")],
    (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/offers");
        }
        next();
    },
    fetchEggsHandler
);

// Consomme les eggs récupérés depuis Pterodactyl (stockés en session par fetch-eggs)
function consumeFetchedEggs(req, offerId) {
    const fetched = req.session.fetchedEggs;
    if (!fetched || (fetched.offerId || null) !== (offerId || null)) {
        return { fetchedEggs: [], fetchedNests: [], fetchedNestId: null };
    }
    delete req.session.fetchedEggs;
    return {
        fetchedEggs: (fetched.eggs || []).map((egg) => ({
            ...egg,
            environment: JSON.stringify(egg.environment || {}, null, 2),
        })),
        fetchedNests: fetched.nests || [],
        fetchedNestId: fetched.nestId || null,
    };
}

// GET /admin/offers/:id/edit
router.get("/offers/:id/edit", ...validateId("/admin/offers", "Offre introuvable."), async (req, res, next) => {
    try {
        const id = parseInt(req.params.id, 10);
        const [offerResult, categories, locations, selectedLocations, eggsResult] = await Promise.all([
            query("SELECT * FROM offers WHERE id = $1", [id]),
            query("SELECT * FROM categories WHERE active = true ORDER BY order_index, name"),
            query("SELECT * FROM locations WHERE active = true ORDER BY order_index, name"),
            query("SELECT location_id FROM offer_locations WHERE offer_id = $1", [id]),
            query("SELECT * FROM offer_eggs WHERE offer_id = $1 ORDER BY order_index, id", [id]),
        ]);
        if (offerResult.rows.length === 0) {
            req.session.flash = { type: "error", message: "Offre introuvable." };
            return res.redirect("/admin/offers");
        }
        const offer = offerResult.rows[0];
        await ptero.ensureConfig();
        res.render("admin/offer-form", {
            title: "Modifier offre - Admin",
            active: "offers",
            offer,
            error: null,
            values: {
                ...offer,
                features: offer.features.join("\n"),
            },
            categories: categories.rows,
            locations: locations.rows,
            selected_location_ids: selectedLocations.rows.map((row) => row.location_id),
            eggs: eggsResult.rows.map((egg) => ({
                ...egg,
                egg_id: egg.pterodactyl_egg_id,
                environment: egg.environment && typeof egg.environment === "object"
                    ? JSON.stringify(egg.environment, null, 2)
                    : egg.environment || "",
            })),
            pteroConfigured: ptero.isConfigured(),
            ...consumeFetchedEggs(req, offer.id),
        });
    } catch (err) {
        next(err);
    }
});

function parseOfferEggs(body) {
    const toArray = (value) => {
        if (Array.isArray(value)) {
            // Handle case where Express parses multiple values as a single comma-separated string
            if (value.length === 1 && typeof value[0] === "string" && value[0].includes(",")) {
                return value[0].split(",").map((v) => v.trim());
            }
            return value;
        }
        return value ? [value] : [];
    };
    const nullableInt = (value) => {
        const parsed = parseInt(value, 10);
        return Number.isNaN(parsed) ? null : parsed;
    };

    const names = toArray(body.egg_name);
    const eggIds = toArray(body.egg_id);
    const dockerImages = toArray(body.egg_docker_image);
    const startups = toArray(body.egg_startup);
    const environments = toArray(body.egg_environment);

    return names
        .map((name, i) => ({
            name: (name || "").trim(),
            egg_id: nullableInt(eggIds[i]),
            docker_image: (dockerImages[i] || "").trim(),
            startup: (startups[i] || "").trim(),
            environment: (environments[i] || "").trim(),
        }))
        .filter((egg) => egg.name !== "");
}

function validateOfferEggs(eggs) {
    for (const egg of eggs) {
        if (egg.egg_id === null) {
            return `L'egg "${egg.name}" doit avoir un Egg ID Pterodactyl.`;
        }
        if (egg.environment) {
            try {
                JSON.parse(egg.environment);
            } catch {
                return `Le JSON d'environnement de l'egg "${egg.name}" est invalide.`;
            }
        }
    }
    return null;
}

// `db` est soit le pool (via `query`), soit un client de transaction : la
// création et la modification d'une offre passent désormais par une transaction,
// les eggs doivent être écrits sur la même connexion pour être annulés avec elle.
async function saveOfferEggs(db, offerId, eggs) {
    await db.query("DELETE FROM offer_eggs WHERE offer_id = $1", [offerId]);
    for (let i = 0; i < eggs.length; i++) {
        const egg = eggs[i];
        await db.query(
            `INSERT INTO offer_eggs (offer_id, pterodactyl_egg_id, name, docker_image, startup, environment, order_index)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
                offerId,
                egg.egg_id,
                egg.name,
                egg.docker_image || null,
                egg.startup || null,
                egg.environment ? JSON.stringify(JSON.parse(egg.environment)) : "{}",
                i,
            ]
        );
    }
}

// Bornes des ressources d'une offre. Seul `price` était validé : une offre
// pouvait être enregistrée avec vcpu=-4, memory_mb=-2048, io=-10… et ces valeurs
// partaient telles quelles dans l'appel de création Pterodactyl.
//
// Les champs sont facultatifs (le formulaire peut les laisser vides,
// parseOfferBody applique alors un défaut) mais bornés dès qu'ils sont remplis.
// Deux exceptions volontaires aux minimums à zéro, imposées par Pterodactyl :
//  - swap_mb accepte -1, qui signifie « swap illimité » ;
//  - io est un poids de 10 à 1000 (500 = normal), pas une quantité.
const OFFER_RESOURCE_LIMITS = {
    vcpu: { min: 0, max: 1024, label: "Le nombre de vCPU" },
    ram_gb: { min: 0, max: 4096, label: "La RAM (Go)" },
    storage_gb: { min: 0, max: 1048576, label: "Le stockage (Go)" },
    memory_mb: { min: 0, max: 4194304, label: "La mémoire (Mo)" },
    cpu_limit: { min: 0, max: 102400, label: "La limite CPU (%)" },
    disk_mb: { min: 0, max: 1073741824, label: "Le disque (Mo)" },
    swap_mb: { min: -1, max: 4194304, label: "Le swap (Mo)" },
    io: { min: 10, max: 1000, label: "Le poids I/O" },
    databases: { min: 0, max: 1000, label: "Le nombre de bases de données" },
    backups: { min: 0, max: 1000, label: "Le nombre de sauvegardes" },
    allocations: { min: 0, max: 1000, label: "Le nombre d'allocations" },
};

const offerResourceValidators = Object.entries(OFFER_RESOURCE_LIMITS).map(([field, { min, max, label }]) =>
    body(field).optional({ checkFalsy: true }).isInt({ min, max })
        .withMessage(`${label} doit être un entier entre ${min} et ${max}.`)
);

// Validateurs communs à la création et à la modification d'une offre.
const offerCommonValidators = [
    body("name").trim().notEmpty().withMessage("Le nom est requis.")
        .isLength({ max: MAXLEN.offers.name }).withMessage(tooLong("Le nom", MAXLEN.offers.name)),
    body("category_id").isInt({ min: 1 }).withMessage("La catégorie est requise."),
    body("price").isFloat({ min: 0, max: 1000000 }).withMessage("Prix invalide."),
    body("bandwidth").optional({ checkFalsy: true }).trim()
        .isLength({ max: MAXLEN.offers.bandwidth }).withMessage(tooLong("La bande passante", MAXLEN.offers.bandwidth)),
    body("order_index").optional({ checkFalsy: true }).isInt({ min: 0, max: 100000 })
        .withMessage("L'ordre d'affichage doit être un entier positif."),
    ...offerResourceValidators,
];

// Vérifie que les références saisies existent réellement. Sans ce contrôle, une
// catégorie ou une localisation inexistante déclenchait une violation de clé
// étrangère, donc une 500, au lieu d'un message dans le formulaire.
async function validateOfferReferences(data) {
    const category = await query("SELECT id FROM categories WHERE id = $1", [data.category_id]);
    if (category.rows.length === 0) return "La catégorie sélectionnée n'existe pas.";

    if (data.locationIds.length > 0) {
        const found = await query("SELECT id FROM locations WHERE id = ANY($1)", [data.locationIds]);
        const known = new Set(found.rows.map((row) => row.id));
        const missing = data.locationIds.filter((id) => !known.has(id));
        if (missing.length > 0) {
            return `Localisation${missing.length > 1 ? "s" : ""} introuvable${missing.length > 1 ? "s" : ""} : ${missing.join(", ")}.`;
        }
    }
    return null;
}

function parseOfferBody(body, existingSlug = null) {
    const features = body.features
        ? body.features.split("\n").map((f) => f.trim()).filter(Boolean)
        : [];

    const nullableInt = (value) => {
        const parsed = parseInt(value, 10);
        return Number.isNaN(parsed) ? null : parsed;
    };

    const locationIds = (() => {
        if (Array.isArray(body.locations)) {
            // Handle comma-separated values in a single array element
            if (body.locations.length === 1 && typeof body.locations[0] === "string" && body.locations[0].includes(",")) {
                return body.locations[0].split(",").map((id) => parseInt(id.trim(), 10)).filter((id) => !Number.isNaN(id));
            }
            return body.locations.map((id) => parseInt(id, 10)).filter((id) => !Number.isNaN(id));
        }
        if (body.locations && typeof body.locations === "string" && body.locations.includes(",")) {
            return body.locations.split(",").map((id) => parseInt(id.trim(), 10)).filter((id) => !Number.isNaN(id));
        }
        return body.locations ? [parseInt(body.locations, 10)].filter((id) => !Number.isNaN(id)) : [];
    })();

    return {
        slug: existingSlug || (body.slug ? body.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-") : ""),
        name: body.name.trim(),
        category_id: parseInt(body.category_id, 10) || null,
        price: parseFloat(body.price),
        vcpu: parseInt(body.vcpu, 10) || 0,
        ram_gb: parseInt(body.ram_gb, 10) || 0,
        storage_gb: parseInt(body.storage_gb, 10) || 0,
        bandwidth: body.bandwidth ? body.bandwidth.trim() : "",
        features: JSON.stringify(features),
        featured: !!body.featured,
        active: !!body.active,
        order_index: parseInt(body.order_index, 10) || 0,
        pterodactyl_nest_id: nullableInt(body.pterodactyl_nest_id),
        pterodactyl_egg_id: nullableInt(body.pterodactyl_egg_id),
        pterodactyl_location_id: nullableInt(body.pterodactyl_location_id),
        memory_mb: parseInt(body.memory_mb, 10) || 1024,
        cpu_limit: parseInt(body.cpu_limit, 10) || 100,
        disk_mb: parseInt(body.disk_mb, 10) || 10240,
        swap_mb: parseInt(body.swap_mb, 10) || 0,
        io: parseInt(body.io, 10) || 500,
        databases: parseInt(body.databases, 10) || 0,
        backups: parseInt(body.backups, 10) || 1,
        allocations: parseInt(body.allocations, 10) || 1,
        locationIds,
        eggs: parseOfferEggs(body),
    };
}

// POST /admin/offers
router.post(
    "/offers",
    [
        body("slug").trim().notEmpty().withMessage("Le slug est requis.")
            .isLength({ max: MAXLEN.offers.slug }).withMessage(tooLong("Le slug", MAXLEN.offers.slug)),
        ...offerCommonValidators,
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        const loadFormData = async () => {
            const [categories, locations] = await Promise.all([
                query("SELECT * FROM categories WHERE active = true ORDER BY order_index, name"),
                query("SELECT * FROM locations WHERE active = true ORDER BY order_index, name"),
            ]);
            return { categories: categories.rows, locations: locations.rows };
        };

        if (!errors.isEmpty()) {
            const formData = await loadFormData();
            return res.status(400).render("admin/offer-form", {
                title: "Nouvelle offre - Admin",
                active: "offers",
                offer: null,
                error: errors.array()[0].msg,
                values: req.body,
                selected_location_ids: [],
                eggs: parseOfferEggs(req.body),
                ...formData,
            });
        }

        const data = parseOfferBody(req.body);

        // Rendu du formulaire en erreur, factorisé : plusieurs contrôles y mènent.
        const fail = async (message) => {
            const formData = await loadFormData();
            return res.status(400).render("admin/offer-form", {
                title: "Nouvelle offre - Admin",
                active: "offers",
                offer: null,
                error: message,
                values: req.body,
                selected_location_ids: data.locationIds,
                eggs: data.eggs,
                ...formData,
            });
        };

        const eggsError = validateOfferEggs(data.eggs);
        if (eggsError) return fail(eggsError);

        // Les références sont contrôlées AVANT l'INSERT, comme les eggs juste
        // au-dessus : une catégorie ou une localisation inexistante doit produire
        // un message, pas une violation de clé étrangère en cours d'écriture.
        const referenceError = await validateOfferReferences(data);
        if (referenceError) return fail(referenceError);

        // L'offre, ses localisations et ses eggs formaient trois écritures
        // indépendantes : si l'une des deux dernières échouait, l'offre restait
        // en base, à moitié configurée et visible dans la liste, alors que
        // l'admin n'avait vu qu'une 500. Tout est désormais atomique.
        const client = await pool.connect();
        try {
            await client.query("BEGIN");

            const offerResult = await client.query(
                // `currency` est écrit explicitement. Sans lui, l'INSERT
                // retombait sur le défaut de colonne — resté à 'CHF' sur toute
                // base créée avant le passage à l'EUR. L'offre naissait alors
                // dans une devise que personne n'avait choisie, et c'est elle
                // que Stripe encaissait.
                `INSERT INTO offers (
                    slug, name, category_id, price, currency, vcpu, ram_gb, storage_gb, bandwidth, features, featured, active, order_index,
                    pterodactyl_nest_id, pterodactyl_egg_id, pterodactyl_location_id,
                    memory_mb, cpu_limit, disk_mb, swap_mb, io, databases, backups, allocations
                 ) VALUES ($1, $2, $3, $4, $24, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
                 RETURNING id`,
                [
                    data.slug, data.name, data.category_id, data.price,
                    data.vcpu, data.ram_gb, data.storage_gb, data.bandwidth,
                    data.features, data.featured, data.active, data.order_index,
                    data.pterodactyl_nest_id, data.pterodactyl_egg_id, data.pterodactyl_location_id,
                    data.memory_mb, data.cpu_limit, data.disk_mb, data.swap_mb, data.io, data.databases, data.backups, data.allocations,
                    await getCurrency(),
                ]
            );

            const offerId = offerResult.rows[0].id;
            for (const locationId of data.locationIds) {
                await client.query(
                    "INSERT INTO offer_locations (offer_id, location_id) VALUES ($1, $2)",
                    [offerId, locationId]
                );
            }
            await saveOfferEggs(client, offerId, data.eggs);

            await client.query("COMMIT");
            req.session.flash = { type: "success", message: "Offre créée." };
            res.redirect("/admin/offers");
        } catch (err) {
            await client.query("ROLLBACK").catch(() => {});
            if (err.code === "23505") return fail("Ce slug est déjà utilisé.");
            if (err.code === "23503") return fail("Une référence sélectionnée (catégorie ou localisation) n'existe plus.");
            next(err);
        } finally {
            client.release();
        }
    }
);

// POST /admin/offers/:id
router.post(
    "/offers/:id",
    [
        param("id").isInt({ min: 1 }).withMessage("Identifiant invalide."),
        ...offerCommonValidators,
    ],
    async (req, res, next) => {
        const errors = validationResult(req);

        // Un identifiant non numérique doit sortir avant tout accès à la base :
        // loadFormData interroge offer_locations avec cet identifiant et
        // reproduirait la 500 qu'on cherche à supprimer.
        const idError = errors.array().find((e) => e.path === "id" || e.param === "id");
        if (idError) {
            req.session.flash = { type: "error", message: idError.msg };
            return res.redirect("/admin/offers");
        }

        const id = parseInt(req.params.id, 10);
        const loadFormData = async () => {
            const [categories, locations, selectedLocations] = await Promise.all([
                query("SELECT * FROM categories WHERE active = true ORDER BY order_index, name"),
                query("SELECT * FROM locations WHERE active = true ORDER BY order_index, name"),
                query("SELECT location_id FROM offer_locations WHERE offer_id = $1", [id]),
            ]);
            return {
                categories: categories.rows,
                locations: locations.rows,
                selected_location_ids: selectedLocations.rows.map((row) => row.location_id),
            };
        };

        const fail = async (message, eggs) => {
            const formData = await loadFormData();
            return res.status(400).render("admin/offer-form", {
                title: "Modifier offre - Admin",
                active: "offers",
                offer: { id },
                error: message,
                values: req.body,
                eggs: eggs || parseOfferEggs(req.body),
                ...formData,
            });
        };

        if (!errors.isEmpty()) return fail(errors.array()[0].msg);

        try {
            const existing = await query("SELECT slug FROM offers WHERE id = $1", [id]);
            if (existing.rows.length === 0) {
                req.session.flash = { type: "error", message: "Offre introuvable." };
                return res.redirect("/admin/offers");
            }

            const data = parseOfferBody(req.body, existing.rows[0].slug);

            const eggsError = validateOfferEggs(data.eggs);
            if (eggsError) return fail(eggsError, data.eggs);

            const referenceError = await validateOfferReferences(data);
            if (referenceError) return fail(referenceError, data.eggs);

            // Même défaut qu'à la création, en pire : le DELETE des
            // offer_locations était déjà validé quand l'INSERT suivant échouait,
            // l'offre se retrouvait donc sans aucune localisation. Transaction.
            const client = await pool.connect();
            try {
                await client.query("BEGIN");

                await client.query(
                    // currency réaligné sur la boutique à chaque
                    // enregistrement : une offre importée ou créée avant la
                    // correction se remet d'aplomb dès qu'on l'ouvre.
                    `UPDATE offers SET name=$1, category_id=$2, price=$3, vcpu=$4, ram_gb=$5, storage_gb=$6,
                     bandwidth=$7, features=$8, featured=$9, active=$10, order_index=$11,
                     pterodactyl_nest_id=$12, pterodactyl_egg_id=$13, pterodactyl_location_id=$14,
                     memory_mb=$15, cpu_limit=$16, disk_mb=$17, swap_mb=$18, io=$19, databases=$20, backups=$21, allocations=$22,
                     currency=$24
                     WHERE id=$23`,
                    [
                        data.name, data.category_id, data.price,
                        data.vcpu, data.ram_gb, data.storage_gb, data.bandwidth,
                        data.features, data.featured, data.active, data.order_index,
                        data.pterodactyl_nest_id, data.pterodactyl_egg_id, data.pterodactyl_location_id,
                        data.memory_mb, data.cpu_limit, data.disk_mb, data.swap_mb, data.io, data.databases, data.backups, data.allocations,
                        id,
                        await getCurrency(),
                    ]
                );

                await client.query("DELETE FROM offer_locations WHERE offer_id = $1", [id]);
                for (const locationId of data.locationIds) {
                    await client.query(
                        "INSERT INTO offer_locations (offer_id, location_id) VALUES ($1, $2)",
                        [id, locationId]
                    );
                }
                await saveOfferEggs(client, id, data.eggs);

                await client.query("COMMIT");
            } catch (err) {
                await client.query("ROLLBACK").catch(() => {});
                if (err.code === "23503") return fail("Une référence sélectionnée (catégorie ou localisation) n'existe plus.", data.eggs);
                throw err;
            } finally {
                client.release();
            }

            req.session.flash = { type: "success", message: "Offre mise à jour." };
            res.redirect("/admin/offers");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/offers/:id/delete
router.post("/offers/:id/delete", ...validateId("/admin/offers", "Offre introuvable."), async (req, res, next) => {
    try {
        const id = parseInt(req.params.id, 10);
        const existing = await query("SELECT slug FROM offers WHERE id = $1", [id]);
        if (existing.rows.length === 0) {
            req.session.flash = { type: "error", message: "Offre introuvable." };
            return res.redirect("/admin/offers");
        }

        // servers.offer_slug est un varchar sans clé étrangère : rien n'empêchait
        // de supprimer une offre encore utilisée. La suppression réussissait en
        // silence, les serveurs concernés perdaient leur prix (jointure à vide)
        // et le MRR du tableau de bord baissait sans explication.
        const used = await query(
            "SELECT COUNT(*)::int AS count FROM servers WHERE offer_slug = $1",
            [existing.rows[0].slug]
        );
        if (used.rows[0].count > 0) {
            const n = used.rows[0].count;
            req.session.flash = {
                type: "error",
                message: `Impossible de supprimer cette offre : elle est utilisée par ${n} serveur${n > 1 ? "s" : ""}. `
                    + "Migre ou supprime ces serveurs d'abord, ou désactive simplement l'offre pour la retirer de la boutique.",
            };
            return res.redirect("/admin/offers");
        }

        const result = await query("DELETE FROM offers WHERE id = $1", [id]);
        req.session.flash = deletionFlash(result.rowCount, "Offre supprimée.", "Offre introuvable.");
        res.redirect("/admin/offers");
    } catch (err) {
        next(err);
    }
});

// ---------------------- OFFER OPTIONS ----------------------

// GET /admin/options
router.get("/options", async (req, res, next) => {
    try {
        const result = await query(`
            SELECT oo.*, c.name AS category_name, c.slug AS category_slug
            FROM offer_options oo
            JOIN categories c ON c.id = oo.category_id
            ORDER BY c.order_index, c.name, oo.order_index, oo.id
        `);
        res.render("admin/options", {
            title: "Options - Admin",
            active: "options",
            options: result.rows,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// GET /admin/options/new
router.get("/options/new", async (req, res, next) => {
    try {
        const categories = await query("SELECT id, name, slug FROM categories ORDER BY order_index, name");
        res.render("admin/option-form", {
            title: "Nouvelle option - Admin",
            active: "options",
            option: null,
            error: null,
            values: { category_id: req.query.category_id || "" },
            categories: categories.rows,
        });
    } catch (err) {
        next(err);
    }
});

// GET /admin/options/:id/edit
router.get("/options/:id/edit", ...validateId("/admin/options", "Option introuvable."), async (req, res, next) => {
    try {
        const [optionResult, categories] = await Promise.all([
            query("SELECT * FROM offer_options WHERE id = $1", [parseInt(req.params.id, 10)]),
            query("SELECT id, name, slug FROM categories ORDER BY order_index, name"),
        ]);
        if (optionResult.rows.length === 0) {
            req.session.flash = { type: "error", message: "Option introuvable." };
            return res.redirect("/admin/options");
        }
        res.render("admin/option-form", {
            title: "Modifier option - Admin",
            active: "options",
            option: optionResult.rows[0],
            error: null,
            values: optionResult.rows[0],
            categories: categories.rows,
        });
    } catch (err) {
        next(err);
    }
});

const OPTION_RESOURCE_TYPES = ["ram", "storage", "cpu", "backup", "database"];

// Validateurs communs à la création et à la modification d'une option.
const optionCommonValidators = [
    body("category_id").isInt({ min: 1 }).withMessage("Une catégorie est requise."),
    body("name").trim().notEmpty().withMessage("Le nom est requis.")
        .isLength({ max: MAXLEN.offer_options.name }).withMessage(tooLong("Le nom", MAXLEN.offer_options.name)),
    body("price_per_unit").isFloat({ min: 0, max: 1000000 }).withMessage("Prix par unité invalide."),
    body("resource_type").isIn(OPTION_RESOURCE_TYPES).withMessage("Type de ressource invalide."),
    body("min_value").isInt({ min: 0, max: 1000000 }).withMessage("Valeur minimale invalide."),
    body("max_value").isInt({ min: 0, max: 1000000 }).withMessage("Valeur maximale invalide.")
        // Sans ce contrôle, parseOptionBody remontait silencieusement le max au
        // niveau du min : l'admin croyait borner à [8 ; 2] et obtenait [8 ; 8],
        // sans le moindre avertissement.
        .custom((value, { req }) => {
            if (parseInt(value, 10) < parseInt(req.body.min_value, 10)) {
                throw new Error("La valeur maximale doit être supérieure ou égale à la valeur minimale.");
            }
            return true;
        }),
    body("step_value").isInt({ min: 1, max: 1000000 }).withMessage("Pas invalide."),
    body("order_index").optional({ checkFalsy: true }).isInt({ min: 0, max: 100000 })
        .withMessage("L'ordre d'affichage doit être un entier positif."),
];

// La catégorie n'était vérifiée que par isInt() : un identifiant inexistant
// passait la validation et se heurtait à la clé étrangère, donc une 500.
async function categoryExists(categoryId) {
    const result = await query("SELECT id FROM categories WHERE id = $1", [categoryId]);
    return result.rows.length > 0;
}

function parseOptionBody(body) {
    const resourceType = OPTION_RESOURCE_TYPES.includes(body.resource_type) ? body.resource_type : "ram";
    const minValue = Math.max(parseInt(body.min_value, 10) || 0, 0);
    const maxValue = Math.max(parseInt(body.max_value, 10) || 0, minValue);
    return {
        category_id: parseInt(body.category_id, 10) || null,
        name: body.name.trim(),
        description: body.description ? body.description.trim() : "",
        resource_type: resourceType,
        min_value: minValue,
        max_value: maxValue,
        step_value: Math.max(parseInt(body.step_value, 10) || 1, 1),
        price_per_unit: Math.max(parseFloat(body.price_per_unit) || 0, 0),
        order_index: parseInt(body.order_index, 10) || 0,
        active: !!body.active,
    };
}

// POST /admin/options
router.post(
    "/options",
    optionCommonValidators,
    async (req, res, next) => {
        const errors = validationResult(req);
        const loadCategories = async () => (await query("SELECT id, name, slug FROM categories ORDER BY order_index, name")).rows;
        const fail = async (message) => res.status(400).render("admin/option-form", {
            title: "Nouvelle option - Admin",
            active: "options",
            option: null,
            error: message,
            values: req.body,
            categories: await loadCategories(),
        });

        if (!errors.isEmpty()) return fail(errors.array()[0].msg);

        const data = parseOptionBody(req.body);
        try {
            if (!(await categoryExists(data.category_id))) {
                return fail("La catégorie sélectionnée n'existe pas.");
            }
            await query(
                `INSERT INTO offer_options (category_id, name, description, resource_type, min_value, max_value, step_value, price_per_unit, active, order_index)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
                [data.category_id, data.name, data.description, data.resource_type, data.min_value, data.max_value, data.step_value, data.price_per_unit, data.active, data.order_index]
            );
            req.session.flash = { type: "success", message: "Option créée." };
            res.redirect("/admin/options");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/options/:id
router.post(
    "/options/:id",
    [
        param("id").isInt({ min: 1 }).withMessage("Identifiant invalide."),
        ...optionCommonValidators,
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        const idError = errors.array().find((e) => e.path === "id" || e.param === "id");
        if (idError) {
            req.session.flash = { type: "error", message: idError.msg };
            return res.redirect("/admin/options");
        }

        const id = parseInt(req.params.id, 10);
        const loadCategories = async () => (await query("SELECT id, name, slug FROM categories ORDER BY order_index, name")).rows;
        const fail = async (message) => res.status(400).render("admin/option-form", {
            title: "Modifier option - Admin",
            active: "options",
            option: { id },
            error: message,
            values: req.body,
            categories: await loadCategories(),
        });

        if (!errors.isEmpty()) return fail(errors.array()[0].msg);

        const data = parseOptionBody(req.body);
        try {
            if (!(await categoryExists(data.category_id))) {
                return fail("La catégorie sélectionnée n'existe pas.");
            }
            const result = await query(
                `UPDATE offer_options SET category_id=$1, name=$2, description=$3, resource_type=$4, min_value=$5, max_value=$6, step_value=$7, price_per_unit=$8, active=$9, order_index=$10
                 WHERE id=$11`,
                [data.category_id, data.name, data.description, data.resource_type, data.min_value, data.max_value, data.step_value, data.price_per_unit, data.active, data.order_index, id]
            );
            if (result.rowCount === 0) {
                req.session.flash = { type: "error", message: "Option introuvable." };
                return res.redirect("/admin/options");
            }
            req.session.flash = { type: "success", message: "Option mise à jour." };
            res.redirect("/admin/options");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/options/:id/delete
router.post("/options/:id/delete", ...validateId("/admin/options", "Option introuvable."), async (req, res, next) => {
    try {
        const result = await query("DELETE FROM offer_options WHERE id = $1", [parseInt(req.params.id, 10)]);
        req.session.flash = deletionFlash(result.rowCount, "Option supprimée.", "Option introuvable.");
        res.redirect("/admin/options");
    } catch (err) {
        next(err);
    }
});

// ---------------------- LOCATIONS ----------------------

// GET /admin/locations
router.get("/locations", async (req, res, next) => {
    try {
        const result = await query("SELECT * FROM locations ORDER BY order_index, name");
        res.render("admin/locations", {
            title: "Localisations - Admin",
            active: "locations",
            locations: result.rows,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// GET /admin/locations/new
router.get("/locations/new", (req, res) => {
    res.render("admin/location-form", {
        title: "Nouvelle localisation - Admin",
        active: "locations",
        location: null,
        error: null,
        values: {},
    });
});

// GET /admin/locations/:id/edit
router.get("/locations/:id/edit", ...validateId("/admin/locations", "Localisation introuvable."), async (req, res, next) => {
    try {
        const result = await query("SELECT * FROM locations WHERE id = $1", [parseInt(req.params.id, 10)]);
        if (result.rows.length === 0) {
            req.session.flash = { type: "error", message: "Localisation introuvable." };
            return res.redirect("/admin/locations");
        }
        const location = result.rows[0];
        res.render("admin/location-form", {
            title: "Modifier localisation - Admin",
            active: "locations",
            location,
            error: null,
            values: location,
        });
    } catch (err) {
        next(err);
    }
});

// Champs texte communs aux deux formulaires de localisation.
const locationTextValidators = [
    body("name").trim().notEmpty().withMessage("Le nom est requis.")
        .isLength({ max: MAXLEN.locations.name }).withMessage(tooLong("Le nom", MAXLEN.locations.name)),
    body("description").optional({ checkFalsy: true }).trim()
        .isLength({ max: MAXLEN.locations.description }).withMessage(tooLong("La description", MAXLEN.locations.description)),
    body("flag").optional({ checkFalsy: true }).trim()
        .isLength({ max: MAXLEN.locations.flag }).withMessage(tooLong("Le drapeau", MAXLEN.locations.flag)),
    body("pterodactyl_location_id").optional({ checkFalsy: true }).isInt({ min: 0 })
        .withMessage("L'identifiant Pterodactyl doit être un entier positif."),
    body("order_index").optional({ checkFalsy: true }).isInt({ min: 0, max: 100000 })
        .withMessage("L'ordre d'affichage doit être un entier positif."),
];

function parseLocationBody(body) {
    return {
        // `code` n'est saisissable qu'à la création : le formulaire de
        // modification le renvoie en lecture seule et l'UPDATE ne le touche pas.
        // L'accès direct `body.code.trim()` levait donc un TypeError non
        // rattrapé — hors du try/catch de la route — dès qu'un POST arrivait
        // sans ce champ, ce qui terminait le processus Node entier.
        code: body.code ? body.code.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-") : "",
        name: body.name ? body.name.trim() : "",
        description: body.description ? body.description.trim() : "",
        flag: body.flag ? body.flag.trim() : "",
        pterodactyl_location_id: parseInt(body.pterodactyl_location_id, 10) || null,
        order_index: parseInt(body.order_index, 10) || 0,
        active: !!body.active,
    };
}

// POST /admin/locations
router.post(
    "/locations",
    [
        body("code").trim().notEmpty().withMessage("Le code est requis.")
            .isLength({ max: MAXLEN.locations.code }).withMessage(tooLong("Le code", MAXLEN.locations.code)),
        ...locationTextValidators,
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).render("admin/location-form", {
                title: "Nouvelle localisation - Admin",
                active: "locations",
                location: null,
                error: errors.array()[0].msg,
                values: req.body,
            });
        }

        const data = parseLocationBody(req.body);
        try {
            await query(
                `INSERT INTO locations (code, name, description, flag, pterodactyl_location_id, active, order_index)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [data.code, data.name, data.description, data.flag, data.pterodactyl_location_id, data.active, data.order_index]
            );
            req.session.flash = { type: "success", message: "Localisation créée." };
            res.redirect("/admin/locations");
        } catch (err) {
            if (err.code === "23505") {
                return res.status(400).render("admin/location-form", {
                    title: "Nouvelle localisation - Admin",
                    active: "locations",
                    location: null,
                    error: "Ce code est déjà utilisé.",
                    values: req.body,
                });
            }
            next(err);
        }
    }
);

// POST /admin/locations/:id
router.post(
    "/locations/:id",
    [
        param("id").isInt({ min: 1 }).withMessage("Identifiant invalide."),
        ...locationTextValidators,
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        const idError = errors.array().find((e) => e.path === "id" || e.param === "id");
        if (idError) {
            req.session.flash = { type: "error", message: idError.msg };
            return res.redirect("/admin/locations");
        }

        const id = parseInt(req.params.id, 10);
        if (!errors.isEmpty()) {
            return res.status(400).render("admin/location-form", {
                title: "Modifier localisation - Admin",
                active: "locations",
                location: { id },
                error: errors.array()[0].msg,
                values: req.body,
            });
        }

        const data = parseLocationBody(req.body);
        try {
            const result = await query(
                `UPDATE locations SET name=$1, description=$2, flag=$3, pterodactyl_location_id=$4, active=$5, order_index=$6 WHERE id=$7`,
                [data.name, data.description, data.flag, data.pterodactyl_location_id, data.active, data.order_index, id]
            );
            if (result.rowCount === 0) {
                req.session.flash = { type: "error", message: "Localisation introuvable." };
                return res.redirect("/admin/locations");
            }
            req.session.flash = { type: "success", message: "Localisation mise à jour." };
            res.redirect("/admin/locations");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/locations/:id/delete
router.post("/locations/:id/delete", ...validateId("/admin/locations", "Localisation introuvable."), async (req, res, next) => {
    try {
        const id = parseInt(req.params.id, 10);

        // servers.location_id référence locations(id) sans ON DELETE : la base
        // refusait la suppression par une violation de contrainte, que
        // l'application laissait remonter en 500. On teste avant pour répondre.
        const used = await query("SELECT COUNT(*)::int AS count FROM servers WHERE location_id = $1", [id]);
        if (used.rows[0].count > 0) {
            const n = used.rows[0].count;
            req.session.flash = {
                type: "error",
                message: `Impossible de supprimer cette localisation : elle est utilisée par ${n} serveur${n > 1 ? "s" : ""}. `
                    + "Déplace ou supprime ces serveurs d'abord, ou désactive simplement la localisation.",
            };
            return res.redirect("/admin/locations");
        }

        const result = await query("DELETE FROM locations WHERE id = $1", [id]);
        req.session.flash = deletionFlash(result.rowCount, "Localisation supprimée.", "Localisation introuvable.");
        res.redirect("/admin/locations");
    } catch (err) {
        next(err);
    }
});

// ---------------------- CATEGORIES ----------------------

// GET /admin/categories
router.get("/categories", async (req, res, next) => {
    try {
        const result = await query("SELECT * FROM categories ORDER BY order_index, name");
        res.render("admin/categories", {
            title: "Catégories - Admin",
            active: "categories",
            categories: result.rows,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// GET /admin/categories/new
router.get("/categories/new", (req, res) => {
    res.render("admin/category-form", {
        title: "Nouvelle catégorie - Admin",
        active: "categories",
        category: null,
        error: null,
        values: {},
    });
});

// GET /admin/categories/:id/edit
router.get("/categories/:id/edit", ...validateId("/admin/categories", "Catégorie introuvable."), async (req, res, next) => {
    try {
        const result = await query("SELECT * FROM categories WHERE id = $1", [parseInt(req.params.id, 10)]);
        if (result.rows.length === 0) {
            req.session.flash = { type: "error", message: "Catégorie introuvable." };
            return res.redirect("/admin/categories");
        }
        const category = result.rows[0];
        res.render("admin/category-form", {
            title: "Modifier catégorie - Admin",
            active: "categories",
            category,
            error: null,
            values: category,
        });
    } catch (err) {
        next(err);
    }
});

// Champs texte communs aux deux formulaires de catégorie.
const categoryTextValidators = [
    body("name").trim().notEmpty().withMessage("Le nom est requis.")
        .isLength({ max: MAXLEN.categories.name }).withMessage(tooLong("Le nom", MAXLEN.categories.name)),
    body("icon").optional({ checkFalsy: true }).trim()
        .isLength({ max: MAXLEN.categories.icon }).withMessage(tooLong("L'icône", MAXLEN.categories.icon)),
    body("order_index").optional({ checkFalsy: true }).isInt({ min: 0, max: 100000 })
        .withMessage("L'ordre d'affichage doit être un entier positif."),
];

function parseCategoryBody(body, existingSlug = null) {
    return {
        slug: existingSlug || (body.slug ? body.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-") : ""),
        name: body.name.trim(),
        description: body.description ? body.description.trim() : "",
        icon: body.icon ? body.icon.trim() : "",
        order_index: parseInt(body.order_index, 10) || 0,
        active: !!body.active,
    };
}

// POST /admin/categories
router.post(
    "/categories",
    [
        body("slug").trim().notEmpty().withMessage("Le slug est requis.")
            .isLength({ max: MAXLEN.categories.slug }).withMessage(tooLong("Le slug", MAXLEN.categories.slug)),
        ...categoryTextValidators,
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).render("admin/category-form", {
                title: "Nouvelle catégorie - Admin",
                active: "categories",
                category: null,
                error: errors.array()[0].msg,
                values: req.body,
            });
        }

        const data = parseCategoryBody(req.body);
        try {
            await query(
                `INSERT INTO categories (slug, name, description, icon, active, order_index)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [data.slug, data.name, data.description, data.icon, data.active, data.order_index]
            );
            req.session.flash = { type: "success", message: "Catégorie créée." };
            res.redirect("/admin/categories");
        } catch (err) {
            if (err.code === "23505") {
                return res.status(400).render("admin/category-form", {
                    title: "Nouvelle catégorie - Admin",
                    active: "categories",
                    category: null,
                    error: "Ce slug est déjà utilisé.",
                    values: req.body,
                });
            }
            next(err);
        }
    }
);

// POST /admin/categories/:id
router.post(
    "/categories/:id",
    [
        param("id").isInt({ min: 1 }).withMessage("Identifiant invalide."),
        ...categoryTextValidators,
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        const idError = errors.array().find((e) => e.path === "id" || e.param === "id");
        if (idError) {
            req.session.flash = { type: "error", message: idError.msg };
            return res.redirect("/admin/categories");
        }

        const id = parseInt(req.params.id, 10);
        if (!errors.isEmpty()) {
            return res.status(400).render("admin/category-form", {
                title: "Modifier catégorie - Admin",
                active: "categories",
                category: { id },
                error: errors.array()[0].msg,
                values: req.body,
            });
        }

        try {
            const existing = await query("SELECT slug FROM categories WHERE id = $1", [id]);
            if (existing.rows.length === 0) {
                req.session.flash = { type: "error", message: "Catégorie introuvable." };
                return res.redirect("/admin/categories");
            }

            const data = parseCategoryBody(req.body, existing.rows[0].slug);
            await query(
                `UPDATE categories SET name=$1, description=$2, icon=$3, active=$4, order_index=$5 WHERE id=$6`,
                [data.name, data.description, data.icon, data.active, data.order_index, id]
            );
            req.session.flash = { type: "success", message: "Catégorie mise à jour." };
            res.redirect("/admin/categories");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/categories/:id/delete
router.post("/categories/:id/delete", ...validateId("/admin/categories", "Catégorie introuvable."), async (req, res, next) => {
    try {
        const id = parseInt(req.params.id, 10);

        // Deux dépendances, deux comportements de base différents, un seul
        // message clair attendu côté admin :
        //  - offers.category_id est ON DELETE RESTRICT : la base refusait par une
        //    violation de contrainte, remontée telle quelle en 500 ;
        //  - offer_options.category_id est ON DELETE CASCADE : la suppression
        //    passait, mais emportait silencieusement toutes les options tarifaires
        //    de la catégorie. On la refuse aussi, cette perte est invisible.
        const [offers, options] = await Promise.all([
            query("SELECT COUNT(*)::int AS count FROM offers WHERE category_id = $1", [id]),
            query("SELECT COUNT(*)::int AS count FROM offer_options WHERE category_id = $1", [id]),
        ]);
        const usedBy = [];
        if (offers.rows[0].count > 0) usedBy.push(`${offers.rows[0].count} offre${offers.rows[0].count > 1 ? "s" : ""}`);
        if (options.rows[0].count > 0) usedBy.push(`${options.rows[0].count} option${options.rows[0].count > 1 ? "s" : ""}`);
        if (usedBy.length > 0) {
            req.session.flash = {
                type: "error",
                message: `Impossible de supprimer cette catégorie : elle est utilisée par ${usedBy.join(" et ")}. `
                    + "Déplace ou supprime ces éléments d'abord, ou désactive simplement la catégorie.",
            };
            return res.redirect("/admin/categories");
        }

        const result = await query("DELETE FROM categories WHERE id = $1", [id]);
        req.session.flash = deletionFlash(result.rowCount, "Catégorie supprimée.", "Catégorie introuvable.");
        res.redirect("/admin/categories");
    } catch (err) {
        next(err);
    }
});

// ---------------------- CONTENT ----------------------

// GET /admin/content
router.get("/content", async (req, res, next) => {
    try {
        const blocks = await getContentBlocks();
        res.render("admin/content", {
            title: "Contenu - Admin",
            active: "content",
            blocks,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// POST /admin/content
router.post("/content", async (req, res, next) => {
    try {
        // Deux jeux de champs : `content[clé]` pour le français (source de
        // vérité) et `content_en[clé]` pour l'anglais. Les clés absentes du
        // formulaire ne sont pas touchées.
        const updates = req.body.content || {};
        const updatesEn = req.body.content_en || {};
        for (const [key, value] of Object.entries(updates)) {
            await query(
                "UPDATE content_blocks SET value = $1, updated_at = NOW() WHERE key = $2",
                [value, key]
            );
        }
        for (const [key, value] of Object.entries(updatesEn)) {
            // Champ anglais vidé = pas de traduction : on écrit NULL pour que
            // l'affichage retombe explicitement sur le français.
            const trimmed = typeof value === "string" ? value.trim() : "";
            await query(
                "UPDATE content_blocks SET value_en = $1, updated_at = NOW() WHERE key = $2",
                [trimmed === "" ? null : value, key]
            );
        }
        req.session.flash = { type: "success", message: "Contenu mis à jour." };
        res.redirect("/admin/content");
    } catch (err) {
        next(err);
    }
});

// ---------------------- INVOICES ----------------------

// GET /admin/invoices
//
// Paginé : getAllInvoices() chargeait la totalité de la table à chaque
// affichage et rendait une page unique. Passé quelques centaines de factures,
// la page devenait inexploitable — et illisible bien avant.
const INVOICES_PER_PAGE = 25;

// Reconstruit l'URL de la liste à partir des seuls paramètres connus. Le chemin
// est en dur : une action qui « revient à la liste » ne peut donc pas être
// détournée vers un domaine tiers, quoi qu'on lui passe.
function invoiceListUrl(source = {}) {
    const params = new URLSearchParams();
    ["vue", "tri", "q", "page"].forEach((key) => {
        if (source[key]) params.set(key, String(source[key]).slice(0, 100));
    });
    const qs = params.toString();
    return qs ? `/admin/invoices?${qs}` : "/admin/invoices";
}

// Après une action de masse, on rend l'admin là où il était. Le formulaire
// poste `retour=liste` et les filtres courants ; tout le reste ramène sur la
// fiche, comme avant.
function invoiceReturnUrl(req) {
    if (req.body && req.body.retour === "liste") return invoiceListUrl(req.body);
    return `/admin/invoices/${encodeURIComponent(req.params.id)}`;
}

router.get("/invoices", async (req, res, next) => {
    try {
        const view = resolveInvoiceView(req.query.vue, ["a-payer", "en-retard", "payees", "annulees", "toutes"]);
        const sort = resolveInvoiceSort(req.query.tri);
        const search = (req.query.q || "").trim().slice(0, 100);
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);

        const [list, summary] = await Promise.all([
            searchInvoices({
                view,
                search,
                sort,
                limit: INVOICES_PER_PAGE,
                offset: (page - 1) * INVOICES_PER_PAGE,
            }),
            invoiceSummary({ search }),
        ]);

        const pageCount = Math.max(1, Math.ceil(list.total / INVOICES_PER_PAGE));

        // Page hors bornes (suppression, filtre changé à la main) : on ramène
        // sur la dernière page réelle plutôt que d'afficher un tableau vide.
        if (page > pageCount) {
            return res.redirect(invoiceListUrl({ vue: view, tri: sort, q: search, page: pageCount }));
        }

        res.render("admin/invoices", {
            title: "Factures - Admin",
            active: "invoices",
            invoices: list.rows,
            total: list.total,
            views: INVOICE_VIEWS,
            sorts: INVOICE_SORTS,
            viewKey: view,
            sortKey: sort,
            search,
            page,
            pageCount,
            counts: summary.counts,
            amounts: summary.amounts,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// GET /admin/invoices/new
router.get("/invoices/new", async (req, res, next) => {
    try {
        const usersResult = await query(
            "SELECT id, name, email FROM users WHERE role = 'client' AND active = true ORDER BY name"
        );
        const dueDate = new Date();
        dueDate.setDate(dueDate.getDate() + 14);
        res.render("admin/invoice-form", {
            title: "Nouvelle facture - Admin",
            active: "invoices",
            clients: usersResult.rows,
            error: null,
            values: {
                user_id: req.query.user_id || "",
                // « CHF » était codé en dur alors que la plateforme peut tourner
                // en EUR : l'admin qui validait le formulaire tel quel émettait
                // une facture en CHF au milieu de factures EUR, PDF compris.
                currency: await getCurrency(),
                // toISOString() convertit en UTC : passé 22 h en heure d'été
                // suisse, l'échéance pré-remplie reculait d'un jour. Même
                // classe de bug que la dérive des dates de code promo. On
                // décale du fuseau local avant de tronquer.
                due_date: new Date(dueDate.getTime() - dueDate.getTimezoneOffset() * 60000)
                    .toISOString()
                    .slice(0, 10),
            },
        });
    } catch (err) {
        next(err);
    }
});

// Devises acceptées sur une facture manuelle : la paire gérée par la
// plateforme, plus la devise configurée si elle en sort.
const BASE_INVOICE_CURRENCIES = ["EUR", "CHF"];
async function allowedInvoiceCurrencies() {
    let configured = "";
    try {
        configured = (await getCurrency() || "").toUpperCase();
    } catch (err) {
        configured = "";
    }
    return /^[A-Z]{3}$/.test(configured) && !BASE_INVOICE_CURRENCIES.includes(configured)
        ? [...BASE_INVOICE_CURRENCIES, configured]
        : BASE_INVOICE_CURRENCIES;
}

function parseInvoiceItems(text, currency) {
    if (!text) return [];
    return text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            const separatorIndex = line.lastIndexOf(":");
            if (separatorIndex === -1) {
                return { type: "custom", name: line, price: 0, currency };
            }
            const name = line.slice(0, separatorIndex).trim();
            const price = parseFloat(line.slice(separatorIndex + 1).trim().replace(",", "."));
            return {
                type: "custom",
                name: name || line,
                price: Number.isNaN(price) ? 0 : price,
                currency,
            };
        });
}

// POST /admin/invoices
router.post(
    "/invoices",
    [
        body("user_id").isInt({ min: 1 }).withMessage("Un client est requis."),
        body("description").trim().notEmpty().withMessage("La description est requise."),
        body("amount").isFloat({ min: 0.01 }).withMessage("Le montant doit être supérieur à 0."),
        // isLength({min:3,max:3}) acceptait « 123 » ou « zz9 ». Le PDF filtre les
        // caractères non alphabétiques et affichait alors « 10.00 ZZ » : la devise
        // imprimée ne correspondait plus à celle enregistrée.
        body("currency").trim().toUpperCase()
            .matches(/^[A-Z]{3}$/).withMessage("Devise invalide : trois lettres attendues (ex. EUR).")
            .bail()
            // Liste blanche courte, élargie à la devise configurée de la
            // plateforme pour ne pas refuser le formulaire pré-rempli si elle
            // sort de la paire EUR/CHF.
            .custom(async (value) => {
                const allowed = await allowedInvoiceCurrencies();
                if (!allowed.includes(value)) {
                    throw new Error(`Devise non gérée. Devises acceptées : ${allowed.join(", ")}.`);
                }
                return true;
            }),
        body("due_date").optional({ checkFalsy: true }).isISO8601().withMessage("Date d'échéance invalide."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        const loadClients = async () =>
            (await query("SELECT id, name, email FROM users WHERE role = 'client' AND active = true ORDER BY name")).rows;

        if (!errors.isEmpty()) {
            return res.status(400).render("admin/invoice-form", {
                title: "Nouvelle facture - Admin",
                active: "invoices",
                clients: await loadClients(),
                error: errors.array()[0].msg,
                values: req.body,
            });
        }

        const userId = parseInt(req.body.user_id, 10);
        const amount = Math.round(parseFloat(req.body.amount) * 100) / 100;
        const currency = req.body.currency.trim().toUpperCase();
        const description = req.body.description.trim();

        try {
            const userResult = await query("SELECT id FROM users WHERE id = $1", [userId]);
            if (userResult.rows.length === 0) {
                return res.status(400).render("admin/invoice-form", {
                    title: "Nouvelle facture - Admin",
                    active: "invoices",
                    clients: await loadClients(),
                    error: "Client introuvable.",
                    values: req.body,
                });
            }

            let dueDays = 14;
            if (req.body.due_date) {
                const diff = new Date(req.body.due_date).getTime() - Date.now();
                dueDays = Math.max(1, Math.ceil(diff / (1000 * 60 * 60 * 24)));
            }

            const items = parseInvoiceItems(req.body.items, currency);

            const invoice = await createInvoice({
                userId,
                amount,
                currency,
                description,
                items,
                dueDays,
            });

            req.session.flash = { type: "success", message: `Facture ${invoice.invoice_number} créée.` };
            res.redirect(`/admin/invoices/${invoice.id}`);
        } catch (err) {
            next(err);
        }
    }
);

// GET /admin/invoices/:id
router.get(
    "/invoices/:id",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/invoices");
        }

        try {
            const invoice = await getInvoiceById(req.params.id);
            if (!invoice) {
                req.session.flash = { type: "error", message: "Facture introuvable." };
                return res.redirect("/admin/invoices");
            }
            res.render("admin/invoice", {
                title: `Facture ${invoice.invoice_number} - Admin`,
                active: "invoices",
                invoice,
                flash: res.locals.flash,
            });
            delete req.session.flash;
        } catch (err) {
            next(err);
        }
    }
);

// GET /admin/invoices/:id/pdf
router.get(
    "/invoices/:id/pdf",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/invoices");
        }

        try {
            const invoice = await getInvoiceById(req.params.id);
            if (!invoice) {
                req.session.flash = { type: "error", message: "Facture introuvable." };
                return res.redirect("/admin/invoices");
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

// POST /admin/invoices/:id/mark-paid
router.post(
    "/invoices/:id/mark-paid",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/invoices");
        }

        try {
            const invoice = await markInvoicePaid(req.params.id);
            // Facture de renouvellement : prolonge l'échéance du serveur facturé.
            const renewed = invoice ? await renewServerFromInvoice(invoice) : null;
            // Une facture de changement de gamme réglée par virement est
            // encaissée ici : sans cet appel, le client paierait sa montée en
            // gamme sans jamais l'obtenir.
            if (invoice) await applyPaidOfferChange(invoice);
            req.session.flash = {
                type: invoice ? "success" : "error",
                message: invoice
                    ? renewed
                        ? `Facture marquée comme payée. Échéance du serveur prolongée au ${new Date(renewed.expires_at).toLocaleDateString("fr-CH")}.`
                        : "Facture marquée comme payée."
                    : "Impossible de marquer cette facture comme payée.",
            };
            res.redirect(invoiceReturnUrl(req));
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/invoices/:id/cancel
router.post(
    "/invoices/:id/cancel",
    [param("id").isInt().withMessage("ID invalide.")],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/invoices");
        }

        try {
            const invoice = await cancelInvoice(req.params.id);
            req.session.flash = {
                type: invoice ? "success" : "error",
                message: invoice ? "Facture annulée." : "Impossible d'annuler cette facture.",
            };
            res.redirect(invoiceReturnUrl(req));
        } catch (err) {
            next(err);
        }
    }
);

// ---------------------- PROMO CODES ----------------------

// Parrains éligibles : n'importe quel compte actif. La liste sert au menu
// déroulant du formulaire de code promo.
async function loadSponsors() {
    const result = await query(
        "SELECT id, name, email FROM users WHERE active = true ORDER BY name, email"
    );
    return result.rows;
}

// GET /admin/promo-codes
router.get("/promo-codes", async (req, res, next) => {
    try {
        const result = await query(
            `SELECT p.*, u.name AS owner_name, u.email AS owner_email,
                    COALESCE((SELECT SUM(t.amount) FROM credit_transactions t
                               WHERE t.promo_code_id = p.id AND t.type = 'referral'), 0) AS earned
             FROM promo_codes p
             LEFT JOIN users u ON u.id = p.owner_user_id
             ORDER BY p.created_at DESC`
        );
        res.render("admin/promo-codes", {
            title: "Codes promo - Admin",
            active: "promo-codes",
            promoCodes: result.rows,
            flash: res.locals.flash,
        });
    } catch (err) {
        next(err);
    }
});

// GET /admin/promo-codes/new
router.get("/promo-codes/new", async (req, res, next) => {
    try {
        const [offers, sponsors] = await Promise.all([
            query("SELECT slug, name FROM offers ORDER BY order_index, name"),
            loadSponsors(),
        ]);
        res.render("admin/promo-code-form", {
            title: "Nouveau code promo - Admin",
            active: "promo-codes",
            promoCode: null,
            error: null,
            values: {},
            offers: offers.rows,
            sponsors,
        });
    } catch (err) {
        next(err);
    }
});

// GET /admin/promo-codes/:id/edit
router.get("/promo-codes/:id/edit", ...validateId("/admin/promo-codes", "Code promo introuvable."), async (req, res, next) => {
    try {
        const [codeResult, offers, sponsors] = await Promise.all([
            query("SELECT * FROM promo_codes WHERE id = $1", [parseInt(req.params.id, 10)]),
            query("SELECT slug, name FROM offers ORDER BY order_index, name"),
            loadSponsors(),
        ]);
        if (codeResult.rows.length === 0) {
            req.session.flash = { type: "error", message: "Code promo introuvable." };
            return res.redirect("/admin/promo-codes");
        }
        res.render("admin/promo-code-form", {
            title: "Modifier code promo - Admin",
            active: "promo-codes",
            promoCode: codeResult.rows[0],
            error: null,
            values: codeResult.rows[0],
            offers: offers.rows,
            sponsors,
        });
    } catch (err) {
        next(err);
    }
});

// Validateurs communs aux deux formulaires de code promo. `code` n'y figure pas :
// il n'est saisissable qu'à la création (la modification reprend l'existant).
const promoCodeCommonValidators = [
    body("discount_type").isIn(["percent", "fixed"]).withMessage("Type de réduction invalide."),
    body("discount_value").isFloat({ min: 0.01, max: 1000000 }).withMessage("Valeur de réduction invalide."),
    body("max_uses").optional({ checkFalsy: true }).isInt({ min: 1, max: 1000000 })
        .withMessage("Le nombre maximum d'utilisations doit être un entier positif."),
    body("applicable_offer_slug").optional({ checkFalsy: true }).trim()
        .isLength({ max: MAXLEN.promo_codes.applicable_offer_slug })
        .withMessage(tooLong("L'offre applicable", MAXLEN.promo_codes.applicable_offer_slug)),
    body("owner_user_id").optional({ checkFalsy: true }).isInt({ min: 1 }).withMessage("Parrain invalide."),
    body("reward_value").optional({ checkFalsy: true }).isFloat({ min: 0, max: 1000000 })
        .withMessage("Valeur de récompense invalide."),
    body("valid_from").optional({ checkFalsy: true }).isISO8601().withMessage("Date de début invalide."),
    body("valid_to").optional({ checkFalsy: true }).isISO8601().withMessage("Date de fin invalide."),
];

function parsePromoCodeBody(body, existingCode = null) {
    // Sans parrain, les paramètres de récompense n'ont pas de sens : on les
    // remet à NULL plutôt que de laisser une récompense orpheline qui
    // reprendrait effet si le code était réattribué plus tard.
    const ownerUserId = body.owner_user_id ? parseInt(body.owner_user_id, 10) || null : null;
    const rewardValue = parseFloat(body.reward_value);
    const hasReward = ownerUserId && Number.isFinite(rewardValue) && rewardValue > 0;

    return {
        code: existingCode || body.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, ""),
        discount_type: body.discount_type,
        discount_value: parseFloat(body.discount_value),
        max_uses: body.max_uses ? parseInt(body.max_uses, 10) || null : null,
        valid_from: body.valid_from || null,
        valid_to: body.valid_to || null,
        applicable_offer_slug: body.applicable_offer_slug ? body.applicable_offer_slug.trim() : null,
        active: !!body.active,
        owner_user_id: ownerUserId,
        reward_type: hasReward ? (body.reward_type === "percent" ? "percent" : "fixed") : null,
        reward_value: hasReward ? Math.round(rewardValue * 100) / 100 : null,
        // La base ne concerne que les récompenses en pourcentage ; on la laisse
        // à NULL ailleurs pour ne pas suggérer un réglage sans effet.
        reward_basis: hasReward && body.reward_type === "percent"
            ? (body.reward_basis === "paid" ? "paid" : "service")
            : null,
    };
}

// Contrôles propres au parrainage, communs à la création et à la modification.
// Renvoie un message d'erreur ou null.
async function validateReferralFields(data) {
    if (!data.owner_user_id) return null;

    const owner = await query("SELECT id FROM users WHERE id = $1 AND active = true", [data.owner_user_id]);
    if (owner.rows.length === 0) return "Le parrain sélectionné est introuvable ou désactivé.";

    if (!data.reward_type) return "Indique ce que le parrainage rapporte au parrain.";
    if (data.reward_type === "percent" && data.reward_value > 100) {
        return "La récompense en pourcentage ne peut pas dépasser 100.";
    }
    return null;
}

function formatDateInput(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

// POST /admin/promo-codes
router.post(
    "/promo-codes",
    [
        body("code").trim().notEmpty().withMessage("Le code est requis.")
            .isLength({ max: MAXLEN.promo_codes.code }).withMessage(tooLong("Le code", MAXLEN.promo_codes.code)),
        ...promoCodeCommonValidators,
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        const loadOffers = async () => (await query("SELECT slug, name FROM offers ORDER BY order_index, name")).rows;

        if (!errors.isEmpty()) {
            return res.status(400).render("admin/promo-code-form", {
                title: "Nouveau code promo - Admin",
                active: "promo-codes",
                promoCode: null,
                error: errors.array()[0].msg,
                values: req.body,
                offers: await loadOffers(),
                sponsors: await loadSponsors(),
            });
        }

        const data = parsePromoCodeBody(req.body);
        if (data.discount_type === "percent" && data.discount_value > 100) {
            return res.status(400).render("admin/promo-code-form", {
                title: "Nouveau code promo - Admin",
                active: "promo-codes",
                promoCode: null,
                error: "Le pourcentage ne peut pas dépasser 100.",
                values: req.body,
                offers: await loadOffers(),
                sponsors: await loadSponsors(),
            });
        }

        const referralError = await validateReferralFields(data);
        if (referralError) {
            return res.status(400).render("admin/promo-code-form", {
                title: "Nouveau code promo - Admin",
                active: "promo-codes",
                promoCode: null,
                error: referralError,
                values: req.body,
                offers: await loadOffers(),
                sponsors: await loadSponsors(),
            });
        }

        try {
            await query(
                `INSERT INTO promo_codes
                     (code, discount_type, discount_value, max_uses, valid_from, valid_to,
                      applicable_offer_slug, active, owner_user_id, reward_type, reward_value, reward_basis)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
                [
                    data.code, data.discount_type, data.discount_value, data.max_uses,
                    formatDateInput(data.valid_from), formatDateInput(data.valid_to),
                    data.applicable_offer_slug, data.active,
                    data.owner_user_id, data.reward_type, data.reward_value, data.reward_basis,
                ]
            );
            req.session.flash = { type: "success", message: "Code promo créé." };
            res.redirect("/admin/promo-codes");
        } catch (err) {
            if (err.code === "23505") {
                return res.status(400).render("admin/promo-code-form", {
                    title: "Nouveau code promo - Admin",
                    active: "promo-codes",
                    promoCode: null,
                    error: "Ce code existe déjà.",
                    values: req.body,
                    offers: await loadOffers(),
                    sponsors: await loadSponsors(),
                });
            }
            next(err);
        }
    }
);

// POST /admin/promo-codes/:id
router.post(
    "/promo-codes/:id",
    [
        param("id").isInt({ min: 1 }).withMessage("Identifiant invalide."),
        ...promoCodeCommonValidators,
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        const idError = errors.array().find((e) => e.path === "id" || e.param === "id");
        if (idError) {
            req.session.flash = { type: "error", message: idError.msg };
            return res.redirect("/admin/promo-codes");
        }

        const id = parseInt(req.params.id, 10);
        const loadOffers = async () => (await query("SELECT slug, name FROM offers ORDER BY order_index, name")).rows;

        if (!errors.isEmpty()) {
            return res.status(400).render("admin/promo-code-form", {
                title: "Modifier code promo - Admin",
                active: "promo-codes",
                promoCode: { id },
                error: errors.array()[0].msg,
                values: req.body,
                offers: await loadOffers(),
                sponsors: await loadSponsors(),
            });
        }

        try {
            const existing = await query("SELECT code FROM promo_codes WHERE id = $1", [id]);
            if (existing.rows.length === 0) {
                req.session.flash = { type: "error", message: "Code promo introuvable." };
                return res.redirect("/admin/promo-codes");
            }

            const data = parsePromoCodeBody(req.body, existing.rows[0].code);
            if (data.discount_type === "percent" && data.discount_value > 100) {
                return res.status(400).render("admin/promo-code-form", {
                    title: "Modifier code promo - Admin",
                    active: "promo-codes",
                    promoCode: { id },
                    error: "Le pourcentage ne peut pas dépasser 100.",
                    values: req.body,
                    offers: await loadOffers(),
                    sponsors: await loadSponsors(),
                });
            }

            const referralError = await validateReferralFields(data);
            if (referralError) {
                return res.status(400).render("admin/promo-code-form", {
                    title: "Modifier code promo - Admin",
                    active: "promo-codes",
                    promoCode: { id },
                    error: referralError,
                    values: req.body,
                    offers: await loadOffers(),
                    sponsors: await loadSponsors(),
                });
            }

            await query(
                `UPDATE promo_codes SET
                    discount_type = $1, discount_value = $2, max_uses = $3,
                    valid_from = $4, valid_to = $5, applicable_offer_slug = $6, active = $7,
                    owner_user_id = $8, reward_type = $9, reward_value = $10, reward_basis = $11
                 WHERE id = $12`,
                [
                    data.discount_type, data.discount_value, data.max_uses,
                    formatDateInput(data.valid_from), formatDateInput(data.valid_to),
                    data.applicable_offer_slug, data.active,
                    data.owner_user_id, data.reward_type, data.reward_value, data.reward_basis, id,
                ]
            );
            req.session.flash = { type: "success", message: "Code promo mis à jour." };
            res.redirect("/admin/promo-codes");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/promo-codes/:id/toggle
router.post("/promo-codes/:id/toggle", ...validateId("/admin/promo-codes", "Code promo introuvable."), async (req, res, next) => {
    try {
        const result = await query(
            "UPDATE promo_codes SET active = NOT active WHERE id = $1",
            [parseInt(req.params.id, 10)]
        );
        req.session.flash = deletionFlash(result.rowCount, "État du code promo mis à jour.", "Code promo introuvable.");
        res.redirect("/admin/promo-codes");
    } catch (err) {
        next(err);
    }
});

// POST /admin/promo-codes/:id/delete
router.post("/promo-codes/:id/delete", ...validateId("/admin/promo-codes", "Code promo introuvable."), async (req, res, next) => {
    try {
        const result = await query("DELETE FROM promo_codes WHERE id = $1", [parseInt(req.params.id, 10)]);
        req.session.flash = deletionFlash(result.rowCount, "Code promo supprimé.", "Code promo introuvable.");
        res.redirect("/admin/promo-codes");
    } catch (err) {
        next(err);
    }
});

// ---------------------- SETTINGS ----------------------

const SETTINGS_KEYS = [
    // URL publique de l'application : source unique des liens envoyés par
    // e-mail. Jamais déduite de l'en-tête Host d'une requête.
    "APP_BASE_URL",
    "PTERODACTYL_URL",
    "PTERODACTYL_API_KEY",
    "PTERODACTYL_DEFAULT_NEST_ID",
    "PTERODACTYL_DEFAULT_EGG_ID",
    "PTERODACTYL_DEFAULT_LOCATION_ID",
    "STRIPE_PUBLISHABLE_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_CURRENCY",
    "CURRENCY",
    "EXPIRY_SUSPEND_GRACE_DAYS",
    "EXPIRY_DELETE_AFTER_DAYS",
    // Préavis, en jours, de l'e-mail « suppression imminente » (0 = aucun).
    "EXPIRY_DELETE_WARN_DAYS",
    "AUTO_BACKUP_INTERVAL_HOURS",
    "AUTO_RENEW_LEAD_DAYS",
    "MAIL_ENABLED",
    "SMTP_HOST",
    "SMTP_PORT",
    "SMTP_SECURE",
    "SMTP_USER",
    "SMTP_PASSWORD",
    "MAIL_FROM_NAME",
    "MAIL_FROM_EMAIL",
    // Coordonnées de virement (texte libre : titulaire, IBAN, BIC, référence).
    // Affichées sur les factures impayées quand elles sont renseignées ; sans
    // elles, le site ne promet plus le paiement par virement. Ça évite d'avoir
    // annoncé « payable par virement » sans jamais donner d'IBAN.
    "BANK_TRANSFER_DETAILS",
];

// Clés dont la valeur ne doit jamais repartir dans le HTML : le formulaire les
// affichait en clair dans l'attribut `value` (y compris pour un `type="password"`,
// qui ne masque qu'à l'écran). Toute XSS admin, tout cache proxy/navigateur ou
// toute capture d'écran exfiltrait les clés de paiement et du panel.
const SECRET_SETTINGS_KEYS = new Set([
    "PTERODACTYL_API_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "SMTP_PASSWORD",
]);

// GET /admin/settings
router.get("/settings", async (req, res, next) => {
    try {
        const stored = await getSettings(SETTINGS_KEYS);
        const values = {};
        const secretsSet = {};
        for (const key of SETTINGS_KEYS) {
            // Comparaison explicite à "" : une valeur enregistrée à "0" (ex. délai
            // de suppression désactivé) doit rester affichée telle quelle.
            const value = stored[key] !== "" ? stored[key] : (process.env[key] || "");
            if (SECRET_SETTINGS_KEYS.has(key)) {
                // Le champ part vide ; on indique seulement si une valeur existe.
                secretsSet[key] = value !== "";
                values[key] = "";
            } else {
                values[key] = value;
            }
        }
        res.render("admin/settings", {
            title: "Paramètres - Admin",
            active: "settings",
            values,
            secretsSet,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// Réglages dont la valeur doit être un entier dans un intervalle. Ils étaient
// enregistrés tels quels : EXPIRY_SUSPEND_GRACE_DAYS=-99 ou SMTP_PORT=notaport
// étaient acceptés, réaffichés comme actifs par le formulaire, puis rejetés
// silencieusement en aval par parseDays() — l'admin croyait avoir configuré
// quelque chose qui ne s'appliquait pas.
const NUMERIC_SETTINGS = {
    EXPIRY_SUSPEND_GRACE_DAYS: { min: 0, max: 3650, label: "Le délai de tolérance avant suspension (jours)" },
    EXPIRY_DELETE_AFTER_DAYS: { min: 0, max: 3650, label: "Le délai avant suppression (jours)" },
    EXPIRY_DELETE_WARN_DAYS: { min: 0, max: 3650, label: "Le préavis avant suppression (jours)" },
    AUTO_BACKUP_INTERVAL_HOURS: { min: 0, max: 8760, label: "L'intervalle de sauvegarde (heures)" },
    AUTO_RENEW_LEAD_DAYS: { min: 0, max: 365, label: "L'avance de renouvellement automatique (jours)" },
    SMTP_PORT: { min: 1, max: 65535, label: "Le port SMTP" },
    PTERODACTYL_DEFAULT_NEST_ID: { min: 1, max: 2147483647, label: "Le nest Pterodactyl par défaut" },
    PTERODACTYL_DEFAULT_EGG_ID: { min: 1, max: 2147483647, label: "L'egg Pterodactyl par défaut" },
    PTERODACTYL_DEFAULT_LOCATION_ID: { min: 1, max: 2147483647, label: "La localisation Pterodactyl par défaut" },
};

// Réglages booléens. « maybe » était accepté et se comportait comme « false ».
const BOOLEAN_SETTINGS = {
    MAIL_ENABLED: "L'activation des e-mails",
    SMTP_SECURE: "Le mode SMTP sécurisé",
};
const BOOLEAN_VALUES = ["true", "false", "1", "0", "yes", "no", "on", "off"];

// Réglages qui doivent être un code devise à trois lettres.
const CURRENCY_SETTINGS = { CURRENCY: "La devise", STRIPE_CURRENCY: "La devise Stripe" };

// Contrôle l'ensemble du formulaire avant d'écrire quoi que ce soit : un seul
// champ invalide doit annuler tout l'enregistrement, pas en valider la moitié.
function validateSettings(body) {
    const value = (key) => (body[key] !== undefined ? String(body[key]).trim() : "");

    for (const [key, { min, max, label }] of Object.entries(NUMERIC_SETTINGS)) {
        const raw = value(key);
        if (raw === "") continue; // vide = revient au défaut, c'est légitime
        if (!/^-?\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
            return `${label} doit être un entier entre ${min} et ${max} (reçu « ${raw} »).`;
        }
    }

    for (const [key, label] of Object.entries(BOOLEAN_SETTINGS)) {
        const raw = value(key).toLowerCase();
        if (raw === "") continue;
        if (!BOOLEAN_VALUES.includes(raw)) {
            return `${label} doit valoir true ou false (reçu « ${value(key)} »).`;
        }
    }

    for (const [key, label] of Object.entries(CURRENCY_SETTINGS)) {
        const raw = value(key);
        if (raw === "") continue;
        if (!/^[A-Za-z]{3}$/.test(raw)) {
            return `${label} doit être un code à trois lettres (reçu « ${raw} »).`;
        }
    }

    const baseUrl = value("APP_BASE_URL");
    if (baseUrl !== "" && !/^https?:\/\/\S+$/i.test(baseUrl)) {
        return "L'URL publique doit commencer par http:// ou https://.";
    }

    // Borne de longueur : un texte libre pourrait sinon gonfler sans limite.
    if (value("BANK_TRANSFER_DETAILS").length > 1000) {
        return "Les coordonnées de virement ne peuvent pas dépasser 1000 caractères.";
    }

    const from = value("MAIL_FROM_EMAIL");
    if (from !== "" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(from)) {
        return "L'adresse d'expédition des e-mails est invalide.";
    }

    return null;
}

// POST /admin/settings
router.post("/settings", async (req, res, next) => {
    try {
        const settingsError = validateSettings(req.body);
        if (settingsError) {
            req.session.flash = { type: "error", message: settingsError };
            return res.redirect("/admin/settings");
        }

        for (const key of SETTINGS_KEYS) {
            const value = req.body[key] !== undefined ? String(req.body[key]).trim() : "";
            // Champ secret laissé vide = valeur inchangée (elle n'est plus
            // pré-remplie dans le formulaire, un enregistrement l'effacerait).
            if (value === "" && SECRET_SETTINGS_KEYS.has(key)) continue;
            await setSetting(key, value);
        }
        await ptero.refreshConfig();
        await stripeLib.refreshConfig();
        await mailer.refreshConfig();
        req.session.flash = { type: "success", message: "Paramètres enregistrés." };
        res.redirect("/admin/settings");
    } catch (err) {
        next(err);
    }
});

// POST /admin/settings/mail-test
// Envoi de contrôle, volontairement indépendant de MAIL_ENABLED : il sert à
// valider la configuration SMTP avant d'activer quoi que ce soit.
router.post("/settings/mail-test", requireAdmin, async (req, res, next) => {
    const to = typeof req.body.to === "string" ? req.body.to.trim() : "";
    if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
        req.session.flash = { type: "error", message: "Adresse de test invalide." };
        return res.redirect("/admin/settings");
    }
    try {
        await mailer.refreshConfig();
        await mailer.sendTest(to);
        req.session.flash = { type: "success", message: `E-mail de test envoyé à ${to}.` };
    } catch (err) {
        console.error("[Mail] Test échoué :", err.message);
        req.session.flash = { type: "error", message: "Envoi impossible : " + err.message };
    }
    res.redirect("/admin/settings");
});

// ---------------------- GABARITS D'E-MAILS ----------------------
// L'envoi n'est branché sur aucun flux applicatif pour l'instant : on prépare
// les contenus, le déclenchement viendra dans un second temps.

// GET /admin/emails
router.get("/emails", requireAdmin, async (req, res, next) => {
    try {
        res.render("admin/emails", {
            title: "E-mails - Admin",
            active: "emails",
            templates: await mailer.listTemplates(),
            mail: mailer.getConfigSummary(),
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// GET /admin/emails/:key/edit
router.get("/emails/:key/edit", requireAdmin, async (req, res, next) => {
    try {
        const template = await mailer.getTemplate(req.params.key);
        if (!template) {
            req.session.flash = { type: "error", message: "Gabarit introuvable." };
            return res.redirect("/admin/emails");
        }
        res.render("admin/email-form", {
            title: `${template.label} - Admin`,
            active: "emails",
            template,
            error: null,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// POST /admin/emails/:key
router.post(
    "/emails/:key",
    requireAdmin,
    [
        body("subject").trim().notEmpty().withMessage("Le sujet est requis.").isLength({ max: 255 }),
        body("body").trim().notEmpty().withMessage("Le contenu est requis."),
    ],
    async (req, res, next) => {
        try {
            const template = await mailer.getTemplate(req.params.key);
            if (!template) {
                req.session.flash = { type: "error", message: "Gabarit introuvable." };
                return res.redirect("/admin/emails");
            }
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                return res.status(400).render("admin/email-form", {
                    title: `${template.label} - Admin`,
                    active: "emails",
                    template: Object.assign({}, template, { subject: req.body.subject, body: req.body.body }),
                    error: errors.array()[0].msg,
                    flash: null,
                });
            }
            await mailer.saveTemplate(req.params.key, {
                subject: req.body.subject,
                body: req.body.body,
                active: req.body.active === "1",
            });
            req.session.flash = { type: "success", message: "Gabarit enregistré." };
            res.redirect("/admin/emails");
        } catch (err) {
            next(err);
        }
    }
);

// ---------------------- PDF TEMPLATE ----------------------

// GET /admin/pdf-template
router.get("/pdf-template", async (req, res, next) => {
    try {
        const templateHtml = await getInvoiceTemplate();
        res.render("admin/pdf-template", {
            title: "Template PDF - Admin",
            active: "pdf-template",
            templateHtml,
            previewHtml: buildInvoicePreviewHtml(templateHtml),
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// POST /admin/pdf-template
router.post("/pdf-template", async (req, res, next) => {
    try {
        const templateHtml = String(req.body.template_html || "").trim();
        if (!templateHtml) {
            req.session.flash = { type: "error", message: "Le template ne peut pas être vide." };
            return res.redirect("/admin/pdf-template");
        }

        if (req.body.action === "preview") {
            // Prévisualisation sans enregistrer
            return res.render("admin/pdf-template", {
                title: "Template PDF - Admin",
                active: "pdf-template",
                templateHtml,
                previewHtml: buildInvoicePreviewHtml(templateHtml),
                flash: null,
            });
        }

        await saveInvoiceTemplate(templateHtml);
        req.session.flash = { type: "success", message: "Template PDF enregistré." };
        res.redirect("/admin/pdf-template");
    } catch (err) {
        next(err);
    }
});

// ---------------------- SUPERVISION ----------------------
//
// Réservé aux administrateurs : la garde en amont refuse par défaut tout
// chemin qui n'est pas explicitement ouvert au staff, ces routes en font
// partie. Les traces d'erreur peuvent contenir des chemins de fichiers et des
// fragments de requête, elles n'ont rien à faire devant le support.

// GET /admin/supervision
router.get("/supervision", async (req, res, next) => {
    try {
        const includeResolved = req.query.tout === "1";
        const [errors, summary] = await Promise.all([
            monitoring.listErrors({ includeResolved, limit: 200 }),
            monitoring.getStatusSummary(),
        ]);
        res.render("admin/supervision", {
            title: "Supervision - Admin",
            active: "supervision",
            errors,
            includeResolved,
            components: summary.components,
            incidents: summary.incidents,
            flash: res.locals.flash,
        });
        delete req.session.flash;
    } catch (err) {
        next(err);
    }
});

// POST /admin/supervision/errors/:id/resolve
router.post(
    "/supervision/errors/:id/resolve",
    // Le validateur était déclaré mais validationResult() n'était jamais appelé :
    // purement décoratif. parseInt("abc") donnait NaN, qui partait en base.
    ...validateId("/admin/supervision"),
    async (req, res, next) => {
        try {
            const ok = await monitoring.resolveError(parseInt(req.params.id, 10));
            req.session.flash = ok
                ? { type: "success", message: "Erreur marquée comme traitée. Elle réapparaîtra si elle se reproduit." }
                : { type: "error", message: "Erreur introuvable ou déjà traitée." };
            res.redirect("/admin/supervision");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/supervision/errors/:id/delete
router.post(
    "/supervision/errors/:id/delete",
    ...validateId("/admin/supervision"),
    async (req, res, next) => {
        try {
            await monitoring.deleteError(parseInt(req.params.id, 10));
            req.session.flash = { type: "success", message: "Erreur supprimée du journal." };
            res.redirect("/admin/supervision");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/supervision/incidents : publie un incident sur la page /status
router.post(
    "/supervision/incidents",
    [
        body("title").trim().notEmpty().withMessage("Le titre est requis.")
            .isLength({ max: 255 }).withMessage("Titre trop long."),
        body("severity").isIn(["info", "maintenance", "degraded", "outage"]).withMessage("Gravité invalide."),
        body("body").optional().trim().isLength({ max: 5000 }).withMessage("Description trop longue."),
    ],
    async (req, res, next) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            req.session.flash = { type: "error", message: errors.array()[0].msg };
            return res.redirect("/admin/supervision");
        }
        try {
            await query(
                `INSERT INTO status_incidents (title, body, severity, created_by_user_id)
                 VALUES ($1, $2, $3, $4)`,
                [req.body.title.trim(), (req.body.body || "").trim() || null, req.body.severity, req.session.userId]
            );
            req.session.flash = { type: "success", message: "Incident publié sur la page d'état." };
            res.redirect("/admin/supervision");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/supervision/incidents/:id/resolve
router.post(
    "/supervision/incidents/:id/resolve",
    ...validateId("/admin/supervision"),
    async (req, res, next) => {
        try {
            const result = await query(
                "UPDATE status_incidents SET resolved_at = NOW() WHERE id = $1 AND resolved_at IS NULL RETURNING id",
                [parseInt(req.params.id, 10)]
            );
            req.session.flash = result.rowCount > 0
                ? { type: "success", message: "Incident marqué comme résolu." }
                : { type: "error", message: "Incident introuvable ou déjà résolu." };
            res.redirect("/admin/supervision");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/supervision/incidents/:id/delete
router.post(
    "/supervision/incidents/:id/delete",
    ...validateId("/admin/supervision"),
    async (req, res, next) => {
        try {
            const result = await query("DELETE FROM status_incidents WHERE id = $1", [parseInt(req.params.id, 10)]);
            req.session.flash = deletionFlash(result.rowCount, "Incident supprimé.", "Incident introuvable.");
            res.redirect("/admin/supervision");
        } catch (err) {
            next(err);
        }
    }
);

// POST /admin/supervision/probe : relance les sondes immédiatement
router.post("/supervision/probe", async (req, res, next) => {
    try {
        await monitoring.runHealthChecks();
        req.session.flash = { type: "success", message: "Sondes relancées." };
        res.redirect("/admin/supervision");
    } catch (err) {
        next(err);
    }
});

module.exports = router;
