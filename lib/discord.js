require("dotenv").config();
const axios = require("axios");

const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || "";

function isConfigured() {
    return Boolean(DISCORD_WEBHOOK_URL);
}

async function sendWebhook(embed) {
    if (!isConfigured()) {
        console.log("[Discord] Webhook non configuré, notification ignorée.");
        return false;
    }

    try {
        await axios.post(DISCORD_WEBHOOK_URL, {
            embeds: [embed],
        });
        return true;
    } catch (err) {
        console.error("[Discord] Erreur webhook:", err.message);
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
            { name: "Ticket", value: `#${ticket.id} — ${ticket.subject}`, inline: false },
            { name: "Client", value: `${user.name} (${user.email})`, inline: true },
            { name: "Priorité", value: ticket.priority || "normal", inline: true },
            { name: "Statut", value: ticket.status, inline: true },
        ],
        timestamp: new Date().toISOString(),
        footer: { text: "PinCloud Support" },
    };

    if (message) {
        embed.fields.push({ name: "Message", value: message.length > 1024 ? message.slice(0, 1021) + "..." : message, inline: false });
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

module.exports = {
    isConfigured,
    sendWebhook,
    notifyTicketCreated,
    notifyTicketUpdated,
    notifyTicketReplied,
    notifyTicketClosed,
};
