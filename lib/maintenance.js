const { query, pool } = require("../config/database");
const ptero = require("./pterodactyl");
const { getExpiryPolicy } = require("./expiry");
const { getBaseUrl, sendMailSafe, notifyInvoice, cancelInvoice } = require("./billing");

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

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// « 3 jours », « 1 jour », « moins d'un jour » : le compte à rebours affiché
// dans l'avertissement de suppression. Jamais « 0 jour », qui laisserait croire
// que tout est déjà perdu alors qu'il reste quelques heures pour agir.
function formatDaysLeft(target) {
    const ms = new Date(target).getTime() - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return "moins d'un jour";
    const days = Math.ceil(ms / MS_PER_DAY);
    if (days <= 1) return "moins d'un jour";
    return `${days} jours`;
}

// ---------------------- Revalider avant d'agir ----------------------
// Chaque passe lit d'abord une liste (SELECT), puis agit dessus serveur par
// serveur. Entre les deux il s'écoule le temps des appels Pterodactyl et des
// e-mails, multiplié par le nombre de lignes : plusieurs secondes, parfois
// plus. Un paiement peut tomber pendant ce laps de temps.
//
// La condition métier (« facture toujours impayée », « échéance toujours
// dépassée ») est donc rejouée dans le WHERE de chaque UPDATE / DELETE, pas
// seulement dans le SELECT. La base tranche au moment d'agir : si le client
// vient de payer, la requête ne touche aucune ligne et la passe passe son
// chemin. Toute nouvelle action destructrice ajoutée ici doit suivre la même
// règle, sans quoi un client à jour peut être suspendu ou son serveur détruit.
//
// Corollaire : les appels Pterodactyl (irréversibles pour une suppression)
// viennent APRÈS l'écriture en base, jamais avant — la base sert d'arbitre.

// ---------------------- Factures orphelines ----------------------
// invoices.server_id est déclaré ON DELETE SET NULL : quand un serveur est
// supprimé, ses factures perdent leur lien et sortent des « JOIN servers » des
// deux passes. Une facture impayée dans ce cas resterait « unpaid » à vie, et
// le crédit de parrainage qui y a été déduit ne reviendrait jamais au client.
//
// Les deux passes ferment donc les factures impayées d'un serveur AU MOMENT où
// elles le suppriment (relevé avant le DELETE, annulation via cancelInvoice()
// juste après), plutôt que de balayer après coup les factures à server_id NULL.
// Ce balayage serait dangereux : une facture émise à la main depuis
// /admin/invoices n'est liée à aucun serveur non plus, et se ferait annuler.
//
// Reste donc un cas non couvert : un serveur supprimé en dehors de ces passes
// (suppression par un admin depuis /admin/servers, script) laisse toujours ses
// factures impayées orphelines. Le correctif appartient au code qui supprime le
// serveur, pas ici.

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
            // RETURNING + garde sur le statut : la ligne n'est modifiée qu'au
            // moment du basculement réel. C'est ce qui porte l'unicité de
            // l'e-mail de suspension (deux factures impayées sur le même
            // serveur, ou une passe suivante, ne renvoient rien).
            //
            // Le EXISTS rejoue la condition métier du SELECT : la garde sur le
            // statut ne dit rien de la facture, et un client qui règle son dû
            // pendant la passe était suspendu quand même — sans que rien ne le
            // réactive ensuite (reactivateAfterRenewal exige une échéance
            // dépassée, ce qui n'est pas le cas ici).
            const updated = await query(
                `UPDATE servers SET status = 'suspended'
                 WHERE id = $1
                   AND status <> 'suspended'
                   AND EXISTS (
                       SELECT 1 FROM invoices i
                       WHERE i.id = $2
                         AND i.server_id = servers.id
                         AND i.user_id = servers.user_id
                         AND i.status = 'unpaid'
                         AND i.amount > 0
                         AND i.created_at < NOW() - INTERVAL '7 days'
                   )
                 RETURNING id`,
                [row.server_id, row.invoice_id]
            );
            if (updated.rowCount === 0) continue;
            suspendedCount += 1;

            // Pterodactyl seulement une fois la base d'accord : suspendre le
            // panel d'un client qui vient de payer serait tout aussi visible
            // pour lui, et rien ne le rouvrirait. Si le panel refuse, on repose
            // le statut d'origine et on laisse la passe suivante retenter —
            // c'est exactement ce que faisait l'ordre inverse, où l'échec
            // Pterodactyl empêchait la mise à jour en base.
            if (pteroReady && row.pterodactyl_server_id) {
                try {
                    await ptero.suspendServer(row.pterodactyl_server_id);
                } catch (err) {
                    await query(
                        "UPDATE servers SET status = $2 WHERE id = $1 AND status = 'suspended'",
                        [row.server_id, row.server_status]
                    );
                    suspendedCount -= 1;
                    throw err;
                }
            }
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
    let cancelledCount = 0;
    for (const row of toDelete.rows) {
        // Serveur déjà supprimé par une autre facture de la même passe : ses
        // factures impayées ont été annulées avec lui, y compris celle-ci.
        if (deletedServerIds.has(row.server_id)) continue;
        try {
            // Relevé AVANT la suppression : invoices.server_id est
            // ON DELETE SET NULL, une fois le serveur parti plus rien ne relie
            // ses factures à quoi que ce soit (voir « Factures orphelines »).
            const pendingInvoices = await query(
                "SELECT id, invoice_number FROM invoices WHERE server_id = $1 AND status = 'unpaid'",
                [row.server_id]
            );

            // Suppression conditionnelle : la même condition que le SELECT,
            // rejouée au moment d'agir. Sans elle, un renouvellement encaissé
            // pendant la passe détruisait quand même le serveur du client.
            const removed = await query(
                `DELETE FROM servers
                 WHERE id = $1
                   AND EXISTS (
                       SELECT 1 FROM invoices i
                       WHERE i.id = $2
                         AND i.server_id = servers.id
                         AND i.user_id = servers.user_id
                         AND i.status = 'unpaid'
                         AND i.amount > 0
                         AND i.created_at < NOW() - INTERVAL '14 days'
                   )
                 RETURNING id`,
                [row.server_id, row.invoice_id]
            );
            if (removed.rowCount === 0) {
                console.log(`[Maintenance] Suppression du serveur #${row.server_id} (${row.server_name}) abandonnée : la facture ${row.invoice_number} n'est plus impayée.`);
                continue;
            }
            deletedServerIds.add(row.server_id);

            // Pterodactyl après la base : la suppression du panel est
            // irréversible, on ne la déclenche qu'une fois la base d'accord.
            if (pteroReady && row.pterodactyl_server_id) {
                try {
                    await ptero.deleteServer(row.pterodactyl_server_id);
                } catch (e) {
                    console.error(`[Maintenance] Erreur Pterodactyl lors de la suppression du serveur #${row.server_id} :`, e.message);
                }
            }
            console.log(`[Maintenance] Serveur #${row.server_id} (${row.server_name}) supprimé : facture ${row.invoice_number} impayée depuis plus de 14 jours.`);

            // Toutes les factures impayées du serveur, pas seulement celle qui
            // a déclenché la suppression : le serveur n'existe plus, plus rien
            // n'est dû, et une facture laissée « unpaid » deviendrait orpheline.
            // cancelInvoice() plutôt qu'un UPDATE direct : c'est lui qui rend
            // au client le crédit de parrainage déduit de la facture. Un UPDATE
            // ici faisait disparaître ce crédit de la comptabilité (une ligne
            // 'spend' sans 'refund'). Il ne touche que les factures encore
            // impayées : une facture réglée entre-temps reste « paid ».
            for (const pending of pendingInvoices.rows) {
                const cancelled = await cancelInvoice(pending.id);
                if (cancelled) {
                    cancelledCount += 1;
                    console.log(`[Maintenance] Facture ${cancelled.invoice_number} annulée : son serveur a été supprimé.`);
                }
            }
        } catch (err) {
            console.error(`[Maintenance] Échec de la suppression pour la facture ${row.invoice_number} :`, err.message);
        }
    }

    return {
        suspended: suspendedCount,
        reminded: toRemind.rows.length,
        deleted: deletedServerIds.size,
        cancelled: cancelledCount,
    };
}

// ---------------------- Dernier avertissement avant destruction ----------------------
// La suppression après EXPIRY_DELETE_AFTER_DAYS jours détruit le serveur ET
// toutes ses données, sans retour possible. Elle partait jusqu'ici sans le
// moindre e-mail : le client vivait « échéance proche », « suspendu », puis
// plus rien — et son serveur disparaissait.
//
// On prévient donc EXPIRY_DELETE_WARN_DAYS jours avant l'échéance de
// destruction. Contrairement aux autres notifications de ce fichier, l'unicité
// ne peut pas être déduite d'un changement d'état (aucune colonne ne bouge) ni
// d'une fenêtre temporelle (le seuil serait franchi par plusieurs passes si
// l'admin change les délais). Elle repose sur une colonne dédiée,
// servers.deletion_warned_at, réclamée ATOMIQUEMENT avant l'envoi — même modèle
// que deployment_notified_at dans lib/deploy.js.
//
// Ne lève jamais : un avertissement raté ne doit pas empêcher la suspension ni
// la suppression qui suivent dans la même passe.
async function warnBeforeDeletion(deleteAfterDays, deleteWarnDays) {
    // Fenêtre d'avertissement : de « échéance + (délai de suppression - préavis) »
    // jusqu'à « échéance + délai de suppression ». La borne haute est stricte :
    // un serveur dont la destruction est déjà due ne reçoit pas un avertissement
    // suivi, quelques lignes plus bas dans la même passe, de l'e-mail de
    // suppression. Il n'a droit qu'au second.
    let candidates;
    try {
        candidates = await query(
            `SELECT s.id, s.name, s.expires_at, u.name AS user_name, u.email AS user_email
             FROM servers s
             JOIN users u ON u.id = s.user_id
             WHERE s.expires_at IS NOT NULL
               AND s.deletion_warned_at IS NULL
               AND s.expires_at + make_interval(days => GREATEST($1::int - $2::int, 0)) <= NOW()
               AND s.expires_at + make_interval(days => $1::int) > NOW()`,
            [deleteAfterDays, deleteWarnDays]
        );
    } catch (err) {
        // Colonne absente : migration db/add-deletion-emails.sql pas encore
        // appliquée. On se tait plutôt que de casser la passe.
        if (err && err.code === "42703") return 0;
        console.error("[Expiration] Lecture des serveurs à avertir impossible :", err.message);
        return 0;
    }

    let warned = 0;
    for (const server of candidates.rows) {
        try {
            // Le drapeau est posé AVANT l'envoi, et seulement s'il était NULL :
            // deux passes concurrentes ne peuvent pas envoyer deux fois le même
            // e-mail. Les conditions d'échéance sont rejouées ici (règle du
            // fichier) : un renouvellement encaissé entre le SELECT et cette
            // ligne annule l'avertissement.
            const claimed = await query(
                `UPDATE servers SET deletion_warned_at = NOW()
                 WHERE id = $1
                   AND deletion_warned_at IS NULL
                   AND expires_at IS NOT NULL
                   AND expires_at + make_interval(days => GREATEST($2::int - $3::int, 0)) <= NOW()
                   AND expires_at + make_interval(days => $2::int) > NOW()
                 RETURNING id`,
                [server.id, deleteAfterDays, deleteWarnDays]
            );
            if (claimed.rowCount === 0) continue;

            const deletionDate = new Date(new Date(server.expires_at).getTime() + deleteAfterDays * MS_PER_DAY);
            const baseUrl = await getBaseUrl();
            await sendMailSafe(
                "server.deletion_warning",
                server.user_email,
                {
                    client_name: server.user_name || "",
                    client_email: server.user_email,
                    server_name: server.name,
                    expiry_date: formatDay(server.expires_at),
                    deletion_date: formatDay(deletionDate),
                    days_left: formatDaysLeft(deletionDate),
                    // Le formulaire de renouvellement est sur la page du serveur.
                    renew_url: `${baseUrl}/servers/${server.id}`,
                },
                ` (serveur #${server.id})`
            );
            warned += 1;
            console.log(`[Expiration] Avertissement de suppression envoyé pour le serveur #${server.id} (${server.name}) — destruction le ${deletionDate.toISOString()}.`);
        } catch (err) {
            console.error(`[Expiration] Échec de l'avertissement de suppression du serveur #${server.id} :`, err.message);
        }
    }
    return warned;
}

// Applique la politique de fin d'abonnement sur les serveurs dont l'échéance
// (servers.expires_at) est dépassée :
// - après EXPIRY_SUSPEND_GRACE_DAYS jours : suspension du serveur
// - EXPIRY_DELETE_WARN_DAYS jours avant la suppression : dernier avertissement
// - après EXPIRY_DELETE_AFTER_DAYS jours : suppression définitive (0 = jamais)
// Un serveur sans expires_at n'expire pas.
async function checkExpiredServers() {
    const { suspendGraceDays, deleteAfterDays, deleteWarnDays } = await getExpiryPolicy();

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
        `SELECT s.id, s.name, s.expires_at, s.status, s.pterodactyl_server_id,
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
            // Même garde que pour les impayés : l'e-mail ne part qu'au
            // basculement effectif du statut, pas à chaque passe. Et la
            // condition d'échéance est rejouée ici, pas seulement dans le
            // SELECT : un renouvellement payé pendant la passe repousse
            // expires_at, la mise à jour ne trouve alors plus rien à suspendre.
            const updated = await query(
                `UPDATE servers SET status = 'suspended'
                 WHERE id = $1
                   AND status <> 'suspended'
                   AND expires_at IS NOT NULL
                   AND expires_at + make_interval(days => $2::int) <= NOW()
                 RETURNING id`,
                [server.id, suspendGraceDays]
            );
            if (updated.rowCount === 0) continue;
            suspendedCount += 1;

            // Pterodactyl après la base (voir la note en tête de fichier) ;
            // en cas d'échec on repose le statut d'origine et la passe suivante
            // retentera, comme le faisait l'ordre inverse.
            if (pteroReady && server.pterodactyl_server_id) {
                try {
                    await ptero.suspendServer(server.pterodactyl_server_id);
                } catch (err) {
                    await query(
                        "UPDATE servers SET status = $2 WHERE id = $1 AND status = 'suspended'",
                        [server.id, server.status]
                    );
                    suspendedCount -= 1;
                    throw err;
                }
            }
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

    // --- Dernier avertissement avant suppression ---
    // Avant le bloc de suppression, jamais après : dans une même passe, un
    // serveur doit pouvoir être averti puis, plusieurs passes plus tard,
    // supprimé — mais jamais recevoir les deux e-mails d'affilée (la borne
    // haute de la fenêtre d'avertissement s'en charge).
    // 0 = pas d'avertissement, comme deleteAfterDays = 0 = pas de suppression.
    let warnedCount = 0;
    if (deleteAfterDays > 0 && deleteWarnDays > 0) {
        warnedCount = await warnBeforeDeletion(deleteAfterDays, deleteWarnDays);
    }

    // --- Suppression après le délai de rétention ---
    let deleted = 0;
    let cancelledCount = 0;
    if (deleteAfterDays > 0) {
        // Le propriétaire est joint ici, avant le DELETE : une fois la ligne
        // partie, plus rien ne dit à qui annoncer la suppression.
        const toDelete = await query(
            `SELECT s.id, s.name, s.expires_at, s.pterodactyl_server_id,
                    u.name AS user_name, u.email AS user_email
             FROM servers s
             JOIN users u ON u.id = s.user_id
             WHERE s.expires_at IS NOT NULL
               AND s.expires_at + make_interval(days => $1::int) <= NOW()`,
            [deleteAfterDays]
        );

        for (const server of toDelete.rows) {
            try {
                // Relevé avant la suppression : ON DELETE SET NULL efface le
                // lien juste après (voir « Factures orphelines »).
                const pendingInvoices = await query(
                    "SELECT id FROM invoices WHERE server_id = $1 AND status = 'unpaid'",
                    [server.id]
                );

                // Le cœur du correctif : la condition d'échéance est reportée
                // dans le DELETE. Entre le SELECT et cette ligne, le client a
                // pu renouveler ; expires_at est alors dans le futur et la
                // suppression ne trouve plus rien. Avant, le serveur d'un
                // client à jour était détruit — « prolongé de 12 mois » suivi
                // de « supprimé : échu depuis plus de 7 jours ».
                const removed = await query(
                    `DELETE FROM servers
                     WHERE id = $1
                       AND expires_at IS NOT NULL
                       AND expires_at + make_interval(days => $2::int) <= NOW()
                     RETURNING id`,
                    [server.id, deleteAfterDays]
                );
                if (removed.rowCount === 0) {
                    console.log(`[Expiration] Suppression du serveur #${server.id} (${server.name}) abandonnée : l'échéance a été repoussée entre-temps.`);
                    continue;
                }
                deleted += 1;

                // Pterodactyl après la base : irréversible, il ne part qu'une
                // fois la suppression validée par la base.
                if (pteroReady && server.pterodactyl_server_id) {
                    try {
                        await ptero.deleteServer(server.pterodactyl_server_id);
                    } catch (e) {
                        console.error(`[Expiration] Erreur Pterodactyl lors de la suppression du serveur #${server.id} :`, e.message);
                    }
                }
                console.log(`[Expiration] Serveur #${server.id} (${server.name}) supprimé : échu depuis plus de ${deleteAfterDays} jour(s).`);

                // Le client apprend la destruction par un e-mail factuel : les
                // données sont perdues, on ne lui laisse aucun faux espoir de
                // restauration. Une seule fois par construction — la ligne
                // vient d'être supprimée, aucune passe ne la reverra.
                // sendMailSafe ne lève jamais : la fin de la boucle (annulation
                // des factures) reste garantie même SMTP injoignable.
                const baseUrl = await getBaseUrl();
                await sendMailSafe(
                    "server.deleted",
                    server.user_email,
                    {
                        client_name: server.user_name || "",
                        client_email: server.user_email,
                        server_name: server.name,
                        expiry_date: formatDay(server.expires_at),
                        dashboard_url: `${baseUrl}/dashboard`,
                    },
                    ` (serveur #${server.id})`
                );

                // Le serveur n'existe plus : ses factures impayées ne seront
                // jamais réglées. cancelInvoice() les clôt et rend le crédit
                // de parrainage qui y avait été déduit.
                for (const pending of pendingInvoices.rows) {
                    const cancelled = await cancelInvoice(pending.id);
                    if (cancelled) {
                        cancelledCount += 1;
                        console.log(`[Expiration] Facture ${cancelled.invoice_number} annulée : son serveur a été supprimé.`);
                    }
                }
            } catch (err) {
                console.error(`[Expiration] Échec de la suppression du serveur #${server.id} :`, err.message);
            }
        }
    }

    return {
        suspended: suspendedCount,
        expiringNotified: expiringSoon.rows.length,
        deletionWarned: warnedCount,
        deleted,
        cancelled: cancelledCount,
    };
}

// Exécution manuelle : npm run maintenance:check
if (require.main === module) {
    Promise.resolve()
        .then(async () => {
            const unpaid = await checkUnpaidInvoices();
            console.log(`[Maintenance] Impayés : ${unpaid.reminded || 0} relance(s), ${unpaid.suspended} serveur(s) suspendu(s), ${unpaid.deleted} serveur(s) supprimé(s), ${unpaid.cancelled || 0} facture(s) annulée(s).`);
            const expired = await checkExpiredServers();
            console.log(`[Maintenance] Échéances : ${expired.expiringNotified || 0} alerte(s), ${expired.suspended} serveur(s) suspendu(s), ${expired.deletionWarned || 0} avertissement(s) de suppression, ${expired.deleted} serveur(s) supprimé(s), ${expired.cancelled || 0} facture(s) annulée(s).`);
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
