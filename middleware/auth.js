const { query } = require("../config/database");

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
    if (req.session && req.session.userId) {
        res.locals.user = {
            id: req.session.userId,
            email: req.session.userEmail,
            name: req.session.userName,
            role: req.session.userRole,
        };

        // Badge support : nombre de tickets ouverts du client
        if (req.session.userRole === "client") {
            try {
                const result = await query(
                    "SELECT COUNT(*) AS count FROM tickets WHERE user_id = $1 AND status IN ('open', 'in_progress')",
                    [req.session.userId]
                );
                res.locals.openTicketsCount = parseInt(result.rows[0].count, 10) || 0;
            } catch (err) {
                // La table tickets n'existe peut-être pas encore : on ignore
                res.locals.openTicketsCount = 0;
            }
        }
    } else {
        res.locals.user = null;
    }
    next();
}

module.exports = { requireAuth, requireAdmin, requireStaffOrAdmin, requireGuest, setUser };
