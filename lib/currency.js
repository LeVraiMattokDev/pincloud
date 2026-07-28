require("dotenv").config();
const { getSetting } = require("./settings");

// Taux de conversion CHF -> EUR (approximatif, à ajuster selon le taux réel)
const CHF_TO_EUR_RATE = 1.07;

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

function convertToEur(amountChf) {
    return parseFloat(amountChf) * CHF_TO_EUR_RATE;
}

function convertToChf(amountEur) {
    return parseFloat(amountEur) / CHF_TO_EUR_RATE;
}

function formatPriceAuto(amount, baseCurrency = "CHF", currency = "EUR") {
    // Si les prix sont déjà dans la devise d'affichage, ne pas convertir
    if (baseCurrency === currency) {
        return formatPrice(amount, currency);
    }
    if (currency === "EUR" && baseCurrency === "CHF") {
        return formatPrice(convertToEur(amount), "EUR");
    }
    if (currency === "CHF" && baseCurrency === "EUR") {
        return formatPrice(convertToChf(amount), "CHF");
    }
    return formatPrice(amount, currency);
}

module.exports = {
    getCurrency,
    formatPrice,
    convertToEur,
    convertToChf,
    formatPriceAuto,
    CHF_TO_EUR_RATE,
};
