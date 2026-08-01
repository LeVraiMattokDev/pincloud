// Supervision : journal des erreurs, sondes de santé, alertes.
//
// Avant, une erreur partait dans la sortie de pm2 et disparaissait à la
// rotation des logs. On ne savait ni si elle se répétait, ni depuis quand, ni
// combien de clients elle touchait. Le premier signal d'une panne était un
// ticket.
//
// Règle qui gouverne tout ce fichier : la supervision ne doit jamais casser ce
// qu'elle observe. Aucune fonction ne lève, aucune n'attend un réseau lent sur
// le chemin d'une requête HTTP.

const crypto = require("crypto");
const { query } = require("../config/database");
const discord = require("./discord");

// --- Empreinte d'une erreur --------------------------------------------------
// Deux occurrences du même bug doivent tomber sur la même ligne. On normalise
// donc ce qui varie d'une occurrence à l'autre — identifiants, UUID, montants,
// dates — avant de hacher.
function fingerprintOf(err, req) {
    const message = String((err && err.message) || "erreur inconnue")
        .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
        .replace(/\b\d{4}-\d{2}-\d{2}[T ][\d:.]+/g, "<date>")
        .replace(/\b\d+\b/g, "<n>")
        .slice(0, 500);

    // Le chemin subit le même traitement : /servers/12 et /servers/98 sont la
    // même route, donc le même bug.
    //
    // req.route.path est relatif au routeur qui a traité la requête : sans
    // req.baseUrl, une erreur sur POST /admin/offers était journalisée
    // « POST /offers », indiscernable d'une route publique de même nom.
    const routePath = req && req.route ? req.route.path : (req && req.path) || "";
    const base = req && req.baseUrl ? req.baseUrl : "";
    const path = String(`${base}${routePath}` || "")
        .replace(/\/\d+/g, "/<id>")
        .slice(0, 200);

    return {
        message,
        hash: crypto.createHash("sha256").update(`${message}|${path}`).digest("hex").slice(0, 64),
        path,
    };
}

// --- Anti-inondation des alertes ---------------------------------------------
// Une erreur qui se déclenche à chaque requête ne doit pas produire une alerte
// Discord par requête. Une seule alerte par empreinte et par fenêtre.
const ALERT_WINDOW_MS = 15 * 60 * 1000;
const lastAlertAt = new Map();

function shouldAlert(hash) {
    const now = Date.now();
    const previous = lastAlertAt.get(hash);
    if (previous && now - previous < ALERT_WINDOW_MS) return false;
    lastAlertAt.set(hash, now);

    // La carte est bornée : sans ça, un attaquant générant des erreurs variées
    // la ferait croître indéfiniment.
    if (lastAlertAt.size > 500) {
        for (const [key, at] of lastAlertAt) {
            if (now - at > ALERT_WINDOW_MS) lastAlertAt.delete(key);
        }
    }
    return true;
}

// --- Enregistrement d'une erreur ---------------------------------------------
// Regroupe par empreinte : N occurrences donnent une ligne avec un compteur.
// Une erreur déjà marquée « traitée » qui réapparaît redevient ouverte — c'est
// l'information utile, pas le fait qu'elle ait été vue un jour.
async function recordError(err, req, status) {
    try {
        const { message, hash, path } = fingerprintOf(err, req);

        const result = await query(
            `INSERT INTO app_errors (fingerprint, message, stack, method, path, status, last_user_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (fingerprint) DO UPDATE SET
                 occurrences = app_errors.occurrences + 1,
                 last_seen_at = NOW(),
                 resolved_at = NULL,
                 stack = EXCLUDED.stack,
                 status = EXCLUDED.status,
                 last_user_id = EXCLUDED.last_user_id
             RETURNING id, occurrences, (xmax = 0) AS is_new`,
            [
                hash,
                message,
                String((err && err.stack) || "").slice(0, 8000),
                req && req.method ? String(req.method).slice(0, 10) : null,
                path || (req && req.originalUrl ? String(req.originalUrl).slice(0, 200) : null),
                status || 500,
                req && req.session && req.session.userId ? req.session.userId : null,
            ]
        );

        const row = result.rows[0];

        // Alerte Discord pour les erreurs serveur seulement : une 404 ou une
        // 403 est un comportement normal, pas un incident.
        if (row && status >= 500 && shouldAlert(hash)) {
            discord
                .notifyError({
                    message,
                    method: req && req.method,
                    path: path || (req && req.originalUrl),
                    occurrences: row.occurrences,
                    isNew: row.is_new,
                })
                .catch(() => {});
        }

        return row;
    } catch (e) {
        // Table absente (migration non appliquée) ou base injoignable : on ne
        // fait pas échouer la requête pour un problème de journalisation.
        if (!e || e.code !== "42P01") {
            console.error("[Supervision] Enregistrement de l'erreur impossible :", e.message);
        }
        return null;
    }
}

async function listErrors({ includeResolved = false, limit = 100 } = {}) {
    const result = await query(
        `SELECT e.*, u.email AS last_user_email
         FROM app_errors e
         LEFT JOIN users u ON u.id = e.last_user_id
         ${includeResolved ? "" : "WHERE e.resolved_at IS NULL"}
         ORDER BY e.last_seen_at DESC
         LIMIT $1`,
        [Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500)]
    );
    return result.rows;
}

async function countUnresolvedErrors() {
    try {
        const result = await query("SELECT COUNT(*)::int AS n FROM app_errors WHERE resolved_at IS NULL");
        return result.rows[0].n;
    } catch (e) {
        return 0;
    }
}

async function resolveError(id) {
    const result = await query(
        "UPDATE app_errors SET resolved_at = NOW() WHERE id = $1 AND resolved_at IS NULL RETURNING id",
        [id]
    );
    return result.rowCount > 0;
}

async function deleteError(id) {
    const result = await query("DELETE FROM app_errors WHERE id = $1 RETURNING id", [id]);
    return result.rowCount > 0;
}

// Purge des erreurs traitées et anciennes, appelée par la passe de maintenance.
async function purgeOldErrors(days = 90) {
    try {
        const result = await query(
            `DELETE FROM app_errors
             WHERE resolved_at IS NOT NULL AND last_seen_at < NOW() - make_interval(days => $1::int)`,
            [days]
        );
        return result.rowCount;
    } catch (e) {
        return 0;
    }
}

// --- Sondes ------------------------------------------------------------------
// Chaque sonde renvoie { component, status, latency_ms, detail } et ne lève
// jamais : une sonde en échec est un résultat, pas une exception.
async function probeDatabase() {
    const started = Date.now();
    try {
        await query("SELECT 1");
        const latency = Date.now() - started;
        return {
            component: "database",
            // Une base qui répond en plus d'une seconde n'est pas « up ».
            status: latency > 1000 ? "degraded" : "up",
            latency_ms: latency,
            detail: null,
        };
    } catch (e) {
        return { component: "database", status: "down", latency_ms: Date.now() - started, detail: e.message.slice(0, 200) };
    }
}

async function probePterodactyl() {
    const started = Date.now();
    try {
        const ptero = require("./pterodactyl");
        await ptero.ensureConfig();
        if (!ptero.isConfigured()) {
            return { component: "panel", status: "unknown", latency_ms: null, detail: "Non configuré" };
        }
        const ok = await ptero.ping();
        return {
            component: "panel",
            status: ok ? "up" : "down",
            latency_ms: Date.now() - started,
            detail: ok ? null : "Le panel ne répond pas",
        };
    } catch (e) {
        return { component: "panel", status: "down", latency_ms: Date.now() - started, detail: String(e.message).slice(0, 200) };
    }
}

async function probeMail() {
    try {
        const mailer = require("./mailer");
        await mailer.ensureConfig();
        const config = mailer.getConfigSummary();
        if (!config.enabled) return { component: "mail", status: "unknown", latency_ms: null, detail: "Envoi désactivé" };
        if (!config.configured) return { component: "mail", status: "down", latency_ms: null, detail: "SMTP non configuré" };
        return { component: "mail", status: "up", latency_ms: null, detail: null };
    } catch (e) {
        return { component: "mail", status: "unknown", latency_ms: null, detail: String(e.message).slice(0, 200) };
    }
}

async function probeStripe() {
    try {
        const stripeLib = require("./stripe");
        await stripeLib.ensureConfig();
        return {
            component: "payments",
            status: stripeLib.isConfigured() ? "up" : "unknown",
            latency_ms: null,
            detail: stripeLib.isConfigured() ? null : "Non configuré",
        };
    } catch (e) {
        return { component: "payments", status: "unknown", latency_ms: null, detail: String(e.message).slice(0, 200) };
    }
}

// Exécute toutes les sondes en parallèle et enregistre le relevé.
async function runHealthChecks({ persist = true } = {}) {
    const results = await Promise.all([probeDatabase(), probePterodactyl(), probeMail(), probeStripe()]);

    if (persist) {
        try {
            // Un seul INSERT pour les quatre lignes.
            const values = results.map((_, i) => `($${i * 4 + 1}, $${i * 4 + 2}, $${i * 4 + 3}, $${i * 4 + 4})`).join(", ");
            const params = results.flatMap((r) => [r.component, r.status, r.latency_ms, r.detail]);
            await query(`INSERT INTO health_checks (component, status, latency_ms, detail) VALUES ${values}`, params);
        } catch (e) {
            if (!e || e.code !== "42P01") {
                console.error("[Supervision] Relevé non enregistré :", e.message);
            }
        }
    }

    return results;
}

// Dernier état connu de chaque composant, plus la disponibilité sur 24 h.
async function getStatusSummary() {
    const [latest, uptime, incidents] = await Promise.all([
        query(
            `SELECT DISTINCT ON (component) component, status, latency_ms, detail, checked_at
             FROM health_checks
             ORDER BY component, checked_at DESC`
        ),
        query(
            `SELECT component,
                    COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE status = 'up')::int AS ok
             FROM health_checks
             WHERE checked_at > NOW() - INTERVAL '24 hours'
               AND status <> 'unknown'
             GROUP BY component`
        ),
        query(
            `SELECT * FROM status_incidents
             WHERE resolved_at IS NULL OR started_at > NOW() - INTERVAL '7 days'
             ORDER BY started_at DESC
             LIMIT 20`
        ),
    ]);

    const uptimeByComponent = {};
    uptime.rows.forEach((row) => {
        uptimeByComponent[row.component] = row.total > 0 ? Math.round((row.ok / row.total) * 1000) / 10 : null;
    });

    return {
        components: latest.rows.map((row) => ({ ...row, uptime24h: uptimeByComponent[row.component] ?? null })),
        incidents: incidents.rows,
    };
}

// Purge des relevés : on garde 30 jours, sinon la table grossit sans fin.
async function purgeOldHealthChecks(days = 30) {
    try {
        const result = await query(
            "DELETE FROM health_checks WHERE checked_at < NOW() - make_interval(days => $1::int)",
            [days]
        );
        return result.rowCount;
    } catch (e) {
        return 0;
    }
}

module.exports = {
    fingerprintOf,
    recordError,
    listErrors,
    countUnresolvedErrors,
    resolveError,
    deleteError,
    purgeOldErrors,
    runHealthChecks,
    getStatusSummary,
    purgeOldHealthChecks,
    probeDatabase,
};
