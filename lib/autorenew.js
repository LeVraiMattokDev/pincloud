// Renouvellement automatique.
//
// Le client enregistre sa carte au moment d'un paiement (ou depuis son
// profil), active le renouvellement sur un serveur, et la passe ci-dessous
// débite hors session quelques jours avant l'échéance.
//
// Pas d'abonnement Stripe : les factures PinCloud restent la source unique de
// vérité. Un abonnement créerait une seconde comptabilité, avec ses propres
// montants et ses propres prorata, à réconcilier en permanence avec la nôtre.
//
// Quatre garanties portées par la base plutôt que par le code :
//   - un verrou consultatif PostgreSQL par serveur, pris AVANT de facturer :
//     deux passes concurrentes ne peuvent pas renouveler le même serveur (voir
//     acquireServerRenewalLock) ;
//   - uniq_auto_renewal_per_invoice : une facture n'est jamais débitée deux
//     fois, même si deux passes se chevauchent ;
//   - la clé d'idempotence Stripe, dérivée de l'identifiant de facture ;
//   - markInvoicePaid ne renvoie une ligne que sur la transition impayée →
//     payée, donc le serveur n'est prolongé qu'une fois.

const { query, pool } = require("../config/database");
const stripeLib = require("./stripe");
const { createInvoice, getBaseUrl, sendMailSafe, fireAndForget, markInvoicePaid, cancelInvoice } = require("./billing");
const { buildRenewalInvoice } = require("./deploy");
const { renewServerFromInvoice } = require("./expiry");
const { getSetting } = require("./settings");

// Combien de jours avant l'échéance on tente le prélèvement. Assez tôt pour
// qu'un échec laisse le temps de réagir (relance, changement de carte) avant
// la suspension, assez tard pour ne pas facturer un mois d'avance.
const DEFAULT_LEAD_DAYS = 3;

async function getLeadDays() {
    try {
        const raw = await getSetting("AUTO_RENEW_LEAD_DAYS", "");
        const value = parseInt(raw, 10);
        if (Number.isFinite(value) && value >= 1 && value <= 30) return value;
    } catch (e) {
        // Réglage indisponible : le défaut suffit.
    }
    return DEFAULT_LEAD_DAYS;
}

// Un échec ne doit pas être retenté à chaque passe : une carte refusée le
// restera, et chaque tentative coûte et alerte le client.
const RETRY_COOLDOWN_HOURS = 24;

// Serveurs éligibles à un renouvellement automatique.
//
// Conditions, toutes portées par le SQL :
//   - renouvellement activé et échéance connue ;
//   - échéance dans la fenêtre (ou déjà dépassée mais pas encore supprimée) ;
//   - le compte a bien une carte enregistrée ;
//   - pas de tentative récente ;
//   - aucune facture de renouvellement déjà impayée pour ce serveur — sinon on
//     empilerait les factures à chaque passe.
//
// Le prédicat est isolé parce qu'il sert deux fois : au balayage de la passe,
// puis en revalidation sous verrou dans renewOne. Une éligibilité constatée au
// SELECT ne vaut rien une fois la ligne relâchée : c'est exactement ce qui
// permettait à deux passes de facturer le même serveur.
const RENEWABLE_SELECT = `
    SELECT s.*, u.email AS user_email, u.name AS user_name,
           u.stripe_customer_id, u.stripe_payment_method_id
    FROM servers s
    JOIN users u ON u.id = s.user_id
    WHERE s.auto_renew = true
      AND s.expires_at IS NOT NULL
      AND s.status <> 'deleted'
      AND u.active = true
      AND u.stripe_customer_id IS NOT NULL
      AND u.stripe_payment_method_id IS NOT NULL
      AND s.expires_at <= NOW() + make_interval(days => $1::int)
      AND (s.auto_renew_last_attempt_at IS NULL
           OR s.auto_renew_last_attempt_at < NOW() - make_interval(hours => $2::int))
      AND NOT EXISTS (
          SELECT 1 FROM invoices i
          WHERE i.server_id = s.id AND i.status = 'unpaid'
      )`;

async function findRenewableServers(leadDays) {
    const result = await query(
        `${RENEWABLE_SELECT} ORDER BY s.expires_at ASC`,
        [leadDays, RETRY_COOLDOWN_HOURS]
    );
    return result.rows;
}

// Relit un serveur précis en réappliquant tout le prédicat d'éligibilité.
// Renvoie null si, entre le balayage et maintenant, le serveur a été renouvelé,
// s'est vu poser une facture impayée, a perdu sa carte ou son auto_renew.
async function reloadRenewableServer(serverId, leadDays) {
    const result = await query(
        `${RENEWABLE_SELECT} AND s.id = $3`,
        [leadDays, RETRY_COOLDOWN_HOURS, serverId]
    );
    return result.rows[0] || null;
}

// --- Verrou de renouvellement par serveur ------------------------------------
//
// Le vrai garde-fou contre le double prélèvement. uniq_auto_renewal_per_invoice
// ne protégeait rien ici : deux passes concurrentes créaient chacune SA facture,
// donc deux invoice_id distincts, donc deux réservations acceptées et deux
// débits. Il faut donc réserver le SERVEUR avant de créer la facture.
//
// Verrou consultatif PostgreSQL, session (pas transaction), pris pour toute la
// durée de renewOne :
//   - il porte sur la base, pas sur le processus : deux instances de
//     l'application (déploiement progressif) se le disputent correctement, ce
//     qu'un simple drapeau en mémoire ne sait pas faire ;
//   - il ne demande aucun objet de schéma, donc aucune migration ;
//   - PostgreSQL le libère tout seul si la session tombe (processus tué au
//     milieu d'un prélèvement) : pas de serveur bloqué à vie, contrairement à
//     une réservation en table qu'il faudrait ensuite expirer à la main.
//
// Écarté : un index unique partiel sur les factures de renouvellement impayées
// d'un serveur — rien ne distingue en base une facture de renouvellement d'une
// facture de déploiement, et l'index interdirait des cumuls légitimes.
// Écarté aussi : SELECT ... FOR UPDATE SKIP LOCKED sur la ligne serveur — il
// faudrait garder une transaction ouverte sur `servers` pendant l'appel réseau
// à Stripe, et tout autre UPDATE du serveur (panneau, monitoring, suspension)
// viendrait s'y bloquer. Le verrou consultatif ne gêne que le renouvellement.
//
// Deux entiers : le premier nomme la famille de verrous (« RENW »), le second
// le serveur — pas de collision avec un autre usage des verrous consultatifs.
const RENEW_LOCK_NAMESPACE = 0x52454e57; // « RENW », 1380271703

async function acquireServerRenewalLock(serverId) {
    const client = await pool.connect();
    let locked = false;
    try {
        const result = await client.query(
            "SELECT pg_try_advisory_lock($1::int, $2::int) AS locked",
            [RENEW_LOCK_NAMESPACE, serverId]
        );
        locked = result.rows[0].locked === true;
    } catch (err) {
        client.release(true);
        throw err;
    }

    if (!locked) {
        client.release();
        return null;
    }

    return {
        async release() {
            try {
                await client.query(
                    "SELECT pg_advisory_unlock($1::int, $2::int)",
                    [RENEW_LOCK_NAMESPACE, serverId]
                );
                client.release();
            } catch (err) {
                // Connexion abîmée : on la jette plutôt que de la remettre dans
                // le pool en gardant le verrou. PostgreSQL libère les verrous
                // consultatifs avec la session.
                client.release(true);
            }
        },
    };
}

async function markAttempt(serverId, error) {
    await query(
        "UPDATE servers SET auto_renew_last_attempt_at = NOW(), auto_renew_last_error = $2 WHERE id = $1",
        [serverId, error ? String(error).slice(0, 500) : null]
    );
}

// Réserve la tentative pour cette facture. L'index unique fait le travail :
// si une autre passe a déjà réservé, l'INSERT ne renvoie rien et on s'arrête.
async function claimAttempt({ invoiceId, serverId, userId }) {
    const result = await query(
        `INSERT INTO auto_renewal_attempts (invoice_id, server_id, user_id, status)
         VALUES ($1, $2, $3, 'pending')
         ON CONFLICT (invoice_id) DO NOTHING
         RETURNING id`,
        [invoiceId, serverId, userId]
    );
    return result.rows[0] || null;
}

async function settleAttempt(attemptId, status, { paymentIntentId = null, error = null } = {}) {
    await query(
        `UPDATE auto_renewal_attempts
         SET status = $2, payment_intent_id = $3, error = $4, settled_at = NOW()
         WHERE id = $1`,
        [attemptId, status, paymentIntentId, error ? String(error).slice(0, 1000) : null]
    );
}

// Notification d'échec : le client doit pouvoir agir avant la suspension.
async function notifyFailure(server, invoice, reason) {
    const baseUrl = await getBaseUrl();
    // Gabarit dédié : réutiliser « invoice.created » annonçait un ÉCHEC avec le
    // texte « ta nouvelle facture est disponible », laissait la variable
    // {{reason}} sans emplacement (le motif n'atteignait jamais le client), et
    // fusionnait montant + devise dans `amount` — ce qui, le gabarit affichant
    // « {{amount}} {{currency}} », produisait « 12.00 EUR {{currency}} ». On
    // passe donc montant et devise séparément.
    return sendMailSafe(
        "invoice.autorenew_failed",
        server.user_email,
        {
            client_name: server.user_name || "",
            invoice_number: invoice.invoice_number,
            amount: parseFloat(invoice.amount).toFixed(2),
            currency: invoice.currency,
            due_date: new Date(invoice.due_date).toLocaleDateString("fr-CH"),
            invoice_url: `${baseUrl}/invoices/${invoice.id}`,
            server_name: server.name,
            reason,
        },
        ` (échec du renouvellement automatique du serveur ${server.name})`
    );
}

// Renouvelle un serveur : réserve, construit la facture, débite, prolonge.
//
// Ne lève jamais : la passe traite plusieurs serveurs, l'échec de l'un ne doit
// pas empêcher les suivants.
async function renewOne(server, { leadDays = null } = {}) {
    // 1. Réserver AVANT de facturer. Si une autre passe (autre processus,
    //    autre instance) tient déjà ce serveur, on ne crée surtout pas de
    //    facture : on passe au suivant, il sera repris à la prochaine passe.
    let lock;
    try {
        lock = await acquireServerRenewalLock(server.id);
    } catch (err) {
        // Base injoignable ou pool saturé : on ne renouvelle pas sans verrou.
        console.error(`[Renouvellement] Verrou indisponible pour le serveur #${server.id} :`, err.message);
        return { status: "error", invoiceId: null, reason: err.message };
    }
    if (!lock) {
        console.warn(`[Renouvellement] Serveur #${server.id} déjà en cours de renouvellement ailleurs, ignoré.`);
        return { status: "skipped", reason: "locked" };
    }

    try {
        return await renewLockedServer(server, leadDays);
    } finally {
        await lock.release();
    }
}

// Corps du renouvellement, exécuté sous le verrou du serveur.
async function renewLockedServer(server, leadDays) {
    let invoice = null;
    let claimed = false;

    try {
        // 2. Revalider l'éligibilité maintenant qu'on tient le serveur. Le
        //    balayage de la passe date d'avant le verrou : entre-temps, une
        //    autre instance a pu renouveler ce serveur (échéance repoussée,
        //    tentative horodatée) ou lui laisser une facture impayée. Sans
        //    cette relecture, le verrou ne ferait que sérialiser les deux
        //    prélèvements au lieu de les empêcher.
        const days = leadDays === null ? await getLeadDays() : leadDays;
        const fresh = await reloadRenewableServer(server.id, days);
        if (!fresh) {
            console.warn(`[Renouvellement] Serveur #${server.id} n'est plus éligible (déjà renouvelé ?), ignoré.`);
            return { status: "skipped", reason: "not_eligible" };
        }
        server = fresh;
    } catch (err) {
        console.error(`[Renouvellement] Revalidation impossible pour le serveur #${server.id} :`, err.message);
        return { status: "error", invoiceId: null, reason: err.message };
    }

    const months = parseInt(server.months, 10) || 1;

    try {
        // Remise durée applicable à cette période, comme pour un renouvellement
        // manuel : le tarif automatique ne doit pas être moins avantageux.
        const periodResult = await query(
            "SELECT discount_percent FROM billing_periods WHERE months = $1 AND active = true",
            [months]
        );
        const durationDiscountPercent = periodResult.rows[0]
            ? parseFloat(periodResult.rows[0].discount_percent) || 0
            : 0;

        const pricing = await buildRenewalInvoice({ server, months, durationDiscountPercent });

        invoice = await createInvoice({
            userId: server.user_id,
            serverId: server.id,
            amount: pricing.amount,
            currency: pricing.currency,
            description: pricing.description,
            items: pricing.items,
            dueDays: 7,
        });

        // Seconde barrière, au niveau de la facture : elle couvre les chemins
        // qui n'ont pas pris le verrou (rejeu, appel manuel). Sous le verrou,
        // elle ne devrait plus jamais refuser.
        const attempt = await claimAttempt({
            invoiceId: invoice.id,
            serverId: server.id,
            userId: server.user_id,
        });
        if (!attempt) {
            // Réservation perdue : la facture qu'on vient d'émettre n'a plus de
            // raison d'exister. Laissée impayée, elle bloquerait toutes les
            // passes suivantes (garde-fou NOT EXISTS) et réclamerait au client
            // un mois qu'un autre prélèvement encaisse déjà. cancelInvoice
            // restitue au passage l'éventuel crédit déduit.
            console.warn(`[Renouvellement] Tentative déjà réservée pour la facture ${invoice.id}, passe ignorée.`);
            await cancelInvoice(invoice.id).catch((err) =>
                console.error(`[Renouvellement] Annulation de la facture abandonnée ${invoice.id} impossible :`, err.message)
            );
            return { status: "skipped", reason: "already_claimed" };
        }
        claimed = true;

        // Une facture à 0 (offre gratuite, crédit déjà appliqué) n'a rien à
        // débiter : on la solde et on prolonge.
        if ((parseFloat(invoice.amount) || 0) <= 0) {
            const paid = await markInvoicePaid(invoice.id);
            if (paid) await renewServerFromInvoice(paid);
            await settleAttempt(attempt.id, "succeeded");
            await markAttempt(server.id, null);
            return { status: "succeeded", invoiceId: invoice.id, amount: 0 };
        }

        let intent;
        try {
            intent = await stripeLib.chargeInvoiceOffSession({
                invoice,
                customerId: server.stripe_customer_id,
                paymentMethodId: server.stripe_payment_method_id,
            });
        } catch (err) {
            // Stripe lève sur carte refusée comme sur authentification requise.
            // Les deux sont des échecs récupérables : la facture reste impayée
            // et le client reçoit un lien pour payer à la main.
            const code = (err && err.code) || (err && err.raw && err.raw.code) || "erreur";
            const decline = (err && err.decline_code) || "";
            const reason = code === "authentication_required"
                ? "Ta banque demande une authentification : le paiement doit être validé manuellement."
                : `Paiement refusé (${decline || code}).`;

            await settleAttempt(attempt.id, code === "authentication_required" ? "requires_action" : "failed", {
                paymentIntentId: err && err.raw && err.raw.payment_intent ? err.raw.payment_intent.id : null,
                error: `${code}${decline ? ` / ${decline}` : ""}: ${err.message}`,
            });
            await markAttempt(server.id, reason);
            fireAndForget(notifyFailure(server, invoice, reason), "échec de renouvellement automatique");

            console.warn(`[Renouvellement] Échec pour le serveur #${server.id} (facture ${invoice.id}) : ${code}.`);
            return { status: "failed", invoiceId: invoice.id, reason: code };
        }

        if (intent.status !== "succeeded") {
            const reason = `Paiement non abouti (${intent.status}).`;
            await settleAttempt(attempt.id, "failed", { paymentIntentId: intent.id, error: reason });
            await markAttempt(server.id, reason);
            fireAndForget(notifyFailure(server, invoice, reason), "échec de renouvellement automatique");
            return { status: "failed", invoiceId: invoice.id, reason: intent.status };
        }

        // Encaissé. markInvoicePaid ne renvoie une ligne que sur la transition
        // impayée → payée : le serveur n'est donc prolongé qu'une seule fois,
        // même si le webhook Stripe passe ici en même temps.
        const paid = await markInvoicePaid(invoice.id);
        if (paid) {
            await renewServerFromInvoice(paid);
        }
        await settleAttempt(attempt.id, "succeeded", { paymentIntentId: intent.id });
        await markAttempt(server.id, null);

        console.log(
            `[Renouvellement] Serveur #${server.id} (${server.name}) renouvelé automatiquement — ` +
            `facture ${invoice.invoice_number}, ${invoice.amount} ${invoice.currency}.`
        );
        return { status: "succeeded", invoiceId: invoice.id, amount: parseFloat(invoice.amount) };
    } catch (err) {
        console.error(`[Renouvellement] Erreur inattendue sur le serveur #${server.id} :`, err.message);
        // Facture émise mais jamais réservée : personne ne la débitera et elle
        // bloquerait les passes suivantes. Une facture réservée, elle, reste
        // impayée à dessein — c'est le cas « carte refusée », le client doit
        // pouvoir la régler à la main.
        if (invoice && !claimed) {
            await cancelInvoice(invoice.id).catch(() => {});
        }
        await markAttempt(server.id, err.message).catch(() => {});
        return { status: "error", invoiceId: invoice ? invoice.id : null, reason: err.message };
    }
}

// Passe complète. Appelée au démarrage puis périodiquement.
//
// Empêche deux exécutions simultanées dans le même processus, comme
// checkUnpaidInvoices : la passe est lancée toutes les 6 h, mais rien ne
// garantit qu'elle tienne dans l'intervalle (beaucoup de serveurs, Stripe lent)
// et un lancement manuel peut tomber au milieu. C'est le recouvrement le plus
// probable en pratique — mais pas le seul : deux instances de l'application ont
// chacune leur drapeau. La protection contre le double prélèvement reste donc
// celle portée par la base, dans renewOne.
let running = false;

async function runAutoRenewals() {
    if (running) {
        console.warn("[Renouvellement] Une passe est déjà en cours, exécution ignorée.");
        return { skipped: true, reason: "already_running", succeeded: 0, failed: 0 };
    }
    running = true;
    try {
        return await runAutoRenewalsPass();
    } finally {
        running = false;
    }
}

async function runAutoRenewalsPass() {
    await stripeLib.ensureConfig();
    if (!stripeLib.isConfigured()) {
        return { skipped: true, reason: "stripe_not_configured", succeeded: 0, failed: 0 };
    }

    const leadDays = await getLeadDays();
    let servers;
    try {
        servers = await findRenewableServers(leadDays);
    } catch (err) {
        // Migration pas encore appliquée : on ne fait pas planter le démarrage.
        if (err && err.code === "42703") {
            console.warn("[Renouvellement] Colonnes absentes, passe ignorée. Applique db/add-auto-renewal.sql.");
            return { skipped: true, reason: "schema", succeeded: 0, failed: 0 };
        }
        throw err;
    }

    if (servers.length === 0) return { succeeded: 0, failed: 0, total: 0 };

    let succeeded = 0;
    let failed = 0;
    // En série : chaque itération appelle Stripe, et une rafale parallèle de
    // prélèvements déclencherait la limitation de débit.
    for (const server of servers) {
        const result = await renewOne(server, { leadDays });
        if (result.status === "succeeded") succeeded++;
        else if (result.status !== "skipped") failed++;
    }

    console.log(`[Renouvellement] ${succeeded} réussi(s), ${failed} échec(s) sur ${servers.length} serveur(s) éligible(s).`);
    return { succeeded, failed, total: servers.length };
}

// --- Moyen de paiement du compte ---------------------------------------------

async function savePaymentMethod(userId, { customerId, paymentMethodId, brand, last4, exp }) {
    await query(
        `UPDATE users SET
            stripe_customer_id = $2,
            stripe_payment_method_id = $3,
            payment_method_brand = $4,
            payment_method_last4 = $5,
            payment_method_exp = $6
         WHERE id = $1`,
        [userId, customerId, paymentMethodId, brand, last4, exp]
    );
}

// Retire la carte du compte ET désactive le renouvellement automatique sur
// tous ses serveurs, dans la même transaction. Laisser auto_renew actif sans
// moyen de paiement promettrait un renouvellement qui ne peut plus avoir lieu.
async function removePaymentMethod(userId) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const current = await client.query(
            "SELECT stripe_payment_method_id FROM users WHERE id = $1 FOR UPDATE",
            [userId]
        );
        const paymentMethodId = current.rows[0] && current.rows[0].stripe_payment_method_id;

        await client.query(
            `UPDATE users SET stripe_payment_method_id = NULL, payment_method_brand = NULL,
                              payment_method_last4 = NULL, payment_method_exp = NULL
             WHERE id = $1`,
            [userId]
        );
        const disabled = await client.query(
            "UPDATE servers SET auto_renew = false WHERE user_id = $1 AND auto_renew = true RETURNING id",
            [userId]
        );
        await client.query("COMMIT");

        // Le détachement Stripe se fait hors transaction : un appel réseau ne
        // doit pas tenir un verrou de base ouvert.
        if (paymentMethodId) {
            await stripeLib.detachPaymentMethod(paymentMethodId).catch(() => {});
        }
        return { removed: !!paymentMethodId, autoRenewDisabled: disabled.rowCount };
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
    } finally {
        client.release();
    }
}

function getPaymentMethodOf(user) {
    if (!user || !user.stripe_payment_method_id) return null;
    return {
        brand: user.payment_method_brand || "carte",
        last4: user.payment_method_last4 || "????",
        exp: user.payment_method_exp || null,
    };
}

module.exports = {
    DEFAULT_LEAD_DAYS,
    getLeadDays,
    findRenewableServers,
    renewOne,
    runAutoRenewals,
    savePaymentMethod,
    removePaymentMethod,
    getPaymentMethodOf,
};
