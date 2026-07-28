require("dotenv").config();
const axios = require("axios");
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
    return axios.create({
        baseURL: `${config.url}/api/client/servers/${uuid}`,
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

async function createUser(email, firstName, lastName, password) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await appClient().post("/users", {
            email,
            username: email.split("@")[0].replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32),
            first_name: firstName,
            last_name: lastName,
            password,
            root_admin: false,
            language: process.env.PTERODACTYL_USER_LANGUAGE || "en",
        });
        return response.data.attributes;
    } catch (err) {
        handleError(err, "createUser");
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
        const response = await appClient().get(`/servers/${serverId}`);
        return response.data.attributes;
    } catch (err) {
        handleError(err, "getServer");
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
        const response = await appClient().get(`/nests/${nestId}/eggs`);
        return (response.data.data || []).map((egg) => egg.attributes);
    } catch (err) {
        handleError(err, "getEggs");
    }
}

async function getEgg(nestId, eggId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await appClient().get(`/nests/${nestId}/eggs/${eggId}?include=variables`);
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
        const response = await appClient().patch(`/servers/${serverId}/startup`, {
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

async function reinstallServer(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");

    try {
        const response = await appClient().post(`/servers/${serverId}/reinstall`);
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

// Récupère les limites (RAM, disque, CPU) et l'état d'un serveur depuis Pterodactyl
async function getServerLimits(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        const response = await appClient().get(`/servers/${serverId}`);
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
    try {
        await clientApi(uuid).post("/files/pull", { url, root, file: fileName });
        return true;
    } catch (err) {
        handleError(err, "pullFile");
    }
}

function getPanelUrl(uuid) {
    if (!isConfigured()) return "#";
    return `${config.url}/server/${uuid}`;
}

function generatePassword() {
    const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*";
    let pwd = "";
    for (let i = 0; i < 20; i++) {
        pwd += chars.charAt(Math.floor(Math.random() * chars.length));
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
        await appClient().delete(`/servers/${serverId}`);
        return true;
    } catch (err) {
        handleError(err, "deleteServer");
    }
}

async function suspendServer(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        await appClient().post(`/servers/${serverId}/suspend`);
        return true;
    } catch (err) {
        handleError(err, "suspendServer");
    }
}

async function unsuspendServer(serverId) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Pterodactyl is not configured");
    try {
        await appClient().post(`/servers/${serverId}/unsuspend`);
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
    createUser,
    getOrCreateUser,
    createServer,
    deleteServer,
    suspendServer,
    unsuspendServer,
    getServer,
    listNests,
    getEggs,
    getEgg,
    getNestEggsWithDetails,
    updateServerEgg,
    reinstallServer,
    getServerStatus,
    getServerLimits,
    sendPowerAction,
    listFiles,
    getFileContents,
    writeFile,
    deleteFiles,
    renameFile,
    createDirectory,
    pullFile,
    getPanelUrl,
};
