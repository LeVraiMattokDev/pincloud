const { pool, query } = require("../config/database");

// Domaines qu'un collaborateur peut se voir accorder. Toute action hors de
// cette liste (facturation, renouvellement, changement de gamme,
// réinstallation, résiliation, gestion des collaborateurs) reste réservée au
// propriétaire, quels que soient les drapeaux.
const COLLAB_PERMISSIONS = ["console", "files", "backups", "schedules"];

const COLLAB_PERMISSION_LABELS = {
    console: "Console et alimentation",
    files: "Fichiers et SFTP",
    backups: "Sauvegardes",
    schedules: "Tâches planifiées",
};

// Traduit un corps de formulaire en drapeaux booléens. Une case cochée arrive
// comme "on"/"1"/"true" ; absente, elle vaut false. Champ `prefix` pour lire
// perm_console depuis un name="perm_console".
function permsFromBody(body, prefix = "perm_") {
    const perms = {};
    for (const key of COLLAB_PERMISSIONS) {
        const raw = body[`${prefix}${key}`];
        perms[key] = raw === "on" || raw === "1" || raw === "true" || raw === true;
    }
    return perms;
}

// Vrai si l'accès autorise ce domaine. Le propriétaire peut tout ; un
// collaborateur dépend de ses drapeaux. Un domaine inconnu est refusé par
// défaut (sécurité : une faute de frappe ne doit pas ouvrir un accès).
function can(access, permission) {
    if (!access) return false;
    if (access.role === "owner") return true;
    return Boolean(access.perms && access.perms[permission] === true);
}

// Contrôle d'accès aux serveurs : propriétaire et collaborateurs.
//
// Modèle de sécurité (identique à celui du reste du dépôt) : l'autorisation est
// portée par la clause WHERE de la requête SQL, jamais par un test applicatif
// posé après coup. Un SELECT sans contrainte suivi d'un `if` en JS finit
// toujours par être oublié sur une route ; ici, une requête qui ne matche pas
// ne rend simplement aucune ligne.
//
// Deux rôles :
//   - "owner"        : servers.user_id — tout, y compris facturation,
//                      renouvellement, changement d'egg, suppression et gestion
//                      des collaborateurs.
//   - "collaborator" : ligne dans server_collaborators — exploitation seulement
//                      (console, power, fichiers, sauvegardes).
// C'est aux appelants de refuser les actions sensibles quand role !== "owner".

// Normalise un identifiant qui arrive souvent en chaîne (req.params.id).
// Un NaN transmis à PostgreSQL lève une erreur 22P02 (invalid_text_representation)
// qui remonterait en 500 : on filtre en amont et l'appelant reçoit un « pas
// d'accès » indiscernable d'un serveur inexistant.
function toPositiveInt(value) {
    if (typeof value === "number") {
        return Number.isInteger(value) && value > 0 ? value : null;
    }
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

// Normalise un email saisi à la main : espaces autour et casse ne doivent pas
// empêcher de retrouver le compte (users.email est UNIQUE mais les saisies
// varient — « Client@Demo.CH » désigne bien client@demo.ch).
function normalizeEmail(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim().toLowerCase();
    return trimmed.length > 0 && trimmed.length <= 255 ? trimmed : null;
}

// Accès d'un utilisateur à un serveur.
// Retourne null s'il n'a aucun accès, sinon { server, role }.
// `server` est la ligne complète de `servers` enrichie de location_name /
// location_flag (même LEFT JOIN que le tableau de bord).
async function getServerAccess(serverId, userId) {
    const id = toPositiveInt(serverId);
    const uid = toPositiveInt(userId);
    if (id === null || uid === null) return null;

    // Une seule requête : le LEFT JOIN sur server_collaborators sert à la fois à
    // autoriser (WHERE) et à qualifier le rôle (CASE). Un utilisateur qui n'est
    // ni propriétaire ni collaborateur ne ramène aucune ligne.
    const result = await query(
        `SELECT s.*,
                l.name AS location_name,
                l.flag AS location_flag,
                CASE WHEN s.user_id = $2 THEN 'owner' ELSE 'collaborator' END AS role,
                sc.perm_console, sc.perm_files, sc.perm_backups, sc.perm_schedules
         FROM servers s
         LEFT JOIN locations l ON l.id = s.location_id
         LEFT JOIN server_collaborators sc ON sc.server_id = s.id AND sc.user_id = $2
         WHERE s.id = $1 AND (s.user_id = $2 OR sc.user_id IS NOT NULL)`,
        [id, uid]
    );

    if (result.rows.length === 0) return null;

    // On sort du serveur les colonnes calculées / de collaboration : `server`
    // doit rester la ligne de `servers` telle que l'attendent les vues.
    const { role, perm_console, perm_files, perm_backups, perm_schedules, ...server } = result.rows[0];

    // Le propriétaire peut tout ; un collaborateur porte les drapeaux de sa
    // ligne. `can()` s'appuie là-dessus.
    const perms = role === "owner"
        ? { console: true, files: true, backups: true, schedules: true }
        : {
              console: perm_console === true,
              files: perm_files === true,
              backups: perm_backups === true,
              schedules: perm_schedules === true,
          };

    return { server, role, perms };
}

// Serveurs visibles par un utilisateur : les siens et ceux qui lui sont
// partagés, en une requête, chacun porteur de sa colonne `role`.
// Tri : ses propres serveurs d'abord, puis du plus récent au plus ancien.
async function listUserServers(userId) {
    const uid = toPositiveInt(userId);
    if (uid === null) return [];

    const result = await query(
        `SELECT s.*,
                l.name AS location_name,
                l.flag AS location_flag,
                CASE WHEN s.user_id = $1 THEN 'owner' ELSE 'collaborator' END AS role
         FROM servers s
         LEFT JOIN locations l ON l.id = s.location_id
         LEFT JOIN server_collaborators sc ON sc.server_id = s.id AND sc.user_id = $1
         WHERE s.user_id = $1 OR sc.user_id IS NOT NULL
         ORDER BY (s.user_id = $1) DESC, s.created_at DESC`,
        [uid]
    );
    return result.rows;
}

// Collaborateurs d'un serveur, du plus ancien invité au plus récent.
// Ne filtre pas sur le propriétaire : c'est à l'appelant de n'exposer cette
// liste qu'après un isOwner() (ou un getServerAccess() de rôle "owner").
async function listCollaborators(serverId) {
    const id = toPositiveInt(serverId);
    if (id === null) return [];

    const result = await query(
        `SELECT u.id AS user_id, u.name, u.email, sc.created_at,
                sc.perm_console, sc.perm_files, sc.perm_backups, sc.perm_schedules
         FROM server_collaborators sc
         JOIN users u ON u.id = sc.user_id
         WHERE sc.server_id = $1
         ORDER BY sc.created_at ASC, u.id ASC`,
        [id]
    );
    return result.rows;
}

// Ajoute un collaborateur à un serveur, par l'email de son compte PinCloud.
// Retourne { ok: true, user: { id, name, email } } ou { ok: false, reason }
// avec reason parmi : "not_owner", "unknown_user", "is_owner", "already".
// Aucune autre information n'est renvoyée : un utilisateur ne doit pas pouvoir
// se servir de ce formulaire pour sonder l'existence d'un compte au-delà de ça.
async function addCollaborator(serverId, ownerId, email, perms = null) {
    const id = toPositiveInt(serverId);
    const owner = toPositiveInt(ownerId);
    if (id === null || owner === null) return { ok: false, reason: "not_owner" };

    const normalized = normalizeEmail(email);
    if (normalized === null) return { ok: false, reason: "unknown_user" };

    // Propriété vérifiée par la requête elle-même.
    const ownership = await query("SELECT 1 FROM servers WHERE id = $1 AND user_id = $2", [id, owner]);
    if (ownership.rowCount === 0) return { ok: false, reason: "not_owner" };

    // Compte cible : actif uniquement. Un compte désactivé est traité comme
    // inexistant, pour ne pas révéler qu'il a existé.
    const target = await query(
        `SELECT id, name, email FROM users
         WHERE LOWER(TRIM(email)) = $1 AND active = true`,
        [normalized]
    );
    if (target.rowCount === 0) return { ok: false, reason: "unknown_user" };

    const user = target.rows[0];
    if (user.id === owner) return { ok: false, reason: "is_owner" };

    // ON CONFLICT plutôt qu'un SELECT préalable : deux ajouts simultanés du même
    // email ne peuvent pas créer de doublon, et l'absence de ligne insérée
    // signale à elle seule le « déjà collaborateur ».
    // Permissions : par défaut tous les domaines (comportement historique d'un
    // collaborateur), sauf si l'appelant en fournit un sous-ensemble. Un objet
    // fourni mais entièrement à false laisserait un collaborateur sans aucun
    // droit : c'est légitime (accès en lecture de la fiche uniquement).
    const p = perms || { console: true, files: true, backups: true, schedules: true };
    const inserted = await query(
        `INSERT INTO server_collaborators (server_id, user_id, perm_console, perm_files, perm_backups, perm_schedules)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (server_id, user_id) DO NOTHING
         RETURNING id`,
        [id, user.id, Boolean(p.console), Boolean(p.files), Boolean(p.backups), Boolean(p.schedules)]
    );
    if (inserted.rowCount === 0) return { ok: false, reason: "already" };

    return { ok: true, user };
}

// Met à jour les permissions d'un collaborateur existant. La propriété du
// serveur par `ownerId` fait partie de la condition : un non-propriétaire ne
// peut pas s'auto-attribuer des droits. Retourne true si une ligne a changé.
async function setCollaboratorPermissions(serverId, ownerId, userId, perms) {
    const id = toPositiveInt(serverId);
    const owner = toPositiveInt(ownerId);
    const uid = toPositiveInt(userId);
    if (id === null || owner === null || uid === null || !perms) return false;

    const result = await query(
        `UPDATE server_collaborators sc
         SET perm_console = $4, perm_files = $5, perm_backups = $6, perm_schedules = $7
         FROM servers s
         WHERE sc.server_id = s.id
           AND sc.server_id = $1
           AND sc.user_id = $3
           AND s.user_id = $2`,
        [id, owner, uid, Boolean(perms.console), Boolean(perms.files), Boolean(perms.backups), Boolean(perms.schedules)]
    );
    return result.rowCount > 0;
}

// Retire un collaborateur. La propriété du serveur par `ownerId` fait partie de
// la condition de suppression : un collaborateur qui appellerait cette fonction
// avec son propre id ne supprime rien.
async function removeCollaborator(serverId, ownerId, userId) {
    const id = toPositiveInt(serverId);
    const owner = toPositiveInt(ownerId);
    const uid = toPositiveInt(userId);
    if (id === null || owner === null || uid === null) return false;

    const result = await query(
        `DELETE FROM server_collaborators sc
         USING servers s
         WHERE sc.server_id = s.id
           AND sc.server_id = $1
           AND sc.user_id = $3
           AND s.user_id = $2`,
        [id, owner, uid]
    );
    return result.rowCount > 0;
}

// Vrai si l'utilisateur est le propriétaire du serveur (facturation,
// renouvellement, egg, suppression, gestion des collaborateurs).
async function isOwner(serverId, userId) {
    const id = toPositiveInt(serverId);
    const uid = toPositiveInt(userId);
    if (id === null || uid === null) return false;

    const result = await query("SELECT 1 FROM servers WHERE id = $1 AND user_id = $2", [id, uid]);
    return result.rowCount > 0;
}

// Transfère la propriété d'un serveur à un autre compte (action d'exploitation
// réservée à l'administration : revente entre clients, correction d'une
// commande passée depuis le mauvais compte, reprise d'un serveur par le
// gérant d'une équipe).
//
// Trois écritures indissociables, donc une transaction : laisser le serveur
// changer de main sans déplacer ses factures impayées facturerait l'ancien
// client pour un serveur qui ne lui appartient plus.
//
//   1. servers.user_id  → le nouveau propriétaire.
//   2. Factures IMPAYÉES du serveur → le nouveau propriétaire. Les factures
//      déjà payées ou annulées ne bougent pas : ce sont des pièces comptables
//      émises à un nom, on ne les réécrit pas après coup.
//   3. Ligne de collaboration du nouveau propriétaire → supprimée. Sans ça il
//      resterait à la fois propriétaire et collaborateur de son propre serveur,
//      et il apparaîtrait dans sa propre liste de collaborateurs.
//
// L'ancien propriétaire perd tout accès : il n'est pas rétrogradé en
// collaborateur automatiquement. Si un accès résiduel est voulu, c'est au
// nouveau propriétaire de l'inviter, depuis sa fiche serveur.
//
// Retourne { ok: true, previousOwner, newOwner, movedInvoices, wasCollaborator }
// ou { ok: false, reason } avec reason parmi : "bad_input", "unknown_server",
// "unknown_user", "already_owner".
async function transferOwnership(serverId, newOwnerId) {
    const id = toPositiveInt(serverId);
    const uid = toPositiveInt(newOwnerId);
    if (id === null || uid === null) return { ok: false, reason: "bad_input" };

    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        // FOR UPDATE : deux transferts simultanés du même serveur ne doivent pas
        // partir du même ancien propriétaire et se marcher dessus.
        // pterodactyl_server_id fait partie du SELECT : l'appelant s'en sert pour
        // réaligner le panel. Omis, il vaut undefined et la garde
        // `if (server.pterodactyl_server_id && …)` saute le panel sans rien dire,
        // laissant l'ancien propriétaire maître du serveur côté Pterodactyl.
        const serverResult = await client.query(
            "SELECT id, name, user_id, pterodactyl_server_id FROM servers WHERE id = $1 FOR UPDATE",
            [id]
        );
        if (serverResult.rowCount === 0) {
            await client.query("ROLLBACK");
            return { ok: false, reason: "unknown_server" };
        }
        const server = serverResult.rows[0];

        // Compte cible : actif uniquement. Transférer vers un compte désactivé
        // rendrait le serveur inaccessible à tout le monde.
        const target = await client.query(
            "SELECT id, name, email FROM users WHERE id = $1 AND active = true",
            [uid]
        );
        if (target.rowCount === 0) {
            await client.query("ROLLBACK");
            return { ok: false, reason: "unknown_user" };
        }
        const newOwner = target.rows[0];

        if (server.user_id === newOwner.id) {
            await client.query("ROLLBACK");
            return { ok: false, reason: "already_owner" };
        }

        const previous = await client.query(
            "SELECT id, name, email FROM users WHERE id = $1",
            [server.user_id]
        );

        await client.query("UPDATE servers SET user_id = $1 WHERE id = $2", [newOwner.id, server.id]);

        const invoices = await client.query(
            "UPDATE invoices SET user_id = $1 WHERE server_id = $2 AND status = 'unpaid'",
            [newOwner.id, server.id]
        );

        const collab = await client.query(
            "DELETE FROM server_collaborators WHERE server_id = $1 AND user_id = $2",
            [server.id, newOwner.id]
        );

        await client.query("COMMIT");
        return {
            ok: true,
            server,
            previousOwner: previous.rows[0] || null,
            newOwner,
            movedInvoices: invoices.rowCount,
            wasCollaborator: collab.rowCount > 0,
        };
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

module.exports = {
    getServerAccess,
    listUserServers,
    listCollaborators,
    transferOwnership,
    addCollaborator,
    setCollaboratorPermissions,
    removeCollaborator,
    isOwner,
    can,
    permsFromBody,
    COLLAB_PERMISSIONS,
    COLLAB_PERMISSION_LABELS,
};
