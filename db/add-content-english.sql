-- Version anglaise des blocs de contenu éditables.
--
-- Le contenu du site (accroches, descriptions d'offres, textes d'accueil) est
-- modifiable depuis /admin/content. Jusqu'ici il n'existait qu'en français :
-- un visiteur en anglais lisait ces textes en français, et rien ne permettait
-- de les traduire sans toucher au code.
--
-- Choix : une colonne à côté, pas une seconde ligne par langue.
--  - `value` reste la version FRANÇAISE et la source de vérité : tout le code
--    existant qui lit `value` continue de fonctionner sans changement.
--  - `value_en` est FACULTATIF (NULL = pas encore traduit). Le rendu retombe
--    alors sur le français, comme le fait déjà t() pour les gabarits : un bloc
--    non traduit s'affiche en français plutôt que vide.
-- Une seconde ligne par langue aurait dupliqué `label`/`type` et cassé la
-- contrainte d'unicité sur `key`, sur laquelle s'appuie le seed.
ALTER TABLE content_blocks
    ADD COLUMN IF NOT EXISTS value_en TEXT;
