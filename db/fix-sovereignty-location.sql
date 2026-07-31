-- Corrige la localisation annoncée sur la page d'accueil.
--
-- Ce texte est un bloc CMS : il vit dans content_blocks et écrase la valeur de
-- repli du template. Corriger le code ou le seed ne suffit donc pas, la valeur
-- enregistrée continue de s'afficher.
--
-- Les UPDATE sont conditionnés à l'ancienne valeur exacte : si la formulation a
-- déjà été retouchée depuis /admin/content, elle est laissée intacte. La
-- migration est rejouée à chaque démarrage, elle doit rester sans effet une fois
-- appliquée.

SELECT pg_advisory_xact_lock(874103);

UPDATE content_blocks
SET value = 'Nœuds en Valais',
    updated_at = NOW()
WHERE key = 'home.sovereignty.1.title'
  AND value = 'Nœuds en Suisse';

UPDATE content_blocks
SET value = 'Nos serveurs sont à Sierre, en Valais. Tes fichiers de jeu et tes sauvegardes ne sortent pas du territoire.',
    updated_at = NOW()
WHERE key = 'home.sovereignty.1.description'
  AND value LIKE '%Zurich et Genève%';
