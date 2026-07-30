-- Idempotence des webhooks Stripe
-- Empêche qu'un même événement Stripe (rejeu réseau, nouvelle tentative de
-- Stripe, ou rejeu malveillant d'une requête signée capturée) soit traité
-- deux fois : la clé primaire sur event.id garantit l'unicité.
--
-- À appliquer avec :  node db/run-sql.js db/add-stripe-event-idempotency.sql

CREATE TABLE IF NOT EXISTS stripe_events (
    id VARCHAR(255) PRIMARY KEY,
    type VARCHAR(100) NOT NULL DEFAULT '',
    received_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stripe_events_received ON stripe_events(received_at);
