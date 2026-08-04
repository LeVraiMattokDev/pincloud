// Alignement du mot de passe du compte panel sur celui du compte PinCloud.
//
// LE BUG QU'ON CORRIGE ICI
// ------------------------
// Le SFTP de Pterodactyl authentifie avec le mot de passe du COMPTE panel du
// client. Ce compte est créé au premier déploiement (lib/deploy.js →
// ptero.getOrCreateUser) avec un mot de passe ALÉATOIRE, dont on ne garde qu'un
// hash et qui n'a jamais été montré ni envoyé à personne. Le client disposait
// donc d'un hôte, d'un port et d'un nom d'utilisateur — et d'aucun mot de passe
// qui fonctionne. Le SFTP était inutilisable pour tout le monde.
//
// Le seul mot de passe que le client connaisse est celui de PinCloud. On aligne
// donc le compte panel dessus : « le mot de passe SFTP est celui de ton
// compte » devient vrai, au lieu d'être seulement écrit.
//
// POURQUOI PAS UNE MIGRATION AU DÉMARRAGE
// ---------------------------------------
// On ne stocke que des hash bcrypt : le mot de passe en clair d'un client
// n'existe nulle part et n'est pas récupérable. Aucune tâche de démarrage ne
// peut donc réparer les comptes existants. Le clair n'apparaît qu'à l'instant
// où le client le tape — connexion, changement, réinitialisation. C'est de là,
// et seulement de là, qu'on synchronise : chaque client est réparé à sa
// prochaine connexion, sans rien avoir à faire.
//
// COÛT
// ----
// users.pterodactyl_password porte le hash bcrypt du mot de passe RÉELLEMENT
// posé sur le panel. Le comparer au mot de passe saisi dit, sans appeler le
// panel, si l'alignement est déjà fait : un compte déjà synchronisé ne coûte
// qu'un bcrypt.compare, pas un aller-retour réseau.
const bcrypt = require("bcryptjs");
const { query } = require("../config/database");
const ptero = require("./pterodactyl");

// Ne lève JAMAIS. Une panne du panel, une clé invalide ou un mot de passe
// refusé ne doivent pas empêcher quelqu'un de se connecter à PinCloud : la
// synchronisation est un effet de bord du login, pas une condition.
// Renvoie true si le panel a bien été touché à cet appel.
async function syncPanelPassword(user, plainPassword) {
    if (!user || !plainPassword) return false;

    try {
        // Déjà aligné : rien à faire, et surtout aucun appel au panel.
        if (user.pterodactyl_id
            && user.pterodactyl_password
            && (await bcrypt.compare(plainPassword, user.pterodactyl_password))) {
            return false;
        }

        await ptero.ensureConfig();
        if (!ptero.isConfigured()) return false;

        if (user.pterodactyl_id) {
            await ptero.updateUserPassword(user.pterodactyl_id, user, plainPassword);
            await storeSynced(user.id, plainPassword);
            console.log(`[SFTP] Mot de passe du compte panel aligné pour ${user.email}`);
            return true;
        }

        // Pas encore de compte panel. On le crée ICI, avec le mot de passe que
        // le client vient de choisir, plutôt que d'attendre son premier
        // déploiement : lib/deploy.js en générait alors un ALÉATOIRE que
        // personne ne lui communiquait, et son SFTP naissait déjà cassé.
        //
        // Réservé aux clients : un compte d'équipe n'a pas de serveur à lui, et
        // rien ne justifie de lui ouvrir un accès sur le panel de jeu.
        if (user.role !== "client") return false;

        // Un compte peut déjà exister côté panel sous cette adresse (reprise de
        // données, création manuelle) : on le réutilise au lieu d'en créer un
        // second, que Pterodactyl refuserait de toute façon.
        const existing = await ptero.findUser(user.email);
        if (existing) {
            await ptero.updateUserPassword(existing.id, user, plainPassword);
            await storeSynced(user.id, plainPassword, existing.id);
            console.log(`[SFTP] Compte panel existant repris et aligné pour ${user.email}`);
            return true;
        }

        const names = splitName(user.name);
        const created = await ptero.createUser(user.email, names.first, names.last, plainPassword);
        await storeSynced(user.id, plainPassword, created.id);
        console.log(`[SFTP] Compte panel créé avec le mot de passe du client pour ${user.email}`);
        return true;
    } catch (err) {
        // On laisse le hash inchangé : la prochaine connexion réessaiera.
        console.error(`[SFTP] Alignement du mot de passe panel impossible pour ${user.email} :`, err.message);
        return false;
    }
}

// Le clair n'est jamais écrit en base : on n'en garde qu'un hash, au même coût
// bcrypt que le mot de passe PinCloud.
async function storeSynced(userId, plainPassword, pteroId = null) {
    const hash = await bcrypt.hash(plainPassword, 12);
    if (pteroId === null) {
        await query(
            "UPDATE users SET pterodactyl_password = $1, panel_password_synced_at = NOW() WHERE id = $2",
            [hash, userId]
        );
        return;
    }
    await query(
        "UPDATE users SET pterodactyl_id = $1, pterodactyl_password = $2, panel_password_synced_at = NOW() WHERE id = $3",
        [pteroId, hash, userId]
    );
}

// Même découpage que lib/pterodactyl.js pour createUser : le panel exige un
// prénom et un nom, PinCloud ne stocke qu'un nom complet.
function splitName(fullName) {
    const parts = String(fullName || "Client PinCloud").trim().split(/\s+/);
    return {
        first: parts[0] || "Client",
        last: parts.slice(1).join(" ") || "PinCloud",
    };
}

// Combien de clients possédant un serveur n'ont pas encore de mot de passe
// panel connu d'eux. Affiché au démarrage : c'est la seule façon pour
// l'exploitant de suivre la convergence, puisque la réparation se fait à la
// connexion de chacun et non d'un coup.
async function countUnsyncedOwners() {
    // Sans compte panel du tout, ou avec un compte dont le mot de passe est
    // l'aléatoire jamais communiqué : dans les deux cas le SFTP est inutilisable.
    const result = await query(
        `SELECT COUNT(DISTINCT u.id) AS count
         FROM users u
         JOIN servers s ON s.user_id = u.id
         WHERE u.panel_password_synced_at IS NULL`
    );
    return parseInt(result.rows[0].count, 10) || 0;
}

module.exports = { syncPanelPassword, countUnsyncedOwners };
