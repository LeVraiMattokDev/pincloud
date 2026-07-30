const express = require("express");
const bcrypt = require("bcryptjs");
const { body, validationResult } = require("express-validator");
const { query } = require("../config/database");
const { requireGuest } = require("../middleware/auth");

const router = express.Router();

// Hash factice (coût 12, comme les vrais) utilisé quand l'email est inconnu.
// Sans lui, la réponse est immédiate pour un compte inexistant et ~200 ms plus
// lente pour un compte existant : l'écart suffit à énumérer les comptes.
const DUMMY_PASSWORD_HASH = "$2a$12$8RyEsuC8nHwS5zkTOaSYQOmG91EUonoPaCUrkLJ6d1/obG6MyzBT6";

// bcrypt ne prend en compte que les 72 premiers octets : au-delà, deux mots de
// passe différents partageant ce préfixe sont interchangeables.
const MAX_PASSWORD_LENGTH = 72;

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

            return startSession(req, {
                userId: user.id,
                userEmail: user.email,
                userName: user.name,
                userRole: user.role,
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

// GET /register
router.get("/register", requireGuest, (req, res) => {
    res.render("register", { title: "Inscription", error: null, values: {} });
});

// POST /register
router.post(
    "/register",
    requireGuest,
    [
        body("name").trim().notEmpty().withMessage("Le nom est requis."),
        body("email").isEmail().normalizeEmail().withMessage("Adresse email invalide."),
        body("phone").trim().notEmpty().withMessage("Le numéro de téléphone est requis."),
        body("address").trim().notEmpty().withMessage("L'adresse est requise."),
        body("city").trim().notEmpty().withMessage("La ville est requise."),
        body("postal_code").trim().notEmpty().withMessage("Le code postal est requis."),
        body("country").trim().notEmpty().withMessage("Le pays est requis."),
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
                    phone, address, city, postal_code, country, company, vat_number
                ) VALUES ($1, $2, $3, 'client', true, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
                [email, hash, name, phone, address, city, postal_code, country, company || null, vat_number || null]
            );

            // Le rôle n'est jamais lu depuis req.body : il est figé à 'client'
            // dans la requête INSERT ci-dessus, une escalade par champ caché est
            // donc impossible. La session est régénérée comme au login.
            return startSession(req, {
                userId: result.rows[0].id,
                userEmail: email,
                userName: name,
                userRole: "client",
            }, (sessionErr) => {
                if (sessionErr) {
                    console.error("Session regenerate error", sessionErr);
                    return res.status(500).render("register", {
                        title: "Inscription",
                        error: "Une erreur est survenue lors de l'inscription.",
                        values: req.body,
                    });
                }
                return res.redirect("/dashboard");
            });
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
