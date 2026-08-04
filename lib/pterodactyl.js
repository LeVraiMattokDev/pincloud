require("dotenv").config();
const axios = require("axios");
const crypto = require("crypto");
const dns = require("dns").promises;
const { getSettings } = require("./settings");

const SETTING_KEYS = {
    url: "PTERODACTYL_URL",
    apiKey: "PTERODACTYL_API_KEY",
    nestId: "PTERODACTYL_DEFAULT_NEST_ID",
    eggId: "PTERODACTYL_DEFAULT_EGG_ID",
    locationId: "PTERODACTYL_DEFAULT_LOCATION_ID",
};

// Cache de configuration : initialisé depuis process.env, enrichi par la table settings
const config = {
    url: process.env.PTERODACTYL_URL ? process.env.PTERODACTYL_URL.replace(/\/$/, "") : "",
    apiKey: process.env.PTERODACTYL_API_KEY || "",
    nestId: process.env.PTERODACTYL_DEFAULT_NEST_ID || "",
    eggId: process.env.PTERODACTYL_DEFAULT_EGG_ID || "",
    locationId: process.env.PTERODACTYL_DEFAULT_LOCATION_ID || "",
};

let configLoaded = false;
let configPromise = null;

// Recharge la config depuis la table settings (fallback sur process.env)
async function refreshConfig() {
    const stored = await getSettings(Object.values(SETTING_KEYS));
    config.url = (stored[SETTING_KEYS.url] || process.env.PTERODACTYL_URL || "").replace(/\/$/, "");
    config.apiKey = stored[SETTING_KEYS.apiKey] || process.env.PTERODACTYL_API_KEY || "";
    config.nestId = stored[SETTING_KEYS.nestId] || process.env.PTERODACTYL_DEFAULT_NEST_ID || "";
    config.eggId = stored[SETTING_KEYS.eggId] || process.env.PTERODACTYL_DEFAULT_EGG_ID || "";
    config.locationId = stored[SETTING_KEYS.locationId] || process.env.PTERODACTYL_DEFAULT_LOCATION_ID || "";
    configLoaded = true;
}

async function ensureConfig() {
    if (configLoaded) return;
    if (!configPromise) {
        configPromise = refreshConfig().catch((err) => {
            console.error("Impossible de charger la config Pterodactyl depuis settings", err.message);
        });
    }
    await configPromise;
}

function isConfigured() {
    return Boolean(config.url && config.apiKey);
}

function getDefaultNestId() {
    return parseInt(config.nestId, 10) || 1;
}

function getDefaultEggId() {
    return parseInt(config.eggId, 10) || 1;
}

function getDefaultLocationId() {
    return parseInt(config.locationId, 10) || 1;
}

// --- Validation des identifiants interpolés dans les URL ---
// Sans ces contrôles, une valeur contenant « ../ » sortirait du chemin prévu
// et atteindrait d'autres endpoints de l'API du panel.
function assertNumericId(value, label) {
    const raw = String(value === undefined || value === null ? "" : value).trim();
    if (!/^[0-9]+$/.test(raw)) {
        throw new Error(`Identifiant Pterodactyl invalide (${label}).`);
    }
    const id = parseInt(raw, 10);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error(`Identifiant Pterodactyl invalide (${label}).`);
    }
    return id;
}

const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;

function isValidUuid(uuid) {
    return UUID_RE.test(String(uuid === undefined || uuid === null ? "" : uuid).trim());
}

function assertUuid(uuid) {
    const raw = String(uuid === undefined || uuid === null ? "" : uuid).trim();
    if (!UUID_RE.test(raw)) {
        throw new Error("UUID de serveur Pterodactyl invalide.");
    }
    return raw;
}

// --- Protection SSRF pour les téléchargements distants (files/pull) ---
// C'est le démon Wings, situé dans l'infrastructure, qui effectue la requête :
// une URL interne permettrait d'atteindre les métadonnées cloud ou des services
// privés et d'en écrire la réponse dans les fichiers du serveur du client.
function isBlockedAddress(address, family) {
    const ip = String(address).toLowerCase();
    if (family === 6 || ip.includes(":")) {
        if (ip === "::" || ip === "::1") return true;
        if (ip.startsWith("fe80") || ip.startsWith("fc") || ip.startsWith("fd")) return true;
        // Adresses IPv4 encapsulées en IPv6 (::ffff:127.0.0.1)
        const mapped = /::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(ip);
        if (mapped) return isBlockedAddress(mapped[1], 4);
        return false;
    }
    const parts = ip.split(".").map((p) => parseInt(p, 10));
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;              // ce réseau, privé, loopback
    if (a === 169 && b === 254) return true;                        // lien-local + métadonnées cloud
    if (a === 172 && b >= 16 && b <= 31) return true;               // privé
    if (a === 192 && b === 168) return true;                        // privé
    if (a === 192 && b === 0) return true;                          // IETF protocol assignments
    if (a === 100 && b >= 64 && b <= 127) return true;              // CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true;           // bancs de test
    if (a >= 224) return true;                                      // multicast et réservé
    return false;
}

async function assertPublicUrl(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl));
    } catch (e) {
        throw new Error("URL de téléchargement invalide.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Seules les URL http(s) sont autorisées.");
    }
    if (parsed.username || parsed.password) {
        throw new Error("URL de téléchargement invalide.");
    }

    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    let addresses;
    try {
        addresses = await dns.lookup(host, { all: true });
    } catch (e) {
        throw new Error("Hôte de téléchargement introuvable.");
    }
    if (!addresses.length || addresses.some((entry) => isBlockedAddress(entry.address, entry.family))) {
        throw new Error("Cette URL pointe vers une adresse interne, téléchargement refusé.");
    }
    return parsed.toString();
}

function appClient() {
    return axios.create({
        baseURL: `${config.url}/api/application`,
        headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
        },
        timeout: 30000,
    });
}

function clientApi(uuid) {
    const safeUuid = assertUuid(uuid);
    return axios.create({
        baseURL: `${config.url}/api/client/servers/${encodeURIComponent(safeUuid)}`,
        headers: {
            Authorization: `Bearer ${config.apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
        },
        timeout: 30000,
    });
}

function handleError(err, action) {
    if (err.response) {
        const data = err.response.data;
        const message = data && data.errors && data.errors[0]
            ? `${data.errors[0].detail} (${data.errors[0].code})`
            : `HTTP ${err.response.status}`;
        throw new Error(`Pterodactyl error during ${action}: ${message}`);
    }
    throw new Error(`Pterodactyl error during ${action}: ${err.message}`);
}

async function findUser(email) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await appClient().get("/users", {
            params: { "filter[email]": email },
        });
        const users = response.data.data || [];
        return users.length > 0 ? users[0].attributes : null;
    } catch (err) {
        handleError(err, "findUser");
    }
}

// Compte panel par son identifiant. Sert notamment à connaître son `username`
// RÉEL : le nom d'utilisateur SFTP s'écrit « <username panel>.<identifiant du
// serveur> », et le déduire de l'email ne vaut que pour les comptes que nous
// avons créés nous-mêmes. Un compte préexistant, ou renommé côté panel, donnait
// un identifiant SFTP faux et une authentification refusée.
async function getUser(pteroUserId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const id = assertNumericId(pteroUserId, "pteroUserId");
    try {
        const response = await appClient().get(`/users/${encodeURIComponent(id)}`);
        return response.data.attributes;
    } catch (err) {
        handleError(err, "getUser");
    }
}

// Nom d'utilisateur panel dérivé de l'email. Pterodactyl impose l'unicité :
// « jean@a.ch » et « jean@b.ch » revendiquent tous deux « jean », et le second
// se voyait refuser la création. On suffixe donc jusqu'à trouver libre.
function usernameFromEmail(email, attempt = 0) {
    const base = String(email || "").split("@")[0].replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "client";
    if (attempt === 0) return base;
    const suffix = String(attempt);
    return base.slice(0, 32 - suffix.length) + suffix;
}

async function createUser(email, firstName, lastName, password) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");

    // Le nom d'utilisateur est le seul champ que nous inventons ; tout le reste
    // vient du compte PinCloud. Une collision ne doit pas faire échouer une
    // inscription, on réessaie avec un suffixe. Cinq tentatives suffisent
    // largement : au-delà, c'est autre chose qui ne va pas, et l'erreur remonte.
    let lastErr;
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            const response = await appClient().post("/users", {
                email,
                username: usernameFromEmail(email, attempt),
                first_name: firstName,
                last_name: lastName,
                password,
                root_admin: false,
                language: process.env.PTERODACTYL_USER_LANGUAGE || "en",
            });
            return response.data.attributes;
        } catch (err) {
            lastErr = err;
            const data = err.response && err.response.data;
            const detail = data && data.errors && data.errors[0] ? String(data.errors[0].detail || "") : "";
            // Seule une collision de nom mérite une nouvelle tentative : une
            // adresse déjà prise ou un mot de passe refusé se reproduiraient à
            // l'identique.
            const usernameTaken = err.response && err.response.status === 422 && /username/i.test(detail);
            if (!usernameTaken) break;
        }
    }
    handleError(lastErr, "createUser");
}

// Change le mot de passe du compte panel (utilisé notamment pour réinitialiser
// l'accès SFTP). L'API application traite ce PATCH comme un remplacement complet :
// tout champ omis est écrasé (email vidé, nom effacé), on renvoie donc toujours
// l'identité complète du compte avec le nouveau mot de passe.
// Change UNIQUEMENT le mot de passe d'un compte panel.
//
// L'API application exige la charge complète sur PATCH /users/{id} : les champs
// omis sont effacés. La version précédente reconstruisait email, username et nom
// depuis notre base — elle écrasait donc l'identité du compte panel, et pouvait
// verrouiller un administrateur dont le compte était lié à un compte PinCloud.
// On relit désormais les valeurs courantes sur le panel et on ne remplace que le
// mot de passe. Un compte administrateur est refusé : nous n'avons aucune raison
// légitime de toucher à ses identifiants.
async function updateUserPassword(pteroUserId, user, password) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const id = assertNumericId(pteroUserId, "pteroUserId");

    let current;
    try {
        const existing = await appClient().get(`/users/${encodeURIComponent(id)}`);
        current = existing.data.attributes;
    } catch (err) {
        handleError(err, "updateUserPassword (lecture du compte)");
    }

    if (current.root_admin) {
        throw new Error(
            "Ce compte PinCloud est lié à un administrateur Pterodactyl : " +
            "changement de mot de passe refusé pour ne pas verrouiller le panel."
        );
    }

    try {
        const response = await appClient().patch(`/users/${encodeURIComponent(id)}`, {
            // Valeurs relues du panel : on ne renomme ni ne réattribue rien.
            email: current.email,
            username: current.username,
            first_name: current.first_name,
            last_name: current.last_name,
            password,
        });
        return response.data.attributes;
    } catch (err) {
        handleError(err, "updateUserPassword");
    }
}

async function getOrCreateUser(user) {
    let pteroUser = await findUser(user.email);
    if (pteroUser) return pteroUser;

    const password = generatePassword();
    const names = splitName(user.name);
    pteroUser = await createUser(user.email, names.first, names.last, password);
    pteroUser._generatedPassword = password;
    return pteroUser;
}

async function createServer({
    name,
    userId,
    eggId,
    nestId,
    locationIds,
    memoryMb,
    cpuLimit,
    diskMb,
    swapMb,
    io,
    databases,
    backups,
    allocations,
    startup = null,
    environment = {},
}) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");

    // Fetch egg variables from Pterodactyl to ensure all required fields are present
    let eggStartup = startup;
    let eggDockerImage = "ghcr.io/pterodactyl/yolks:java_17";
    let eggEnvironment = {
        SERVER_JARFILE: "server.jar",
        VANILLA_VERSION: "latest",
        MAIN_FILE: "index.js",
        BUILD_NUMBER: "latest",
        BOT_VERSION: "latest",
        NODE_VERSION: "18",
        PY_VERSION: "3.11",
    };

    try {
        const egg = await getEgg(nestId, eggId);
        if (egg) {
            eggStartup = startup || egg.startup;
            eggDockerImage = egg.docker_image || eggDockerImage;
            eggEnvironment = { ...eggEnvironment, ...buildEnvironment(egg.variables) };
            console.log(`[Pterodactyl] Egg ${eggId} loaded: ${egg.name}, ${egg.variables ? egg.variables.length : 0} variables`);
        }
    } catch (e) {
        console.error(`[Pterodactyl] Could not fetch egg ${eggId} in nest ${nestId}, using defaults:`, e.message);
    }

    // Merge with provided environment (user-provided values take precedence)
    const mergedEnvironment = { ...eggEnvironment, ...(environment || {}) };

    const payload = {
        name,
        user: userId,
        egg: eggId,
        nest: nestId,
        docker_image: eggDockerImage,
        startup: eggStartup,
        environment: mergedEnvironment,
        limits: {
            memory: memoryMb,
            swap: swapMb,
            disk: diskMb,
            io,
            cpu: cpuLimit,
        },
        feature_limits: {
            databases,
            backups,
            allocations,
        },
        allocation: {
            default: 1,
        },
        deploy: {
            locations: Array.isArray(locationIds) ? locationIds : [locationIds],
            dedicated_ip: false,
            port_range: [],
        },
    };

    try {
        const response = await appClient().post("/servers", payload);
        return response.data.attributes;
    } catch (err) {
        handleError(err, "createServer");
    }
}

async function getServer(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const id = assertNumericId(serverId, "serverId");
        const response = await appClient().get(`/servers/${encodeURIComponent(id)}`);
        return response.data.attributes;
    } catch (err) {
        handleError(err, "getServer");
    }
}

// Adresse de connexion d'un serveur : « ip:port » de sa première allocation.
//
// getServer() ne demande pas les allocations, et l'adresse n'était relevée
// qu'une fois, dans la réponse à la création. Quand le panel ne l'y incluait
// pas — allocation attribuée juste après, création en deux temps — la colonne
// ip_address restait NULL pour toujours : rien ne la rattrapait. D'où des
// serveurs sans adresse affichée nulle part.
//
// Renvoie null plutôt que de lever : l'appelant sait quoi faire d'une adresse
// inconnue, et cette fonction est appelée depuis des passes de fond.
async function getServerAddress(serverId) {
    await ensureConfig();
    if (!isConfigured()) return null;
    try {
        const id = assertNumericId(serverId, "serverId");
        const response = await appClient().get(`/servers/${encodeURIComponent(id)}?include=allocations`);
        const relations = response.data.attributes.relationships;
        const allocations = relations && relations.allocations ? relations.allocations.data || [] : [];
        // L'allocation principale d'abord ; à défaut la première disponible.
        const principale = allocations.find((a) => a.attributes && a.attributes.is_default) || allocations[0];
        if (!principale || !principale.attributes || !principale.attributes.ip) return null;
        const { ip, port, alias } = principale.attributes;
        // Le panel expose parfois un alias plus parlant que l'IP brute
        // (mc.pincloud.ch plutôt que 185.x.x.x) : on le préfère quand il existe.
        return `${alias || ip}:${port}`;
    } catch (err) {
        console.warn(`[Pterodactyl] Adresse indisponible pour le serveur ${serverId} :`, err.message);
        return null;
    }
}

// Sonde de disponibilité du panel, pour /status et la passe de maintenance.
//
// Ne lève jamais et ne passe pas par handleError : une sonde doit produire un
// verdict, pas une exception. Délai court — une page de statut qui met trente
// secondes à répondre est elle-même une panne.
async function ping() {
    await ensureConfig();
    if (!isConfigured()) return false;
    try {
        // /nests est la ressource la moins coûteuse de l'API application, et
        // elle valide à la fois la joignabilité et la clé.
        const response = await appClient().get("/nests?per_page=1", { timeout: 8000 });
        return response.status >= 200 && response.status < 300;
    } catch (err) {
        return false;
    }
}

async function listNests() {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await appClient().get("/nests");
        return (response.data.data || []).map((nest) => nest.attributes);
    } catch (err) {
        handleError(err, "listNests");
    }
}

async function getEggs(nestId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const nest = assertNumericId(nestId, "nestId");
        const response = await appClient().get(`/nests/${encodeURIComponent(nest)}/eggs`);
        return (response.data.data || []).map((egg) => egg.attributes);
    } catch (err) {
        handleError(err, "getEggs");
    }
}

async function getEgg(nestId, eggId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const nest = assertNumericId(nestId, "nestId");
        const eggIdent = assertNumericId(eggId, "eggId");
        const response = await appClient().get(`/nests/${encodeURIComponent(nest)}/eggs/${encodeURIComponent(eggIdent)}?include=variables`);
        const egg = response.data.attributes;
        egg.variables = response.data.relationships && response.data.relationships.variables
            ? response.data.relationships.variables.data.map((v) => v.attributes)
            : [];
        return egg;
    } catch (err) {
        handleError(err, "getEgg");
    }
}

async function getNestEggsWithDetails(nestId) {
    const eggs = await getEggs(nestId);
    const detailed = [];
    for (const egg of eggs) {
        try {
            const full = await getEgg(nestId, egg.id);
            detailed.push({
                egg_id: full.id,
                name: full.name,
                description: full.description || "",
                docker_image: full.docker_image || "",
                startup: full.startup || "",
                environment: buildEnvironment(full.variables),
            });
        } catch (err) {
            console.error(`[Pterodactyl] Could not fetch egg ${egg.id} details in nest ${nestId}:`, err.message);
            detailed.push({
                egg_id: egg.id,
                name: egg.name,
                description: egg.description || "",
                docker_image: egg.docker_image || "",
                startup: "",
                environment: {},
            });
        }
    }
    return detailed;
}

function buildEnvironment(variables) {
    const env = {};
    (variables || []).forEach((variable) => {
        let value = variable.default_value || "";
        // Provide sensible fallbacks for common required variables
        if (!value) {
            if (variable.env_variable === "MAIN_FILE") value = "index.js";
            else if (variable.env_variable === "SERVER_JARFILE") value = "server.jar";
            else if (variable.env_variable === "BUILD_NUMBER") value = "latest";
            else if (variable.env_variable === "VANILLA_VERSION") value = "latest";
            else if (variable.env_variable === "BOT_VERSION") value = "latest";
            else if (variable.env_variable === "NODE_VERSION") value = "18";
            else if (variable.env_variable === "PY_VERSION") value = "3.11";
        }
        env[variable.env_variable] = value;
    });
    return env;
}

async function updateServerEgg(serverId, nestId, eggId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");

    const egg = await getEgg(nestId, eggId);
    const environment = buildEnvironment(egg.variables);

    try {
        const id = assertNumericId(serverId, "serverId");
        const response = await appClient().patch(`/servers/${encodeURIComponent(id)}/startup`, {
            egg: eggId,
            startup: egg.startup,
            image: egg.docker_image,
            environment,
            skip_scripts: false,
        });
        return response.data.attributes;
    } catch (err) {
        handleError(err, "updateServerEgg");
    }
}

// Applique de nouvelles limites de ressources à un serveur existant
// (changement de gamme). L'endpoint /build de l'API applicative EXIGE la
// totalité du bloc limits + feature_limits + allocation : un PATCH partiel
// remet à zéro tout ce qu'on omet. On relit donc le serveur et on ne remplace
// que les champs demandés.
async function updateServerBuild(serverId, changes = {}) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");

    try {
        const id = assertNumericId(serverId, "serverId");
        const current = (await appClient().get(`/servers/${encodeURIComponent(id)}`)).data.attributes;
        const limits = current.limits || {};
        const features = current.feature_limits || {};

        const pick = (value, fallback) => {
            const parsed = parseInt(value, 10);
            return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
        };

        const payload = {
            allocation: current.allocation,
            memory: pick(changes.memoryMb, limits.memory),
            swap: pick(changes.swapMb, limits.swap),
            disk: pick(changes.diskMb, limits.disk),
            io: pick(changes.io, limits.io),
            cpu: pick(changes.cpuLimit, limits.cpu),
            feature_limits: {
                databases: pick(changes.databases, features.databases),
                backups: pick(changes.backups, features.backups),
                allocations: pick(changes.allocations, features.allocations),
            },
        };

        const response = await appClient().patch(`/servers/${encodeURIComponent(id)}/build`, payload);
        return response.data.attributes;
    } catch (err) {
        handleError(err, "updateServerBuild");
    }
}

// Réattribue un serveur du panel à un autre compte Pterodactyl.
//
// Même piège que /build : l'endpoint /details de l'API application remplace la
// fiche entière, tout champ omis est effacé. Un PATCH ne portant que `user`
// viderait le nom du serveur et son external_id. On relit donc la fiche
// courante et on ne substitue que le propriétaire.
async function updateServerOwner(serverId, pteroUserId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");

    try {
        const id = assertNumericId(serverId, "serverId");
        const owner = assertNumericId(pteroUserId, "pteroUserId");
        const current = (await appClient().get(`/servers/${encodeURIComponent(id)}`)).data.attributes;

        const response = await appClient().patch(`/servers/${encodeURIComponent(id)}/details`, {
            name: current.name,
            user: owner,
            external_id: current.external_id || null,
            description: current.description || "",
        });
        return response.data.attributes;
    } catch (err) {
        handleError(err, "updateServerOwner");
    }
}

// ---------------------- Variables de démarrage ----------------------
// Ce sont elles qui portent la version du jeu, le fichier .jar, la mémoire
// allouée à la JVM… Sans elles, le client ne peut rien régler de son serveur.

async function getStartupVariables(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/startup");
        const rows = (response.data && response.data.data) || [];
        return rows.map((row) => {
            const a = row.attributes || {};
            return {
                name: a.name,
                description: a.description,
                key: a.env_variable,
                value: a.server_value,
                defaultValue: a.default_value,
                // Une variable non modifiable est imposée par l'egg : on
                // l'affiche en lecture seule plutôt que de la masquer, sinon le
                // client ne comprend pas d'où vient la configuration.
                editable: a.is_editable !== false,
                rules: a.rules || "",
            };
        });
    } catch (err) {
        handleError(err, "getStartupVariables");
    }
}

async function updateStartupVariable(uuid, key, value) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    // La clé part dans le corps, pas dans l'URL, mais on la borne quand même :
    // Pterodactyl n'accepte que des noms de variable d'environnement.
    const safeKey = String(key || "").trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(safeKey)) {
        throw new Error("Nom de variable invalide.");
    }
    try {
        const response = await clientApi(uuid).put("/startup/variable", {
            key: safeKey,
            value: String(value === undefined || value === null ? "" : value),
        });
        return response.data.attributes;
    } catch (err) {
        handleError(err, "updateStartupVariable");
    }
}

async function reinstallServer(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");

    try {
        const id = assertNumericId(serverId, "serverId");
        const response = await appClient().post(`/servers/${encodeURIComponent(id)}/reinstall`);
        return response.data.attributes;
    } catch (err) {
        handleError(err, "reinstallServer");
    }
}

async function getServerStatus(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/resources");
        return response.data.attributes;
    } catch (err) {
        handleError(err, "getServerStatus");
    }
}

// Fiche du serveur vue par l'API client : c'est la seule source des détails SFTP
// (hôte et port du nœud), que l'API application ne renvoie pas.
async function getServerDetails(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        // Chaîne vide, surtout pas "/" : axios ajouterait une barre oblique
        // finale à la baseURL, et Pterodactyl ne déclare pas cette route côté
        // API. La requête retomberait sur le groupe web de Laravel, dont le
        // garde est la session — d'où un « Unauthenticated » trompeur qui fait
        // croire à une clé API invalide.
        const response = await clientApi(uuid).get("");
        const attributes = (response.data && response.data.attributes) || {};
        const sftp = attributes.sftp_details;
        const limits = attributes.feature_limits || {};
        return {
            identifier: attributes.identifier,
            uuid: attributes.uuid,
            name: attributes.name,
            node: attributes.node,
            // Un serveur en cours d'installation peut ne pas encore exposer de SFTP :
            // on renvoie null plutôt que des champs indéfinis à afficher.
            sftp: sftp ? { ip: sftp.ip, port: sftp.port } : null,
            featureLimits: {
                backups: limits.backups,
                databases: limits.databases,
                allocations: limits.allocations,
            },
        };
    } catch (err) {
        handleError(err, "getServerDetails");
    }
}

// Récupère les limites (RAM, disque, CPU) et l'état d'un serveur depuis Pterodactyl
async function getServerLimits(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const id = assertNumericId(serverId, "serverId");
        const response = await appClient().get(`/servers/${encodeURIComponent(id)}`);
        const server = response.data.attributes;
        return {
            memory_mb: server.limits && server.limits.memory ? server.limits.memory : 0,
            disk_mb: server.limits && server.limits.disk ? server.limits.disk : 0,
            cpu_percent: server.limits && server.limits.cpu ? server.limits.cpu : 0,
            io: server.limits && server.limits.io ? server.limits.io : 0,
            swap_mb: server.limits && server.limits.swap ? server.limits.swap : 0,
        };
    } catch (err) {
        handleError(err, "getServerLimits");
    }
}

async function sendPowerAction(uuid, signal) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    if (!["start", "stop", "restart", "kill"].includes(signal)) {
        throw new Error("Invalid power signal");
    }
    try {
        await clientApi(uuid).post("/power", { signal });
        return true;
    } catch (err) {
        handleError(err, "sendPowerAction");
    }
}

// ---------------------- Console temps réel ----------------------

// Renvoie le jeton et l'URL WebSocket d'un serveur. Le jeton est de courte
// durée (~10 min) et propre au serveur : c'est lui qu'on transmet au navigateur,
// jamais la clé API. Le navigateur se connecte ensuite directement au panel.
async function getConsoleSocket(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/websocket");
        const data = response.data && response.data.data;
        if (!data || !data.token || !data.socket) {
            throw new Error("Réponse WebSocket inattendue.");
        }
        return { token: data.token, socket: data.socket };
    } catch (err) {
        handleError(err, "getConsoleSocket");
    }
}

// Origine WebSocket du panel, à autoriser dans la directive connect-src de la
// CSP : sans elle, le navigateur refuse la connexion à la console.
function getSocketOrigin() {
    if (!config.url) return null;
    try {
        const parsed = new URL(config.url);
        return (parsed.protocol === "http:" ? "ws://" : "wss://") + parsed.host;
    } catch (err) {
        return null;
    }
}

// Origine réelle d'une URL de WebSocket renvoyée par le panel.
// Indispensable : Pterodactyl ne renvoie pas une URL sur le panel mais sur le
// démon Wings du nœud, dont le nom d'hôte diffère presque toujours (et varie
// d'un nœud à l'autre). L'origine ne peut donc pas être déduite de config.url.
function originOf(socketUrl) {
    try {
        const parsed = new URL(socketUrl);
        return parsed.protocol + "//" + parsed.host;
    } catch (err) {
        return null;
    }
}

// ---------------------- Sauvegardes ----------------------

// Nombre de slots de sauvegarde alloués au serveur. Renvoyé par l'API client
// dans feature_limits ; 0 signifie que les sauvegardes sont désactivées.
async function getBackupLimit(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        // Chaîne vide, surtout pas "/" : axios ajouterait une barre oblique
        // finale à la baseURL, et Pterodactyl ne déclare pas cette route côté
        // API. La requête retomberait sur le groupe web de Laravel, dont le
        // garde est la session — d'où un « Unauthenticated » trompeur qui fait
        // croire à une clé API invalide.
        const response = await clientApi(uuid).get("");
        const limits = response.data
            && response.data.attributes
            && response.data.attributes.feature_limits;
        const backups = limits ? parseInt(limits.backups, 10) : NaN;
        return Number.isFinite(backups) ? backups : null;
    } catch (err) {
        handleError(err, "getBackupLimit");
    }
}

// ---------------------- Tâches planifiées ----------------------
//
// Redémarrage nocturne, sauvegarde avant maintenance, commande périodique.
// C'est la demande la plus fréquente des serveurs de jeu avec plugins, juste
// devant les bases de données.

async function listSchedules(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/schedules");
        return (response.data.data || []).map((s) => {
            const attrs = s.attributes;
            return {
                ...attrs,
                // Les tâches sont imbriquées dans la relation `tasks` ; on les
                // remonte à plat, la vue n'a pas à connaître la structure de
                // l'API du panel.
                tasks: attrs.relationships && attrs.relationships.tasks
                    ? (attrs.relationships.tasks.data || []).map((t) => t.attributes)
                    : [],
            };
        });
    } catch (err) {
        handleError(err, "listSchedules");
    }
}

// Champs cron. Pterodactyl les accepte tels quels et rejette ce qui est
// invalide ; on borne quand même la longueur pour ne pas envoyer n'importe
// quoi, et on refuse ce qui n'est pas un champ cron plausible.
const CRON_FIELD_RE = /^[0-9*/,\-a-zA-Z?]{1,40}$/;

function assertCronField(value, label) {
    const raw = String(value === undefined || value === null ? "" : value).trim();
    if (!CRON_FIELD_RE.test(raw)) {
        throw new Error(`Champ cron invalide (${label}).`);
    }
    return raw;
}

async function createSchedule(uuid, { name, minute, hour, dayOfMonth, month, dayOfWeek, isActive = true, onlyWhenOnline = false }) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).post("/schedules", {
            name: String(name || "Tâche").slice(0, 100),
            minute: assertCronField(minute, "minute"),
            hour: assertCronField(hour, "heure"),
            day_of_month: assertCronField(dayOfMonth, "jour du mois"),
            month: assertCronField(month, "mois"),
            day_of_week: assertCronField(dayOfWeek, "jour de la semaine"),
            is_active: !!isActive,
            only_when_online: !!onlyWhenOnline,
        });
        return response.data.attributes;
    } catch (err) {
        handleError(err, "createSchedule");
    }
}

async function deleteSchedule(uuid, scheduleId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const id = assertNumericId(scheduleId, "schedule");
    try {
        await clientApi(uuid).delete(`/schedules/${id}`);
        return true;
    } catch (err) {
        handleError(err, "deleteSchedule");
    }
}

async function toggleSchedule(uuid, scheduleId, schedule, isActive) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const id = assertNumericId(scheduleId, "schedule");
    try {
        // L'API exige la définition complète sur un PUT : envoyer seulement
        // is_active effacerait le cron. On renvoie donc les valeurs courantes.
        const response = await clientApi(uuid).post(`/schedules/${id}`, {
            name: schedule.name,
            minute: assertCronField(schedule.cron.minute, "minute"),
            hour: assertCronField(schedule.cron.hour, "heure"),
            day_of_month: assertCronField(schedule.cron.day_of_month, "jour du mois"),
            month: assertCronField(schedule.cron.month, "mois"),
            day_of_week: assertCronField(schedule.cron.day_of_week, "jour de la semaine"),
            is_active: !!isActive,
            only_when_online: !!schedule.only_when_online,
        });
        return response.data.attributes;
    } catch (err) {
        handleError(err, "toggleSchedule");
    }
}

// Actions autorisées dans une tâche. Liste blanche : `command` permet
// d'exécuter n'importe quoi dans la console du serveur, ce qui est le but,
// mais aucune autre action que celles-ci ne doit passer.
//
// `backup` en est volontairement EXCLU. La politique de sauvegarde appartient à
// l'équipe : lib/autobackup.js déclenche les sauvegardes au rythme défini par
// le réglage AUTO_BACKUP_INTERVAL_HOURS, et fait tourner les slots en
// supprimant la plus ancienne non verrouillée quand ils sont pleins.
//
// Une tâche planifiée `backup` contournerait ce rythme — rien n'empêche un cron
// à la minute — et déclencherait la rotation à chaque passage : le client
// détruirait ses propres sauvegardes automatiques en croyant s'en constituer
// davantage, et consommerait le stockage bien au-delà de ce que son offre
// prévoit. La sauvegarde à la demande reste possible depuis l'onglet dédié,
// ponctuelle et limitée en débit.
const SCHEDULE_ACTIONS = new Set(["command", "power"]);

async function createScheduleTask(uuid, scheduleId, { action, payload, timeOffset = 0 }) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const id = assertNumericId(scheduleId, "schedule");
    if (!SCHEDULE_ACTIONS.has(action)) {
        throw new Error("Action de tâche non autorisée.");
    }
    const offset = parseInt(timeOffset, 10);
    try {
        const response = await clientApi(uuid).post(`/schedules/${id}/tasks`, {
            action,
            payload: String(payload || "").slice(0, 2000),
            time_offset: Number.isFinite(offset) && offset >= 0 && offset <= 900 ? offset : 0,
        });
        return response.data.attributes;
    } catch (err) {
        handleError(err, "createScheduleTask");
    }
}

async function deleteScheduleTask(uuid, scheduleId, taskId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const sid = assertNumericId(scheduleId, "schedule");
    const tid = assertNumericId(taskId, "task");
    try {
        await clientApi(uuid).delete(`/schedules/${sid}/tasks/${tid}`);
        return true;
    } catch (err) {
        handleError(err, "deleteScheduleTask");
    }
}

// ---------------------- Bases de données ----------------------
//
// MySQL pour les plugins (LuckPerms, CoreProtect, économies…). Le mot de passe
// n'est renvoyé en clair qu'à la création, comme pour le SFTP : on ne le
// stocke jamais de notre côté.

async function listDatabases(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/databases?include=password");
        return (response.data.data || []).map((d) => {
            const attrs = d.attributes;
            return {
                id: attrs.id,
                name: attrs.name,
                username: attrs.username,
                host: attrs.host ? `${attrs.host.address}:${attrs.host.port}` : null,
                connections_from: attrs.connections_from,
                max_connections: attrs.max_connections,
            };
        });
    } catch (err) {
        handleError(err, "listDatabases");
    }
}

async function createDatabase(uuid, { name, remote = "%" }) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");

    // Le panel préfixe le nom ; on n'autorise que des caractères sûrs pour ne
    // pas produire un identifiant SQL douteux côté hôte de base de données.
    const safeName = String(name || "").trim();
    if (!/^[A-Za-z0-9_]{1,48}$/.test(safeName)) {
        throw new Error("Le nom de la base ne peut contenir que des lettres, chiffres et tirets bas (48 max).");
    }
    // `remote` finit dans la clause d'hôte MySQL : on n'accepte que le joker
    // ou une adresse IPv4 simple.
    const safeRemote = String(remote || "%").trim();
    if (safeRemote !== "%" && !/^\d{1,3}(\.\d{1,3}){3}$/.test(safeRemote)) {
        throw new Error("L'hôte autorisé doit être « % » ou une adresse IPv4.");
    }

    try {
        const response = await clientApi(uuid).post("/databases", {
            database: safeName,
            remote: safeRemote,
        });
        const attrs = response.data.attributes;
        return {
            id: attrs.id,
            name: attrs.name,
            username: attrs.username,
            host: attrs.host ? `${attrs.host.address}:${attrs.host.port}` : null,
            // Seul moment où le panel renvoie le mot de passe en clair.
            password: attrs.relationships && attrs.relationships.password
                ? attrs.relationships.password.attributes.password
                : null,
        };
    } catch (err) {
        handleError(err, "createDatabase");
    }
}

async function deleteDatabase(uuid, databaseId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    // Les identifiants de base sont des chaînes hashid, pas des entiers.
    const id = String(databaseId || "").trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
        throw new Error("Identifiant de base de données invalide.");
    }
    try {
        await clientApi(uuid).delete(`/databases/${encodeURIComponent(id)}`);
        return true;
    } catch (err) {
        handleError(err, "deleteDatabase");
    }
}

async function rotateDatabasePassword(uuid, databaseId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const id = String(databaseId || "").trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
        throw new Error("Identifiant de base de données invalide.");
    }
    try {
        const response = await clientApi(uuid).post(`/databases/${encodeURIComponent(id)}/rotate-password`);
        const attrs = response.data.attributes;
        return attrs.relationships && attrs.relationships.password
            ? attrs.relationships.password.attributes.password
            : null;
    } catch (err) {
        handleError(err, "rotateDatabasePassword");
    }
}

async function listBackups(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/backups");
        return response.data.data.map((b) => b.attributes);
    } catch (err) {
        handleError(err, "listBackups");
    }
}

async function createBackup(uuid, name) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const payload = {};
        // Nom facultatif : Pterodactyl en génère un daté si on n'en fournit pas.
        if (name) payload.name = String(name).slice(0, 191);
        const response = await clientApi(uuid).post("/backups", payload);
        return response.data.attributes;
    } catch (err) {
        handleError(err, "createBackup");
    }
}

async function deleteBackup(uuid, backupUuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const safe = assertUuid(backupUuid);
    try {
        await clientApi(uuid).delete(`/backups/${encodeURIComponent(safe)}`);
        return true;
    } catch (err) {
        handleError(err, "deleteBackup");
    }
}

async function restoreBackup(uuid, backupUuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const safe = assertUuid(backupUuid);
    try {
        // truncate: le serveur est remis à l'état de la sauvegarde.
        await clientApi(uuid).post(`/backups/${encodeURIComponent(safe)}/restore`, { truncate: true });
        return true;
    } catch (err) {
        handleError(err, "restoreBackup");
    }
}

// URL de téléchargement signée, valable quelques minutes.
async function getBackupDownloadUrl(uuid, backupUuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const safe = assertUuid(backupUuid);
    try {
        const response = await clientApi(uuid).get(`/backups/${encodeURIComponent(safe)}/download`);
        return response.data.attributes.url;
    } catch (err) {
        handleError(err, "getBackupDownloadUrl");
    }
}

// ---------------------- Sous-utilisateurs (collaborateurs) ----------------------

// Permissions accordées par défaut à un collaborateur invité sur un serveur.
// Volontairement limitées à l'exploitation : rien qui touche à la facturation,
// à la suppression du serveur ou à la gestion des autres sous-utilisateurs,
// sans quoi un invité pourrait s'élever au niveau du propriétaire.
const COLLABORATOR_PERMISSIONS = [
    "control.console",
    "control.start",
    "control.stop",
    "control.restart",
    "file.create",
    "file.read",
    "file.read-content",
    "file.update",
    "file.delete",
    "file.archive",
    "file.sftp",
    "backup.create",
    "backup.read",
    "backup.download",
    "backup.restore",
    "startup.read",
    "websocket.connect",
];

async function listSubusers(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/users");
        return response.data.data.map((u) => u.attributes);
    } catch (err) {
        handleError(err, "listSubusers");
    }
}

async function createSubuser(uuid, email, permissions) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const perms = Array.isArray(permissions) && permissions.length
            ? permissions
            : COLLABORATOR_PERMISSIONS;
        const response = await clientApi(uuid).post("/users", { email, permissions: perms });
        return response.data.attributes;
    } catch (err) {
        handleError(err, "createSubuser");
    }
}

async function deleteSubuser(uuid, subuserUuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    const safe = assertUuid(subuserUuid);
    try {
        await clientApi(uuid).delete(`/users/${encodeURIComponent(safe)}`);
        return true;
    } catch (err) {
        handleError(err, "deleteSubuser");
    }
}

// ---------------------- File Manager ----------------------

function encodePath(filePath) {
    return encodeURIComponent(filePath).replace(/%2F/g, "/");
}

async function listFiles(uuid, directory = "/") {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/files/list", {
            params: { directory },
        });
        return response.data.data.map((f) => f.attributes);
    } catch (err) {
        handleError(err, "listFiles");
    }
}

async function getFileContents(uuid, filePath) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/files/contents", {
            params: { file: filePath },
            responseType: "text",
        });
        return response.data;
    } catch (err) {
        handleError(err, "getFileContents");
    }
}

async function writeFile(uuid, filePath, content) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        await clientApi(uuid).post(`/files/write?file=${encodePath(filePath)}`, content, {
            headers: { "Content-Type": "text/plain" },
        });
        return true;
    } catch (err) {
        handleError(err, "writeFile");
    }
}

async function deleteFiles(uuid, root, files) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        await clientApi(uuid).post("/files/delete", { root, files });
        return true;
    } catch (err) {
        handleError(err, "deleteFiles");
    }
}

async function renameFile(uuid, root, from, to) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        await clientApi(uuid).put("/files/rename", { root, files: [{ from, to }] });
        return true;
    } catch (err) {
        handleError(err, "renameFile");
    }
}

async function createDirectory(uuid, root, name) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        await clientApi(uuid).post("/files/create-folder", { root, name });
        return true;
    } catch (err) {
        handleError(err, "createDirectory");
    }
}

async function pullFile(uuid, root, url, fileName) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    // Le téléchargement est effectué par le démon Wings : on refuse toute cible
    // interne pour éviter une SSRF depuis l'infrastructure d'hébergement.
    const safeUrl = await assertPublicUrl(url);
    try {
        await clientApi(uuid).post("/files/pull", { url: safeUrl, root, file: fileName });
        return true;
    } catch (err) {
        handleError(err, "pullFile");
    }
}

// Taille maximale acceptée pour un envoi de fichier depuis le navigateur.
// Un plugin ou un monde tient très largement dedans, et un modpack complet est
// de toute façon mieux servi par le téléchargement distant (files/pull) ou le
// SFTP, qui reprennent après une coupure là où un envoi HTTP recommence à zéro.
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

// URL d'envoi signée pour le gestionnaire de fichiers.
// L'API du panel ne reçoit jamais le fichier lui-même : elle délivre un jeton
// de courte durée (quelques minutes) porté par une URL qui pointe sur le démon
// Wings du nœud, seul à écrire sur le disque du serveur de jeu. C'est ensuite
// le navigateur qui y POSTe le multipart, exactement comme la console se
// connecte directement au démon plutôt qu'au panel.
// L'hôte renvoyé est celui du nœud, pas celui du panel : il doit être autorisé
// dans la directive connect-src de la page (voir originOf).
async function getUploadUrl(uuid) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await clientApi(uuid).get("/files/upload");
        const url = response.data && response.data.attributes && response.data.attributes.url;
        if (!url) {
            throw new Error("Réponse d'envoi de fichier inattendue.");
        }
        return url;
    } catch (err) {
        handleError(err, "getUploadUrl");
    }
}

function getPanelUrl(uuid) {
    if (!isConfigured() || !isValidUuid(uuid)) return "#";
    return `${config.url}/server/${encodeURIComponent(String(uuid).trim())}`;
}

// Mot de passe du compte panel : générateur cryptographique obligatoire.
// Math.random() est prédictible (l'état du PRNG V8 se retrouve à partir de
// quelques tirages), ce qui permettrait de deviner le mot de passe généré
// pour un autre client.
function generatePassword() {
    const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*";
    let pwd = "";
    for (let i = 0; i < 20; i++) {
        pwd += chars.charAt(crypto.randomInt(0, chars.length));
    }
    return pwd;
}

function splitName(fullName) {
    const parts = (fullName || "Client PinCloud").trim().split(/\s+/);
    return {
        first: parts[0] || "Client",
        last: parts.slice(1).join(" ") || "PinCloud",
    };
}

async function deleteServer(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const id = assertNumericId(serverId, "serverId");
        await appClient().delete(`/servers/${encodeURIComponent(id)}`);
        return true;
    } catch (err) {
        handleError(err, "deleteServer");
    }
}

async function suspendServer(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const id = assertNumericId(serverId, "serverId");
        await appClient().post(`/servers/${encodeURIComponent(id)}/suspend`);
        return true;
    } catch (err) {
        handleError(err, "suspendServer");
    }
}

async function unsuspendServer(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const id = assertNumericId(serverId, "serverId");
        await appClient().post(`/servers/${encodeURIComponent(id)}/unsuspend`);
        return true;
    } catch (err) {
        handleError(err, "unsuspendServer");
    }
}

module.exports = {
    isConfigured,
    refreshConfig,
    ensureConfig,
    getDefaultNestId,
    getDefaultEggId,
    getDefaultLocationId,
    findUser,
    getUser,
    createUser,
    getOrCreateUser,
    updateUserPassword,
    createServer,
    deleteServer,
    suspendServer,
    unsuspendServer,
    getServer,
    getServerAddress,
    ping,
    listNests,
    getEggs,
    getEgg,
    getNestEggsWithDetails,
    updateServerEgg,
    getStartupVariables,
    updateStartupVariable,
    reinstallServer,
    getServerStatus,
    getServerDetails,
    getServerLimits,
    updateServerBuild,
    updateServerOwner,
    sendPowerAction,
    listFiles,
    getFileContents,
    writeFile,
    deleteFiles,
    renameFile,
    createDirectory,
    pullFile,
    getUploadUrl,
    MAX_UPLOAD_BYTES,
    getPanelUrl,
    getConsoleSocket,
    getSocketOrigin,
    originOf,
    getBackupLimit,
    listSchedules,
    createSchedule,
    deleteSchedule,
    toggleSchedule,
    createScheduleTask,
    deleteScheduleTask,
    SCHEDULE_ACTIONS,
    listDatabases,
    createDatabase,
    deleteDatabase,
    rotateDatabasePassword,
    listBackups,
    createBackup,
    deleteBackup,
    restoreBackup,
    getBackupDownloadUrl,
    COLLABORATOR_PERMISSIONS,
    listSubusers,
    createSubuser,
    deleteSubuser,
};
