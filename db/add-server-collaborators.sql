-- Migration : collaboration sur un serveur
--
-- Le propriétaire d'un serveur peut en partager l'exploitation (console,
-- actions power, fichiers, sauvegardes) avec d'autres comptes PinCloud.
-- La facturation, le renouvellement, le changement d'egg, la suppression et la
-- gestion des collaborateurs restent réservés au propriétaire (servers.user_id).
--
-- Additive et idempotente : rejouée à chaque démarrage (lib/migrate.js).
-- Rejouable à la main : node db/run-sql.js db/add-server-collaborators.sql

-- Verrou : deux instances qui démarrent en même temps (déploiement progressif)
-- ne peuvent pas jouer la migration en parallèle.
SELECT pg_advisory_xact_lock(874102);

CREATE TABLE IF NOT EXISTS server_collaborators (
    id SERIAL PRIMARY KEY,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    -- Un même compte ne peut être invité qu'une fois sur un serveur donné :
    -- la contrainte évite les doublons sans passer par un SELECT préalable.
    UNIQUE (server_id, user_id)
);

-- Listage des serveurs partagés avec un utilisateur (tableau de bord).
CREATE INDEX IF NOT EXISTS idx_server_collaborators_user ON server_collaborators(user_id);

-- Listage des collaborateurs d'un serveur (page de gestion) et cascade de
-- suppression quand le serveur disparaît.
CREATE INDEX IF NOT EXISTS idx_server_collaborators_server ON server_collaborators(server_id);
