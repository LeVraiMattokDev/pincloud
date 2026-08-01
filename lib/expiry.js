const { query } = require("../config/database");
const { getSetting } = require("./settings");
const ptero = require("./pterodactyl");

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Seuils d'alerte affichés au client (en jours restants)
const CRITICAL_DAYS = 3;
const SOON_DAYS = 7;

// Politique d'expiration par défaut, surchargeable dans /admin/settings :
// - EXPIRY_SUSPEND_GRACE_DAYS : jours de tolérance après l'échéance avant suspension
// - EXPIRY_DELETE_AFTER_DAYS : jours après l'échéance avant suppression définitive (0 = jamais)
// - EXPIRY_DELETE_WARN_DAYS : jours AVANT cette suppression où l'on prévient le
//   client une dernière fois (0 = pas d'avertissement). La destruction était
//   jusqu'ici totalement silencieuse : « échéance proche », « suspendu », puis
//   plus rien jusqu'à la perte définitive des données.
const DEFAULT_SUSPEND_GRACE_DAYS = 0;
const DEFAULT_DELETE_AFTER_DAYS = 7;
const DEFAULT_DELETE_WARN_DAYS = 3;

function parseDays(...candidates) {
    for (const candidate of candidates) {
        if (candidate === undefined || candidate === null || candidate === "") continue;
        const value = parseInt(candidate, 10);
        if (Number.isInteger(value) && value >= 0) return value;
    }
    return 0;
}

async function getExpiryPolicy() {
    const [suspendRaw, deleteRaw, warnRaw] = await Promise.all([
        getSetting("EXPIRY_SUSPEND_GRACE_DAYS", ""),
        getSetting("EXPIRY_DELETE_AFTER_DAYS", ""),
        getSetting("EXPIRY_DELETE_WARN_DAYS", ""),
    ]);

    return {
        suspendGraceDays: parseDays(suspendRaw, process.env.EXPIRY_SUSPEND_GRACE_DAYS, DEFAULT_SUSPEND_GRACE_DAYS),
        deleteAfterDays: parseDays(deleteRaw, process.env.EXPIRY_DELETE_AFTER_DAYS, DEFAULT_DELETE_AFTER_DAYS),
        deleteWarnDays: parseDays(warnRaw, process.env.EXPIRY_DELETE_WARN_DAYS, DEFAULT_DELETE_WARN_DAYS),
    };
}

function formatDate(date) {
    return date.toLocaleDateString("fr-CH", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function pluralize(value, singular, plural) {
    return `${value} ${value > 1 ? plural : singular}`;
}

// Durée lisible : { text, count, feminine } pour accorder « restant(e)(s) »
function humanizeDuration(ms) {
    const totalHours = Math.floor(ms / (60 * 60 * 1000));
    if (totalHours < 1) {
        const minutes = Math.max(Math.floor(ms / (60 * 1000)), 0);
        return { text: pluralize(minutes, "minute", "minutes"), count: minutes, feminine: true };
    }
    if (totalHours < 48) {
        return { text: pluralize(totalHours, "heure", "heures"), count: totalHours, feminine: true };
    }
    // `ceil`, comme daysLeft ci-dessous et comme le prorata du changement de
    // gamme (lib/offerchange.js) : un serveur qui expire dans 39 j et quelques
    // heures affichait « 39 jours restants » (floor) tandis que la montée en
    // gamme facturait « 40 jours » (ceil). Les deux comptent désormais pareil.
    const days = Math.ceil(ms / MS_PER_DAY);
    if (days < 60) {
        return { text: pluralize(days, "jour", "jours"), count: days, feminine: false };
    }
    const months = Math.floor(days / 30);
    return { text: pluralize(months, "mois", "mois"), count: months, feminine: false };
}

// État d'échéance d'un serveur, utilisé par les vues client, l'API et le panel admin.
// Un serveur sans expires_at est considéré comme « sans échéance » (illimité).
function expiryState(server) {
    const raw = server && server.expires_at ? server.expires_at : null;
    if (!raw) {
        return {
            hasExpiry: false,
            expiresAt: null,
            dateLabel: "—",
            msLeft: null,
            daysLeft: null,
            expired: false,
            level: "none",
            label: "Sans échéance",
            shortLabel: "Illimité",
        };
    }

    const expiresAt = raw instanceof Date ? raw : new Date(raw);
    const msLeft = expiresAt.getTime() - Date.now();
    const daysLeft = Math.ceil(msLeft / MS_PER_DAY);
    const dateLabel = formatDate(expiresAt);

    if (msLeft <= 0) {
        return {
            hasExpiry: true,
            expiresAt,
            dateLabel,
            msLeft,
            daysLeft,
            expired: true,
            level: "expired",
            label: `Expiré depuis ${humanizeDuration(-msLeft).text}`,
            shortLabel: "Expiré",
        };
    }

    const remaining = humanizeDuration(msLeft);
    const agreement = (remaining.feminine ? "e" : "") + (remaining.count > 1 ? "s" : "");
    return {
        hasExpiry: true,
        expiresAt,
        dateLabel,
        msLeft,
        daysLeft,
        expired: false,
        level: daysLeft <= CRITICAL_DAYS ? "critical" : daysLeft <= SOON_DAYS ? "soon" : "ok",
        label: `${remaining.text} restant${agreement}`,
        shortLabel: remaining.text,
    };
}

// Ajoute l'état d'échéance à un serveur (ou à une liste) pour les vues et l'API
function withExpiry(server) {
    if (!server) return server;
    if (Array.isArray(server)) return server.map(withExpiry);
    return { ...server, expiry: expiryState(server) };
}

// ---------------------- Avertissement de suppression ----------------------
// servers.deletion_warned_at porte l'unicité de l'e-mail « suppression
// imminente » (voir lib/maintenance.js). Dès que l'échéance bouge, le drapeau
// doit repartir de zéro : un client qui renouvelle, puis laisse à nouveau
// expirer son serveur des mois plus tard, doit être averti une seconde fois.
//
// Best-effort et jamais bloquant : c'est une écriture accessoire, elle ne doit
// pas faire échouer un renouvellement encaissé. Si la migration
// db/add-deletion-emails.sql n'est pas encore appliquée (42703), on l'ignore
// silencieusement — sans colonne, aucun avertissement n'est envoyé de toute
// façon.
async function clearDeletionWarning(serverId) {
    try {
        await query(
            "UPDATE servers SET deletion_warned_at = NULL WHERE id = $1 AND deletion_warned_at IS NOT NULL",
            [serverId]
        );
    } catch (err) {
        if (err && err.code === "42703") return;
        console.error(`[Expiry] Réinitialisation de l'avertissement de suppression impossible pour le serveur #${serverId} :`, err.message);
    }
}

// Prolonge l'échéance d'un serveur de N mois.
// On repart de l'échéance en cours si elle est encore dans le futur (le temps
// restant n'est jamais perdu), sinon de maintenant.
async function extendServerExpiry(serverId, months) {
    const count = parseInt(months, 10);
    if (!Number.isInteger(count) || count <= 0) return null;

    const result = await query(
        `UPDATE servers
         SET expires_at = GREATEST(COALESCE(expires_at, NOW()), NOW()) + make_interval(months => $2::int)
         WHERE id = $1
         RETURNING *`,
        [serverId, count]
    );
    if (result.rowCount === 0) return null;

    // L'échéance a bougé : l'avertissement de suppression pourra repartir si le
    // serveur expire de nouveau plus tard.
    await clearDeletionWarning(serverId);
    return result.rows[0];
}

// Fixe une échéance précise (ou la retire avec null = serveur sans limite de durée)
async function setServerExpiry(serverId, expiresAt) {
    const result = await query(
        "UPDATE servers SET expires_at = $2 WHERE id = $1 RETURNING *",
        [serverId, expiresAt]
    );
    if (result.rowCount === 0) return null;

    await clearDeletionWarning(serverId);
    return result.rows[0];
}

// Durée facturée par une facture : on prend la plus longue période de ses lignes
// (une facture de renouvellement porte la durée dans ses items).
function invoiceMonths(invoice, fallback = 1) {
    const items = Array.isArray(invoice && invoice.items) ? invoice.items : [];
    const months = items
        .map((item) => parseInt(item.months, 10))
        .filter((value) => Number.isInteger(value) && value > 0);
    if (months.length === 0) return fallback;
    return Math.max(...months);
}

// Réactive un serveur qui avait été suspendu parce que son abonnement était échu.
// On ne réactive que dans ce cas précis : serveur suspendu, échéance dépassée avant
// le renouvellement, et plus aucune facture impayée (une suspension pour impayé ou
// une suspension décidée par un admin sur un serveur encore valide reste en place).
// Relève la suspension d'un serveur qui vient d'être renouvelé.
//
// `server` est l'instantané lu AVANT la prolongation. C'est voulu pour
// `expires_at` : c'est l'ancienne échéance qui dit si la suspension était bien
// due à l'expiration, et non à un impayé ou à une décision de l'équipe.
//
// Mais le STATUT, lui, doit être relu. Il était pris sur ce même instantané, et
// la passe de maintenance peut suspendre le serveur entre la lecture et cet
// appel : l'instantané disait alors « pas suspendu », la réactivation était
// refusée, et le client se retrouvait suspendu après avoir payé, sans rien
// pour l'en sortir.
async function reactivateAfterRenewal(server) {
    if (!server) return false;
    if (!server.expires_at || new Date(server.expires_at).getTime() > Date.now()) return false;

    const unpaid = await query(
        "SELECT COUNT(*) AS count FROM invoices WHERE server_id = $1 AND status = 'unpaid'",
        [server.id]
    );
    if (parseInt(unpaid.rows[0].count, 10) > 0) return false;

    // La base tranche : l'UPDATE ne rend une ligne que si le serveur est
    // réellement suspendu à cet instant. Deux réactivations concurrentes n'en
    // produisent donc qu'une, et un serveur jamais suspendu n'est pas touché.
    const reactivated = await query(
        "UPDATE servers SET status = 'running' WHERE id = $1 AND status = 'suspended' RETURNING id, pterodactyl_server_id, name",
        [server.id]
    );
    if (reactivated.rowCount === 0) return false;

    // Le serveur repart : plus rien ne le menace de suppression, le drapeau
    // d'avertissement est remis à zéro. extendServerExpiry() l'a déjà fait sur
    // le chemin du renouvellement, c'est ici une sécurité pour tout appelant
    // qui réactiverait sans passer par lui.
    await clearDeletionWarning(server.id);

    // Panel après la base, comme les passes de maintenance : l'écriture locale
    // fait foi, et un panel injoignable ne doit pas laisser un client payé
    // suspendu en base. L'écart éventuel se rattrape au prochain renouvellement
    // ou à la main.
    const row = reactivated.rows[0];
    await ptero.ensureConfig();
    if (ptero.isConfigured() && row.pterodactyl_server_id) {
        try {
            await ptero.unsuspendServer(row.pterodactyl_server_id);
        } catch (err) {
            console.error(`[Expiry] Échec de la réactivation Pterodactyl du serveur #${server.id} :`, err.message);
        }
    }
    console.log(`[Expiry] Serveur #${server.id} (${row.name}) réactivé après renouvellement.`);
    return true;
}

// Prolonge l'échéance du serveur lié à une facture payée (renouvellement).
// Le déploiement initial passe par deployServer() qui pose déjà l'échéance et dont
// la facture n'est liée au serveur qu'après coup : elle n'entre donc pas ici.
// À n'appeler que sur la transition impayée -> payée, pour ne pas prolonger deux fois.
async function renewServerFromInvoice(invoice) {
    if (!invoice || !invoice.server_id || invoice.status !== "paid") return null;

    const serverResult = await query("SELECT * FROM servers WHERE id = $1", [invoice.server_id]);
    const server = serverResult.rows[0];
    if (!server) return null;

    const months = invoiceMonths(invoice, parseInt(server.months, 10) || 1);
    const updated = await extendServerExpiry(server.id, months);
    if (!updated) return null;

    console.log(
        `[Expiry] Serveur #${server.id} (${server.name}) prolongé de ${months} mois ` +
        `via la facture ${invoice.invoice_number} — nouvelle échéance : ${new Date(updated.expires_at).toISOString()}.`
    );

    // server porte encore l'ancienne échéance : c'est elle qui dit si le serveur
    // était suspendu pour cause d'expiration.
    await reactivateAfterRenewal(server);
    return updated;
}

module.exports = {
    MS_PER_DAY,
    getExpiryPolicy,
    expiryState,
    withExpiry,
    extendServerExpiry,
    setServerExpiry,
    clearDeletionWarning,
    invoiceMonths,
    renewServerFromInvoice,
    reactivateAfterRenewal,
};
