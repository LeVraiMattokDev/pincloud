const { query, pool } = require("../config/database");
const ptero = require("./pterodactyl");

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

// Exécution manuelle : npm run maintenance:check
if (require.main === module) {
    checkUnpaidInvoices()
        .then(async (result) => {
            console.log(`[Maintenance] Terminé : ${result.suspended} serveur(s) suspendu(s), ${result.deleted} serveur(s) supprimé(s).`);
            await pool.end();
            process.exit(0);
        })
        .catch(async (err) => {
            console.error("[Maintenance] Erreur :", err);
            await pool.end().catch(() => {});
            process.exit(1);
        });
}

module.exports = { checkUnpaidInvoices };
