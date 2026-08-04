const fs = require("fs");
const path = require("path");
const { query } = require("../config/database");

// Migrations de schéma appliquées au démarrage du serveur.
//
// Uniquement des fichiers ADDITIFS et IDEMPOTENTS (ADD COLUMN IF NOT EXISTS,
// CREATE INDEX IF NOT EXISTS...) : ils sont rejoués à chaque démarrage.
// N'ajoute jamais db/init.sql ici, il commence par des DROP TABLE.
const MIGRATIONS = [
    "add-server-expiry.sql",
    "add-server-collaborators.sql",
    "fix-sovereignty-location.sql",
    "add-email-templates.sql",
    // Langue des gabarits d'e-mail : colonne locale + unicité (key, locale).
    // Doit précéder add-deletion-emails.sql, qui insère avec ON CONFLICT
    // (key, locale) — la colonne et l'unicité composite doivent déjà exister.
    "add-email-template-locale.sql",
    "add-email-verification.sql",
    "add-password-reset.sql",
    "add-ticket-signatures.sql",
    "add-referral-credits.sql",
    // Anti-rejeu des webhooks Stripe. Ce fichier existait depuis l'audit mais
    // devait être lancé à la main : tant que la table manquait,
    // claimStripeEvent() se contentait d'un avertissement et laissait passer
    // l'événement. Un webhook rejoué pouvait donc déclencher un double
    // déploiement ou un double crédit. Enregistré ici, l'oubli n'est plus
    // possible.
    "add-stripe-event-idempotency.sql",
    "add-monitoring.sql",
    "add-auto-renewal.sql",
    "add-two-factor.sql",
    // Compteur de numérotation par journée. Le suffixe des numéros de facture
    // était dérivé d'un COUNT(*) sur une colonne UNIQUE : collisions sous
    // concurrence, et blocage total de la facturation jusqu'à minuit dès qu'une
    // facture du jour était supprimée.
    "fix-invoice-numbering.sql",
    // Adresse de connexion et notification de déploiement différée.
    "add-deployment-notification.sql",
    // Avertissement avant suppression définitive, puis confirmation. Un serveur
    // était détruit avec toutes ses données sans le moindre e-mail.
    "add-deletion-emails.sql",
    // Changement de gamme en cours d'abonnement.
    "add-offer-change.sql",
    // Retrait de la TVA des factures : PinStudio n'est pas assujettie. Purge la
    // copie du template stockée en base, qui masquait la correction du code.
    "fix-invoice-vat.sql",
    // Devise : le défaut de colonne était resté à CHF sur les bases créées
    // avant le passage à l'EUR, et le formulaire d'offre ne l'écrit pas.
    "fix-currency-consistency.sql",
    // Honnêteté marketing : retire un compte faux et une promesse 7j/7.
    "fix-marketing-honesty.sql",
    // Journal d'activité des actions conséquentes sur un serveur.
    "add-activity-log.sql",
    // Permissions granulaires des collaborateurs.
    "add-collaborator-permissions.sql",
    // Jetons d'API personnels.
    "add-api-tokens.sql",
    // Ressources propres au serveur : réglage manuel des limites (RAM, CPU,
    // disque…) depuis le panel admin, indépendamment de l'offre.
    "add-server-resources.sql",
    // Langue préférée (internationalisation FR / EN). Ajoute users.language et
    // sécurise la vérification des comptes de démonstration.
    "add-user-language.sql",
    // Caractéristiques d'offre : retire les specs déjà affichées dans la grille
    // (elles apparaissaient deux fois sur la page d'accueil).
    "fix-offer-features-duplication.sql",
    // Version anglaise des blocs de contenu éditables.
    "add-content-english.sql",
    // Suivi de l'alignement du mot de passe du compte panel sur celui du compte
    // PinCloud : sans lui, le SFTP n'a jamais eu de mot de passe utilisable.
    "add-panel-password-sync.sql",
];

async function runMigrations() {
    for (const file of MIGRATIONS) {
        const sql = fs.readFileSync(path.join(__dirname, "..", "db", file), "utf-8");
        await query(sql);
    }
    return MIGRATIONS.length;
}

module.exports = { runMigrations, MIGRATIONS };
