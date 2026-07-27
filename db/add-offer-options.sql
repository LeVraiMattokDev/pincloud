-- Migration : options supplémentaires par offre + durée de facturation des serveurs
-- À appliquer sur une base existante avec : node db/run-sql.js db/add-offer-options.sql

CREATE TABLE IF NOT EXISTS offer_options (
    id SERIAL PRIMARY KEY,
    offer_id INTEGER NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    price DECIMAL(10,2) NOT NULL DEFAULT 0,
    type VARCHAR(20) NOT NULL DEFAULT 'addon',
    active BOOLEAN NOT NULL DEFAULT true,
    order_index INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_offer_options_offer ON offer_options(offer_id);
CREATE INDEX IF NOT EXISTS idx_offer_options_active ON offer_options(active);

ALTER TABLE servers
    ADD COLUMN IF NOT EXISTS months INTEGER NOT NULL DEFAULT 1;
