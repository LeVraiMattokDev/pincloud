require("dotenv").config();
const bcrypt = require("bcryptjs");
const { query } = require("../config/database");
const ptero = require("./pterodactyl");
const {
    createInvoice,
    getActivePromoCode,
    getInvoiceByServerId,
    incrementPromoUsage,
    claimPendingDeployment,
    restorePendingDeployment,
    setInvoiceServer,
    getBaseUrl,
    sendMailSafe,
    fireAndForget,
} = require("./billing");
const { grantReferralCredit } = require("./credits");

// Notification « serveur déployé ». Le destinataire est l'adresse du
// propriétaire relue en base : deployServer() ne reçoit qu'un userId, et le
// chemin dégradé (sans panel) ne charge même pas l'utilisateur.
// L'envoi est détaché : un déploiement déclenché par le webhook Stripe doit
// aboutir et rendre la main même si le serveur SMTP est injoignable ou lent.
async function notifyServerDeployed({ userId, serverId, serverName, ipAddress }) {
    const owner = await query("SELECT name, email FROM users WHERE id = $1", [userId]);
    const user = owner.rows[0];
    if (!user || !user.email) {
        console.warn(`[Mail] Propriétaire introuvable pour le serveur #${serverId}, notification ignorée.`);
        return;
    }

    const baseUrl = await getBaseUrl();
    await sendMailSafe(
        "server.deployed",
        user.email,
        {
            client_name: user.name || "",
            client_email: user.email,
            server_name: serverName,
            // Mode dégradé (sans Pterodactyl) : aucune allocation n'est encore
            // attribuée. On le dit explicitement plutôt que de laisser un vide.
            server_address: ipAddress || "en cours d'attribution",
            server_url: `${baseUrl}/servers/${serverId}`,
        },
        ` (serveur #${serverId})`
    );
}

// Agrège les ressources supplémentaires apportées par les options (sliders).
// Chaque extra porte resource_type et value (valeur choisie sur le slider) :
// 'ram' (Go -> Mo), 'storage' (Go -> Mo), 'cpu' (%), 'backup' (nombre), 'database' (nombre).
function computeExtraResources(extras = []) {
    const resources = { ram_mb: 0, disk_mb: 0, cpu_percent: 0, backups: 0, databases: 0 };
    for (const extra of Array.isArray(extras) ? extras : []) {
        const value = parseInt(extra.value, 10) || 0;
        if (value <= 0) continue;
        switch (extra.resource_type) {
            case "ram":
                resources.ram_mb += value * 1024;
                break;
            case "storage":
                resources.disk_mb += value * 1024;
                break;
            case "cpu":
                resources.cpu_percent += value;
                break;
            case "backup":
                resources.backups += value;
                break;
            case "database":
                resources.databases += value;
                break;
        }
    }
    return resources;
}

// Calcule le montant et les lignes de facture pour un déploiement (sans créer quoi que ce soit)
async function buildDeploymentInvoice({ offer, extras = [], months = 1, durationDiscountPercent = 0, promoCode = null }) {
    // Bornes de sécurité : une durée négative ou une remise > 100 % rendrait le
    // total nul ou négatif, ce qui déclencherait le déploiement « gratuit ».
    months = parseInt(months, 10) || 1;
    if (months < 1) months = 1;
    if (months > 60) months = 60;
    durationDiscountPercent = parseFloat(durationDiscountPercent) || 0;
    durationDiscountPercent = Math.min(Math.max(durationDiscountPercent, 0), 100);

    // Extras (options supplémentaires) : le prix mensuel vient toujours de la base,
    // jamais du client. Chaque extra devient une ligne de facture.
    const extrasList = (Array.isArray(extras) ? extras : []).map((e) => ({
        type: e.type || "addon",
        name: e.name,
        price: Math.max(parseFloat(e.price) || 0, 0),
    }));
    const extrasMonthlyTotal = extrasList.reduce((sum, e) => sum + e.price, 0);

    const monthlyTotal = parseFloat(offer.price) + extrasMonthlyTotal;
    let totalAmount = Math.round(monthlyTotal * months * 100) / 100;

    const items = [
        {
            type: "offer",
            name: months > 1 ? `${offer.name} (${months} mois)` : offer.name,
            price: Math.round(parseFloat(offer.price) * months * 100) / 100,
            months,
            currency: offer.currency,
        },
    ];
    for (const extra of extrasList) {
        items.push({
            type: "extra",
            name: months > 1 ? `${extra.name} (${months} mois)` : extra.name,
            price: Math.round(extra.price * months * 100) / 100,
            months,
            currency: offer.currency,
        });
    }

    // Duration discount
    if (durationDiscountPercent > 0 && months > 1) {
        const durationDiscount = Math.round((totalAmount * durationDiscountPercent) / 100 * 100) / 100;
        items.push({
            type: "duration_discount",
            name: `Réduction durée (-${durationDiscountPercent}%)`,
            price: -durationDiscount,
            months,
            currency: offer.currency,
        });
        totalAmount = Math.round((totalAmount - durationDiscount) * 100) / 100;
    }

    // Promo code discount
    let promo = null;
    if (promoCode) {
        promo = await getActivePromoCode(promoCode, offer.slug);
        if (!promo) {
            throw new Error("Code promo invalide ou non applicable à cette offre.");
        }

        let discount = 0;
        if (promo.discount_type === "percent") {
            discount = (totalAmount * parseFloat(promo.discount_value)) / 100;
        } else {
            discount = parseFloat(promo.discount_value);
        }
        discount = Math.min(Math.round(discount * 100) / 100, totalAmount);

        items.push({
            type: "discount",
            name: `Réduction (${promo.code}${promo.discount_type === "percent" ? ` -${parseFloat(promo.discount_value)}%` : ""})`,
            price: -discount,
            currency: offer.currency,
        });
        totalAmount = Math.round((totalAmount - discount) * 100) / 100;
    }

    // Un total négatif ne doit jamais sortir d'ici (remboursement involontaire)
    if (!Number.isFinite(totalAmount) || totalAmount < 0) totalAmount = 0;

    return {
        amount: totalAmount,
        currency: offer.currency,
        description: `Abonnement ${offer.name} - ${months} mois`,
        items,
        promo,
    };
}

// Comptabilise l'usage d'un code promo une fois la commande payée et le serveur
// créé, et crédite le parrain si le code lui appartient.
//
// Ici, et pas au moment de la validation du code : un code saisi puis abandonné
// dans le tunnel de paiement ne doit ni consommer un usage, ni rapporter quoi
// que ce soit. incrementPromoUsage revalide les conditions et renvoie le code
// à jour — dont owner_user_id et les paramètres de récompense.
//
// Ne lève jamais : le serveur est déjà créé et la commande payée, un incident
// de parrainage ne doit pas transformer un déploiement réussi en erreur.
async function settlePromoUse({ promoCode, invoice, buyerUserId }) {
    if (!promoCode) return null;
    try {
        const promo = await incrementPromoUsage(promoCode);
        if (!promo) return null;

        const result = await grantReferralCredit({ promo, invoice, buyerUserId });
        if (result.granted) {
            console.log(`[Parrainage] ${result.amount} ${result.currency} crédités à l'utilisateur ${result.ownerUserId} (code ${promo.code}).`);
        }
        return result;
    } catch (err) {
        console.error("[Parrainage] Comptabilisation impossible :", err.message);
        return null;
    }
}

// Reconstruit les options mensuelles d'un serveur depuis une de ses factures :
// les lignes "extra" y portent le prix pour toute la période, on revient au prix
// mensuel et on retire le suffixe "(N mois)" ajouté à l'affichage.
function extrasFromInvoice(invoice) {
    const items = Array.isArray(invoice && invoice.items) ? invoice.items : [];
    return items
        .filter((item) => item.type === "extra")
        .map((item) => {
            const itemMonths = parseInt(item.months, 10) || 1;
            return {
                type: "extra",
                name: (item.name || "Option").replace(/\s*\(\d+\s*mois\)\s*$/, ""),
                price: Math.round(((parseFloat(item.price) || 0) / itemMonths) * 100) / 100,
            };
        });
}

// Prix mensuel réel d'un ou plusieurs serveurs : prix de l'offre + options
// souscrites. Les options ne sont pas stockées sur le serveur mais dans les
// lignes de sa facture : sans ça, l'admin ne voit que le tarif de base et un
// client qui prend 8 Go de RAM en plus apparaît au même prix qu'un autre.
// Une seule requête pour tout le lot, pour ne pas faire un N+1 sur la liste.
async function withMonthlyTotals(servers) {
    const isList = Array.isArray(servers);
    const list = isList ? servers : [servers];
    const ids = list.map((s) => s && s.id).filter(Boolean);
    if (ids.length === 0) return servers;

    // Dernière facture de chaque serveur : elle reflète la configuration
    // courante, les renouvellements reprenant les mêmes options.
    const result = await query(
        `SELECT DISTINCT ON (server_id) server_id, items
         FROM invoices
         WHERE server_id = ANY($1::int[])
         ORDER BY server_id, created_at DESC`,
        [ids]
    );
    const byServer = new Map(result.rows.map((row) => [row.server_id, row]));

    const enriched = list.map((server) => {
        const invoice = byServer.get(server.id);
        const extras = invoice ? extrasFromInvoice(invoice) : [];
        const extrasMonthly = extras.reduce((sum, extra) => sum + extra.price, 0);
        const base = parseFloat(server.offer_price) || 0;
        return Object.assign({}, server, {
            extras,
            extras_monthly: Math.round(extrasMonthly * 100) / 100,
            monthly_total: Math.round((base + extrasMonthly) * 100) / 100,
        });
    });

    return isList ? enriched : enriched[0];
}

// Montant d'un renouvellement pour un serveur existant : même offre, mêmes
// options, sur la durée demandée. Les prix sont toujours relus en base.
async function buildRenewalInvoice({ server, months, durationDiscountPercent = 0 }) {
    const offerResult = await query("SELECT * FROM offers WHERE slug = $1", [server.offer_slug]);
    const offer = offerResult.rows[0];
    if (!offer) {
        throw new Error("L'offre de ce serveur n'est plus disponible. Contacte le support.");
    }

    const lastInvoice = await getInvoiceByServerId(server.id);
    const pricing = await buildDeploymentInvoice({
        offer,
        extras: extrasFromInvoice(lastInvoice),
        months,
        durationDiscountPercent,
    });

    return {
        ...pricing,
        description: `Renouvellement ${offer.name} (${server.name}) - ${months} mois`,
        offer,
    };
}

// Crée le serveur sur Pterodactyl pour une facture payée avec déploiement en attente.
// Réclame les données de déploiement de façon atomique pour éviter un double déploiement
// (webhook Stripe et page /deploy/success peuvent arriver en même temps).
async function fulfillPendingDeployment(invoice) {
    if (!invoice || invoice.server_id) {
        console.log("[fulfillPendingDeployment] Skipped: invoice null or already has server_id", invoice ? invoice.server_id : null);
        return null;
    }

    console.log("[fulfillPendingDeployment] Invoice pending_deployment before claim:", invoice.pending_deployment);
    const pending = await claimPendingDeployment(invoice.id);
    if (!pending) {
        console.log("[fulfillPendingDeployment] No pending deployment found for invoice", invoice.id);
        return null;
    }
    console.log("[fulfillPendingDeployment] Claimed pending deployment", pending);

    try {
        const offerResult = await query("SELECT * FROM offers WHERE slug = $1", [pending.offer_slug]);
        const offer = offerResult.rows[0];
        if (!offer) throw new Error(`Offre introuvable : ${pending.offer_slug}`);

        let location = null;
        if (pending.location_id) {
            const locationResult = await query("SELECT * FROM locations WHERE id = $1", [pending.location_id]);
            location = locationResult.rows[0] || null;
        }

        const extraResources = pending.extra_resources || computeExtraResources(pending.extras);

        const result = await deployServer({
            userId: invoice.user_id,
            serverName: pending.server_name,
            offer,
            location,
            extras: pending.extras || [],
            extraResources,
            invoiceId: invoice.id,
            promoCode: pending.promo_code || null,
            duration: { months: pending.months || 1 },
        });

        // Renouvellement automatique demandé à la commande. Activé seulement si
        // la carte a effectivement été enregistrée pendant le paiement : sans
        // moyen de paiement, le drapeau promettrait un prélèvement impossible.
        if (pending.auto_renew && result && result.server && result.server.id) {
            const activated = await query(
                `UPDATE servers SET auto_renew = true
                 WHERE id = $1
                   AND EXISTS (
                       SELECT 1 FROM users u
                       WHERE u.id = servers.user_id AND u.stripe_payment_method_id IS NOT NULL
                   )
                 RETURNING id`,
                [result.server.id]
            );
            if (activated.rowCount === 0) {
                console.warn(
                    `[Renouvellement] Demandé pour le serveur #${result.server.id} mais aucune carte enregistrée : ` +
                    "activation reportée."
                );
            }
        }

        return result;
    } catch (err) {
        // On remet les données pour permettre une nouvelle tentative
        console.log("[fulfillPendingDeployment] Error, restoring pending deployment", err.message);
        await restorePendingDeployment(invoice.id, pending);
        throw err;
    }
}

async function deployServer({ userId, serverName, offer, location, extras = [], extraResources = null, promoCode = null, duration = null, invoiceId = null }) {
    const months = duration && duration.months ? parseInt(duration.months, 10) : 1;
    const durationDiscountPercent = duration && duration.discountPercent ? parseFloat(duration.discountPercent) : 0;

    // Ressources supplémentaires issues des options (RAM, stockage, CPU, backups)
    const extra = extraResources || computeExtraResources(extras);

    await ptero.ensureConfig();
    if (!ptero.isConfigured()) {
        // Mode dégradé : on crée le serveur en base sans Pterodactyl pour que le client le voie
        console.warn("[deployServer] Pterodactyl not configured, creating server in DB only");
        const dbResult = await query(
            `INSERT INTO servers (
                user_id, name, offer_slug, location_id, status, ip_address, months, expires_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW() + make_interval(months => $7::int))
            RETURNING id`,
            [
                userId,
                serverName,
                offer.slug,
                location.id,
                "pending",
                null,
                months,
            ]
        );
        const serverDbId = dbResult.rows[0].id;
        fireAndForget(
            notifyServerDeployed({ userId, serverId: serverDbId, serverName, ipAddress: null }),
            "notification « serveur déployé » (mode dégradé)"
        );
        if (invoiceId) {
            const invoice = await setInvoiceServer(invoiceId, serverDbId);
            await settlePromoUse({ promoCode, invoice, buyerUserId: userId });
            return { server: { id: serverDbId }, pteroPassword: null, invoice, provisioned: false };
        }
        return { server: { id: serverDbId }, pteroPassword: null, invoice: null, provisioned: false };
    }

    const userResult = await query("SELECT * FROM users WHERE id = $1", [userId]);
    const user = userResult.rows[0];
    if (!user) throw new Error("Utilisateur introuvable.");

    // Get or create Pterodactyl user
    let pteroUser;
    let pteroPassword;

    if (user.pterodactyl_id && user.pterodactyl_password) {
        // User already linked
        pteroUser = { id: user.pterodactyl_id };
        pteroPassword = null;
    } else {
        pteroUser = await ptero.getOrCreateUser(user);
        pteroPassword = pteroUser._generatedPassword;

        const passwordHash = pteroPassword ? await bcrypt.hash(pteroPassword, 12) : null;
        await query(
            "UPDATE users SET pterodactyl_id = $1, pterodactyl_password = $2 WHERE id = $3",
            [pteroUser.id, passwordHash, userId]
        );
    }

    // Resolve IDs with settings/env fallbacks
    const eggId = offer.pterodactyl_egg_id || ptero.getDefaultEggId();
    const nestId = offer.pterodactyl_nest_id || ptero.getDefaultNestId();
    const locationId = location && location.pterodactyl_location_id
        ? location.pterodactyl_location_id
        : ptero.getDefaultLocationId();

    // Create server on Pterodactyl
    const server = await ptero.createServer({
        name: serverName,
        userId: pteroUser.id,
        eggId,
        nestId,
        locationIds: [locationId],
        memoryMb: (offer.memory_mb || 1024) + extra.ram_mb,
        cpuLimit: (offer.cpu_limit || 100) + extra.cpu_percent,
        diskMb: (offer.disk_mb || 10240) + extra.disk_mb,
        swapMb: offer.swap_mb || 0,
        io: offer.io || 500,
        databases: (offer.databases || 0) + extra.databases,
        backups: (offer.backups || 1) + extra.backups,
        allocations: offer.allocations || 1,
    });

    // Extract allocation info
    const allocation = server.relationships && server.relationships.allocations
        ? server.relationships.allocations.data[0]?.attributes
        : null;

    const ipAddress = allocation ? `${allocation.ip}:${allocation.port}` : null;
    const allocationId = allocation ? allocation.id : null;

    // Store in database
    if (!location || !location.id) {
        console.error("[deployServer] Invalid location:", location);
        throw new Error("Localisation invalide. Impossible de créer le serveur.");
    }
    console.log("[deployServer] Inserting server into DB with location:", location.id);
    // L'échéance de l'abonnement démarre au déploiement : NOW() + durée payée.
    const dbResult = await query(
        `INSERT INTO servers (
            user_id, name, offer_slug, location_id, status, ip_address,
            pterodactyl_server_id, pterodactyl_uuid, pterodactyl_allocation_id, months, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW() + make_interval(months => $10::int))
        RETURNING id`,
        [
            userId,
            serverName,
            offer.slug,
            location.id,
            "running",
            ipAddress,
            server.id,
            server.uuid,
            allocationId,
            months,
        ]
    );
    console.log("[deployServer] Server inserted with ID:", dbResult.rows[0].id);

    const serverDbId = dbResult.rows[0].id;

    fireAndForget(
        notifyServerDeployed({ userId, serverId: serverDbId, serverName, ipAddress }),
        "notification « serveur déployé »"
    );

    // Facture déjà créée avant le paiement (flux "paiement d'abord") :
    // on la lie simplement au serveur fraîchement créé.
    if (invoiceId) {
        const invoice = await setInvoiceServer(invoiceId, serverDbId);
        await settlePromoUse({ promoCode, invoice, buyerUserId: userId });
        return { server, pteroPassword, invoice, provisioned: true };
    }

    // Flux historique : la facture est créée en même temps que le serveur
    const { amount, currency, description, items, promo } = await buildDeploymentInvoice({
        offer,
        extras,
        months,
        durationDiscountPercent,
        promoCode,
    });

    const invoice = await createInvoice({
        userId,
        serverId: serverDbId,
        amount,
        currency,
        description,
        items,
        dueDays: 14,
    });

    if (promo) {
        await settlePromoUse({ promoCode: promo.code, invoice, buyerUserId: userId });
    }

    return { server, pteroPassword, invoice, provisioned: true };
}

module.exports = {
    deployServer,
    buildDeploymentInvoice,
    buildRenewalInvoice,
    extrasFromInvoice,
    withMonthlyTotals,
    fulfillPendingDeployment,
    computeExtraResources,
};
