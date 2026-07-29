require("dotenv").config();
const path = require("path");
const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const pgSession = require("connect-pg-simple")(session);
const engine = require("ejs-mate");

const { pool } = require("./config/database");
const { setUser } = require("./middleware/auth");
const { csrfProtection } = require("./middleware/csrf");

const authRoutes = require("./routes/auth");
const publicRoutes = require("./routes/public");
const webhookRoutes = require("./routes/webhooks");
const clientRoutes = require("./routes/client");
const supportRoutes = require("./routes/support");
const apiRoutes = require("./routes/api");
const adminRoutes = require("./routes/admin");
const { checkUnpaidInvoices, checkExpiredServers } = require("./lib/maintenance");
const { runMigrations } = require("./lib/migrate");

const app = express();
const PORT = process.env.PORT || 3000;

// Trust proxy if configured (for production behind reverse proxy)
if (parseInt(process.env.TRUST_PROXY, 10) > 0) {
    app.set("trust proxy", parseInt(process.env.TRUST_PROXY, 10));
}

// Security headers
// Note: 'unsafe-inline' for scripts is required because Tailwind config is
// defined inline in the HTML head. For a stricter CSP, move the config to
// a script with a nonce or hash.
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com"],
            scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.tailwindcss.com"],
            scriptSrcAttr: ["'unsafe-inline'"],
            imgSrc: ["'self'", "data:", "https:"],
            connectSrc: ["'self'"],
        },
    },
}));

// Webhook Stripe : monté AVANT les body parsers globaux et la protection CSRF,
// car Stripe envoie un corps brut signé (express.raw requis pour la vérification).
app.use("/webhooks", express.raw({ type: "application/json" }), webhookRoutes);

// Body parsing
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Sessions stored in PostgreSQL
app.use(session({
    store: new pgSession({
        pool,
        tableName: "session",
        createTableIfMissing: true,
    }),
    secret: process.env.SESSION_SECRET || "dev-secret-change-me",
    resave: false,
    saveUninitialized: false,
    name: "pincloud.sid",
    cookie: {
        secure: process.env.NODE_ENV === "production",
        httpOnly: true,
        maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
        sameSite: "lax",
    },
}));

// Flash messages helper
app.use((req, res, next) => {
    res.locals.flash = req.session.flash || null;
    delete req.session.flash;
    next();
});

// Set current user in locals
app.use(setUser);

// Static files
app.use(express.static(path.join(__dirname, "public")));

// Rate limiting on auth routes
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: "Trop de tentatives. Réessaie plus tard.",
});
app.use("/login", authLimiter);
app.use("/register", authLimiter);

// Template engine with layouts
app.engine("ejs", engine);
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// CSRF protection for all POST/PUT/DELETE
app.use(csrfProtection);

// Routes
app.use("/", publicRoutes);
app.use("/", authRoutes);
app.use("/", clientRoutes);
app.use("/", supportRoutes);
app.use("/api", apiRoutes);
app.use("/admin", adminRoutes);

// Error handler
app.use((err, req, res, next) => {
    console.error(err);
    res.status(err.status || 500).render("error", {
        title: "Erreur",
        message: process.env.NODE_ENV === "production"
            ? "Une erreur est survenue."
            : err.message || "Erreur interne du serveur.",
        user: res.locals.user,
    });
});

// 404
app.use((req, res) => {
    res.status(404).render("error", {
        title: "Page non trouvée",
        message: "La page demandée n'existe pas.",
        user: res.locals.user,
    });
});

app.listen(PORT, async () => {
    console.log(`PinCloud server running on http://localhost:${PORT}`);

    // Migrations de schéma additives (idempotentes) : la gestion des échéances
    // repose sur servers.expires_at. On l'applique au démarrage pour qu'un
    // déploiement sans migration manuelle ne laisse pas la fonctionnalité cassée.
    try {
        const count = await runMigrations();
        console.log(`[Migration] Schéma à jour (${count} migration(s) vérifiée(s)).`);
    } catch (err) {
        console.error("[Migration] ÉCHEC de la mise à jour du schéma :", err.message);
        console.error("[Migration] La gestion des échéances sera indisponible. Applique la migration à la main :");
        console.error("[Migration]   node db/run-sql.js db/add-server-expiry.sql");
    }

    // Tâches de maintenance, lancées au démarrage puis toutes les 6 heures :
    // - factures impayées : suspension après 7 jours, suppression après 14 jours
    // - abonnements échus : suspension à l'échéance, suppression après le délai
    //   de rétention configuré dans /admin/settings
    const SIX_HOURS = 6 * 60 * 60 * 1000;
    const runMaintenance = () => {
        checkUnpaidInvoices().catch((err) => console.error("[Maintenance] Erreur impayés :", err));
        checkExpiredServers().catch((err) => console.error("[Maintenance] Erreur échéances :", err));
    };
    runMaintenance();
    setInterval(runMaintenance, SIX_HOURS);
});
