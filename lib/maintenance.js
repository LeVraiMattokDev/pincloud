const { query, pool } = require("../config/database");
const ptero = require("./pterodactyl");
const { getExpiryPolicy } = require("./expiry");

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

    // --- Suspension après 7 jours ---
    // Garde-fous : la facture doit appartenir au propriétaire du serveur et
    // porter un montant réellement dû (une facture à 0 ne suspend rien).
    const toSuspend = await query(
        `SELECT i.id AS invoice_id, i.invoice_number, s.id AS server_id, s.name AS server_name,
                s.status AS server_status, s.pterodactyl_uuid, s.pterodactyl_server_id
         FROM invoices i
         JOIN servers s ON s.id = i.server_id AND s.user_id = i.user_id
         WHERE i.status = 'unpaid'
           AND i.amount > 0
           AND i.created_at < NOW() - INTERVAL '7 days'
           AND s.status <> 'suspended'`
    );

    for (const row of toSuspend.rows) {
        try {
            if (pteroReady && row.pterodactyl_server_id) {
                await ptero.suspendServer(row.pterodactyl_server_id);
            }
            await query("UPDATE servers SET status = 'suspended' WHERE id = $1", [row.server_id]);
            console.log(`[Maintenance] Serveur #${row.server_id} (${row.server_name}) suspendu : facture ${row.invoice_number} impayée depuis plus de 7 jours.`);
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
        suspended: toSuspend.rows.length,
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

    // --- Suspension des abonnements échus ---
    const toSuspend = await query(
        `SELECT id, name, expires_at, pterodactyl_server_id
         FROM servers
         WHERE expires_at IS NOT NULL
           AND expires_at + make_interval(days => $1::int) <= NOW()
           AND status <> 'suspended'`,
        [suspendGraceDays]
    );

    for (const server of toSuspend.rows) {
        try {
            if (pteroReady && server.pterodactyl_server_id) {
                await ptero.suspendServer(server.pterodactyl_server_id);
            }
            await query("UPDATE servers SET status = 'suspended' WHERE id = $1", [server.id]);
            console.log(`[Expiration] Serveur #${server.id} (${server.name}) suspendu : abonnement échu le ${new Date(server.expires_at).toISOString()}.`);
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

    return { suspended: toSuspend.rows.length, deleted };
}

// Exécution manuelle : npm run maintenance:check
if (require.main === module) {
    Promise.resolve()
        .then(async () => {
            const unpaid = await checkUnpaidInvoices();
            console.log(`[Maintenance] Impayés : ${unpaid.suspended} serveur(s) suspendu(s), ${unpaid.deleted} serveur(s) supprimé(s).`);
            const expired = await checkExpiredServers();
            console.log(`[Maintenance] Échéances : ${expired.suspended} serveur(s) suspendu(s), ${expired.deleted} serveur(s) supprimé(s).`);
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
