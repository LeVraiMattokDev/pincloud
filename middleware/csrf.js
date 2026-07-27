const crypto = require("crypto");

function generateToken(req) {
    if (!req.session) return null;
    if (!req.session.csrfToken) {
        req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    }
    return req.session.csrfToken;
}

function csrfProtection(req, res, next) {
    res.locals.csrfToken = generateToken(req);

    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
        return next();
    }

    const token = req.body && req.body._csrf
        ? req.body._csrf
        : req.headers["x-csrf-token"];

    if (!token || token !== req.session.csrfToken) {
        return res.status(403).render("error", {
            title: "Token invalide",
            message: "Le token de sécurité CSRF est manquant ou invalide. Recharge la page et réessaie.",
            user: res.locals.user,
        });
    }

    next();
}

module.exports = { csrfProtection, generateToken };
