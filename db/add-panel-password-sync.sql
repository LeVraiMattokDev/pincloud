-- Migration : suivi de l'alignement du mot de passe du compte panel.
-- Appliquée automatiquement au démarrage (lib/migrate.js).
-- Rejouable à la main : node db/run-sql.js db/add-panel-password-sync.sql
--
-- Additive et idempotente : rejouée à chaque démarrage sans effet de bord.
--
-- CONTEXTE
-- Le SFTP authentifie avec le mot de passe du compte du client sur le panel de
-- jeu. Ce compte était créé au premier déploiement avec un mot de passe
-- ALÉATOIRE que personne ne lui a jamais communiqué : aucun client ne pouvait
-- se connecter en SFTP. On aligne désormais ce mot de passe sur celui de son
-- compte PinCloud (lib/panelpassword.js), à l'instant où il le saisit.
--
-- Cette colonne ne fait QUE tracer : elle dit quels comptes sont déjà passés
-- par cet alignement. On ne peut pas le déduire des hash — comparer deux
-- empreintes bcrypt ne dit pas si elles couvrent le même mot de passe — et la
-- réparation elle-même ne peut pas se faire ici : le mot de passe en clair
-- n'existe nulle part en base, seulement au moment où le client le tape.

-- Verrou : deux instances qui démarrent en même temps (déploiement progressif)
-- ne jouent pas la migration en parallèle.
SELECT pg_advisory_xact_lock(874211);

-- NULL = jamais aligné. Les comptes existants partent donc tous de NULL, ce qui
-- est exact : leur mot de passe panel est l'aléatoire jamais communiqué.
ALTER TABLE users ADD COLUMN IF NOT EXISTS panel_password_synced_at TIMESTAMP;
