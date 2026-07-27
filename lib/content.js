const { query } = require("../config/database");

async function getAllContent() {
    const result = await query("SELECT key, value, label, type FROM content_blocks ORDER BY key");
    const blocks = {};
    for (const row of result.rows) {
        blocks[row.key] = row.value;
    }
    return blocks;
}

async function getContentValue(key, defaultValue = "") {
    const result = await query("SELECT value FROM content_blocks WHERE key = $1", [key]);
    return result.rows[0] ? result.rows[0].value : defaultValue;
}

async function getContentBlocks() {
    const result = await query("SELECT * FROM content_blocks ORDER BY key");
    return result.rows;
}

module.exports = { getAllContent, getContentValue, getContentBlocks };
