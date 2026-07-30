-- Migration : gestion de la durée des serveurs (échéance d'abonnement)
-- Appliquée automatiquement au démarrage (lib/migrate.js).
-- Rejouable à la main : node db/run-sql.js db/add-server-expiry.sql

-- Verrou : deux instances qui démarrent en même temps (déploiement progressif)
-- ne peuvent pas jouer la migration en parallèle.
SELECT pg_advisory_xact_lock(874101);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'servers' AND column_name = 'expires_at'
    ) THEN
        ALTER TABLE servers ADD COLUMN expires_at TIMESTAMP;

        -- Backfill des serveurs existants, uniquement au moment où la colonne est
        -- créée : échéance = date de création + durée payée, avec un plancher de
        -- 7 jours pour qu'aucun serveur déjà en place ne soit suspendu ou supprimé
        -- dès l'application de la migration.
        -- Volontairement limité à ce moment : rejouer ce backfill redonnerait une
        -- échéance aux serveurs dont un admin l'a justement retirée.
        UPDATE servers
        SET expires_at = GREATEST(
                created_at + make_interval(months => COALESCE(months, 1)),
                NOW() + INTERVAL '7 days'
            );
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_servers_expires_at ON servers(expires_at);
