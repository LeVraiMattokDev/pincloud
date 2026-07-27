const { query } = require("../config/database");

async function getSetting(key, defaultValue = "") {
    try {
        const result = await query("SELECT value FROM settings WHERE key = $1", [key]);
        if (result.rows[0] && result.rows[0].value !== null && result.rows[0].value !== "") {
            return result.rows[0].value;
        }
    } catch (err) {
        // Table settings absente : on retombe sur la valeur par défaut
    }
    return defaultValue;
}

async function getSettings(keys) {
    const values = {};
    for (const key of keys) {
        values[key] = await getSetting(key, "");
    }
    return values;
}

async function setSetting(key, value) {
    await query(
        `INSERT INTO settings (key, value, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [key, value]
    );
}

module.exports = { getSetting, getSettings, setSetting };
