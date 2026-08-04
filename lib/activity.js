// Journal d'activité : qui a fait quoi sur un serveur.
//
// Règle d'or : consigner une action ne doit JAMAIS faire échouer cette action.
// Toutes les écritures avalent leurs erreurs — un journal indisponible n'est
// pas une raison de refuser un redémarrage à un client.
const { query } = require("../config/database");

// Libellés lisibles par action. La clé technique reste en base (stable pour
// filtrer/agréger), le libellé n'est qu'un affichage — modifiable sans
// migration.
const ACTION_LABELS = {
    "server.power": "Action d'alimentation",
    "server.reinstall": "Réinstallation",
    "server.renew": "Renouvellement demandé",
    "server.offer_change_requested": "Changement d'offre demandé",
    "server.offer_change_applied": "Changement d'offre appliqué",
    "server.offer_change_cancelled": "Changement d'offre annulé",
    "server.cancelled": "Résiliation",
    "server.collaborator_added": "Collaborateur ajouté",
    "server.collaborator_removed": "Collaborateur retiré",
    // Action retirée du produit : le mot de passe SFTP étant celui du compte, on
    // ne le régénère plus depuis une fiche serveur. Le libellé reste, sinon les
    // entrées déjà écrites s'afficheraient sous leur clé technique.
    "server.sftp_password_reset": "Mot de passe SFTP régénéré",
    "server.backup_created": "Sauvegarde créée",
    "server.backup_restored": "Sauvegarde restaurée",
    "server.backup_deleted": "Sauvegarde supprimée",
    "server.database_created": "Base de données créée",
    "server.database_deleted": "Base de données supprimée",
    // Actions d'exploitation menées depuis le panel d'administration.
    "admin.server.power": "Alimentation (admin)",
    "admin.server.suspend": "Suspension (admin)",
    "admin.server.unsuspend": "Réactivation (admin)",
    "admin.server.reinstall": "Réinstallation (admin)",
    "admin.server.resources": "Ressources modifiées (admin)",
    "admin.server.owner_changed": "Propriétaire modifié (admin)",
    "admin.user_view": "Vue utilisateur ouverte (admin)",
};

function actionLabel(action) {
    return ACTION_LABELS[action] || action;
}

// Extrait une adresse IP exploitable de la requête. `trust proxy` est configuré
// dans server.js, donc req.ip tient déjà compte de X-Forwarded-For.
function ipFrom(req) {
    if (!req) return null;
    const ip = req.ip || (req.connection && req.connection.remoteAddress) || null;
    return ip ? String(ip).slice(0, 64) : null;
}

// Écrit une entrée. Ne lève jamais.
//
// `serverName` est dupliqué dans le detail : après une résiliation, server_id
// passe à NULL (ON DELETE SET NULL) et sans ce doublon l'entrée deviendrait
// illisible.
async function log({ req = null, userId = null, serverId = null, serverName = null, action, detail = null }) {
    try {
        const actor = userId !== null ? userId : (req && req.session ? req.session.userId : null);
        const fullDetail = serverName && detail
            ? `${serverName} — ${detail}`
            : serverName || detail || null;
        await query(
            `INSERT INTO activity_log (user_id, server_id, action, detail, ip_address)
             VALUES ($1, $2, $3, $4, $5)`,
            [actor, serverId, action, fullDetail ? String(fullDetail).slice(0, 2000) : null, ipFrom(req)]
        );
    } catch (err) {
        console.error("[Activity] Écriture du journal impossible :", err.message);
    }
}

// Historique d'un serveur, avec le nom de l'acteur. Ne lève pas : une section
// « activité » absente ne doit pas faire tomber la fiche serveur.
async function forServer(serverId, limit = 50) {
    try {
        const result = await query(
            `SELECT a.*, u.name AS actor_name, u.email AS actor_email
             FROM activity_log a
             LEFT JOIN users u ON u.id = a.user_id
             WHERE a.server_id = $1
             ORDER BY a.created_at DESC
             LIMIT $2`,
            [serverId, Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200)]
        );
        return result.rows;
    } catch (err) {
        console.error("[Activity] Lecture du journal impossible :", err.message);
        return [];
    }
}

module.exports = { log, forServer, actionLabel, ACTION_LABELS };
