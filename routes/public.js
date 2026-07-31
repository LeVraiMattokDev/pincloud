const express = require("express");
const { query } = require("../config/database");
const { getAllContent } = require("../lib/content");
const { formatPriceAuto, getCurrency } = require("../lib/currency");
const { getBalance: getCreditBalance } = require("../lib/credits");
const { getStatusSummary } = require("../lib/monitoring");

const router = express.Router();

// GET /
router.get("/", async (req, res, next) => {
    try {
        const [content, offersResult] = await Promise.all([
            getAllContent(),
            query(`
                SELECT o.*, c.name AS category_name, c.slug AS category_slug
                FROM offers o
                JOIN categories c ON c.id = o.category_id
                WHERE o.active = true AND c.active = true
                ORDER BY o.order_index, o.id
            `),
        ]);

        const currency = await getCurrency();
        const offers = offersResult.rows.map((offer) => ({
            ...offer,
            display_price: formatPriceAuto(offer.price, offer.currency || "CHF", currency),
            display_currency: currency,
        }));

        res.render("index", {
            title: "PinCloud - Hébergement Suisse Haute Performance",
            content,
            offers,
        });
    } catch (err) {
        next(err);
    }
});

// GET /configurer
router.get("/configurer", async (req, res, next) => {
    try {
        const [content, categoriesResult, offersResult, locationsResult, periodsResult, optionsResult] = await Promise.all([
            getAllContent(),
            query("SELECT * FROM categories WHERE active = true ORDER BY order_index, name"),
            query(`
                SELECT o.*, c.name AS category_name, c.slug AS category_slug
                FROM offers o
                JOIN categories c ON c.id = o.category_id
                WHERE o.active = true AND c.active = true
                ORDER BY o.order_index, o.id
            `),
            query(`
                SELECT ol.offer_id, l.id, l.code, l.name, l.flag, l.pterodactyl_location_id
                FROM offer_locations ol
                JOIN locations l ON l.id = ol.location_id
                WHERE l.active = true
                ORDER BY l.order_index, l.name
            `),
            query("SELECT * FROM billing_periods WHERE active = true ORDER BY order_index, months"),
            query(`
                SELECT oo.id, oo.category_id, oo.name, oo.description, oo.resource_type,
                       oo.min_value, oo.max_value, oo.step_value, oo.price_per_unit
                FROM offer_options oo
                JOIN categories c ON c.id = oo.category_id
                WHERE oo.active = true AND c.active = true
                ORDER BY oo.order_index, oo.id
            `),
        ]);

        // Build catalogue: categories with their offers and locations per offer
        const offersByCategory = {};
        for (const offer of offersResult.rows) {
            if (!offersByCategory[offer.category_id]) {
                offersByCategory[offer.category_id] = [];
            }
            offer.locations = [];
            offersByCategory[offer.category_id].push(offer);
        }

        const offerLocations = {};
        for (const row of locationsResult.rows) {
            if (!offerLocations[row.offer_id]) {
                offerLocations[row.offer_id] = [];
            }
            offerLocations[row.offer_id].push({
                id: row.id,
                code: row.code,
                name: row.name,
                flag: row.flag,
                pterodactyl_location_id: row.pterodactyl_location_id,
            });
        }

        // Options par catégorie : toutes les offres d'une même catégorie
        // partagent les mêmes options supplémentaires.
        const categoryOptions = {};
        for (const row of optionsResult.rows) {
            if (!categoryOptions[row.category_id]) {
                categoryOptions[row.category_id] = [];
            }
            categoryOptions[row.category_id].push({
                id: row.id,
                name: row.name,
                description: row.description,
                resource_type: row.resource_type,
                min_value: parseInt(row.min_value, 10) || 0,
                max_value: parseInt(row.max_value, 10) || 0,
                step_value: parseInt(row.step_value, 10) || 1,
                price_per_unit: parseFloat(row.price_per_unit) || 0,
            });
        }

        const currency = await getCurrency();
        for (const categoryId in offersByCategory) {
            for (const offer of offersByCategory[categoryId]) {
                offer.locations = offerLocations[offer.id] || [];
                offer.display_price = formatPriceAuto(offer.price, offer.currency || "CHF", currency);
                offer.display_currency = currency;
            }
        }

        const categories = categoriesResult.rows.map((category) => ({
            ...category,
            offers: offersByCategory[category.id] || [],
            options: categoryOptions[category.id] || [],
        }));

        // Solde de crédit du visiteur connecté, pour proposer de le dépenser
        // sur cette commande. Un visiteur anonyme n'en a pas.
        const creditBalance = req.session && req.session.userId
            ? await getCreditBalance(req.session.userId)
            : 0;

        res.render("configurer", {
            title: "PinCloud - Configurer mon serveur",
            content,
            categories,
            billingPeriods: periodsResult.rows,
            displayCurrency: currency,
            creditBalance,
        });
    } catch (err) {
        next(err);
    }
});

// Legal pages
const legalPages = {
    "mentions-legales": {
        title: "Mentions légales",
        updatedAt: "27 juillet 2026",
        body: `
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Éditeur du site</h2>
                <p><strong>PinStudio</strong><br>
                Entreprise individuelle suisse<br>
                Propriétaire : Mathys Cerdeira<br>
                Contact : <a href="mailto:contact@mattok.ch" class="text-primary font-bold">contact@mattok.ch</a></p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Hébergement</h2>
                <p>Le site PinCloud est hébergé en Suisse par PinStudio. Les serveurs de jeux et VPS sont hébergés sur une infrastructure suisse.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Propriété intellectuelle</h2>
                <p>L'ensemble du contenu du site (textes, logos, design néo-brutaliste, code) est la propriété exclusive de PinStudio. Toute reproduction, même partielle, est interdite sans autorisation préalable écrite.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Non-paiement des factures</h2>
                <p>En cas de non-paiement d'une facture sous 7 jours, le serveur est suspendu.</p>
                <p>En cas de non-paiement sous 14 jours, le serveur et toutes ses données sont supprimés définitivement.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Responsabilité</h2>
                <p>PinStudio s'efforce d'assurer l'exactitude des informations publiées, mais ne peut garantir l'absence d'erreurs ou d'omissions. L'utilisation des services se fait sous la responsabilité exclusive de l'utilisateur.</p>
            </section>
        `,
    },
    cgv: {
        title: "Conditions Générales de Vente",
        updatedAt: "27 juillet 2026",
        body: `
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Article 1 — Objet</h2>
                <p>Les présentes CGV régissent la vente de services d'hébergement de serveurs (Minecraft, Discord, VPS) par PinStudio à ses clients.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Article 2 — Prix et paiement</h2>
                <p>Les prix sont indiqués en francs suisses (CHF), TVA incluse. Le paiement s'effectue par virement bancaire sous 14 jours suivant l'émission de la facture. Tout retard de paiement peut entraîner la suspension du service.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Article 3 — Durée et résiliation</h2>
                <p>Les abonnements sont souscrits pour une durée déterminée (1, 3, 6 ou 12 mois). Ils ne sont pas remboursables, sauf en cas de défaut majeur de service constaté par PinStudio. La résiliation prend effet à la fin de la période en cours.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Article 4 — Obligations du client</h2>
                <p>Le client s'engage à utiliser les services de manière légale et conforme aux CGV. Il est interdit d'héberger du contenu illégal, diffamatoire, pornographique, ou portant atteinte aux droits d'autrui. Le client est seul responsable des données hébergées.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Article 5 — Limitation de responsabilité</h2>
                <p>PinStudio ne peut être tenu responsable des dommages indirects (perte de données, perte de chiffre d'affaires, interruption d'activité). La responsabilité totale de PinStudio est limitée au montant des sommes versées par le client au cours des 3 derniers mois.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Article 6 — Droit applicable</h2>
                <p>Les présentes CGV sont soumises au droit suisse. Tout litige sera soumis aux tribunaux compétents du canton du Valais.</p>
            </section>
        `,
    },
    confidentialite: {
        title: "Politique de confidentialité",
        updatedAt: "27 juillet 2026",
        body: `
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Responsable du traitement</h2>
                <p>PinStudio, Mathys Cerdeira, Suisse. Contact : <a href="mailto:contact@mattok.ch" class="text-primary font-bold">contact@mattok.ch</a></p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Données collectées</h2>
                <ul class="list-disc pl-6 space-y-2">
                    <li>Données d'identification : nom, email, adresse, téléphone, société, numéro de TVA.</li>
                    <li>Données de facturation : historique des commandes et factures.</li>
                    <li>Données techniques : logs de connexion, adresses IP, données de serveurs hébergés.</li>
                </ul>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Finalités</h2>
                <p>Les données sont utilisées pour : la création et gestion des comptes clients, la facturation, le support technique, l'amélioration des services, et le respect des obligations légales.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Conservation</h2>
                <p>Les données sont conservées pendant la durée de la relation contractuelle, puis 10 ans pour les données de facturation (obligation légale suisse).</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Droits des utilisateurs</h2>
                <p>Conformément à la LPD et au RGPD, vous disposez d'un droit d'accès, de rectification, d'effacement, de limitation, de portabilité et d'opposition. Contactez <a href="mailto:contact@mattok.ch" class="text-primary font-bold">contact@mattok.ch</a> pour exercer ces droits.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Cookies</h2>
                <p>Le site utilise uniquement des cookies techniques nécessaires au fonctionnement (session, authentification). Aucun cookie tiers de tracking n'est utilisé.</p>
            </section>
        `,
    },
    sla: {
        title: "Service Level Agreement (SLA)",
        updatedAt: "27 juillet 2026",
        body: `
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Engagement de disponibilité</h2>
                <p>PinStudio s'engage à maintenir une disponibilité de <strong>99,9 %</strong> du réseau et de l'infrastructure d'hébergement, mesurée mensuellement.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Exclusions</h2>
                <p>La disponibilité ne comprend pas : les maintenances planifiées (notifiées 48h à l'avance), les pannes imputables au client (mauvaise configuration, surcharge), les cas de force majeure, et les attaques DDoS dépassant les capacités de mitigation.</p>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Support technique</h2>
                <ul class="list-disc pl-6 space-y-2">
                    <li><strong>Tickets support</strong> : réponse sous 24h ouvrées.</li>
                    <li><strong>Incidents critiques</strong> (serveur inaccessible) : prise en charge sous 4h.</li>
                    <li><strong>Maintenance planifiée</strong> : notification par email 48h à l'avance.</li>
                </ul>
            </section>
            <section>
                <h2 class="font-headline-md text-headline-md uppercase mb-4 border-l-border-width-thick border-primary pl-4">Compensation</h2>
                <p>En cas de non-respect du SLA (disponibilité &lt; 99,9 % sur un mois), le client peut demander un avoir équivalent à <strong>5 %</strong> de la facture mensuelle par tranche de 0,1 % de manquement, dans la limite de 50 % de la facture mensuelle.</p>
            </section>
        `,
    },
};

for (const [slug, page] of Object.entries(legalPages)) {
    router.get(`/${slug}`, (req, res) => {
        res.render("legal", {
            title: page.title,
            updatedAt: page.updatedAt,
            body: page.body,
        });
    });
}

// GET /status : page de disponibilité publique.
//
// Alimentée par les sondes de la passe de maintenance, plus les incidents
// saisis par l'équipe. Volontairement publique et sans authentification : une
// page de statut qu'il faut être connecté pour lire ne sert à rien pendant une
// panne d'authentification.
router.get("/status", async (req, res, next) => {
    try {
        const summary = await getStatusSummary();
        res.render("status", {
            title: "PinCloud - État des services",
            components: summary.components,
            incidents: summary.incidents,
        });
    } catch (err) {
        next(err);
    }
});

module.exports = router;
