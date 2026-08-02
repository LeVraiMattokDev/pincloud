const nodemailer = require("nodemailer");
const { query } = require("../config/database");
const { getSettings } = require("./settings");

// Envoi d'e-mails transactionnels.
//
// ⚠️ DORMANT : aucun flux applicatif n'appelle encore sendTemplate(). Le
// paramètre MAIL_ENABLED est à "false" par défaut et sendTemplate() refuse
// d'envoyer tant qu'il n'est pas explicitement activé. L'infrastructure est en
// place (configuration SMTP, gabarits modifiables, envoi de test) pour que le
// branchement des flux — vérification de compte, factures, échéances — ne soit
// plus qu'un appel à poser.

const SETTING_KEYS = {
    enabled: "MAIL_ENABLED",
    host: "SMTP_HOST",
    port: "SMTP_PORT",
    secure: "SMTP_SECURE",
    user: "SMTP_USER",
    password: "SMTP_PASSWORD",
    fromName: "MAIL_FROM_NAME",
    fromEmail: "MAIL_FROM_EMAIL",
};

const config = {
    enabled: process.env.MAIL_ENABLED === "true",
    host: process.env.SMTP_HOST || "",
    port: parseInt(process.env.SMTP_PORT, 10) || 587,
    secure: process.env.SMTP_SECURE === "true",
    user: process.env.SMTP_USER || "",
    password: process.env.SMTP_PASSWORD || "",
    fromName: process.env.MAIL_FROM_NAME || "PinCloud",
    fromEmail: process.env.MAIL_FROM_EMAIL || "",
};

let configLoaded = false;
let configPromise = null;

async function refreshConfig() {
    const stored = await getSettings(Object.values(SETTING_KEYS));
    const pick = (key, fallback) => (stored[key] !== "" ? stored[key] : fallback);

    config.enabled = pick(SETTING_KEYS.enabled, process.env.MAIL_ENABLED) === "true";
    config.host = pick(SETTING_KEYS.host, process.env.SMTP_HOST || "");
    config.port = parseInt(pick(SETTING_KEYS.port, process.env.SMTP_PORT), 10) || 587;
    config.secure = pick(SETTING_KEYS.secure, process.env.SMTP_SECURE) === "true";
    config.user = pick(SETTING_KEYS.user, process.env.SMTP_USER || "");
    config.password = pick(SETTING_KEYS.password, process.env.SMTP_PASSWORD || "");
    config.fromName = pick(SETTING_KEYS.fromName, process.env.MAIL_FROM_NAME || "PinCloud");
    config.fromEmail = pick(SETTING_KEYS.fromEmail, process.env.MAIL_FROM_EMAIL || "");
    configLoaded = true;
}

async function ensureConfig() {
    if (configLoaded) return;
    if (!configPromise) {
        configPromise = refreshConfig().catch((err) => {
            console.error("[Mail] Configuration illisible :", err.message);
        });
    }
    await configPromise;
}

// Configuré = on saurait techniquement envoyer. Distinct de « activé ».
function isConfigured() {
    return Boolean(config.host && config.fromEmail);
}

function isEnabled() {
    return config.enabled && isConfigured();
}

function getConfigSummary() {
    return {
        enabled: config.enabled,
        configured: isConfigured(),
        host: config.host,
        port: config.port,
        secure: config.secure,
        from: config.fromEmail ? `${config.fromName} <${config.fromEmail}>` : "",
    };
}

// ---------------------- Catalogue par défaut ----------------------
// Ces gabarits sont insérés une seule fois (ON CONFLICT DO NOTHING) : toute
// retouche faite depuis /admin/emails survit aux redémarrages.

// Pied de page localisé. Le français reste le défaut (gabarits FR et e-mail de
// test) ; les gabarits anglais passent la variante EN.
const FOOTER_FR = "PinCloud — hébergement en Suisse, à Sierre (Valais).";
const FOOTER_EN = "PinCloud — hosting in Switzerland, in Sierre (Valais).";

function layout(title, content, footer = FOOTER_FR) {
    // HTML volontairement simple et en tableaux : les clients de messagerie ne
    // gèrent ni flexbox ni grid de façon fiable.
    return `<div style="background:#f9f9f9;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#1b1b1b;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:4px solid #1b1b1b;">
    <div style="background:#0040e0;color:#ffffff;padding:16px 24px;font-size:20px;font-weight:bold;text-transform:uppercase;">PinCloud</div>
    <div style="padding:24px;">
      <h1 style="font-size:20px;margin:0 0 16px;text-transform:uppercase;">${title}</h1>
      ${content}
    </div>
    <div style="background:#eeeeee;padding:16px 24px;font-size:12px;color:#434656;">
      ${footer}
    </div>
  </div>
</div>`;
}

function layoutEn(title, content) {
    return layout(title, content, FOOTER_EN);
}

function button(label, urlVar) {
    return `<p style="margin:24px 0;">
        <a href="${urlVar}" style="display:inline-block;background:#fdd400;color:#1b1b1b;border:3px solid #1b1b1b;padding:12px 24px;text-decoration:none;font-weight:bold;text-transform:uppercase;">${label}</a>
      </p>`;
}

const COMMON_VARS = ["client_name", "client_email"];

const DEFAULT_TEMPLATES = [
    {
        key: "account.verify",
        label: "Vérification du compte",
        description: "Envoyé à l'inscription pour confirmer l'adresse e-mail. Le flux n'est pas encore branché.",
        subject: "Confirme ton adresse e-mail",
        variables: COMMON_VARS.concat(["verify_url"]),
        body: layout("Bienvenue {{client_name}}", `<p>Ton compte PinCloud est créé. Il ne reste qu'à confirmer cette adresse pour pouvoir déployer un serveur.</p>
      ${button("Confirmer mon adresse", "{{verify_url}}")}
      <p style="font-size:13px;color:#434656;">Si tu n'es pas à l'origine de cette inscription, ignore ce message.</p>`),
    },
    {
        key: "account.password_reset",
        label: "Réinitialisation du mot de passe",
        description: "Lien de réinitialisation. Aucune route de réinitialisation n'existe encore côté application.",
        subject: "Réinitialise ton mot de passe",
        variables: COMMON_VARS.concat(["reset_url", "expires_in"]),
        body: layout("Mot de passe oublié", `<p>Une réinitialisation a été demandée pour ton compte.</p>
      ${button("Choisir un nouveau mot de passe", "{{reset_url}}")}
      <p style="font-size:13px;color:#434656;">Ce lien expire dans {{expires_in}}. Sans action de ta part, ton mot de passe actuel reste valable.</p>`),
    },
    {
        key: "account.welcome",
        label: "Bienvenue",
        description: "Message d'accueil après la validation du compte.",
        subject: "Bienvenue chez PinCloud",
        variables: COMMON_VARS.concat(["dashboard_url"]),
        body: layout("Ton compte est actif", `<p>Bonjour {{client_name}}, ton compte est prêt.</p>
      ${button("Ouvrir mon espace client", "{{dashboard_url}}")}`),
    },
    {
        key: "server.deployed",
        label: "Serveur déployé",
        description: "Envoyé quand un serveur vient d'être provisionné.",
        subject: "Ton serveur {{server_name}} est en ligne",
        variables: COMMON_VARS.concat(["server_name", "server_address", "server_url"]),
        body: layout("{{server_name}} est prêt", `<p>Ton serveur est déployé et démarré.</p>
      <p><strong>Adresse :</strong> {{server_address}}</p>
      ${button("Gérer mon serveur", "{{server_url}}")}`),
    },
    {
        key: "server.expiring",
        label: "Abonnement bientôt échu",
        description: "Rappel avant l'échéance d'un abonnement.",
        subject: "Ton serveur {{server_name}} arrive à échéance",
        variables: COMMON_VARS.concat(["server_name", "expiry_date", "renew_url"]),
        body: layout("Échéance proche", `<p>L'abonnement de <strong>{{server_name}}</strong> arrive à échéance le {{expiry_date}}.</p>
      <p>Sans renouvellement, le serveur sera suspendu puis supprimé.</p>
      ${button("Renouveler", "{{renew_url}}")}`),
    },
    {
        key: "server.suspended",
        label: "Serveur suspendu",
        description: "Envoyé à la suspension pour défaut de paiement ou échéance dépassée.",
        subject: "Ton serveur {{server_name}} a été suspendu",
        variables: COMMON_VARS.concat(["server_name", "reason", "invoice_url"]),
        body: layout("Serveur suspendu", `<p><strong>{{server_name}}</strong> est suspendu : {{reason}}</p>
      <p>Les données sont conservées, le serveur redémarre dès la régularisation.</p>
      ${button("Régulariser", "{{invoice_url}}")}`),
    },
    {
        key: "server.deletion_warning",
        label: "Suppression imminente",
        description: "Dernier avertissement avant la destruction définitive d'un serveur échu.",
        subject: "Dernier avertissement : {{server_name}} sera supprimé le {{deletion_date}}",
        variables: COMMON_VARS.concat(["server_name", "expiry_date", "deletion_date", "days_left", "renew_url"]),
        body: layout("Suppression dans {{days_left}}", `<p>L'abonnement de <strong>{{server_name}}</strong> est arrivé à échéance le {{expiry_date}} et n'a pas été renouvelé.</p>
      <p><strong>Le serveur et toutes ses données seront définitivement supprimés le {{deletion_date}}.</strong> Il te reste {{days_left}} pour le conserver.</p>
      <p>Après cette date, rien ne pourra être restauré : ni les fichiers, ni les sauvegardes, ni les mondes.</p>
      ${button("Renouveler maintenant", "{{renew_url}}")}
      <p style="font-size:13px;color:#434656;">Si tu ne souhaites pas garder ce serveur, pense à télécharger tes fichiers avant cette date.</p>`),
    },
    {
        key: "server.deleted",
        label: "Serveur supprimé",
        description: "Envoyé après la suppression définitive d'un serveur échu.",
        subject: "Ton serveur {{server_name}} a été supprimé",
        variables: COMMON_VARS.concat(["server_name", "expiry_date", "dashboard_url"]),
        body: layout("Serveur supprimé", `<p>Le serveur <strong>{{server_name}}</strong> a été supprimé : son abonnement était échu depuis le {{expiry_date}} et n'a pas été renouvelé.</p>
      <p>Les données associées — fichiers, sauvegardes et configuration — ont été effacées et ne sont pas récupérables.</p>
      <p>Tu peux déployer un nouveau serveur à tout moment depuis ton espace client.</p>
      ${button("Ouvrir mon espace client", "{{dashboard_url}}")}`),
    },
    {
        key: "invoice.created",
        label: "Nouvelle facture",
        description: "Envoyé à l'émission d'une facture.",
        subject: "Facture {{invoice_number}}",
        variables: COMMON_VARS.concat(["invoice_number", "amount", "currency", "due_date", "invoice_url"]),
        body: layout("Nouvelle facture", `<p>La facture <strong>{{invoice_number}}</strong> d'un montant de {{amount}} {{currency}} est disponible.</p>
      <p>Échéance : {{due_date}}</p>
      ${button("Voir la facture", "{{invoice_url}}")}`),
    },
    {
        key: "invoice.paid",
        label: "Paiement confirmé",
        description: "Confirmation d'encaissement.",
        subject: "Paiement reçu — facture {{invoice_number}}",
        variables: COMMON_VARS.concat(["invoice_number", "amount", "currency", "invoice_url"]),
        body: layout("Paiement confirmé", `<p>Nous avons bien reçu {{amount}} {{currency}} pour la facture <strong>{{invoice_number}}</strong>. Merci.</p>
      ${button("Télécharger la facture", "{{invoice_url}}")}`),
    },
    {
        key: "invoice.autorenew_failed",
        label: "Échec du renouvellement automatique",
        description: "Envoyé quand le prélèvement du renouvellement automatique échoue.",
        variables: COMMON_VARS.concat(["server_name", "invoice_number", "amount", "currency", "reason", "due_date", "invoice_url"]),
        subject: "Le renouvellement de {{server_name}} a échoué",
        body: layout("Renouvellement à régler", `<p>Le prélèvement automatique pour <strong>{{server_name}}</strong> n'a pas abouti : {{reason}}</p>
      <p>La facture <strong>{{invoice_number}}</strong> ({{amount}} {{currency}}) reste à régler avant le {{due_date}}. Sans paiement, le serveur sera suspendu à l'échéance.</p>
      ${button("Régler maintenant", "{{invoice_url}}")}
      <p style="font-size:13px;color:#434656;">Pense à vérifier ta carte enregistrée dans ton profil.</p>`),
    },
    {
        key: "invoice.reminder",
        label: "Rappel de facture impayée",
        description: "Relance avant suspension du serveur.",
        subject: "Facture {{invoice_number}} en attente de paiement",
        variables: COMMON_VARS.concat(["invoice_number", "amount", "currency", "due_date", "invoice_url"]),
        body: layout("Facture impayée", `<p>La facture <strong>{{invoice_number}}</strong> ({{amount}} {{currency}}) est échue depuis le {{due_date}}.</p>
      <p>Sans règlement, le serveur associé sera suspendu.</p>
      ${button("Payer maintenant", "{{invoice_url}}")}`),
    },
    {
        key: "ticket.replied",
        label: "Réponse du support",
        description: "Notifie le client d'une réponse sur son ticket.",
        subject: "Réponse à ton ticket : {{ticket_subject}}",
        variables: COMMON_VARS.concat(["ticket_subject", "ticket_url"]),
        body: layout("Nouvelle réponse", `<p>L'équipe a répondu à ton ticket <strong>{{ticket_subject}}</strong>.</p>
      ${button("Lire la réponse", "{{ticket_url}}")}`),
    },
];

// ---------------------- Catalogue par défaut (anglais) ----------------------
// Variante anglaise de CHAQUE gabarit, servie aux destinataires dont
// users.language = 'en'. Mêmes `key` et mêmes variables {{...}} que la version
// française : seuls le sujet et le corps sont traduits. L'unicité en base porte
// sur (key, locale), un même gabarit coexiste donc en 'fr' et en 'en'.

const DEFAULT_TEMPLATES_EN = [
    {
        key: "account.verify",
        label: "Account verification",
        description: "Sent at sign-up to confirm the email address. The flow is not wired up yet.",
        subject: "Confirm your email address",
        variables: COMMON_VARS.concat(["verify_url"]),
        body: layoutEn("Welcome {{client_name}}", `<p>Your PinCloud account has been created. All that's left is to confirm this address so you can deploy a server.</p>
      ${button("Confirm my address", "{{verify_url}}")}
      <p style="font-size:13px;color:#434656;">If you didn't sign up, just ignore this message.</p>`),
    },
    {
        key: "account.password_reset",
        label: "Password reset",
        description: "Reset link. No reset route exists on the application side yet.",
        subject: "Reset your password",
        variables: COMMON_VARS.concat(["reset_url", "expires_in"]),
        body: layoutEn("Forgotten password", `<p>A reset has been requested for your account.</p>
      ${button("Choose a new password", "{{reset_url}}")}
      <p style="font-size:13px;color:#434656;">This link expires in {{expires_in}}. If you take no action, your current password stays valid.</p>`),
    },
    {
        key: "account.welcome",
        label: "Welcome",
        description: "Welcome message after the account has been validated.",
        subject: "Welcome to PinCloud",
        variables: COMMON_VARS.concat(["dashboard_url"]),
        body: layoutEn("Your account is active", `<p>Hello {{client_name}}, your account is ready.</p>
      ${button("Open my client area", "{{dashboard_url}}")}`),
    },
    {
        key: "server.deployed",
        label: "Server deployed",
        description: "Sent when a server has just been provisioned.",
        subject: "Your server {{server_name}} is online",
        variables: COMMON_VARS.concat(["server_name", "server_address", "server_url"]),
        body: layoutEn("{{server_name}} is ready", `<p>Your server is deployed and running.</p>
      <p><strong>Address:</strong> {{server_address}}</p>
      ${button("Manage my server", "{{server_url}}")}`),
    },
    {
        key: "server.expiring",
        label: "Subscription expiring soon",
        description: "Reminder before a subscription expires.",
        subject: "Your server {{server_name}} is about to expire",
        variables: COMMON_VARS.concat(["server_name", "expiry_date", "renew_url"]),
        body: layoutEn("Expiry approaching", `<p>The subscription for <strong>{{server_name}}</strong> expires on {{expiry_date}}.</p>
      <p>Without renewal, the server will be suspended and then deleted.</p>
      ${button("Renew", "{{renew_url}}")}`),
    },
    {
        key: "server.suspended",
        label: "Server suspended",
        description: "Sent on suspension for non-payment or a passed expiry date.",
        subject: "Your server {{server_name}} has been suspended",
        variables: COMMON_VARS.concat(["server_name", "reason", "invoice_url"]),
        body: layoutEn("Server suspended", `<p><strong>{{server_name}}</strong> is suspended: {{reason}}</p>
      <p>Your data is kept, and the server restarts as soon as the situation is resolved.</p>
      ${button("Resolve", "{{invoice_url}}")}`),
    },
    {
        key: "server.deletion_warning",
        label: "Imminent deletion",
        description: "Final warning before the permanent destruction of an expired server.",
        subject: "Final warning: {{server_name}} will be deleted on {{deletion_date}}",
        variables: COMMON_VARS.concat(["server_name", "expiry_date", "deletion_date", "days_left", "renew_url"]),
        body: layoutEn("Deletion in {{days_left}}", `<p>The subscription for <strong>{{server_name}}</strong> expired on {{expiry_date}} and has not been renewed.</p>
      <p><strong>The server and all its data will be permanently deleted on {{deletion_date}}.</strong> You have {{days_left}} left to keep it.</p>
      <p>After that date, nothing can be restored: not the files, not the backups, not the worlds.</p>
      ${button("Renew now", "{{renew_url}}")}
      <p style="font-size:13px;color:#434656;">If you don't wish to keep this server, remember to download your files before that date.</p>`),
    },
    {
        key: "server.deleted",
        label: "Server deleted",
        description: "Sent after the permanent deletion of an expired server.",
        subject: "Your server {{server_name}} has been deleted",
        variables: COMMON_VARS.concat(["server_name", "expiry_date", "dashboard_url"]),
        body: layoutEn("Server deleted", `<p>The server <strong>{{server_name}}</strong> has been deleted: its subscription had been expired since {{expiry_date}} and was not renewed.</p>
      <p>The associated data — files, backups and configuration — has been erased and cannot be recovered.</p>
      <p>You can deploy a new server at any time from your client area.</p>
      ${button("Open my client area", "{{dashboard_url}}")}`),
    },
    {
        key: "invoice.created",
        label: "New invoice",
        description: "Sent when an invoice is issued.",
        subject: "Invoice {{invoice_number}}",
        variables: COMMON_VARS.concat(["invoice_number", "amount", "currency", "due_date", "invoice_url"]),
        body: layoutEn("New invoice", `<p>Invoice <strong>{{invoice_number}}</strong> for {{amount}} {{currency}} is available.</p>
      <p>Due date: {{due_date}}</p>
      ${button("View the invoice", "{{invoice_url}}")}`),
    },
    {
        key: "invoice.paid",
        label: "Payment confirmed",
        description: "Payment receipt confirmation.",
        subject: "Payment received — invoice {{invoice_number}}",
        variables: COMMON_VARS.concat(["invoice_number", "amount", "currency", "invoice_url"]),
        body: layoutEn("Payment confirmed", `<p>We have received {{amount}} {{currency}} for invoice <strong>{{invoice_number}}</strong>. Thank you.</p>
      ${button("Download the invoice", "{{invoice_url}}")}`),
    },
    {
        key: "invoice.autorenew_failed",
        label: "Automatic renewal failed",
        description: "Sent when the automatic renewal charge fails.",
        variables: COMMON_VARS.concat(["server_name", "invoice_number", "amount", "currency", "reason", "due_date", "invoice_url"]),
        subject: "The renewal of {{server_name}} failed",
        body: layoutEn("Renewal to settle", `<p>The automatic charge for <strong>{{server_name}}</strong> did not go through: {{reason}}</p>
      <p>Invoice <strong>{{invoice_number}}</strong> ({{amount}} {{currency}}) remains to be paid before {{due_date}}. Without payment, the server will be suspended at expiry.</p>
      ${button("Pay now", "{{invoice_url}}")}
      <p style="font-size:13px;color:#434656;">Remember to check the card saved in your profile.</p>`),
    },
    {
        key: "invoice.reminder",
        label: "Unpaid invoice reminder",
        description: "Reminder before the server is suspended.",
        subject: "Invoice {{invoice_number}} awaiting payment",
        variables: COMMON_VARS.concat(["invoice_number", "amount", "currency", "due_date", "invoice_url"]),
        body: layoutEn("Unpaid invoice", `<p>Invoice <strong>{{invoice_number}}</strong> ({{amount}} {{currency}}) has been due since {{due_date}}.</p>
      <p>Without payment, the associated server will be suspended.</p>
      ${button("Pay now", "{{invoice_url}}")}`),
    },
    {
        key: "ticket.replied",
        label: "Support reply",
        description: "Notifies the customer of a reply on their ticket.",
        subject: "Reply to your ticket: {{ticket_subject}}",
        variables: COMMON_VARS.concat(["ticket_subject", "ticket_url"]),
        body: layoutEn("New reply", `<p>The team has replied to your ticket <strong>{{ticket_subject}}</strong>.</p>
      ${button("Read the reply", "{{ticket_url}}")}`),
    },
];

// Gabarits par défaut, regroupés par langue pour l'insertion.
const DEFAULT_TEMPLATES_BY_LOCALE = { fr: DEFAULT_TEMPLATES, en: DEFAULT_TEMPLATES_EN };

// Insère les gabarits absents sans jamais écraser ceux déjà personnalisés.
// L'unicité porte sur (key, locale) : chaque gabarit est posé en 'fr' et 'en'.
async function ensureTemplates() {
    let created = 0;
    for (const [locale, templates] of Object.entries(DEFAULT_TEMPLATES_BY_LOCALE)) {
        for (const tpl of templates) {
            const result = await query(
                `INSERT INTO email_templates (key, locale, label, description, subject, body, variables)
                 VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
                 ON CONFLICT (key, locale) DO NOTHING
                 RETURNING id`,
                [tpl.key, locale, tpl.label, tpl.description, tpl.subject, tpl.body, JSON.stringify(tpl.variables)]
            );
            created += result.rowCount;
        }
    }
    return created;
}

// L'administration (/admin/emails) gère la langue de référence, le français.
// listTemplates/getTemplate/saveTemplate ciblent donc 'fr' par défaut, ce qui
// laisse cet écran strictement inchangé ; la variante 'en' vient des défauts.
async function listTemplates(locale = "fr") {
    const result = await query("SELECT * FROM email_templates WHERE locale = $1 ORDER BY key", [locale]);
    return result.rows;
}

async function getTemplate(key, locale = "fr") {
    const result = await query("SELECT * FROM email_templates WHERE key = $1 AND locale = $2", [key, locale]);
    return result.rows[0] || null;
}

async function saveTemplate(key, { label, subject, body, active }, locale = "fr") {
    const result = await query(
        `UPDATE email_templates
         SET label = COALESCE($3, label), subject = $4, body = $5, active = $6, updated_at = NOW()
         WHERE key = $1 AND locale = $2
         RETURNING *`,
        [key, locale, label || null, subject, body, active !== false]
    );
    return result.rows[0] || null;
}

// ---------------------- Rendu ----------------------

// Substitution {{variable}}, même convention que les gabarits de facture.
// Les valeurs sont échappées : un nom de client ou un sujet de ticket est du
// contenu non fiable et ne doit pas pouvoir injecter de balise dans l'e-mail.
function escapeHtml(value) {
    return String(value === undefined || value === null ? "" : value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function render(text, vars) {
    return String(text || "").replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (match, name) => {
        const value = vars ? vars[name] : undefined;
        return value === undefined ? match : escapeHtml(value);
    });
}

// ---------------------- Envoi ----------------------

function buildTransport() {
    if (!isConfigured()) throw new Error("SMTP non configuré.");
    return nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: config.user ? { user: config.user, pass: config.password } : undefined,
        // Sans plafond, un serveur SMTP muet bloquerait la requête HTTP appelante.
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 20000,
    });
}

async function sendRaw({ to, subject, html }) {
    await ensureConfig();
    const transport = buildTransport();
    return transport.sendMail({
        from: `"${config.fromName}" <${config.fromEmail}>`,
        to,
        subject,
        html,
    });
}

// Langue effective d'un destinataire :
//   1. locale explicite passée par l'appelant, si supportée ;
//   2. sinon users.language de l'adresse `to` ;
//   3. sinon 'fr'.
// La lecture en base ne doit jamais faire échouer un envoi : toute erreur
// retombe silencieusement sur le français.
async function resolveRecipientLocale(to, explicit) {
    if (explicit === "fr" || explicit === "en") return explicit;
    if (!to) return "fr";
    try {
        const result = await query(
            "SELECT language FROM users WHERE lower(email) = lower($1) LIMIT 1",
            [String(to)]
        );
        return result.rows[0] && result.rows[0].language === "en" ? "en" : "fr";
    } catch (err) {
        console.warn(`[Mail] Langue du destinataire illisible pour ${to}, repli sur 'fr' :`, err.message);
        return "fr";
    }
}

// Envoi d'un gabarit. Refuse tant que MAIL_ENABLED n'est pas activé : c'est le
// verrou qui garde la fonctionnalité dormante en attendant le branchement des
// flux applicatifs.
//
// La langue est déduite du destinataire (users.language) ou forcée via le
// paramètre `locale`. Le gabarit (key, locale) est choisi, avec repli sur 'fr'
// si l'anglais manque. Les appelants existants ne passent pas de locale : ils
// bénéficient automatiquement de la bonne langue selon le compte destinataire.
async function sendTemplate(key, to, vars = {}, locale) {
    await ensureConfig();
    if (!config.enabled) {
        console.log(`[Mail] Envoi désactivé (MAIL_ENABLED), gabarit « ${key} » non envoyé à ${to}.`);
        return { sent: false, reason: "disabled" };
    }
    if (!isConfigured()) {
        console.warn(`[Mail] SMTP non configuré, gabarit « ${key} » non envoyé.`);
        return { sent: false, reason: "not_configured" };
    }

    const resolved = await resolveRecipientLocale(to, locale);
    // Repli sur le français si la variante demandée n'existe pas en base.
    const template = (await getTemplate(key, resolved)) || (resolved !== "fr" ? await getTemplate(key, "fr") : null);
    if (!template) {
        console.warn(`[Mail] Gabarit « ${key} » introuvable.`);
        return { sent: false, reason: "unknown_template" };
    }
    if (!template.active) {
        return { sent: false, reason: "template_disabled" };
    }

    await sendRaw({
        to,
        subject: render(template.subject, vars),
        html: render(template.body, vars),
    });
    return { sent: true };
}

// Envoi de contrôle depuis /admin/settings. Volontairement indépendant de
// MAIL_ENABLED : il sert justement à valider la configuration avant d'activer.
async function sendTest(to) {
    await ensureConfig();
    if (!isConfigured()) throw new Error("Renseigne au moins l'hôte SMTP et l'adresse d'expédition.");
    await sendRaw({
        to,
        subject: "Test de configuration SMTP — PinCloud",
        html: layout("Configuration SMTP validée", `<p>Si tu lis ce message, l'envoi d'e-mails fonctionne.</p>
      <p style="font-size:13px;color:#434656;">Les e-mails transactionnels restent désactivés tant que « Envoi activé » n'est pas coché dans les paramètres.</p>`),
    });
    return true;
}

module.exports = {
    SETTING_KEYS,
    DEFAULT_TEMPLATES,
    DEFAULT_TEMPLATES_EN,
    resolveRecipientLocale,
    refreshConfig,
    ensureConfig,
    isConfigured,
    isEnabled,
    getConfigSummary,
    ensureTemplates,
    listTemplates,
    getTemplate,
    saveTemplate,
    render,
    sendTemplate,
    sendTest,
};
