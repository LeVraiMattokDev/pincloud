const crypto = require("crypto");

function generateToken(req) {
    if (!req.session) return null;
    if (!req.session.csrfToken) {
        req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    }
    return req.session.csrfToken;
}

// Comparaison à temps constant. Un `!==` classique s'arrête au premier octet
// différent : le temps de réponse laisse fuiter le token octet par octet, ce
// qui permet de le reconstituer et de monter une attaque CSRF valide.
function safeCompare(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length === 0 || b.length === 0) {
        return false;
    }
    const bufA = Buffer.from(a, "utf8");
    const bufB = Buffer.from(b, "utf8");
    if (bufA.length !== bufB.length) {
        // timingSafeEqual exige des buffers de même taille : on effectue quand
        // même une comparaison factice pour garder un temps de réponse stable.
        crypto.timingSafeEqual(bufA, bufA);
        return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
}

function csrfProtection(req, res, next) {
    res.locals.csrfToken = generateToken(req);

    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
        return next();
    }

    // Requêtes authentifiées par jeton (en-tête `Authorization: Bearer`) :
    // exemptées de CSRF. La protection CSRF ne concerne que les identifiants
    // ambiants (le cookie de session), qu'un navigateur joint automatiquement à
    // une requête forgée par un tiers. Un en-tête Authorization, lui, ne peut
    // PAS être posé par un site attaquant sur une requête cross-site : sa
    // présence prouve un client délibéré, pas une attaque CSRF. Et un script qui
    // n'a pas de session ne pourrait de toute façon pas obtenir de jeton CSRF.
    const authHeader = req.headers && req.headers.authorization;
    if (typeof authHeader === "string" && /^Bearer\s+\S/i.test(authHeader)) {
        return next();
    }

    const token = req.body && req.body._csrf
        ? req.body._csrf
        : req.headers["x-csrf-token"];

    const expected = req.session ? req.session.csrfToken : null;

    if (!safeCompare(token, expected)) {
        const message = "Le token de sécurité CSRF est manquant ou invalide. Recharge la page et réessaie.";

        // Les appels AJAX du dashboard attendent du JSON : une page HTML les
        // ferait échouer silencieusement au lieu d'afficher l'erreur.
        if (req.path.startsWith("/api/") || (req.headers.accept || "").includes("application/json")) {
            return res.status(403).json({ error: message });
        }

        return res.status(403).render("error", {
            title: "Token invalide",
            message,
            user: res.locals.user,
        });
    }

    next();
}

module.exports = { csrfProtection, generateToken };
