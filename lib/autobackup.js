const { query } = require("../config/database");
const { getSetting } = require("./settings");
const ptero = require("./pterodactyl");

// Sauvegardes automatiques.
//
// Rythme réglable dans /admin/settings (AUTO_BACKUP_INTERVAL_HOURS, 0 = désactivé).
// Aucune date n'est stockée en base : l'état de référence est la liste des
// sauvegardes du panel elle-même. Une sauvegarde supprimée à la main sur le
// panel est donc immédiatement prise en compte, et rien ne peut se désynchroniser.
//
// Quand tous les slots sont occupés, la plus ancienne est supprimée pour laisser
// la place à la nouvelle (rotation).

const SETTING_KEY = "AUTO_BACKUP_INTERVAL_HOURS";
const DEFAULT_INTERVAL_HOURS = 24;

// Empêche deux passes simultanées : chacune créerait sa propre sauvegarde et
// ferait tourner les slots deux fois.
let running = false;

async function getIntervalHours() {
    const stored = await getSetting(SETTING_KEY, "");
    const raw = stored !== "" ? stored : process.env.AUTO_BACKUP_INTERVAL_HOURS;
    if (raw === undefined || raw === null || raw === "") return DEFAULT_INTERVAL_HOURS;
    const hours = parseInt(raw, 10);
    if (!Number.isFinite(hours) || hours < 0) return DEFAULT_INTERVAL_HOURS;
    return hours;
}

function toTime(value) {
    const time = value ? new Date(value).getTime() : NaN;
    return Number.isFinite(time) ? time : null;
}

// Sauvegarde automatique la plus récente, pour savoir si l'échéance est atteinte.
// On ignore les sauvegardes manuelles du client : sinon, en créer une à la main
// repousserait indéfiniment la sauvegarde automatique.
function lastAutomaticBackupTime(backups) {
    let latest = null;
    for (const backup of backups) {
        if (!isAutomatic(backup)) continue;
        const time = toTime(backup.created_at);
        if (time !== null && (latest === null || time > latest)) latest = time;
    }
    return latest;
}

const AUTO_PREFIX = "Auto";

function isAutomatic(backup) {
    return typeof backup.name === "string" && backup.name.startsWith(AUTO_PREFIX);
}

// Rotation : on ne supprime jamais une sauvegarde verrouillée (is_locked), le
// client l'ayant explicitement protégée sur le panel.
function oldestDeletable(backups) {
    let oldest = null;
    let oldestTime = null;
    for (const backup of backups) {
        if (backup.is_locked) continue;
        const time = toTime(backup.created_at);
        if (time === null) continue;
        if (oldestTime === null || time < oldestTime) {
            oldest = backup;
            oldestTime = time;
        }
    }
    return oldest;
}

async function backupServer(server, intervalMs, now) {
    const backups = await ptero.listBackups(server.pterodactyl_uuid);

    // Une sauvegarde encore en cours : on laisse le nœud finir plutôt que d'en
    // empiler une seconde sur le même serveur.
    if (backups.some((b) => !b.completed_at)) {
        return { status: "en_cours" };
    }

    const last = lastAutomaticBackupTime(backups);
    if (last !== null && now - last < intervalMs) {
        return { status: "à_jour" };
    }

    const limit = await ptero.getBackupLimit(server.pterodactyl_uuid);
    if (limit === 0) {
        return { status: "aucun_slot" };
    }

    let rotated = null;
    if (limit !== null && backups.length >= limit) {
        const victim = oldestDeletable(backups);
        if (!victim) {
            // Tous les slots sont verrouillés : on ne force rien.
            return { status: "slots_verrouillés" };
        }
        await ptero.deleteBackup(server.pterodactyl_uuid, victim.uuid);
        rotated = victim.name;
    }

    const stamp = new Date(now).toISOString().slice(0, 16).replace("T", " ");
    await ptero.createBackup(server.pterodactyl_uuid, `${AUTO_PREFIX} ${stamp}`);
    return { status: "créée", rotated };
}

async function runAutoBackups() {
    if (running) {
        console.warn("[Sauvegardes] Une passe est déjà en cours, exécution ignorée.");
        return { skipped: true };
    }
    running = true;
    try {
        const hours = await getIntervalHours();
        if (hours === 0) {
            return { disabled: true };
        }

        await ptero.ensureConfig();
        if (!ptero.isConfigured()) {
            console.warn("[Sauvegardes] Pterodactyl n'est pas configuré, passe ignorée.");
            return { skipped: true };
        }

        // Seuls les serveurs réellement actifs : sauvegarder un serveur suspendu
        // consomme de l'espace disque pour un client qui ne paie plus.
        const result = await query(
            `SELECT id, name, pterodactyl_uuid
             FROM servers
             WHERE pterodactyl_uuid IS NOT NULL
               AND status NOT IN ('suspended', 'deleted')
             ORDER BY id`
        );

        const intervalMs = hours * 60 * 60 * 1000;
        const now = Date.now();
        const summary = { created: 0, rotated: 0, skipped: 0, failed: 0 };

        for (const server of result.rows) {
            try {
                const outcome = await backupServer(server, intervalMs, now);
                if (outcome.status === "créée") {
                    summary.created++;
                    if (outcome.rotated) {
                        summary.rotated++;
                        console.log(
                            `[Sauvegardes] ${server.name} : « ${outcome.rotated} » supprimée pour libérer un slot.`
                        );
                    }
                    console.log(`[Sauvegardes] ${server.name} : sauvegarde automatique lancée.`);
                } else {
                    summary.skipped++;
                    if (outcome.status !== "à_jour") {
                        console.log(`[Sauvegardes] ${server.name} : ignoré (${outcome.status}).`);
                    }
                }
            } catch (err) {
                // L'échec d'un serveur ne doit pas interrompre la passe.
                summary.failed++;
                console.error(`[Sauvegardes] ${server.name} : échec — ${err.message}`);
            }
        }

        console.log(
            `[Sauvegardes] Passe terminée : ${summary.created} créée(s), ` +
            `${summary.rotated} rotation(s), ${summary.skipped} ignoré(s), ${summary.failed} échec(s).`
        );
        return summary;
    } finally {
        running = false;
    }
}

module.exports = { runAutoBackups, getIntervalHours, AUTO_PREFIX, SETTING_KEY, DEFAULT_INTERVAL_HOURS };
