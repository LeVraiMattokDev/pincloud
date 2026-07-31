-- Migration : vérification de l'adresse e-mail à l'inscription.
-- Appliquée automatiquement au démarrage (lib/migrate.js).
-- Rejouable à la main : node db/run-sql.js db/add-email-verification.sql

-- Verrou : deux instances qui démarrent en même temps (déploiement progressif)
-- ne peuvent pas jouer la migration en parallèle.
SELECT pg_advisory_xact_lock(874105);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'users' AND column_name = 'email_verified_at'
    ) THEN
        ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMP NULL;

        -- NE VERROUILLE PERSONNE : tous les comptes qui existaient avant
        -- l'arrivée de la vérification sont marqués comme déjà vérifiés. Sans
        -- ce backfill, la mise en production mettrait dehors 100 % des clients
        -- du jour au lendemain.
        --
        -- Le backfill est volontairement enfermé dans la création de colonne :
        -- rejoué à chaque démarrage (la migration l'est), un UPDATE
        -- inconditionnel « WHERE email_verified_at IS NULL » validerait aussi
        -- les inscriptions en attente de confirmation — le premier
        -- redémarrage venu viderait la fonctionnalité de son sens.
        UPDATE users SET email_verified_at = NOW() WHERE email_verified_at IS NULL;
    END IF;
END $$;

-- Filet de sécurité si la colonne a été retirée à la main entre-temps.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMP NULL;

-- Jetons de vérification.
-- On ne stocke que le SHA-256 du jeton : une fuite de la base (dump, sauvegarde,
-- injection SQL en lecture) ne permet pas de rejouer les liens envoyés par
-- e-mail, exactement comme on ne stocke pas un mot de passe en clair.
CREATE TABLE IF NOT EXISTS email_verification_tokens (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user ON email_verification_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_expires ON email_verification_tokens(expires_at);
