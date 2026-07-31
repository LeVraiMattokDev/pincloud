require("dotenv").config();
const axios = require("axios");

const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";

function isConfigured() {
    return Boolean(DISCORD_WEBHOOK_URL);
}

// Neutralise le contenu fourni par les clients avant envoi à Discord :
// mentions de masse, markdown (liens déguisés vers du phishing) et longueur.
function sanitize(value, maxLength = 256) {
    let text = String(value === undefined || value === null ? "" : value);
    if (text.length > maxLength) {
        text = text.slice(0, maxLength - 3) + "...";
    }
    return text
        .replace(/@(everyone|here)/gi, "@​$1")
        .replace(/<@/g, "<​@")
        .replace(/([\\`*_~|[\]()>])/g, "\\$1")
        .trim() || "—";
}

async function sendWebhook(embed) {
    if (!isConfigured()) {
        console.log("[Discord] Webhook non configuré, notification ignorée.");
        return false;
    }

    try {
        await axios.post(
            DISCORD_WEBHOOK_URL,
            {
                embeds: [embed],
                // Aucune mention ne doit pouvoir être déclenchée par un client
                allowed_mentions: { parse: [] },
            },
            { timeout: 10000 }
        );
        return true;
    } catch (err) {
        // On ne journalise que le statut et le message : l'objet d'erreur axios
        // contient l'URL du webhook et les en-têtes de la requête.
        const status = err.response ? err.response.status : "réseau";
        console.error(`[Discord] Erreur webhook (${status}) :`, err.message);
        return false;
    }
}

function ticketEmbed(ticket, user, action, message = null) {
    const colors = {
        created: 0x00ff00,
        updated: 0xffff00,
        replied: 0x0099ff,
        closed: 0xff0000,
    };

    const titles = {
        created: "🎫 Nouveau ticket",
        updated: "📝 Ticket mis à jour",
        replied: "💬 Réponse au ticket",
        closed: "🔒 Ticket fermé",
    };

    const embed = {
        title: titles[action] || "Ticket",
        color: colors[action] || 0x808080,
        fields: [
            { name: "Ticket", value: `#${parseInt(ticket.id, 10) || 0} — ${sanitize(ticket.subject)}`, inline: false },
            { name: "Client", value: `${sanitize(user.name, 128)} (${sanitize(user.email, 128)})`, inline: true },
            { name: "Priorité", value: sanitize(ticket.priority || "normal", 32), inline: true },
            { name: "Statut", value: sanitize(ticket.status, 32), inline: true },
        ],
        timestamp: new Date().toISOString(),
        footer: { text: "PinCloud Support" },
    };

    if (message) {
        embed.fields.push({ name: "Message", value: sanitize(message, 1024), inline: false });
    }

    return embed;
}

async function notifyTicketCreated(ticket, user) {
    return sendWebhook(ticketEmbed(ticket, user, "created", ticket.message));
}

async function notifyTicketUpdated(ticket, user, oldStatus) {
    return sendWebhook(ticketEmbed(ticket, user, "updated", `Statut changé de ${oldStatus} à ${ticket.status}`));
}

async function notifyTicketReplied(ticket, user, message, isStaff) {
    const action = isStaff ? "replied" : "replied";
    const author = isStaff ? "Staff" : "Client";
    return sendWebhook(ticketEmbed(ticket, user, action, `[${author}] ${message}`));
}

async function notifyTicketClosed(ticket, user) {
    return sendWebhook(ticketEmbed(ticket, user, "closed"));
}

// Alerte d'erreur serveur. L'étranglement est fait en amont par
// lib/monitoring.js : une erreur qui se déclenche à chaque requête ne doit pas
// produire une alerte par requête.
//
// Le message d'erreur passe par sanitize() comme le reste : il peut contenir
// une saisie client, et un embed Discord ne doit pas devenir un vecteur de
// mention ou de balisage.
async function notifyError({ message, method, path, occurrences, isNew }) {
    return sendWebhook({
        title: isNew ? "🔴 Nouvelle erreur serveur" : "🔁 Erreur serveur récurrente",
        color: isNew ? 0xba1a1a : 0xc24100,
        fields: [
            { name: "Message", value: sanitize(message, 512) || "—" },
            { name: "Route", value: sanitize(`${method || "?"} ${path || "?"}`, 256) },
            { name: "Occurrences", value: String(parseInt(occurrences, 10) || 1), inline: true },
        ],
        timestamp: new Date().toISOString(),
    });
}

module.exports = {
    isConfigured,
    sendWebhook,
    notifyTicketCreated,
    notifyTicketUpdated,
    notifyTicketReplied,
    notifyTicketClosed,
    notifyError,
};
