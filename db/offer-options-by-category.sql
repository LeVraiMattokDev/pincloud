-- Migration : les options supplémentaires s'appliquent aux catégories et non
-- plus aux offres individuelles. Toutes les offres d'une même catégorie
-- partagent donc les mêmes options (sliders de ressources).
-- À appliquer sur une base existante avec : node db/run-sql.js db/offer-options-by-category.sql

ALTER TABLE offer_options
    ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE;

-- Les options existantes sont rattachées à la catégorie de leur offre.
-- Note : si plusieurs offres d'une même catégorie avaient chacune leurs
-- options, toutes les lignes sont conservées (doublons possibles à nettoyer
-- depuis /admin/options).
UPDATE offer_options oo
    SET category_id = o.category_id
    FROM offers o
    WHERE oo.offer_id = o.id AND oo.category_id IS NULL;

-- Sécurité : aucune option ne doit rester sans catégorie
DELETE FROM offer_options WHERE category_id IS NULL;

ALTER TABLE offer_options
    ALTER COLUMN category_id SET NOT NULL;

ALTER TABLE offer_options DROP CONSTRAINT IF EXISTS offer_options_offer_id_fkey;
ALTER TABLE offer_options DROP COLUMN IF EXISTS offer_id;

DROP INDEX IF EXISTS idx_offer_options_offer;
CREATE INDEX IF NOT EXISTS idx_offer_options_category ON offer_options(category_id);
