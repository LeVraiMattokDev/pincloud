const express = require("express");
const bcrypt = require("bcryptjs");
const { body, validationResult } = require("express-validator");
const { query } = require("../config/database");
const { requireGuest } = require("../middleware/auth");

const router = express.Router();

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

            if (!user || !(await bcrypt.compare(password, user.password_hash))) {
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

            req.session.userId = user.id;
            req.session.userEmail = user.email;
            req.session.userName = user.name;
            req.session.userRole = user.role;
            req.session.csrfToken = null; // regenerated on next request

            return res.redirect(user.role === "admin" || user.role === "staff" ? "/admin" : "/dashboard");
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
        body("password").isLength({ min: 8 }).withMessage("Le mot de passe doit faire au moins 8 caractères."),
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

            req.session.userId = result.rows[0].id;
            req.session.userEmail = email;
            req.session.userName = name;
            req.session.userRole = "client";
            req.session.csrfToken = null;

            return res.redirect("/dashboard");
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
    req.session.destroy((err) => {
        if (err) console.error("Logout error", err);
        res.clearCookie("pincloud.sid");
        res.redirect("/");
    });
});

module.exports = router;
