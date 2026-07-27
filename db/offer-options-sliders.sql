-- Migration : les options supplémentaires deviennent des sliders (min/max/step)
-- avec un prix par unité, au lieu d'une valeur fixe à cocher.
-- À appliquer sur une base existante avec : node db/run-sql.js db/offer-options-sliders.sql

ALTER TABLE offer_options
    ADD COLUMN IF NOT EXISTS min_value INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS max_value INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS step_value INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS price_per_unit DECIMAL(10,2) NOT NULL DEFAULT 0;

-- L'ancienne valeur fixe devient le maximum du slider, l'ancien prix le prix par unité
UPDATE offer_options
    SET max_value = resource_value
    WHERE max_value = 0 AND resource_value > 0;

UPDATE offer_options
    SET price_per_unit = price
    WHERE price_per_unit = 0 AND price > 0;

ALTER TABLE offer_options DROP COLUMN IF EXISTS resource_value;
