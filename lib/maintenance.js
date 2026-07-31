const { query, pool } = require("../config/database");
const ptero = require("./pterodactyl");
const { getExpiryPolicy } = require("./expiry");
const { getBaseUrl, sendMailSafe, notifyInvoice } = require("./billing");

// ---------------------- Ne notifier qu'une fois ----------------------
// Ces passes tournent toutes les 6 heures (server.js) : sans précaution, le
// même client recevrait le même e-mail quatre fois par jour. Il n'existe pas de
// colonne « e-mail envoyé » et en ajouter une demanderait une migration, hors
// périmètre ici. L'unicité est donc déduite de l'état existant, de deux façons :
//
// 1. Suspension (server.suspended) : l'e-mail n'est envoyé que si la requête
//    UPDATE ... WHERE status <> 'suspended' a réellement modifié une ligne.
//    Le basculement du statut n'a lieu qu'une fois ; aux passes suivantes le
//    serveur est déjà suspendu, la mise à jour ne renvoie rien, rien n'est
//    envoyé. C'est aussi ce qui évite un doublon quand un même serveur porte
//    deux factures impayées.
//
// 2. Relance (invoice.reminder) et échéance proche (server.expiring) : il n'y a
//    aucun changement d'état à observer, on utilise donc une fenêtre temporelle
//    large d'exactement un intervalle de passe. On ne notifie que les
//    enregistrements dont l'âge (ou le temps restant) vient de franchir le
//    seuil pendant les 6 dernières heures : un enregistrement donné ne franchit
//    ce seuil qu'une seule fois, donc une seule passe le voit.
//    Contrepartie assumée : si une passe est sautée (service arrêté plus de
//    6 h), la notification correspondante est perdue plutôt que dupliquée.
const PASS_INTERVAL_HOURS = 6;
// Relance 5 jours après l'émission, soit 2 jours avant la suspension (7 jours).
const REMINDER_AFTER_DAYS = 5;
// Alerte d'échéance quand il reste 3 jours d'abonnement.
const EXPIRING_NOTICE_DAYS = 3;

function formatDay(value) {
    if (!value) return "—";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString("fr-CH", { day: "2-digit", month: "2-digit", year: "numeric" });
}

// Vérifie les factures impayées et applique la politique de non-paiement :
// - après 7 jours : suspension du serveur associé (suspend Pterodactyl + status 'suspended')
// - après 14 jours : suppression définitive du serveur et annulation de la facture
// Empêche deux exécutions simultanées (setInterval + lancement manuel) :
// deux passes concurrentes tenteraient de supprimer les mêmes serveurs.
let running = false;

async function checkUnpaidInvoices() {
    if (running) {
        console.warn("[Maintenance] Une vérification est déjà en cours, exécution ignorée.");
        return { suspended: 0, deleted: 0, skipped: true };
    }
    running = true;
    try {
        return await runUnpaidInvoicesCheck();
    } finally {
        running = false;
    }
}

async function runUnpaidInvoicesCheck() {
    await ptero.ensureConfig();
    const pteroReady = ptero.isConfigured();
    if (!pteroReady) {
        console.warn("[Maintenance] Pterodactyl n'est pas configuré, seules les mises à jour en base seront faites.");
    }

    // --- Relance avant suspension ---
    // Fenêtre d'un intervalle de passe (voir l'explication en tête de fichier) :
    // seules les factures dont l'âge vient de franchir REMINDER_AFTER_DAYS sont
    // relancées, ce qui garantit un seul e-mail par facture.
    const toRemind = await query(
        `SELECT i.*
         FROM invoices i
         JOIN servers s ON s.id = i.server_id AND s.user_id = i.user_id
         WHERE i.status = 'unpaid'
           AND i.amount > 0
           AND s.status <> 'suspended'
           AND i.created_at <= NOW() - make_interval(days => $1::int)
           AND i.created_at >  NOW() - make_interval(days => $1::int, hours => $2::int)`,
        [REMINDER_AFTER_DAYS, PASS_INTERVAL_HOURS]
    );

    for (const invoice of toRemind.rows) {
        // sendMailSafe ne lève jamais : une relance ratée n'interrompt pas la passe.
        const result = await notifyInvoice("invoice.reminder", invoice);
        if (result && result.sent) {
            console.log(`[Maintenance] Relance envoyée pour la facture ${invoice.invoice_number}.`);
        }
    }

    // --- Suspension après 7 jours ---
    // Garde-fous : la facture doit appartenir au propriétaire du serveur et
    // porter un montant réellement dû (une facture à 0 ne suspend rien).
    const toSuspend = await query(
        `SELECT i.id AS invoice_id, i.invoice_number, s.id AS server_id, s.name AS server_name,
                s.status AS server_status, s.pterodactyl_uuid, s.pterodactyl_server_id,
                u.name AS user_name, u.email AS user_email
         FROM invoices i
         JOIN servers s ON s.id = i.server_id AND s.user_id = i.user_id
         JOIN users u ON u.id = s.user_id
         WHERE i.status = 'unpaid'
           AND i.amount > 0
           AND i.created_at < NOW() - INTERVAL '7 days'
           AND s.status <> 'suspended'`
    );

    let suspendedCount = 0;
    for (const row of toSuspend.rows) {
        try {
            if (pteroReady && row.pterodactyl_server_id) {
                await ptero.suspendServer(row.pterodactyl_server_id);
            }
            // RETURNING + garde sur le statut : la ligne n'est modifiée qu'au
            // moment du basculement réel. C'est ce qui porte l'unicité de
            // l'e-mail de suspension (deux factures impayées sur le même
            // serveur, ou une passe suivante, ne renvoient rien).
            const updated = await query(
                "UPDATE servers SET status = 'suspended' WHERE id = $1 AND status <> 'suspended' RETURNING id",
                [row.server_id]
            );
            if (updated.rowCount === 0) continue;
            suspendedCount += 1;
            console.log(`[Maintenance] Serveur #${row.server_id} (${row.server_name}) suspendu : facture ${row.invoice_number} impayée depuis plus de 7 jours.`);

            const baseUrl = await getBaseUrl();
            await sendMailSafe(
                "server.suspended",
                row.user_email,
                {
                    client_name: row.user_name || "",
                    client_email: row.user_email,
                    server_name: row.server_name,
                    reason: `la facture ${row.invoice_number} est impayée depuis plus de 7 jours.`,
                    invoice_url: `${baseUrl}/invoices/${row.invoice_id}`,
                },
                ` (serveur #${row.server_id})`
            );
        } catch (err) {
            console.error(`[Maintenance] Échec de la suspension du serveur #${row.server_id} (facture ${row.invoice_number}) :`, err.message);
        }
    }

    // --- Suppression après 14 jours ---
    // Mêmes garde-fous que pour la suspension : suppression définitive, on ne
    // touche qu'aux serveurs du client réellement débiteur.
    const toDelete = await query(
        `SELECT i.id AS invoice_id, i.invoice_number, s.id AS server_id, s.name AS server_name,
                s.pterodactyl_server_id
         FROM invoices i
         JOIN servers s ON s.id = i.server_id AND s.user_id = i.user_id
         WHERE i.status = 'unpaid'
           AND i.amount > 0
           AND i.created_at < NOW() - INTERVAL '14 days'`
    );

    const deletedServerIds = new Set();
    for (const row of toDelete.rows) {
        try {
            if (!deletedServerIds.has(row.server_id)) {
                if (pteroReady && row.pterodactyl_server_id) {
                    try {
                        await ptero.deleteServer(row.pterodactyl_server_id);
                    } catch (e) {
                        console.error(`[Maintenance] Erreur Pterodactyl lors de la suppression du serveur #${row.server_id} :`, e.message);
                    }
                }
                await query("DELETE FROM servers WHERE id = $1", [row.server_id]);
                deletedServerIds.add(row.server_id);
                console.log(`[Maintenance] Serveur #${row.server_id} (${row.server_name}) supprimé : facture ${row.invoice_number} impayée depuis plus de 14 jours.`);
            }
            await query("UPDATE invoices SET status = 'cancelled' WHERE id = $1", [row.invoice_id]);
        } catch (err) {
            console.error(`[Maintenance] Échec de la suppression pour la facture ${row.invoice_number} :`, err.message);
        }
    }

    return {
        suspended: suspendedCount,
        reminded: toRemind.rows.length,
        deleted: deletedServerIds.size,
    };
}

// Applique la politique de fin d'abonnement sur les serveurs dont l'échéance
// (servers.expires_at) est dépassée :
// - après EXPIRY_SUSPEND_GRACE_DAYS jours : suspension du serveur
// - après EXPIRY_DELETE_AFTER_DAYS jours : suppression définitive (0 = jamais)
// Un serveur sans expires_at n'expire pas.
async function checkExpiredServers() {
    const { suspendGraceDays, deleteAfterDays } = await getExpiryPolicy();

    await ptero.ensureConfig();
    const pteroReady = ptero.isConfigured();
    if (!pteroReady) {
        console.warn("[Expiration] Pterodactyl n'est pas configuré, seules les mises à jour en base seront faites.");
    }

    // --- Alerte « échéance proche » ---
    // Fenêtre d'un intervalle de passe : on ne prévient qu'au moment où le temps
    // restant vient de passer sous EXPIRING_NOTICE_DAYS, jamais à chaque passe.
    const expiringSoon = await query(
        `SELECT s.id, s.name, s.expires_at, u.name AS user_name, u.email AS user_email
         FROM servers s
         JOIN users u ON u.id = s.user_id
         WHERE s.expires_at IS NOT NULL
           AND s.status <> 'suspended'
           AND s.expires_at <= NOW() + make_interval(days => $1::int)
           AND s.expires_at >  NOW() + make_interval(days => $1::int) - make_interval(hours => $2::int)`,
        [EXPIRING_NOTICE_DAYS, PASS_INTERVAL_HOURS]
    );

    for (const server of expiringSoon.rows) {
        const baseUrl = await getBaseUrl();
        const result = await sendMailSafe(
            "server.expiring",
            server.user_email,
            {
                client_name: server.user_name || "",
                client_email: server.user_email,
                server_name: server.name,
                expiry_date: formatDay(server.expires_at),
                // Le formulaire de renouvellement est sur la page du serveur.
                renew_url: `${baseUrl}/servers/${server.id}`,
            },
            ` (serveur #${server.id})`
        );
        if (result && result.sent) {
            console.log(`[Expiration] Alerte d'échéance envoyée pour le serveur #${server.id} (${server.name}).`);
        }
    }

    // --- Suspension des abonnements échus ---
    const toSuspend = await query(
        `SELECT s.id, s.name, s.expires_at, s.pterodactyl_server_id,
                u.name AS user_name, u.email AS user_email
         FROM servers s
         JOIN users u ON u.id = s.user_id
         WHERE s.expires_at IS NOT NULL
           AND s.expires_at + make_interval(days => $1::int) <= NOW()
           AND s.status <> 'suspended'`,
        [suspendGraceDays]
    );

    let suspendedCount = 0;
    for (const server of toSuspend.rows) {
        try {
            if (pteroReady && server.pterodactyl_server_id) {
                await ptero.suspendServer(server.pterodactyl_server_id);
            }
            // Même garde que pour les impayés : l'e-mail ne part qu'au
            // basculement effectif du statut, pas à chaque passe.
            const updated = await query(
                "UPDATE servers SET status = 'suspended' WHERE id = $1 AND status <> 'suspended' RETURNING id",
                [server.id]
            );
            if (updated.rowCount === 0) continue;
            suspendedCount += 1;
            console.log(`[Expiration] Serveur #${server.id} (${server.name}) suspendu : abonnement échu le ${new Date(server.expires_at).toISOString()}.`);

            const baseUrl = await getBaseUrl();
            await sendMailSafe(
                "server.suspended",
                server.user_email,
                {
                    client_name: server.user_name || "",
                    client_email: server.user_email,
                    server_name: server.name,
                    reason: `l'abonnement est arrivé à échéance le ${formatDay(server.expires_at)}.`,
                    // Pas de facture précise ici : on renvoie vers la liste des
                    // factures, d'où part le renouvellement.
                    invoice_url: `${baseUrl}/invoices`,
                },
                ` (serveur #${server.id})`
            );
        } catch (err) {
            console.error(`[Expiration] Échec de la suspension du serveur #${server.id} :`, err.message);
        }
    }

    // --- Suppression après le délai de rétention ---
    let deleted = 0;
    if (deleteAfterDays > 0) {
        const toDelete = await query(
            `SELECT id, name, expires_at, pterodactyl_server_id
             FROM servers
             WHERE expires_at IS NOT NULL
               AND expires_at + make_interval(days => $1::int) <= NOW()`,
            [deleteAfterDays]
        );

        for (const server of toDelete.rows) {
            try {
                if (pteroReady && server.pterodactyl_server_id) {
                    try {
                        await ptero.deleteServer(server.pterodactyl_server_id);
                    } catch (e) {
                        console.error(`[Expiration] Erreur Pterodactyl lors de la suppression du serveur #${server.id} :`, e.message);
                    }
                }
                await query("DELETE FROM servers WHERE id = $1", [server.id]);
                deleted += 1;
                console.log(`[Expiration] Serveur #${server.id} (${server.name}) supprimé : échu depuis plus de ${deleteAfterDays} jour(s).`);
            } catch (err) {
                console.error(`[Expiration] Échec de la suppression du serveur #${server.id} :`, err.message);
            }
        }
    }

    return { suspended: suspendedCount, expiringNotified: expiringSoon.rows.length, deleted };
}

// Exécution manuelle : npm run maintenance:check
if (require.main === module) {
    Promise.resolve()
        .then(async () => {
            const unpaid = await checkUnpaidInvoices();
            console.log(`[Maintenance] Impayés : ${unpaid.reminded || 0} relance(s), ${unpaid.suspended} serveur(s) suspendu(s), ${unpaid.deleted} serveur(s) supprimé(s).`);
            const expired = await checkExpiredServers();
            console.log(`[Maintenance] Échéances : ${expired.expiringNotified || 0} alerte(s), ${expired.suspended} serveur(s) suspendu(s), ${expired.deleted} serveur(s) supprimé(s).`);
            await pool.end();
            process.exit(0);
        })
        .catch(async (err) => {
            console.error("[Maintenance] Erreur :", err);
            await pool.end().catch(() => {});
            process.exit(1);
        });
}

module.exports = { checkUnpaidInvoices, checkExpiredServers };
