-- Migration : les options supplémentaires deviennent des ressources additionnelles
-- (RAM, stockage, CPU, backups) qui s'ajoutent aux ressources de base de l'offre.
-- À appliquer sur une base existante avec : node db/run-sql.js db/add-offer-options-resources.sql

ALTER TABLE offer_options
    ADD COLUMN IF NOT EXISTS resource_type VARCHAR(20) NOT NULL DEFAULT 'addon',
    ADD COLUMN IF NOT EXISTS resource_value INTEGER NOT NULL DEFAULT 0;

-- Les anciennes options de type 'backup' deviennent des ressources de type 'backup'
UPDATE offer_options
    SET resource_type = 'backup'
    WHERE type = 'backup' AND resource_type = 'addon';
