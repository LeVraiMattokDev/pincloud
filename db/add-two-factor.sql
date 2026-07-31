-- Double authentification (TOTP).
--
-- Un compte PinCloud donne accès aux fichiers du serveur, aux identifiants
-- SFTP et à la facturation. Le mot de passe seul en était la seule protection.
--
-- Le secret TOTP n'est PAS stocké en clair : il est chiffré (AES-256-GCM) avec
-- une clé dérivée de SESSION_SECRET. Sans ça, une fuite de la base suffirait à
-- générer les codes de tous les comptes — la double authentification ne
-- protégerait plus rien précisément dans le scénario où elle sert.
--
-- Additif et idempotent : rejoué à chaque démarrage.

ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_confirmed_at TIMESTAMP NULL;

-- Codes de secours : seule issue quand le téléphone est perdu. Stockés hashés
-- comme des mots de passe — les afficher à nouveau n'a pas de sens, on en
-- régénère un jeu.
CREATE TABLE IF NOT EXISTS user_recovery_codes (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash VARCHAR(64) NOT NULL,
    used_at TIMESTAMP NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recovery_codes_user ON user_recovery_codes(user_id) WHERE used_at IS NULL;
-- Un même code ne peut pas exister deux fois pour un compte.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_recovery_code ON user_recovery_codes(user_id, code_hash);
