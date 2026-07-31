// Vocabulaire commun aux quatre vues de tickets (liste et détail, côté client
// et côté admin). Ces tables étaient recopiées dans chaque fichier .ejs, avec
// les dérives habituelles : un libellé traduit d'un côté et pas de l'autre, une
// couleur de statut qui diverge. Une seule source, exposée en app.locals.

const STATUS_LABELS = {
    open: "Ouvert",
    in_progress: "En cours",
    resolved: "Résolu",
    closed: "Fermé",
};

const STATUS_CLASSES = {
    open: "bg-error-container text-on-error-container",
    in_progress: "bg-primary-fixed text-on-primary-fixed",
    resolved: "bg-secondary-container text-on-secondary-container",
    closed: "bg-surface-variant text-on-surface-variant",
};

const PRIORITY_LABELS = {
    low: "Basse",
    normal: "Normale",
    high: "Haute",
    urgent: "Urgente",
};

const PRIORITY_CLASSES = {
    low: "bg-surface-container-high text-on-surface-variant",
    normal: "bg-surface-container-high text-on-surface",
    high: "bg-secondary-container text-on-secondary-container",
    urgent: "bg-tertiary-container text-on-tertiary-container",
};

// Rangs utilisés pour trier « le plus urgent d'abord ». Sert aussi au tri SQL,
// qui doit rester cohérent avec l'affichage.
const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };

const STAFF_ROLES = new Set(["admin", "staff"]);

function isStaffRole(role) {
    return STAFF_ROLES.has(role);
}

function statusLabel(status) {
    return STATUS_LABELS[status] || status;
}

function statusClass(status) {
    return STATUS_CLASSES[status] || "";
}

function priorityLabel(priority) {
    return PRIORITY_LABELS[priority] || priority;
}

function priorityClass(priority) {
    return PRIORITY_CLASSES[priority] || "";
}

// « il y a 3 h », « hier », « le 12.03.2026 ». Au-delà d'une semaine la date
// absolue est plus parlante qu'un décompte.
function relativeTime(value) {
    if (!value) return "";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "";

    const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
    if (seconds < 60) return "à l'instant";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `il y a ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `il y a ${hours} h`;
    const days = Math.floor(hours / 24);
    if (days === 1) return "hier";
    if (days < 7) return `il y a ${days} jours`;
    return `le ${date.toLocaleDateString("fr-CH")}`;
}

function fullDate(value) {
    if (!value) return "";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString("fr-CH");
}

// Valeur du champ datetime des balises <time>, pour que la date reste lisible
// par les lecteurs d'écran et les navigateurs même quand on affiche « hier ».
function isoDate(value) {
    if (!value) return "";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toISOString();
}

// Initiales pour la pastille d'auteur. Jamais plus de deux lettres.
function initials(name) {
    if (!name) return "?";
    const parts = String(name).trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

// Extrait de la première ligne utile d'un message, pour l'aperçu des listes.
function excerpt(text, max = 120) {
    if (!text) return "";
    const flat = String(text).replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// Les deux « catégories » de tickets exposées dans l'interface. `closed` est le
// seul statut archivé : un ticket résolu reste actif tant que le client peut y
// répondre (une réponse le rouvre — voir routes/support.js).
const ACTIVE_STATUSES = ["open", "in_progress", "resolved"];
const ARCHIVED_STATUSES = ["closed"];

module.exports = {
    STATUS_LABELS,
    STATUS_CLASSES,
    PRIORITY_LABELS,
    PRIORITY_CLASSES,
    PRIORITY_RANK,
    ACTIVE_STATUSES,
    ARCHIVED_STATUSES,
    isStaffRole,
    statusLabel,
    statusClass,
    priorityLabel,
    priorityClass,
    relativeTime,
    fullDate,
    isoDate,
    initials,
    excerpt,
};
