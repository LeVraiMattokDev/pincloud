-- Migration : langue des gabarits d'e-mail (internationalisation FR / EN).
-- Appliquée automatiquement au démarrage (lib/migrate.js).
-- Rejouable à la main : node db/run-sql.js db/add-email-template-locale.sql
--
-- Additive et idempotente : rejouée à chaque démarrage sans effet de bord.
-- Elle PRÉSERVE les gabarits déjà personnalisés en base : on ne fait qu'ajouter
-- une colonne et déplacer l'unicité de (key) vers (key, locale). Les insertions
-- des variantes EN sont faites par lib/mailer.js en ON CONFLICT DO NOTHING.

-- Verrou : deux instances qui démarrent en même temps ne jouent pas la
-- migration en parallèle.
SELECT pg_advisory_xact_lock(874311);

-- Langue du gabarit. Défaut 'fr' : les gabarits existants (tous français)
-- deviennent la variante française, aucun contenu n'est perdu.
ALTER TABLE email_templates ADD COLUMN IF NOT EXISTS locale VARCHAR(2) NOT NULL DEFAULT 'fr';

-- L'unicité mono-colonne empêcherait un même `key` d'exister en deux langues.
-- On retire l'ancienne contrainte auto-nommée (bases créées avant la locale) ;
-- sur une base fraîche, le CREATE TABLE ne l'a jamais posée (IF EXISTS = no-op).
ALTER TABLE email_templates DROP CONSTRAINT IF EXISTS email_templates_key_key;

-- Nouvelle unicité composite (key, locale). Idempotent : une base fraîche l'a
-- déjà posée en ligne via le CREATE TABLE (nom auto identique), on ne recrée pas.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'email_templates_key_locale_key'
    ) THEN
        ALTER TABLE email_templates
            ADD CONSTRAINT email_templates_key_locale_key UNIQUE (key, locale);
    END IF;
END $$;

-- Contrainte de domaine sur la langue, ajoutée de façon idempotente.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'email_templates_locale_check'
    ) THEN
        ALTER TABLE email_templates
            ADD CONSTRAINT email_templates_locale_check CHECK (locale IN ('fr', 'en'));
    END IF;
END $$;
