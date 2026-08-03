const { query } = require("../config/database");
const ticketsLib = require("../lib/tickets");

function requireAuth(req, res, next) {
    if (!req.session || !req.session.userId) {
        return res.redirect("/login");
    }
    next();
}

function requireAdmin(req, res, next) {
    if (!req.session || !req.session.userId) {
        return res.redirect("/login");
    }
    if (req.session.userRole !== "admin") {
        return res.status(403).render("error", {
            title: "Accès refusé",
            message: "Cette page est réservée aux administrateurs.",
            user: req.session.userId ? { id: req.session.userId, role: req.session.userRole, name: req.session.userName } : null,
        });
    }
    next();
}

function requireStaffOrAdmin(req, res, next) {
    if (!req.session || !req.session.userId) {
        return res.redirect("/login");
    }
    if (req.session.userRole !== "admin" && req.session.userRole !== "staff") {
        return res.status(403).render("error", {
            title: "Accès refusé",
            message: "Cette page est réservée à l'équipe PinCloud.",
            user: req.session.userId ? { id: req.session.userId, role: req.session.userRole, name: req.session.userName } : null,
        });
    }
    next();
}

function requireGuest(req, res, next) {
    if (req.session && req.session.userId) {
        if (req.session.userRole === "admin" || req.session.userRole === "staff") {
            return res.redirect("/admin");
        }
        return res.redirect("/dashboard");
    }
    next();
}

async function setUser(req, res, next) {
    res.locals.openTicketsCount = 0;
    res.locals.user = null;
    // Vrai quand un admin navigue avec l'identité d'un client (« Vue
    // utilisateur », routes/admin.js:startUserView). Lu par partials/nav pour
    // afficher le bandeau de retour — les vues n'ont pas besoin d'en savoir plus.
    res.locals.userView = false;

    if (!req.session || !req.session.userId) {
        return next();
    }

    // Reliquat d'une bascule qui pointe sur la session courante (le compte
    // visé a été désactivé pendant la vue, puis l'admin s'est reconnecté) :
    // ce n'est plus une vue utilisateur, on nettoie.
    if (req.session.impersonatorId === req.session.userId) {
        delete req.session.impersonatorId;
    }

    // Le rôle et l'état du compte sont relus en base à chaque requête. Sinon ils
    // restent figés dans la session : un compte rétrogradé, suspendu ou supprimé
    // conserve ses droits jusqu'à l'expiration du cookie.
    let user;
    try {
        const result = await query(
            "SELECT id, email, name, role, active, language FROM users WHERE id = $1",
            [req.session.userId]
        );
        user = result.rows[0];
    } catch (err) {
        return next(err);
    }

    if (!user || !user.active) {
        // Le compte qui vient de mourir était consulté en « Vue utilisateur »
        // (désactivé ou supprimé pendant la bascule) : la session revient à
        // l'admin au lieu de le déconnecter, lui, pour la faute d'un autre.
        if (req.session.impersonatorId) {
            req.session.userId = req.session.impersonatorId;
            delete req.session.impersonatorId;
            delete req.session.userEmail;
            delete req.session.userName;
            delete req.session.userRole;
            req.session.flash = { type: "error", message: "Le compte consulté n'est plus actif : la vue utilisateur a été fermée." };
            return res.redirect("/admin/users");
        }

        // On vide l'identité sans détruire la session : les garde-fous en aval
        // (requireAuth, garde de l'API) produisent la bonne réponse et le token
        // CSRF de la requête en cours reste valide.
        delete req.session.userId;
        delete req.session.userEmail;
        delete req.session.userName;
        delete req.session.userRole;
        return next();
    }

    req.session.userEmail = user.email;
    req.session.userName = user.name;
    req.session.userRole = user.role;

    res.locals.user = {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        // Exposé pour la résolution de locale (lib/i18n resolveLocale) : la
        // langue de l'utilisateur connecté prime sur session/cookie.
        language: user.language,
    };

    res.locals.userView = Boolean(req.session.impersonatorId);

    // Badge support : nombre de tickets actifs du client.
    //
    // La liste des statuts vient de lib/tickets.js, la même que celle utilisée
    // par l'onglet « En cours » de /support. Elle était recopiée ici sans
    // 'resolved', donc le badge annonçait moins de tickets que l'onglet ne
    // en affichait.
    if (user.role === "client") {
        try {
            const result = await query(
                "SELECT COUNT(*) AS count FROM tickets WHERE user_id = $1 AND status = ANY($2::text[])",
                [user.id, ticketsLib.ACTIVE_STATUSES]
            );
            res.locals.openTicketsCount = parseInt(result.rows[0].count, 10) || 0;
        } catch (err) {
            // La table tickets n'existe peut-être pas encore : on ignore
            res.locals.openTicketsCount = 0;
        }
    }

    next();
}

module.exports = { requireAuth, requireAdmin, requireStaffOrAdmin, requireGuest, setUser };
