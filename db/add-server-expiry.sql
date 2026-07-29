-- Migration : gestion de la durée des serveurs (échéance d'abonnement)
-- À appliquer sur une base existante avec : node db/run-sql.js db/add-server-expiry.sql

ALTER TABLE servers
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_servers_expires_at ON servers(expires_at);

-- Backfill des serveurs existants : échéance = date de création + durée payée.
-- On garde au minimum 7 jours à partir de maintenant pour qu'aucun serveur déjà
-- en place ne soit suspendu ou supprimé dès l'application de la migration.
UPDATE servers
SET expires_at = GREATEST(
        created_at + make_interval(months => COALESCE(months, 1)),
        NOW() + INTERVAL '7 days'
    )
WHERE expires_at IS NULL;
