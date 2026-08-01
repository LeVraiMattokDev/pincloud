// Changement de gamme en cours d'abonnement.
//
// Règles retenues, et pourquoi :
//
// MONTÉE EN GAMME (plus cher) — immédiate, au prorata du temps restant. Le
// client a déjà payé jusqu'à `expires_at` ; on ne lui facture donc que la
// DIFFÉRENCE de prix sur les jours qui restent, pas une nouvelle période. Le
// changement n'est appliqué qu'au paiement.
//
// DESCENTE EN GAMME (moins cher) — immédiate, SANS remboursement ni crédit de
// la période déjà réglée. Deux raisons. D'abord c'est la pratique courante, et
// l'écrire en toutes lettres dans l'interface suffit à ce que le client
// décide en connaissance de cause. Ensuite, créditer la différence ouvrirait
// une faille : un serveur obtenu à prix cassé (code promo à -100 %) pourrait
// être monté puis redescendu en gamme pour convertir en crédit dépensable une
// valeur jamais payée. La descente ne fait donc jamais bouger d'argent, elle
// rend seulement le PROCHAIN renouvellement moins cher.
//
// La facture de montée en gamme n'est pas rattachée au serveur
// (invoices.server_id reste NULL) : renewServerFromInvoice() prolongerait
// sinon l'échéance à son paiement, alors qu'une montée en gamme ne rallonge
// rien du tout. Le lien passe par la table server_offer_changes.
const { query, pool } = require("../config/database");
const ptero = require("./pterodactyl");
const { computeExtraResources, extrasFromInvoice } = require("./deploy");
const { getInvoiceByServerId, createInvoice } = require("./billing");
const { getCurrency } = require("./currency");
const activity = require("./activity");

// Base de proratisation. Un mois commercial de 30 jours : c'est la convention
// la plus lisible pour le client, et l'écart avec la durée réelle du mois
// joue sur quelques centimes.
const DAYS_PER_MONTH = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function round2(value) {
    return Math.round((parseFloat(value) || 0) * 100) / 100;
}

// Jours entiers restants avant l'échéance. Arrondi au supérieur : un client
// qu'il reste douze heures paie une journée, pas zéro.
function remainingDays(expiresAt) {
    if (!expiresAt) return 0;
    const ms = new Date(expiresAt).getTime() - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return 0;
    return Math.ceil(ms / MS_PER_DAY);
}

async function getOfferBySlug(slug) {
    const result = await query("SELECT * FROM offers WHERE slug = $1", [slug]);
    return result.rows[0] || null;
}

// Offres vers lesquelles ce serveur peut basculer : même catégorie, actives,
// et pas l'offre courante. Changer de catégorie (Minecraft -> VPS) suppose un
// autre egg et un autre usage : ce n'est pas un changement de gamme.
async function listChangeableOffers(server) {
    const current = await getOfferBySlug(server.offer_slug);
    if (!current) return { current: null, offers: [] };

    const result = await query(
        `SELECT * FROM offers
         WHERE category_id = $1 AND active = true AND slug <> $2
         ORDER BY price, name`,
        [current.category_id, current.offer_slug || server.offer_slug]
    );
    return { current, offers: result.rows };
}

// Devis d'un changement, sans rien écrire. Sert à l'affichage comme au
// contrôle avant écriture : le prix montré et le prix facturé sortent de la
// même fonction, ils ne peuvent pas diverger.
async function quoteOfferChange({ server, targetSlug }) {
    const current = await getOfferBySlug(server.offer_slug);
    if (!current) {
        return { ok: false, error: "L'offre actuelle de ce serveur n'existe plus. Contacte le support." };
    }

    const target = await getOfferBySlug(targetSlug);
    if (!target || !target.active) {
        return { ok: false, error: "Cette offre n'est pas disponible." };
    }
    if (target.slug === current.slug) {
        return { ok: false, error: "C'est déjà l'offre de ce serveur." };
    }
    if (target.category_id !== current.category_id) {
        return { ok: false, error: "Le changement n'est possible qu'entre offres d'une même catégorie." };
    }

    // Sans échéance, il n'y a pas de « temps restant » à proratiser : la
    // montée en gamme sortirait à 0.00 et serait gratuite à vie.
    const days = remainingDays(server.expires_at);
    if (days <= 0) {
        return {
            ok: false,
            error: "Ce serveur n'a pas d'échéance en cours. Renouvelle-le d'abord, tu pourras ensuite changer d'offre.",
        };
    }

    const currentPrice = parseFloat(current.price) || 0;
    const targetPrice = parseFloat(target.price) || 0;
    const monthlyDelta = round2(targetPrice - currentPrice);
    const kind = monthlyDelta > 0 ? "upgrade" : "downgrade";
    const amount = kind === "upgrade" ? round2((monthlyDelta * days) / DAYS_PER_MONTH) : 0;
    // Devise de la boutique, jamais celle stockée sur l'offre : même
    // raisonnement que buildDeploymentInvoice, le prix affiché au client est
    // celui de la boutique et c'est lui qui doit être encaissé.
    const currency = await getCurrency();

    return {
        ok: true,
        kind,
        current,
        target,
        days,
        currency,
        monthlyBefore: currentPrice,
        monthlyAfter: targetPrice,
        monthlyDelta,
        amount,
        items: [
            {
                type: "offer_change",
                name: `Passage de ${current.name} à ${target.name} — ${days} jour(s) restant(s)`,
                price: amount,
                months: 0,
                currency,
            },
        ],
    };
}

// Ressources cibles = offre visée + extras déjà payés sur ce serveur.
// Les extras suivent le serveur, pas l'offre : les oublier reviendrait à
// retirer silencieusement au client de la RAM qu'il paie.
async function targetResources(server, offer) {
    const lastInvoice = await getInvoiceByServerId(server.id);
    const extra = computeExtraResources(extrasFromInvoice(lastInvoice));
    return {
        memoryMb: (offer.memory_mb || 1024) + extra.ram_mb,
        cpuLimit: (offer.cpu_limit || 100) + extra.cpu_percent,
        diskMb: (offer.disk_mb || 10240) + extra.disk_mb,
        swapMb: offer.swap_mb,
        io: offer.io,
        databases: (offer.databases || 0) + (extra.databases || 0),
        backups: (offer.backups || 0) + (extra.backups || 0),
        allocations: offer.allocations,
    };
}

// Applique un changement réclamé atomiquement.
//
// La réclamation (`status = 'pending'` -> `'applied'`) passe AVANT toute
// écriture : deux confirmations simultanées de la même facture (page /success
// et webhook Stripe) ne peuvent pas appliquer deux fois.
//
// Ordre volontaire : base d'abord, Pterodactyl ensuite. Un échec du panel
// laisse un serveur facturé à la nouvelle gamme mais aux anciennes limites,
// ce qui se rattrape ; l'inverse donnerait des ressources non facturées.
async function applyChange(changeId) {
    const claimed = await query(
        `UPDATE server_offer_changes
         SET status = 'applied', applied_at = NOW()
         WHERE id = $1 AND status = 'pending'
         RETURNING *`,
        [changeId]
    );
    if (claimed.rowCount === 0) return { applied: false, reason: "already_applied" };
    const change = claimed.rows[0];

    const serverResult = await query("SELECT * FROM servers WHERE id = $1", [change.server_id]);
    const server = serverResult.rows[0];
    if (!server) return { applied: false, reason: "server_gone" };

    const offer = await getOfferBySlug(change.to_offer_slug);
    if (!offer) return { applied: false, reason: "offer_gone" };

    await query("UPDATE servers SET offer_slug = $1 WHERE id = $2", [offer.slug, server.id]);

    let panelUpdated = false;
    if (server.pterodactyl_server_id) {
        try {
            await ptero.updateServerBuild(server.pterodactyl_server_id, await targetResources(server, offer));
            panelUpdated = true;
        } catch (err) {
            // Jamais propagé : le changement est acté et payé, une panne du
            // panel ne doit pas faire échouer la confirmation de paiement.
            console.error(
                `[Gamme] Serveur #${server.id} passé à « ${offer.name} » en base, mais les limites Pterodactyl n'ont pas pu être appliquées :`,
                err.message
            );
        }
    }

    // Journalisé côté serveur (appliqué au paiement, sans requête HTTP) : acteur
    // = propriétaire du serveur, pas d'IP.
    await activity.log({
        userId: server.user_id,
        serverId: server.id,
        serverName: server.name,
        action: "server.offer_change_applied",
        detail: `${change.from_offer_slug} → ${change.to_offer_slug}`,
    });

    console.log(
        `[Gamme] Serveur #${server.id} (${server.name}) : ${change.from_offer_slug} -> ${change.to_offer_slug} ` +
        `(${change.kind}, panel ${panelUpdated ? "à jour" : "NON mis à jour"}).`
    );
    return { applied: true, change, offer, panelUpdated };
}

// Point d'entrée après paiement d'une facture. Idempotent : sans changement en
// attente pour cette facture, ne fait rien.
async function applyPaidOfferChange(invoice) {
    if (!invoice || invoice.status !== "paid") return null;
    const result = await query(
        "SELECT id FROM server_offer_changes WHERE invoice_id = $1 AND status = 'pending'",
        [invoice.id]
    );
    if (result.rows.length === 0) return null;
    return applyChange(result.rows[0].id);
}

// Demande de changement de gamme.
//
// Verrou consultatif sur le serveur pendant toute l'opération : sans lui, deux
// requêtes simultanées créeraient deux factures de montée en gamme dont une
// seule serait applicable (l'index unique partiel en rejetterait une, mais
// après création de la facture — le client se retrouverait avec une facture
// fantôme à payer).
async function requestOfferChange({ server, targetSlug, userId }) {
    const quote = await quoteOfferChange({ server, targetSlug });
    if (!quote.ok) return quote;

    const client = await pool.connect();
    try {
        const lock = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [
            `offer_change:${server.id}`,
        ]);
        if (!lock.rows[0].locked) {
            return { ok: false, error: "Un changement d'offre est déjà en cours de traitement pour ce serveur." };
        }

        try {
            const pending = await client.query(
                "SELECT id FROM server_offer_changes WHERE server_id = $1 AND status = 'pending'",
                [server.id]
            );
            if (pending.rows.length > 0) {
                return {
                    ok: false,
                    error: "Une demande de changement d'offre est déjà en attente de paiement pour ce serveur.",
                };
            }

            // Descente en gamme : rien à encaisser, on applique tout de suite.
            if (quote.kind === "downgrade") {
                const inserted = await client.query(
                    `INSERT INTO server_offer_changes
                        (server_id, invoice_id, from_offer_slug, to_offer_slug, kind, status, amount, currency)
                     VALUES ($1, NULL, $2, $3, 'downgrade', 'pending', 0, $4)
                     RETURNING id`,
                    [server.id, quote.current.slug, quote.target.slug, quote.currency]
                );
                const applied = await applyChange(inserted.rows[0].id);
                return { ok: true, kind: "downgrade", quote, applied };
            }

            // Montée en gamme : facture d'abord, application au paiement.
            // serverId volontairement absent, cf. l'en-tête de ce fichier.
            const invoice = await createInvoice({
                userId,
                serverId: null,
                amount: quote.amount,
                currency: quote.currency,
                description: `Changement d'offre — ${server.name} : ${quote.current.name} vers ${quote.target.name}`,
                items: quote.items,
                dueDays: 7,
            });

            await client.query(
                `INSERT INTO server_offer_changes
                    (server_id, invoice_id, from_offer_slug, to_offer_slug, kind, status, amount, currency)
                 VALUES ($1, $2, $3, $4, 'upgrade', 'pending', $5, $6)`,
                [server.id, invoice.id, quote.current.slug, quote.target.slug, quote.amount, quote.currency]
            );

            return { ok: true, kind: "upgrade", quote, invoice };
        } finally {
            await client.query("SELECT pg_advisory_unlock(hashtext($1))", [`offer_change:${server.id}`]);
        }
    } finally {
        client.release();
    }
}

// Abandon d'une montée en gamme non payée : libère l'emplacement unique pour
// que le client puisse en demander une autre sans attendre.
async function cancelPendingChange(serverId) {
    const result = await query(
        `UPDATE server_offer_changes
         SET status = 'cancelled'
         WHERE server_id = $1 AND status = 'pending'
         RETURNING *`,
        [serverId]
    );
    return result.rows[0] || null;
}

async function getPendingChange(serverId) {
    const result = await query(
        `SELECT c.*, i.invoice_number, i.status AS invoice_status,
                o.name AS to_offer_name
         FROM server_offer_changes c
         LEFT JOIN invoices i ON i.id = c.invoice_id
         LEFT JOIN offers o ON o.slug = c.to_offer_slug
         WHERE c.server_id = $1 AND c.status = 'pending'`,
        [serverId]
    );
    return result.rows[0] || null;
}

module.exports = {
    DAYS_PER_MONTH,
    remainingDays,
    listChangeableOffers,
    quoteOfferChange,
    requestOfferChange,
    applyPaidOfferChange,
    cancelPendingChange,
    getPendingChange,
};
