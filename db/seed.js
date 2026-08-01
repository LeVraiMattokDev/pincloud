require("dotenv").config();
const bcrypt = require("bcryptjs");
const { pool } = require("../config/database");
const { DEFAULT_INVOICE_TEMPLATE } = require("../lib/pdf");

async function seed() {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const isProduction = process.env.NODE_ENV === "production";

        // Default admin account.
        // En production, on refuse le mot de passe par défaut : il est publié
        // dans le README et docs/comptes.md, donc connu de tout le monde.
        const adminEmail = process.env.ADMIN_EMAIL || "admin@pincloud.ch";
        if (isProduction && !process.env.ADMIN_PASSWORD) {
            throw new Error(
                "ADMIN_PASSWORD doit être défini en production : le mot de passe par défaut est public."
            );
        }
        const adminPassword = process.env.ADMIN_PASSWORD || "PinCloud2026!";
        const adminHash = await bcrypt.hash(adminPassword, 12);

        await client.query(
            `INSERT INTO users (email, password_hash, name, role, active)
             VALUES ($1, $2, $3, 'admin', true)
             ON CONFLICT (email) DO NOTHING`,
            [adminEmail, adminHash, "Administrateur"]
        );

        // Comptes de démonstration : mots de passe en dur et documentés
        // publiquement. Le compte staff donne accès au panel admin, donc on ne
        // les crée jamais en production (SEED_DEMO_ACCOUNTS=true pour forcer).
        const seedDemoAccounts = !isProduction || process.env.SEED_DEMO_ACCOUNTS === "true";
        if (!seedDemoAccounts) {
            console.log("Comptes de démo ignorés (NODE_ENV=production).");
        } else {
            // Default demo client
            const clientHash = await bcrypt.hash("DemoClient2026!", 12);
            await client.query(
                `INSERT INTO users (
                    email, password_hash, name, role, active,
                    phone, address, city, postal_code, country, company, vat_number
                 )
                 VALUES ($1, $2, $3, 'client', true, $4, $5, $6, $7, $8, $9, $10)
                 ON CONFLICT (email) DO UPDATE SET
                    password_hash = EXCLUDED.password_hash,
                    name = EXCLUDED.name,
                    role = EXCLUDED.role,
                    active = EXCLUDED.active,
                    phone = EXCLUDED.phone,
                    address = EXCLUDED.address,
                    city = EXCLUDED.city,
                    postal_code = EXCLUDED.postal_code,
                    country = EXCLUDED.country,
                    company = EXCLUDED.company,
                    vat_number = EXCLUDED.vat_number`,
                [
                    "client@demo.ch",
                    clientHash,
                    "Client Démo",
                    "+41 79 000 00 00",
                    "Rue du Lac 42",
                    "Lausanne",
                    "1003",
                    "Suisse",
                    "Démo Sàrl",
                    "CHE-123.456.789",
                ]
            );

            // Default demo staff
            const staffHash = await bcrypt.hash("Staff2026!", 12);
            await client.query(
                `INSERT INTO users (email, password_hash, name, role, active)
                 VALUES ($1, $2, $3, 'staff', true)
                 ON CONFLICT (email) DO UPDATE SET
                    password_hash = EXCLUDED.password_hash,
                    name = EXCLUDED.name,
                    role = EXCLUDED.role,
                    active = EXCLUDED.active`,
                ["staff@demo.ch", staffHash, "Staff Démo"]
            );
        }

        // Locations
        const locations = [
            // Localisation réelle de l'infrastructure. Zurich et Genève étaient
            // des valeurs d'exemple héritées : elles ne correspondaient à aucun
            // nœud existant et étaient pourtant proposées à la commande.
            { code: "sierre", name: "Sierre", description: "Suisse (Valais)", flag: "🇨🇭", pterodactyl_location_id: 1, order_index: 1 },
        ];

        for (const loc of locations) {
            await client.query(
                `INSERT INTO locations (code, name, description, flag, pterodactyl_location_id, active, order_index)
                 VALUES ($1, $2, $3, $4, $5, true, $6)
                 ON CONFLICT (code) DO UPDATE SET
                    name = EXCLUDED.name,
                    description = EXCLUDED.description,
                    flag = EXCLUDED.flag,
                    pterodactyl_location_id = EXCLUDED.pterodactyl_location_id,
                    order_index = EXCLUDED.order_index`,
                [loc.code, loc.name, loc.description, loc.flag, loc.pterodactyl_location_id, loc.order_index]
            );
        }

        // Categories
        const categories = [
            { slug: "minecraft", name: "Minecraft", description: "Serveurs Minecraft optimisés", icon: "grass", order_index: 1 },
            { slug: "discord-bots", name: "Bots Discord", description: "Hébergement de bots Node.js/Python", icon: "chat", order_index: 2 },
            { slug: "vps", name: "VPS", description: "Serveurs privés virtuels flexibles", icon: "dns", order_index: 3 },
        ];

        for (const cat of categories) {
            await client.query(
                `INSERT INTO categories (slug, name, description, icon, active, order_index)
                 VALUES ($1, $2, $3, $4, true, $5)
                 ON CONFLICT (slug) DO UPDATE SET
                    name = EXCLUDED.name,
                    description = EXCLUDED.description,
                    icon = EXCLUDED.icon,
                    order_index = EXCLUDED.order_index`,
                [cat.slug, cat.name, cat.description, cat.icon, cat.order_index]
            );
        }

        // Map category slugs to ids
        const catResult = await client.query("SELECT id, slug FROM categories");
        const categoryIdBySlug = {};
        catResult.rows.forEach((row) => { categoryIdBySlug[row.slug] = row.id; });

        // Map location codes to ids
        const locResult = await client.query("SELECT id, code FROM locations");
        const locationIdByCode = {};
        locResult.rows.forEach((row) => { locationIdByCode[row.code] = row.id; });

        // Eggs Minecraft réutilisés sur les offres Minecraft
        const minecraftEggs = [
            {
                pterodactyl_egg_id: 1,
                name: "Vanilla",
                description: "Serveur Minecraft officiel, sans mods ni plugins.",
                docker_image: "ghcr.io/pterodactyl/yolks:java_17",
                startup: "java -Xms128M -XX:MaxRAMPercentage=95.0 -jar {{SERVER_JARFILE}}",
                environment: JSON.stringify({ SERVER_JARFILE: "server.jar", VANILLA_VERSION: "latest" }),
                order_index: 1,
            },
            {
                pterodactyl_egg_id: 2,
                name: "Paper",
                description: "Fork haute performance de Spigot, idéal pour les plugins.",
                docker_image: "ghcr.io/pterodactyl/yolks:java_17",
                startup: "java -Xms128M -XX:MaxRAMPercentage=95.0 -Dpaper.playerconnection.keepalive=60 -jar {{SERVER_JARFILE}}",
                environment: JSON.stringify({ SERVER_JARFILE: "server.jar", MINECRAFT_VERSION: "latest", BUILD_NUMBER: "latest" }),
                order_index: 2,
            },
            {
                pterodactyl_egg_id: 3,
                name: "Fabric",
                description: "Mod loader léger et moderne pour Minecraft.",
                docker_image: "ghcr.io/pterodactyl/yolks:java_17",
                startup: "java -Xms128M -XX:MaxRAMPercentage=95.0 -jar {{SERVER_JARFILE}}",
                environment: JSON.stringify({ SERVER_JARFILE: "server.jar", MC_VERSION: "latest", LOADER_VERSION: "latest", INSTALLER_VERSION: "latest" }),
                order_index: 3,
            },
            {
                pterodactyl_egg_id: 4,
                name: "Forge",
                description: "Le mod loader historique pour les gros modpacks.",
                docker_image: "ghcr.io/pterodactyl/yolks:java_17",
                startup: "java -Xms128M -XX:MaxRAMPercentage=95.0 -jar {{SERVER_JARFILE}}",
                environment: JSON.stringify({ SERVER_JARFILE: "server.jar", MC_VERSION: "latest", BUILD_TYPE: "recommended", FORGE_VERSION: "" }),
                order_index: 4,
            },
        ];

        // Initial offers
        const offers = [
            {
                slug: "minecraft-starter",
                name: "Minecraft Starter",
                category_slug: "minecraft",
                location_codes: ["sierre"],
                price: 15.00,
                vcpu: 2,
                ram_gb: 4,
                storage_gb: 80,
                bandwidth: "Bande passante illimitée",
                featured: false,
                order_index: 1,
                features: JSON.stringify(["2 vCPU", "4 Go RAM", "80 Go NVMe", "Protection DDoS"]),
                pterodactyl_nest_id: 1,
                pterodactyl_egg_id: 1,
                pterodactyl_location_id: null,
                memory_mb: 2048,
                cpu_limit: 200,
                disk_mb: 20480,
                swap_mb: 0,
                io: 500,
                databases: 1,
                backups: 1,
                allocations: 1,
                eggs: minecraftEggs,
            },
            {
                slug: "minecraft-pro",
                name: "Minecraft Pro",
                category_slug: "minecraft",
                location_codes: ["sierre"],
                price: 30.00,
                vcpu: 4,
                ram_gb: 8,
                storage_gb: 160,
                bandwidth: "Bande passante illimitée",
                featured: true,
                order_index: 2,
                features: JSON.stringify(["4 vCPU", "8 Go RAM", "160 Go NVMe", "Protection DDoS avancée"]),
                pterodactyl_nest_id: 1,
                pterodactyl_egg_id: 1,
                pterodactyl_location_id: null,
                memory_mb: 4096,
                cpu_limit: 400,
                disk_mb: 51200,
                swap_mb: 0,
                io: 500,
                databases: 2,
                backups: 2,
                allocations: 1,
                eggs: minecraftEggs,
            },
            {
                slug: "discord-bot",
                name: "Discord Bot",
                category_slug: "discord-bots",
                location_codes: ["sierre"],
                price: 8.00,
                vcpu: 1,
                ram_gb: 2,
                storage_gb: 20,
                bandwidth: "Bande passante illimitée",
                featured: false,
                order_index: 1,
                features: JSON.stringify(["1 vCPU", "2 Go RAM", "20 Go NVMe", "Support Node.js/Python"]),
                pterodactyl_nest_id: 1,
                pterodactyl_egg_id: 15,
                pterodactyl_location_id: null,
                memory_mb: 1024,
                cpu_limit: 100,
                disk_mb: 10240,
                swap_mb: 0,
                io: 500,
                databases: 0,
                backups: 1,
                allocations: 1,
                eggs: [
                    {
                        pterodactyl_egg_id: 15,
                        name: "Node.js",
                        description: "Bot Discord en Node.js (discord.js).",
                        docker_image: "ghcr.io/parkervcp/yolks:nodejs_20",
                        startup: "node {{MAIN_FILE}}",
                        environment: JSON.stringify({ MAIN_FILE: "index.js" }),
                        order_index: 1,
                    },
                ],
            },
            {
                slug: "vps-starter",
                name: "VPS Starter",
                category_slug: "vps",
                location_codes: ["sierre"],
                price: 20.00,
                vcpu: 2,
                ram_gb: 4,
                storage_gb: 60,
                bandwidth: "Bande passante illimitée",
                featured: false,
                order_index: 1,
                features: JSON.stringify(["2 vCPU", "4 Go RAM", "60 Go NVMe", "Accès root"]),
                pterodactyl_nest_id: 1,
                pterodactyl_egg_id: 2,
                pterodactyl_location_id: null,
                memory_mb: 2048,
                cpu_limit: 200,
                disk_mb: 15360,
                swap_mb: 0,
                io: 500,
                databases: 1,
                backups: 1,
                allocations: 1,
                eggs: [
                    {
                        pterodactyl_egg_id: 2,
                        name: "Docker générique",
                        description: "Conteneur Docker personnalisé pour un usage VPS.",
                        docker_image: "ghcr.io/pterodactyl/yolks:debian",
                        startup: "",
                        environment: JSON.stringify({}),
                        order_index: 1,
                    },
                ],
            },
        ];

        for (const offer of offers) {
            const categoryId = categoryIdBySlug[offer.category_slug];
            const locationIds = offer.location_codes.map((code) => locationIdByCode[code]).filter(Boolean);

            const offerResult = await client.query(
                `INSERT INTO offers (
                    slug, name, category_id, price, currency, vcpu, ram_gb, storage_gb, bandwidth,
                    featured, order_index, features,
                    pterodactyl_nest_id, pterodactyl_egg_id, pterodactyl_location_id,
                    memory_mb, cpu_limit, disk_mb, swap_mb, io, databases, backups, allocations
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
                 ON CONFLICT (slug) DO UPDATE SET
                    name = EXCLUDED.name,
                    category_id = EXCLUDED.category_id,
                    price = EXCLUDED.price,
                    currency = EXCLUDED.currency,
                    vcpu = EXCLUDED.vcpu,
                    ram_gb = EXCLUDED.ram_gb,
                    storage_gb = EXCLUDED.storage_gb,
                    bandwidth = EXCLUDED.bandwidth,
                    featured = EXCLUDED.featured,
                    order_index = EXCLUDED.order_index,
                    features = EXCLUDED.features,
                    pterodactyl_nest_id = EXCLUDED.pterodactyl_nest_id,
                    pterodactyl_egg_id = EXCLUDED.pterodactyl_egg_id,
                    pterodactyl_location_id = EXCLUDED.pterodactyl_location_id,
                    memory_mb = EXCLUDED.memory_mb,
                    cpu_limit = EXCLUDED.cpu_limit,
                    disk_mb = EXCLUDED.disk_mb,
                    swap_mb = EXCLUDED.swap_mb,
                    io = EXCLUDED.io,
                    databases = EXCLUDED.databases,
                    backups = EXCLUDED.backups,
                    allocations = EXCLUDED.allocations
                 RETURNING id`,
                [
                    offer.slug,
                    offer.name,
                    categoryId,
                    offer.price,
                    offer.currency || "EUR",
                    offer.vcpu,
                    offer.ram_gb,
                    offer.storage_gb,
                    offer.bandwidth,
                    offer.featured,
                    offer.order_index,
                    offer.features,
                    offer.pterodactyl_nest_id,
                    offer.pterodactyl_egg_id,
                    offer.pterodactyl_location_id,
                    offer.memory_mb,
                    offer.cpu_limit,
                    offer.disk_mb,
                    offer.swap_mb,
                    offer.io,
                    offer.databases,
                    offer.backups,
                    offer.allocations,
                ]
            );

            const offerId = offerResult.rows[0].id;
            await client.query("DELETE FROM offer_locations WHERE offer_id = $1", [offerId]);
            for (const locationId of locationIds) {
                await client.query(
                    "INSERT INTO offer_locations (offer_id, location_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
                    [offerId, locationId]
                );
            }

            await client.query("DELETE FROM offer_eggs WHERE offer_id = $1", [offerId]);
            for (const egg of offer.eggs || []) {
                await client.query(
                    `INSERT INTO offer_eggs (
                        offer_id, pterodactyl_egg_id, name, description,
                        docker_image, startup, environment, order_index
                     )
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                     ON CONFLICT (offer_id, pterodactyl_egg_id) DO UPDATE SET
                        name = EXCLUDED.name,
                        description = EXCLUDED.description,
                        docker_image = EXCLUDED.docker_image,
                        startup = EXCLUDED.startup,
                        environment = EXCLUDED.environment,
                        order_index = EXCLUDED.order_index`,
                    [
                        offerId,
                        egg.pterodactyl_egg_id,
                        egg.name,
                        egg.description,
                        egg.docker_image,
                        egg.startup,
                        egg.environment,
                        egg.order_index,
                    ]
                );
            }
        }

        // Content blocks
        const contentBlocks = [
            ["home.hero.badge", "Serveurs hébergés en Suisse", "Badge hero", "text"],
            ["home.hero.title", "Performance brute.<br/>Contrôle absolu.<br/>Hébergement suisse.", "Titre hero", "html"],
            ["home.hero.description", "Déploie des serveurs Minecraft, Discord et VPS sur une infrastructure brute en Suisse. Conçu pour les communautés qui exigent une disponibilité maximale et une puissance sans limite.", "Description hero", "textarea"],
            ["home.hero.primary_cta", "Voir les offres", "CTA principal hero", "text"],
            ["home.hero.secondary_cta", "Nos avantages", "CTA secondaire hero", "text"],
            ["home.features.title", "Pourquoi PinCloud ?", "Titre section features", "text"],
            ["home.features.description", "Une infrastructure pensée pour la performance, la sécurité et la simplicité. Zéro compromis.", "Description section features", "textarea"],
            ["home.features.1.title", "Déploiement instantané", "Titre feature 1", "text"],
            ["home.features.1.description", "Ton serveur est prêt en moins de 60 secondes, où que tu sois.", "Description feature 1", "textarea"],
            ["home.features.1.icon", "rocket_launch", "Icône feature 1", "text"],
            ["home.features.2.title", "Protection DDoS", "Titre feature 2", "text"],
            ["home.features.2.description", "Protection anti-DDoS incluse sur tous les nœuds suisses.", "Description feature 2", "textarea"],
            ["home.features.2.icon", "security", "Icône feature 2", "text"],
            ["home.features.3.title", "Bande passante illimitée", "Titre feature 3", "text"],
            ["home.features.3.description", "Pas de surprise en fin de mois. Trafic non mesuré.", "Description feature 3", "textarea"],
            ["home.features.3.icon", "speed", "Icône feature 3", "text"],
            ["home.features.4.title", "Support humain", "Titre feature 4", "text"],
            ["home.features.4.description", "Un support humain en français, basé en Suisse — pas de robot, pas de sous-traitance.", "Description feature 4", "textarea"],
            ["home.features.4.icon", "support_agent", "Icône feature 4", "text"],
            // Section souveraineté : formulations volontairement factuelles.
            // À faire relire avant toute promesse plus forte (conformité, audits).
            ["home.sovereignty.badge", "Juridiction suisse", "Badge section suisse", "text"],
            ["home.sovereignty.title", "Tes données restent en Suisse.", "Titre section suisse", "text"],
            ["home.sovereignty.description", "Ce n'est pas qu'une adresse de facturation. L'infrastructure, les sauvegardes et l'équipe sont en Suisse, et c'est le droit suisse qui s'applique.", "Description section suisse", "textarea"],
            ["home.sovereignty.1.title", "Nœuds en Valais", "Titre pilier 1", "text"],
            ["home.sovereignty.1.description", "Nos serveurs sont à Sierre, en Valais. Tes fichiers de jeu et tes sauvegardes ne sortent pas du territoire.", "Description pilier 1", "textarea"],
            ["home.sovereignty.1.icon", "dns", "Icône pilier 1", "text"],
            ["home.sovereignty.2.title", "Droit suisse", "Titre pilier 2", "text"],
            ["home.sovereignty.2.description", "Le traitement de tes données relève de la LPD et de la juridiction helvétique.", "Description pilier 2", "textarea"],
            ["home.sovereignty.2.icon", "gavel", "Icône pilier 2", "text"],
            ["home.sovereignty.3.title", "Équipe suisse", "Titre pilier 3", "text"],
            ["home.sovereignty.3.description", "Le support est assuré depuis la Suisse, sans sous-traitance à l'étranger.", "Description pilier 3", "textarea"],
            ["home.sovereignty.3.icon", "support_agent", "Icône pilier 3", "text"],
            ["home.pricing.title", "Puissance brute. Prix juste.", "Titre section pricing", "text"],
            ["home.pricing.description", "Choisis l'offre qui correspond à ta communauté. Tous les serveurs incluent la protection DDoS et le déploiement instantané.", "Description section pricing", "textarea"],
            ["home.cta.title", "Prêt à déployer ?", "Titre section CTA", "text"],
            ["home.cta.description", "Rejoins les communautés suisses qui hébergent leurs serveurs chez PinCloud.", "Description section CTA", "textarea"],
            ["home.cta.button", "Configurer mon serveur", "Bouton section CTA", "text"],
            ["configurer.header.title", "Configurer mon serveur", "Titre page configurer", "text"],
            ["configurer.header.subtitle", "Déploie une infrastructure haute performance en quelques secondes. Sélectionne ta configuration ci-dessous.", "Sous-titre page configurer", "textarea"],
            ["configurer.extras.backups.label", "Sauvegardes automatiques", "Label extra backups", "text"],
            ["configurer.extras.backups.description", "Snapshots quotidiens conservés 7 jours.", "Description extra backups", "textarea"],
            ["configurer.extras.backups.price", "5", "Prix extra backups (par mois, dans la devise de la boutique)", "text"],
            ["global.footer.copyright", "© 2026 PinStudio. Hébergé en Suisse.", "Copyright footer", "text"],
        ];

        for (const [key, value, label, type] of contentBlocks) {
            await client.query(
                `INSERT INTO content_blocks (key, value, label, type)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, label = EXCLUDED.label, type = EXCLUDED.type, updated_at = NOW()`,
                [key, value, label, type]
            );
        }

        // Remove legacy IPv4 content block if it exists
        await client.query("DELETE FROM content_blocks WHERE key LIKE 'configurer.extras.ipv4.%'");

        // Promo codes
        await client.query(
            `INSERT INTO promo_codes (code, discount_type, discount_value, max_uses, active)
             VALUES ($1, 'percent', 10, NULL, true)
             ON CONFLICT (code) DO UPDATE SET
                discount_type = EXCLUDED.discount_type,
                discount_value = EXCLUDED.discount_value`,
            ["BIENVENUE10"]
        );

        // Billing periods
        const billingPeriods = [
            { months: 1, name: "1 mois", discount_percent: 0, order_index: 1 },
            { months: 3, name: "3 mois", discount_percent: 5, order_index: 2 },
            { months: 6, name: "6 mois", discount_percent: 10, order_index: 3 },
            { months: 12, name: "12 mois", discount_percent: 15, order_index: 4 },
        ];

        for (const period of billingPeriods) {
            await client.query(
                `INSERT INTO billing_periods (months, name, discount_percent, active, order_index)
                 VALUES ($1, $2, $3, true, $4)
                 ON CONFLICT (months) DO UPDATE SET
                    name = EXCLUDED.name,
                    discount_percent = EXCLUDED.discount_percent,
                    order_index = EXCLUDED.order_index`,
                [period.months, period.name, period.discount_percent, period.order_index]
            );
        }

        // Default PDF invoice template (ON CONFLICT DO NOTHING : ne pas écraser
        // un template déjà personnalisé via /admin/pdf-template)
        await client.query(
            // Ré-aligné sur le template du code à chaque seed. En DO NOTHING,
            // la copie déposée au premier seed masquait définitivement toute
            // correction ultérieure de lib/pdf.js — c'est ainsi que la ligne
            // « TVA (7.7%) » a survécu au changement de taux.
            `INSERT INTO pdf_templates (key, template_html)
             VALUES ('invoice', $1)
             ON CONFLICT (key) DO UPDATE SET template_html = EXCLUDED.template_html`,
            [DEFAULT_INVOICE_TEMPLATE]
        );

        await client.query("COMMIT");
        console.log("Seed completed successfully.");
        console.log(`Admin account: ${adminEmail} / ${adminPassword}`);
        console.log("Demo client: client@demo.ch / DemoClient2026!");
        console.log("Demo staff: staff@demo.ch / Staff2026!");
    } catch (err) {
        await client.query("ROLLBACK");
        console.error("Seed failed", err);
        process.exit(1);
    } finally {
        client.release();
        await pool.end();
    }
}

seed();
