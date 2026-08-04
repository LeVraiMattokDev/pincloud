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
const { localeMiddleware } = require("./lib/i18n");

const authRoutes = require("./routes/auth");
const publicRoutes = require("./routes/public");
const webhookRoutes = require("./routes/webhooks");
const clientRoutes = require("./routes/client");
const supportRoutes = require("./routes/support");
const apiRoutes = require("./routes/api");
const adminRoutes = require("./routes/admin");
const docsRoutes = require("./routes/docs");
const { checkUnpaidInvoices, checkExpiredServers } = require("./lib/maintenance");
const ptero = require("./lib/pterodactyl");
const { runAutoBackups } = require("./lib/autobackup");
const { runMigrations } = require("./lib/migrate");
const panelpassword = require("./lib/panelpassword");
const { ensureTemplates } = require("./lib/mailer");
const monitoring = require("./lib/monitoring");
const { runAutoRenewals } = require("./lib/autorenew");
const { refreshPendingAddresses } = require("./lib/deploy");

const app = express();
const PORT = process.env.PORT || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === "production";

// Secret de session : en production, un fallback silencieux permettrait à
// quiconque connaît la valeur par défaut (elle est dans le dépôt) de forger un
// cookie de session signé et de se faire passer pour n'importe quel compte.
// On refuse donc de démarrer plutôt que de dégrader silencieusement.
const DEV_SESSION_SECRET = "dev-secret-change-me";
const WEAK_SESSION_SECRETS = [
    DEV_SESSION_SECRET,
    "change_this_to_a_very_long_random_string_in_production",
    "changeme",
    "secret",
];
const sessionSecret = process.env.SESSION_SECRET;
if (IS_PRODUCTION && (!sessionSecret || sessionSecret.length < 32 || WEAK_SESSION_SECRETS.includes(sessionSecret))) {
    console.error(
        "[Sécurité] SESSION_SECRET est manquant, trop court (< 32 caractères) ou laissé à sa valeur d'exemple.\n" +
        "Génère-en un avec : node -e \"console.log(require('crypto').randomBytes(48).toString('hex'))\"\n" +
        "Démarrage interrompu."
    );
    process.exit(1);
}
const SESSION_SECRET = sessionSecret || DEV_SESSION_SECRET;

// Trust proxy if configured (for production behind reverse proxy)
// Valeur = nombre de proxies de confiance. Trop haute, X-Forwarded-For devient
// falsifiable et le rate limiting est contournable ; absente derrière un proxy,
// toutes les requêtes partagent l'IP du proxy et se bloquent mutuellement.
const trustProxy = parseInt(process.env.TRUST_PROXY, 10);
if (trustProxy > 0) {
    app.set("trust proxy", trustProxy);
} else if (IS_PRODUCTION) {
    console.warn(
        "[Sécurité] TRUST_PROXY n'est pas défini. Derrière un reverse proxy, toutes les " +
        "requêtes seront vues avec l'IP du proxy et le rate limiting deviendra global. " +
        "Définis TRUST_PROXY au nombre de proxies devant l'application (typiquement 1)."
    );
}

// Security headers
//
// cdn.tailwindcss.com a disparu de scriptSrc : le CSS est compilé à la
// construction (npm run build:css), plus aucun script tiers n'est chargé.
//
// 'unsafe-inline' reste nécessaire dans scriptSrc pour trois vues qui portent
// encore un bloc <script> en ligne (files, offer-form, option-form). Les
// déplacer dans /public/js — ou leur poser un nonce — permettrait de le
// retirer ; c'est la dernière marche.
//
// scriptSrcAttr est à 'none' : plus aucun attribut onclick/onsubmit inline
// dans les vues (les confirmations passent par data-confirm et un gestionnaire
// délégué), donc un XSS ne peut pas s'exécuter via un attribut injecté.
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com"],
            scriptSrc: ["'self'", "'unsafe-inline'"],
            scriptSrcAttr: ["'none'"],
            imgSrc: ["'self'", "data:", "https:"],
            // La console temps réel ouvre une WebSocket directement vers le
            // panel Pterodactyl. Son URL est modifiable à chaud dans
            // /admin/settings, d'où une directive évaluée à chaque requête
            // plutôt qu'une valeur figée au démarrage.
            connectSrc: ["'self'", () => ptero.getSocketOrigin() || "'self'"],
        },
    },
}));

// Fichiers statiques : servis avant la session et setUser, pour ne pas créer de
// session ni interroger la base à chaque requête d'asset.
app.use(express.static(path.join(__dirname, "public")));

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
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    rolling: true, // fenêtre glissante : l'inactivité expire la session, pas l'usage
    name: "pincloud.sid",
    cookie: {
        secure: IS_PRODUCTION,
        httpOnly: true,
        // 24 h au lieu de 7 jours : réduit la fenêtre d'exploitation d'un cookie
        // volé. `rolling` prolonge la session tant que l'utilisateur est actif.
        maxAge: 1000 * 60 * 60 * 24,
        // "lax" est requis : Stripe renvoie l'utilisateur sur /deploy/success et
        // /invoices/:id/success par une navigation top-level cross-site, que
        // "strict" bloquerait. Les endpoints mutants sont protégés par CSRF.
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

// Internationalisation : résout la locale (utilisateur connecté -> session ->
// cookie -> 'fr') et expose res.locals.locale et res.locals.t à tous les
// rendus. Monté APRÈS setUser, dont il lit res.locals.user.language.
app.use(localeMiddleware);

// Rate limiting
// Les limiteurs ne comptent que les requêtes mutantes : charger le formulaire
// (GET) ne doit pas consommer le quota de tentatives.
const onlyMutations = (req) => req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS";

// Tentatives d'authentification : volontairement bas, c'est la porte d'entrée
// visée par le credential stuffing.
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    skip: onlyMutations,
    message: "Trop de tentatives. Réessaie plus tard.",
});
app.use("/login", authLimiter);
app.use("/register", authLimiter);

// Endpoints qui vérifient le mot de passe courant : même surface de bruteforce
// que /login, mais depuis une session déjà ouverte.
const credentialLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skip: onlyMutations,
    message: "Trop de tentatives. Réessaie plus tard.",
});
app.use("/profile/password", credentialLimiter);
app.use("/profile/email", credentialLimiter);

// API JSON : garde-fou générique contre l'abus (actions power, réinstallations,
// messages de tickets) sans gêner l'usage normal du dashboard.
const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Trop de requêtes. Réessaie dans une minute." },
});
app.use("/api", apiLimiter);

// Template engine with layouts
app.engine("ejs", engine);
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// Libellés, couleurs et formatage des tickets, partagés par les vues client et
// admin. app.locals plutôt que res.locals : ce sont des constantes, pas des
// données de requête.
//
// Nommé `ticketUi` et pas `tickets` : les vues reçoivent déjà une variable
// `tickets` (la liste), et un local de rendu masque toujours celui de l'app.
app.locals.ticketUi = require("./lib/tickets");

// Drapeaux SVG : rendus identiques sur tous les OS (les emoji drapeaux ne
// s'affichent pas sur Windows). Disponible dans tous les gabarits via flagSvg().
app.locals.flagSvg = require("./lib/flags").flagSvg;

// Sonde de disponibilité, destinée à un superviseur externe (UptimeRobot,
// Better Stack, la sonde d'un hébergeur…).
//
// Déclarée avant le CSRF et avant les routes : elle doit répondre même quand
// la session ou le reste de l'application vont mal, et une requête GET sans
// état n'a rien à faire du jeton CSRF.
//
// Elle n'expose aucun détail : un superviseur n'a besoin que du code HTTP, et
// le message d'erreur d'une base injoignable contient souvent l'hôte, le port
// et le nom d'utilisateur.
app.get("/healthz", async (req, res) => {
    const probe = await monitoring.probeDatabase();
    const healthy = probe.status !== "down";
    res.status(healthy ? 200 : 503)
        .set("Cache-Control", "no-store")
        .json({ status: healthy ? "ok" : "error", database: probe.status, latency_ms: probe.latency_ms });
});

// CSRF protection for all POST/PUT/DELETE
app.use(csrfProtection);

// Routes
app.use("/", publicRoutes);
// Base de connaissances publique. Monté sous /docs : le routeur définit "/" et
// "/:slug", il capterait toutes les URL racine s'il était monté à la racine.
app.use("/docs", docsRoutes);
app.use("/", authRoutes);
app.use("/", clientRoutes);
app.use("/", supportRoutes);
app.use("/api", apiRoutes);
app.use("/admin", adminRoutes);

// Error handler
app.use((err, req, res, next) => {
    // Ne jamais journaliser l'objet d'erreur brut : une erreur axios porte
    // `config.headers.Authorization`, ce qui écrirait la clé API Pterodactyl
    // en clair dans les logs.
    console.error(`[Erreur] ${req.method} ${req.originalUrl} :`, err && err.message, err && err.stack);

    const status = err.status || err.statusCode || 500;

    // Journalise l'erreur en base et alerte l'équipe. Détaché : l'écriture ne
    // doit pas retarder la réponse au client, et un incident de journalisation
    // ne doit pas produire une seconde erreur. recordError n'échoue jamais.
    monitoring.recordError(err, req, status).catch(() => {});

    // Réponse déjà commencée (ex : PDF envoyé en flux) : on ne peut plus rendre
    // de page, on laisse Express fermer proprement la connexion.
    if (res.headersSent) {
        return next(err);
    }

    const message = IS_PRODUCTION
        ? "Une erreur est survenue."
        : err.message || "Erreur interne du serveur.";

    // Une erreur survenue avant la session (parsing du corps, store indisponible)
    // laisse res.locals vide : on rétablit les valeurs attendues par les vues,
    // sinon le rendu échoue à son tour et Express expose la stack par défaut.
    res.locals.user = res.locals.user || null;
    res.locals.csrfToken = res.locals.csrfToken || "";
    res.locals.openTicketsCount = res.locals.openTicketsCount || 0;
    res.locals.flash = res.locals.flash || null;
    // Une erreur survenue avant localeMiddleware laisse t/locale absents : les
    // partials (nav, footer) les utilisent, on pose donc un repli neutre (texte
    // renvoyé tel quel) plutôt que de casser le rendu de la page d'erreur.
    res.locals.locale = res.locals.locale || "fr";
    res.locals.t = res.locals.t || ((text) => text);

    res.status(status);

    if (req.path.startsWith("/api/") || (req.headers.accept || "").includes("application/json")) {
        return res.json({ error: message });
    }

    res.render("error", {
        title: "Erreur",
        message,
        user: res.locals.user,
    }, (renderErr, html) => {
        if (renderErr) {
            console.error("Erreur pendant le rendu de la page d'erreur", renderErr);
            return res.type("text/plain").send(message);
        }
        res.send(html);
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

// ---------------------- Filet contre l'arrêt du processus ----------------------
//
// Express 4 ne rattrape PAS les rejets d'un gestionnaire `async` : si un
// handler lève avant son propre try/catch, l'erreur ne passe jamais par le
// gestionnaire d'erreurs ci-dessus, elle devient un rejet non rattrapé — et
// Node 22 arrête alors le processus.
//
// Ce n'est pas une hypothèse : une seule requête POST /admin/locations/:id sans
// le champ `code` faisait tomber tout le site (parseLocationBody appelait
// body.code.trim() hors du try). La cause est corrigée, mais la classe reste :
// n'importe quel handler async peut refaire la même chose demain.
//
// On journalise et on RESTE debout. La requête fautive n'obtient pas de
// réponse et expirera côté client — c'est une requête perdue, contre un service
// entier auparavant. Le rejet est enregistré dans le journal de supervision
// pour qu'il soit visible dans /admin/supervision, pas seulement dans pm2.
process.on("unhandledRejection", (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    console.error("[Rejet non rattrapé]", err.message, err.stack);
    monitoring
        .recordError(err, { method: "ASYNC", path: "/<rejet non rattrapé>" }, 500)
        .catch(() => {});
});

// Une exception non rattrapée laisse en revanche le processus dans un état
// indéterminé : on trace puis on sort, et le superviseur (pm2) redémarre.
process.on("uncaughtException", (err) => {
    console.error("[Exception non rattrapée]", err && err.message, err && err.stack);
    monitoring
        .recordError(err, { method: "FATAL", path: "/<exception non rattrapée>" }, 500)
        .catch(() => {})
        .finally(() => process.exit(1));
});

app.listen(PORT, async () => {
    console.log(`PinCloud server running on http://localhost:${PORT}`);

    // Migrations de schéma additives (idempotentes) : la gestion des échéances
    // repose sur servers.expires_at. On l'applique au démarrage pour qu'un
    // déploiement sans migration manuelle ne laisse pas la fonctionnalité cassée.
    try {
        const count = await runMigrations();
        console.log(`[Migration] Schéma à jour (${count} migration(s) vérifiée(s)).`);

        // Le mot de passe SFTP est celui du compte panel du client, créé
        // aléatoirement au déploiement et jamais communiqué : personne ne
        // pouvait s'en servir. Il est désormais aligné sur le mot de passe
        // PinCloud, mais seulement quand le client le saisit — le clair
        // n'existe nulle part en base, aucune reprise groupée n'est possible.
        // On annonce donc ce qu'il reste à converger plutôt que de laisser
        // croire que le redémarrage a tout réglé.
        try {
            const pending = await panelpassword.countUnsyncedOwners();
            if (pending > 0) {
                console.log(
                    `[SFTP] ${pending} client(s) avec serveur n'ont pas encore de mot de passe panel utilisable. ` +
                    "Chacun sera aligné automatiquement à sa prochaine connexion."
                );
            } else {
                console.log("[SFTP] Tous les clients avec serveur ont un mot de passe panel aligné.");
            }
        } catch (err) {
            console.error("[SFTP] État de l'alignement des mots de passe panel indisponible :", err.message);
        }
    } catch (err) {
        console.error("[Migration] ÉCHEC de la mise à jour du schéma :", err.message);
        console.error("[Migration] La gestion des échéances sera indisponible. Applique la migration à la main :");
        console.error("[Migration]   node db/run-sql.js db/add-server-expiry.sql");
    }

    // Gabarits d'e-mails : insère ceux qui manquent, sans jamais écraser une
    // version retouchée depuis /admin/emails. L'envoi reste désactivé tant que
    // MAIL_ENABLED n'est pas activé — aucun flux ne les utilise aujourd'hui.
    try {
        const created = await ensureTemplates();
        if (created > 0) console.log(`[Mail] ${created} gabarit(s) d'e-mail ajouté(s).`);
    } catch (err) {
        console.error("[Mail] Gabarits indisponibles :", err.message);
    }

    // Tâches de maintenance, lancées au démarrage puis toutes les 6 heures :
    // - factures impayées : suspension après 7 jours, suppression après 14 jours
    // - abonnements échus : suspension à l'échéance, suppression après le délai
    //   de rétention configuré dans /admin/settings
    const SIX_HOURS = 6 * 60 * 60 * 1000;
    const runMaintenance = () => {
        // Le renouvellement automatique passe EN PREMIER, et on l'attend :
        // sinon la vérification d'échéance pourrait suspendre un serveur que
        // le prélèvement s'apprêtait à prolonger.
        runAutoRenewals()
            .catch((err) => console.error("[Renouvellement] Erreur :", err.message))
            .then(() => {
                checkUnpaidInvoices().catch((err) => console.error("[Maintenance] Erreur impayés :", err));
                checkExpiredServers().catch((err) => console.error("[Maintenance] Erreur échéances :", err));
            });
    };
    runMaintenance();
    setInterval(runMaintenance, SIX_HOURS);

    // Sauvegardes automatiques. La passe est évaluée toutes les heures, mais ne
    // crée une sauvegarde que si l'intervalle configuré est écoulé : c'est ce
    // réglage, modifiable à chaud dans /admin/settings, qui fait foi. Sonder
    // plus souvent que le rythme le plus court permet de le respecter sans
    // redémarrer l'application.
    const ONE_HOUR = 60 * 60 * 1000;
    const runBackups = () => {
        runAutoBackups().catch((err) => console.error("[Sauvegardes] Erreur :", err));
    };
    runBackups();
    setInterval(runBackups, ONE_HOUR);

    // Sondes de disponibilité. Rythme plus soutenu que la maintenance : une
    // page de statut qui date de six heures ne renseigne sur rien. Cinq
    // minutes donnent 288 relevés par jour et par composant, ce que la purge
    // à 30 jours garde à une taille négligeable.
    // Adresses de connexion et notifications de déploiement différées.
    // Rythme court : un client qui vient de payer attend son adresse, et
    // l'e-mail « ton serveur est en ligne » ne part qu'une fois qu'elle est
    // connue. Deux minutes est le compromis entre réactivité et sollicitation
    // du panel — la requête ne remonte que les serveurs réellement en attente.
    const TWO_MINUTES = 2 * 60 * 1000;
    const runAddresses = () => {
        refreshPendingAddresses().catch((err) =>
            console.error("[Déploiement] Erreur de rattrapage d'adresse :", err.message));
    };
    runAddresses();
    setInterval(runAddresses, TWO_MINUTES);

    const FIVE_MINUTES = 5 * 60 * 1000;
    const runProbes = () => {
        monitoring.runHealthChecks().catch((err) => console.error("[Supervision] Erreur de sonde :", err.message));
    };
    runProbes();
    setInterval(runProbes, FIVE_MINUTES);

    // Purge quotidienne des relevés et des erreurs traitées.
    const ONE_DAY = 24 * 60 * 60 * 1000;
    const runPurge = () => {
        monitoring.purgeOldHealthChecks().catch(() => {});
        monitoring.purgeOldErrors().catch(() => {});
    };
    setInterval(runPurge, ONE_DAY);
});
