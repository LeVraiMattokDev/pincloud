require("dotenv").config();
const { getSetting } = require("./settings");

async function getCurrency() {
    try {
        const currency = await getSetting("CURRENCY");
        return currency || "EUR";
    } catch (e) {
        return process.env.CURRENCY || "EUR";
    }
}

function formatPrice(amount, currency = "EUR") {
    const value = parseFloat(amount) || 0;
    return value.toFixed(2) + " " + currency;
}

// Conservé pour les appelants existants : aucune conversion n'est appliquée,
// les prix en base sont déjà exprimés dans la devise d'affichage.
function formatPriceAuto(amount, baseCurrency = null, currency = "EUR") {
    return formatPrice(amount, currency);
}

module.exports = {
    getCurrency,
    formatPrice,
    formatPriceAuto,
};
