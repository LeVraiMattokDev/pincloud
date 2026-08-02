const { query } = require("../config/database");

// Blocs de contenu éditables depuis /admin/content.
//
// `value` porte le FRANÇAIS (source de vérité), `value_en` la traduction
// anglaise, facultative. Un bloc sans traduction retombe sur le français :
// même principe que t() pour les gabarits, on n'affiche jamais de vide.
//
// `locale` est optionnel partout : sans lui on sert le français, ce qui
// préserve le comportement des appelants qui ne le passent pas.
function pick(row, locale) {
    if (locale === "en" && row.value_en !== null && row.value_en !== undefined && String(row.value_en).trim() !== "") {
        return row.value_en;
    }
    return row.value;
}

async function getAllContent(locale = "fr") {
    const result = await query("SELECT key, value, value_en, label, type FROM content_blocks ORDER BY key");
    const blocks = {};
    for (const row of result.rows) {
        blocks[row.key] = pick(row, locale);
    }
    return blocks;
}

async function getContentValue(key, defaultValue = "", locale = "fr") {
    const result = await query("SELECT value, value_en FROM content_blocks WHERE key = $1", [key]);
    return result.rows[0] ? pick(result.rows[0], locale) : defaultValue;
}

// Liste complète pour l'éditeur admin : les deux langues, pour les modifier
// côte à côte.
async function getContentBlocks() {
    const result = await query("SELECT * FROM content_blocks ORDER BY key");
    return result.rows;
}

module.exports = { getAllContent, getContentValue, getContentBlocks };
