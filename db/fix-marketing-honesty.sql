-- Aligne deux affirmations marketing sur la réalité.
--
-- Ces textes vivent dans content_blocks (éditables en admin), pas dans le
-- code : corriger db/seed.js ne change rien sur une base déjà remplie. On met
-- donc à jour la valeur en base — mais UNIQUEMENT si elle porte encore le texte
-- d'origine, pour ne jamais écraser une reformulation faite par l'équipe.
--
-- 1. « des centaines de communautés » : factuellement faux au lancement. On
--    retire le nombre plutôt que d'inventer un chiffre.
UPDATE content_blocks
SET value = 'Rejoins les communautés suisses qui hébergent leurs serveurs chez PinCloud.'
WHERE key = 'home.cta.description'
  AND value = 'Rejoins des centaines de communautés suisses qui font confiance à PinCloud pour leur hébergement.';

-- 2. « une équipe disponible 7j/7 » : promesse de disponibilité intenable pour
--    une petite structure, et un prospect l'a relevée comme « trop beau ». On
--    garde les arguments vrais (humain, en français, en Suisse, sans
--    sous-traitance) sans promettre une permanence.
UPDATE content_blocks
SET value = 'Un support humain en français, basé en Suisse — pas de robot, pas de sous-traitance.'
WHERE key = 'home.features.4.description'
  AND value = 'Une équipe basée en Suisse, disponible 7j/7.';
