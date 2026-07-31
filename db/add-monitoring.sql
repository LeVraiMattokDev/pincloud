-- Supervision : journal des erreurs applicatives et incidents publics.
--
-- Additif et idempotent : rejoué à chaque démarrage.

-- --- Journal des erreurs -----------------------------------------------------
-- Les erreurs partaient dans la sortie de pm2 et disparaissaient à la rotation
-- des logs. Impossible de savoir si une erreur est isolée ou si elle se répète
-- depuis trois jours.
--
-- fingerprint : empreinte stable d'une erreur (message normalisé + route), qui
-- permet de regrouper N occurrences en une ligne au lieu d'en écrire N.
CREATE TABLE IF NOT EXISTS app_errors (
    id SERIAL PRIMARY KEY,
    fingerprint VARCHAR(64) NOT NULL UNIQUE,
    message TEXT NOT NULL,
    stack TEXT,
    method VARCHAR(10),
    path TEXT,
    status INTEGER,
    occurrences INTEGER NOT NULL DEFAULT 1,
    first_seen_at TIMESTAMP NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMP NOT NULL DEFAULT NOW(),
    -- Marquée comme traitée par un admin : sort de la liste par défaut sans
    -- être supprimée, pour qu'une réapparition soit visible.
    resolved_at TIMESTAMP NULL,
    last_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_app_errors_last_seen ON app_errors(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_errors_unresolved ON app_errors(last_seen_at DESC) WHERE resolved_at IS NULL;

-- --- Relevés de disponibilité ------------------------------------------------
-- Une ligne par composant et par passe de sonde. Alimente la page publique
-- /status et permet d'afficher un historique plutôt qu'un instantané.
CREATE TABLE IF NOT EXISTS health_checks (
    id SERIAL PRIMARY KEY,
    component VARCHAR(50) NOT NULL,
    status VARCHAR(20) NOT NULL CHECK (status IN ('up', 'degraded', 'down', 'unknown')),
    latency_ms INTEGER,
    detail TEXT,
    checked_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_health_component_time ON health_checks(component, checked_at DESC);

-- --- Incidents annoncés ------------------------------------------------------
-- Saisis à la main par l'équipe : maintenance planifiée, panne en cours. La
-- sonde dit ce qui est cassé, l'incident dit ce qu'on en fait.
CREATE TABLE IF NOT EXISTS status_incidents (
    id SERIAL PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    body TEXT,
    severity VARCHAR(20) NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'maintenance', 'degraded', 'outage')),
    started_at TIMESTAMP NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMP NULL,
    created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_status_incidents_started ON status_incidents(started_at DESC);
