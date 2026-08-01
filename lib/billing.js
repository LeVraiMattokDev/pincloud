const { query, pool } = require("../config/database");
const { getCurrency } = require("./currency");
const { getSetting } = require("./settings");
const { sendTemplate } = require("./mailer");

// ---------------------- Liens absolus des e-mails ----------------------
// Les liens envoyés par e-mail ne doivent JAMAIS être construits à partir de
// req.get("host") : un en-tête Host falsifié transformerait chaque message
// transactionnel en lien d'hameçonnage pointant vers le domaine de l'attaquant.
// L'URL publique est donc un réglage, lu dans cet ordre :
//   1. settings.APP_BASE_URL (modifiable depuis /admin/settings)
//   2. process.env.APP_BASE_URL
//   3. http://localhost:PORT (développement)
// Helper partagé : deploy.js, maintenance.js et support.js l'importent d'ici
// plutôt que de dupliquer la logique.
function normalizeBaseUrl(value) {
    return String(value || "").trim().replace(/\/+$/, "");
}

async function getBaseUrl() {
    let stored = "";
    try {
        stored = await getSetting("APP_BASE_URL", "");
    } catch (err) {
        // getSetting avale déjà ses erreurs ; ceinture et bretelles.
        stored = "";
    }
    return (
        normalizeBaseUrl(stored) ||
        normalizeBaseUrl(process.env.APP_BASE_URL) ||
        `http://localhost:${process.env.PORT || 3000}`
    );
}

// ---------------------- Envoi d'e-mails sans risque ----------------------
// Un e-mail ne doit jamais casser le flux métier qui le déclenche : un SMTP
// injoignable ou lent ne peut ni faire échouer un déploiement, ni faire
// répondre 500 à Stripe (ce qui provoquerait une nouvelle tentative).
//
// sendMailSafe : attend l'envoi mais ne lève jamais (passes de maintenance,
//                où l'on veut que l'envoi soit terminé avant la fin du script).
// fireAndForget : n'attend même pas (chemins HTTP et webhook Stripe).
async function sendMailSafe(key, to, vars, context = "") {
    if (!to) {
        console.warn(`[Mail] Aucun destinataire pour « ${key} »${context}, envoi ignoré.`);
        return { sent: false, reason: "no_recipient" };
    }
    try {
        const result = await sendTemplate(key, to, vars);
        if (result && !result.sent && result.reason !== "disabled") {
            console.warn(`[Mail] « ${key} » non envoyé à ${to}${context} : ${result.reason}.`);
        }
        return result;
    } catch (err) {
        console.error(`[Mail] Échec de l'envoi « ${key} » à ${to}${context} :`, err.message);
        return { sent: false, reason: "error" };
    }
}

// Détache une promesse d'envoi : l'appelant rend la main immédiatement et une
// erreur (y compris une lecture en base pour composer le message) reste un log.
function fireAndForget(promise, label) {
    Promise.resolve(promise).catch((err) => {
        console.error(`[Mail] ${label} : ${err && err.message ? err.message : err}`);
    });
}

// ---------------------- Notifications de facturation ----------------------

function formatAmount(amount) {
    const value = parseFloat(amount);
    return Number.isFinite(value) ? value.toFixed(2) : String(amount);
}

function formatDay(value) {
    if (!value) return "—";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString("fr-CH", { day: "2-digit", month: "2-digit", year: "numeric" });
}

// Le destinataire est toujours l'adresse du propriétaire relue en base, jamais
// une valeur portée par la requête ou la session.
async function notifyInvoice(templateKey, invoice) {
    if (!invoice) return { sent: false, reason: "no_invoice" };

    // Facture à 0 (déploiement gratuit, remise à 100 %) : rien à payer, rien à
    // encaisser — un e-mail « nouvelle facture » ou « paiement reçu » ne serait
    // que du bruit pour le client.
    if (!(parseFloat(invoice.amount) > 0)) {
        return { sent: false, reason: "zero_amount" };
    }

    const owner = await query("SELECT name, email FROM users WHERE id = $1", [invoice.user_id]);
    const user = owner.rows[0];
    if (!user || !user.email) {
        console.warn(`[Mail] Propriétaire introuvable pour la facture ${invoice.invoice_number}.`);
        return { sent: false, reason: "no_recipient" };
    }

    const baseUrl = await getBaseUrl();
    const vars = {
        client_name: user.name || "",
        client_email: user.email,
        invoice_number: invoice.invoice_number,
        amount: formatAmount(invoice.amount),
        currency: invoice.currency || "",
        invoice_url: `${baseUrl}/invoices/${invoice.id}`,
    };
    // invoice.paid ne déclare pas due_date : on ne l'ajoute que là où le gabarit
    // l'attend, pour ne laisser aucune variable non résolue dans le corps.
    if (templateKey !== "invoice.paid") {
        vars.due_date = formatDay(invoice.due_date);
    }

    return sendMailSafe(templateKey, user.email, vars, ` (facture ${invoice.invoice_number})`);
}

function formatDate(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}${month}${day}`;
}

function addDays(date, days) {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
}

// ---------------------- Numérotation des factures ----------------------
// invoices.invoice_number est UNIQUE et doit conserver le format historique
// INV-AAAAMMJJ-NNNN : il figure sur les PDF déjà émis, dans les e-mails et
// dans l'interface. La contrainte de format est donc intangible ; seule la
// façon de calculer le suffixe change.
//
// L'implémentation d'origine dérivait le suffixe de COUNT(*) des factures du
// jour + 1. Deux défaillances distinctes, toutes deux reproduites :
//   a) course — deux createInvoice concurrents lisent le même COUNT et
//      produisent le même numéro ; l'INSERT échoue en 23505 et la commande du
//      client est perdue (mesuré : 7 échecs sur 10 appels parallèles) ;
//   b) trou — supprimer une facture du jour (suppression de compte, purge
//      RGPD, nettoyage) fait redescendre le COUNT sur un numéro déjà attribué.
//      Sans réessai, plus AUCUNE facture n'est créable jusqu'à minuit.
//
// Solution retenue : un compteur persistant par journée
// (table invoice_number_counters, migration db/fix-invoice-numbering.sql),
// incrémenté par une unique instruction « UPDATE ... RETURNING » atomique.
//   - Sûr en concurrence : PostgreSQL sérialise les écrivains sur la ligne du
//     jour et chaque appelant reçoit une valeur distincte. query() est en
//     autocommit, donc le verrou de ligne tombe à la fin de l'instruction :
//     pas d'attente pendant l'INSERT de la facture ni pendant l'envoi du mail.
//   - Coût : un seul aller-retour supplémentaire, sur un accès par clé
//     primaire — createInvoice reste sur le chemin rapide de la commande.
//   - Insensible aux trous : le compteur est découplé du contenu de la table
//     invoices et ne redescend jamais. Supprimer une facture — même la
//     dernière de la journée — ne peut donc pas faire réattribuer son numéro.
//   - Trous tolérés (facture supprimée, INSERT avorté), numérotation
//     croissante, aucun doublon.
//
// Pistes écartées :
//   - simple boucle de réessai sur 23505 : traite le symptôme, mais chaque
//     collision coûte un aller-retour et le nombre de tentatives croît avec la
//     concurrence (20 commandes simultanées -> jusqu'à 20 essais pour la
//     dernière). Conservée uniquement en filet de sécurité, cf. createInvoice.
//   - pg_advisory_xact_lock + MAX(suffixe) + 1 : le verrou tombe au COMMIT, il
//     faudrait donc englober l'INSERT de la facture dans la même transaction
//     (et la garder ouverte pendant tout createInvoice) ; de plus MAX repart en
//     arrière si la dernière facture du jour est supprimée, ce qui réattribue
//     son numéro.
//   - séquence PostgreSQL dédiée : nextval() est parfait pour la concurrence
//     mais ne sait pas se réinitialiser par jour sans verrou externe, et un
//     setval() concurrent réattribuerait des numéros.

// Plus grand suffixe déjà attribué pour une journée. Le filtre LIKE borne au
// préfixe du jour et le regex garantit que le cast ne voit que des chiffres
// (la clause WHERE est évaluée avant la liste de sélection).
function maxDaySeqSql(likeParam) {
    return `
    SELECT COALESCE(MAX(split_part(invoice_number, '-', 3)::bigint), 0)
      FROM invoices
     WHERE invoice_number LIKE ${likeParam}
       AND invoice_number ~ '^INV-[0-9]{8}-[0-9]+$'`;
}

// Nombre de tentatives du filet de sécurité (cf. createInvoice). En régime
// normal la première suffit toujours.
const MAX_INVOICE_NUMBER_ATTEMPTS = 10;

let counterTableWarned = false;

function warnCounterTableMissing() {
    if (counterTableWarned) return;
    counterTableWarned = true;
    console.warn(
        "[Billing] Table invoice_number_counters absente : numérotation en mode " +
        "dégradé (MAX + réessais). Applique la migration db/fix-invoice-numbering.sql."
    );
}

// Mode dégradé, tant que la migration n'est pas appliquée : MAX(suffixe) + 1.
// Insensible aux trous « du milieu », mais pas à la concurrence — c'est la
// boucle de réessai de createInvoice qui rattrape les collisions.
async function nextDaySeqWithoutCounter(dayKey) {
    const result = await query(`SELECT (${maxDaySeqSql("$1")}) AS max_seq`, [`INV-${dayKey}-%`]);
    return Number(result.rows[0].max_seq) + 1;
}

async function nextDaySeq(dayKey) {
    try {
        // Chemin nominal : une instruction, un accès par clé primaire.
        const bumped = await query(
            `UPDATE invoice_number_counters
                SET last_seq = last_seq + 1, updated_at = NOW()
              WHERE day = to_date($1, 'YYYYMMDD')
          RETURNING last_seq`,
            [dayKey]
        );
        if (bumped.rowCount > 0) return Number(bumped.rows[0].last_seq);

        // Première facture de la journée : on amorce le compteur au-dessus du
        // plus grand suffixe déjà présent en base pour ce jour (base migrée,
        // restauration de sauvegarde, insertion hors createInvoice). ON CONFLICT
        // arbitre deux amorçages concurrents : le perdant incrémente.
        const seeded = await query(
            `INSERT INTO invoice_number_counters (day, last_seq)
             VALUES (to_date($1, 'YYYYMMDD'), (${maxDaySeqSql("$2")}) + 1)
             ON CONFLICT (day) DO UPDATE
                SET last_seq = invoice_number_counters.last_seq + 1, updated_at = NOW()
             RETURNING last_seq`,
            [dayKey, `INV-${dayKey}-%`]
        );
        return Number(seeded.rows[0].last_seq);
    } catch (err) {
        if (err && err.code === "42P01") {
            warnCounterTableMissing();
            return nextDaySeqWithoutCounter(dayKey);
        }
        throw err;
    }
}

// Recale le compteur du jour sur le plus grand suffixe réellement présent en
// base. Appelé uniquement après une collision 23505, c'est-à-dire quand un
// numéro a été attribué en dehors de ce compteur. Ne descend jamais (GREATEST).
async function resyncDayCounter(dayKey) {
    try {
        await query(
            `INSERT INTO invoice_number_counters (day, last_seq)
             VALUES (to_date($1, 'YYYYMMDD'), (${maxDaySeqSql("$2")}))
             ON CONFLICT (day) DO UPDATE
                SET last_seq = GREATEST(invoice_number_counters.last_seq, EXCLUDED.last_seq),
                    updated_at = NOW()`,
            [dayKey, `INV-${dayKey}-%`]
        );
    } catch (err) {
        if (!err || err.code !== "42P01") throw err;
        warnCounterTableMissing();
    }
}

async function generateInvoiceNumber(date = new Date()) {
    const dayKey = formatDate(date);
    const seq = await nextDaySeq(dayKey);
    // padStart n'ampute jamais : au-delà de 9999 factures dans la journée le
    // suffixe s'allonge (INV-AAAAMMJJ-10000), ce qui reste lisible, trié
    // correctement par valeur et compatible avec VARCHAR(50).
    return `INV-${dayKey}-${String(seq).padStart(4, "0")}`;
}

async function createInvoice({ userId, serverId = null, amount, currency = null, description = "", items = [], dueDays = 14, pendingDeployment = null }) {
    if (!userId || amount === undefined || amount === null) {
        throw new Error("userId et amount sont requis pour créer une facture.");
    }

    // Le défaut était « CHF » en dur, alors que la boutique peut tourner en EUR.
    // Stripe encaisse dans la devise de la facture : un appelant qui oublie ce
    // champ ferait facturer une devise différente de celle affichée au client.
    const resolvedCurrency = currency || (await getCurrency());

    const now = new Date();
    const dueDate = addDays(now, dueDays);
    const itemsJson = JSON.stringify(items);
    const pendingDeploymentValue = pendingDeployment || null;

    // Le compteur de journée garantit déjà l'unicité du numéro. Cette boucle est
    // un filet de sécurité pour le seul cas qu'il ne couvre pas : un numéro
    // attribué en dehors de createInvoice (import, restauration de sauvegarde,
    // insertion manuelle, mode dégradé sans la table de compteurs). On recale
    // alors le compteur sur le maximum réel et on retente — jamais plus de
    // MAX_INVOICE_NUMBER_ATTEMPTS fois, pour ne pas boucler sur une contrainte
    // qui ne serait pas celle du numéro.
    let invoice = null;
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_INVOICE_NUMBER_ATTEMPTS; attempt++) {
        const invoiceNumber = await generateInvoiceNumber(now);
        try {
            const result = await query(
                `INSERT INTO invoices (
                    user_id, server_id, invoice_number, amount, currency, status,
                    description, items, due_date, paid_at, created_at, pending_deployment
                ) VALUES ($1, $2, $3, $4, $5, 'unpaid', $6, $7, $8, NULL, NOW(), $9)
                RETURNING *`,
                [userId, serverId, invoiceNumber, amount, resolvedCurrency, description, itemsJson, dueDate, pendingDeploymentValue]
            );
            invoice = result.rows[0];
            break;
        } catch (err) {
            const isNumberCollision =
                err && err.code === "23505" &&
                String(err.constraint || err.detail || "").includes("invoice_number");
            if (!isNumberCollision) throw err;
            lastError = err;
            console.warn(`[Billing] Numéro ${invoiceNumber} déjà pris, recalage du compteur (tentative ${attempt}).`);
            await resyncDayCounter(formatDate(now));
        }
    }

    if (!invoice) {
        throw lastError || new Error("Impossible d'attribuer un numéro de facture unique.");
    }

    console.log("[createInvoice] Created invoice with pending_deployment:", invoice.pending_deployment);

    // Détaché : l'émission de la facture ne doit pas dépendre du SMTP.
    fireAndForget(notifyInvoice("invoice.created", invoice), "notification « nouvelle facture »");
    return invoice;
}

async function getInvoiceById(id) {
    const result = await query(
        `SELECT i.*, u.name AS user_name, u.email AS user_email
         FROM invoices i
         JOIN users u ON u.id = i.user_id
         WHERE i.id = $1`,
        [id]
    );
    return result.rows[0] || null;
}

async function getInvoiceByServerId(serverId) {
    const result = await query(
        `SELECT * FROM invoices WHERE server_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [serverId]
    );
    return result.rows[0] || null;
}

async function getInvoicesByUser(userId) {
    const result = await query(
        `SELECT * FROM invoices WHERE user_id = $1 ORDER BY created_at DESC`,
        [userId]
    );
    return result.rows;
}

async function getAllInvoices() {
    const result = await query(
        `SELECT i.*, u.name AS user_name, u.email AS user_email
         FROM invoices i
         JOIN users u ON u.id = i.user_id
         ORDER BY i.created_at DESC`
    );
    return result.rows;
}

async function markInvoicePaid(id) {
    const result = await query(
        `UPDATE invoices SET status = 'paid', paid_at = NOW() WHERE id = $1 AND status = 'unpaid' RETURNING *`,
        [id]
    );
    const invoice = result.rows[0] || null;

    // La clause « AND status = 'unpaid' » fait que la requête ne renvoie une
    // ligne que sur la transition impayée -> payée : la confirmation part donc
    // une seule fois, même si la page /success et le webhook Stripe passent
    // tous les deux ici. Détaché : le webhook doit répondre 200 sans attendre
    // le SMTP, sinon un timeout ferait retenter Stripe.
    if (invoice) {
        fireAndForget(notifyInvoice("invoice.paid", invoice), "notification « paiement confirmé »");
    }
    return invoice;
}

async function cancelInvoice(id) {
    const result = await query(
        `UPDATE invoices SET status = 'cancelled' WHERE id = $1 AND status = 'unpaid' RETURNING *`,
        [id]
    );
    const invoice = result.rows[0] || null;

    // Une facture annulée ne sera jamais payée : le crédit qui y avait été
    // déduit doit revenir au client. On branche donc la restitution ici.
    //
    // Ce n'est PAS le seul point de passage d'une annulation, contrairement à
    // ce qu'affirmait ce commentaire : lib/maintenance.js écrivait
    // « UPDATE invoices SET status = 'cancelled' » en direct et perdait le
    // crédit. Cette passe appelle désormais cancelInvoice, mais l'affirmation
    // était fausse et le restera si quelqu'un réécrit un UPDATE direct.
    //
    // Importé ici plutôt qu'en tête de fichier : lib/credits.js n'a pas besoin
    // de billing.js, ce require paresseux laisse la porte ouverte sans cycle.
    if (invoice) {
        try {
            const { refundInvoiceCredit } = require("./credits");
            const refund = await refundInvoiceCredit(invoice.id);
            if (refund.refunded > 0) {
                console.log(`[Crédit] ${refund.refunded} restitué à l'utilisateur ${refund.userId} (facture ${invoice.invoice_number} annulée).`);

                // refundInvoiceCredit retire la ligne de crédit et rétablit le
                // montant d'origine : la ligne lue plus haut est donc périmée.
                // La relire évite de rendre à l'appelant une facture qui
                // affiche encore le montant réduit et une ligne de crédit que
                // la base n'a plus.
                const fresh = await query("SELECT * FROM invoices WHERE id = $1", [invoice.id]);
                if (fresh.rows[0]) return fresh.rows[0];
            }
        } catch (err) {
            // Une facture doit pouvoir être annulée même si la restitution
            // échoue : on trace, l'admin peut ajuster le solde à la main.
            console.error("[Crédit] Restitution impossible à l'annulation :", err.message);
        }
    }
    return invoice;
}

// Réclame (atomiquement) les données de déploiement en attente d'une facture.
// Seul le premier appelant (webhook ou page success) reçoit les données ;
// les suivants obtiennent null, ce qui évite un double déploiement.
async function claimPendingDeployment(id) {
    // Récupère la valeur AVANT de la mettre à NULL pour éviter les doubles déploiements
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const select = await client.query(
            "SELECT pending_deployment FROM invoices WHERE id = $1 AND server_id IS NULL AND pending_deployment IS NOT NULL FOR UPDATE",
            [id]
        );
        if (select.rows.length === 0) {
            await client.query("ROLLBACK");
            return null;
        }
        const pending = select.rows[0].pending_deployment;
        await client.query(
            "UPDATE invoices SET pending_deployment = NULL WHERE id = $1",
            [id]
        );
        await client.query("COMMIT");
        return pending;
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

// Restaure les données de déploiement si la création du serveur a échoué
async function restorePendingDeployment(id, pendingDeployment) {
    await query(
        `UPDATE invoices SET pending_deployment = $2
         WHERE id = $1 AND server_id IS NULL`,
        [id, JSON.stringify(pendingDeployment)]
    );
}

// Lie une facture au serveur créé après paiement
async function setInvoiceServer(id, serverId) {
    const result = await query(
        `UPDATE invoices SET server_id = $2 WHERE id = $1 RETURNING *`,
        [id, serverId]
    );
    return result.rows[0] || null;
}

// --- Idempotence des événements Stripe ---
// Enregistre l'événement pour garantir qu'il n'est traité qu'une seule fois.
// Retourne true si l'événement est nouveau (à traiter), false s'il a déjà été traité.
// Si la table n'existe pas encore (migration db/add-stripe-event-idempotency.sql
// non appliquée), on n'empêche pas le traitement mais on prévient dans les logs.
async function claimStripeEvent(eventId, eventType) {
    if (!eventId) return true;
    try {
        const result = await query(
            `INSERT INTO stripe_events (id, type) VALUES ($1, $2)
             ON CONFLICT (id) DO NOTHING
             RETURNING id`,
            [String(eventId), String(eventType || "")]
        );
        return result.rowCount > 0;
    } catch (err) {
        if (err && err.code === "42P01") {
            console.warn(
                "[Stripe] Table stripe_events absente : protection anti-rejeu inactive. " +
                "Applique la migration db/add-stripe-event-idempotency.sql."
            );
            return true;
        }
        throw err;
    }
}

// Libère un événement réclamé dont le traitement a échoué, afin que la
// nouvelle tentative de Stripe puisse être traitée normalement.
async function releaseStripeEvent(eventId) {
    if (!eventId) return;
    try {
        await query("DELETE FROM stripe_events WHERE id = $1", [String(eventId)]);
    } catch (err) {
        if (!err || err.code !== "42P01") {
            console.error("[Stripe] Impossible de libérer l'événement :", err.message);
        }
    }
}

async function getActivePromoCode(code, offerSlug = null) {
    if (!code) return null;
    const result = await query(
        `SELECT * FROM promo_codes
         WHERE UPPER(code) = UPPER($1)
           AND active = true
           AND (valid_from IS NULL OR valid_from <= NOW())
           AND (valid_to IS NULL OR valid_to >= NOW())
           AND (max_uses IS NULL OR used_count < max_uses)
           AND (applicable_offer_slug IS NULL OR applicable_offer_slug = $2)`,
        [code.trim(), offerSlug]
    );
    return result.rows[0] || null;
}

// L'incrémentation revalide les conditions dans la requête elle-même : la
// validation par getActivePromoCode() a lieu avant le tunnel de paiement, donc
// N commandes concurrentes pouvaient toutes valider le même code à usage unique
// et dépasser max_uses. Renvoie null si le code a été épuisé entre-temps.
async function incrementPromoUsage(code) {
    const result = await query(
        `UPDATE promo_codes SET used_count = used_count + 1
         WHERE UPPER(code) = UPPER($1)
           AND active = true
           AND (valid_from IS NULL OR valid_from <= NOW())
           AND (valid_to IS NULL OR valid_to >= NOW())
           AND (max_uses IS NULL OR used_count < max_uses)
         RETURNING *`,
        [code.trim()]
    );
    if (result.rows.length === 0) {
        console.warn(`[Billing] Code promo "${code.trim()}" épuisé ou expiré au moment de l'incrémentation.`);
        return null;
    }
    return result.rows[0];
}

module.exports = {
    getBaseUrl,
    sendMailSafe,
    fireAndForget,
    notifyInvoice,
    generateInvoiceNumber,
    createInvoice,
    getInvoiceById,
    getInvoiceByServerId,
    getInvoicesByUser,
    getAllInvoices,
    markInvoicePaid,
    cancelInvoice,
    getActivePromoCode,
    incrementPromoUsage,
    claimStripeEvent,
    releaseStripeEvent,
    claimPendingDeployment,
    restorePendingDeployment,
    setInvoiceServer,
};
