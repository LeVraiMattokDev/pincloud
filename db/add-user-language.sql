-- Migration : langue préférée de l'utilisateur (internationalisation FR / EN).
-- Appliquée automatiquement au démarrage (lib/migrate.js).
-- Rejouable à la main : node db/run-sql.js db/add-user-language.sql
--
-- Additive et idempotente : rejouée à chaque démarrage sans effet de bord.

-- Verrou : deux instances qui démarrent en même temps (déploiement progressif)
-- ne jouent pas la migration en parallèle.
SELECT pg_advisory_xact_lock(874210);

-- Langue de l'interface. Défaut 'fr' pour tous les comptes existants : la
-- plateforme était intégralement en français, personne n'est dépaysé.
ALTER TABLE users ADD COLUMN IF NOT EXISTS language VARCHAR(2) NOT NULL DEFAULT 'fr';

-- Contrainte de domaine, ajoutée de façon idempotente. Un simple ADD CONSTRAINT
-- échouerait au deuxième démarrage (la contrainte existe déjà) : on la protège
-- par un test d'existence sur pg_constraint. La route applicative valide déjà
-- 'fr'/'en', cette contrainte est la ceinture qui double la bretelle côté base.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'users_language_check'
    ) THEN
        ALTER TABLE users ADD CONSTRAINT users_language_check CHECK (language IN ('fr', 'en'));
    END IF;
END $$;

-- Filet de sécurité pour les comptes de démonstration (admin@pincloud.ch,
-- client@demo.ch, staff@demo.ch). Depuis que la vérification d'adresse est
-- OBLIGATOIRE à l'inscription, un compte dont email_verified_at est NULL ne
-- peut plus se connecter. Le seed (db/seed.js) crée ces comptes SANS renseigner
-- email_verified_at : sur une base fraîchement seedée après cette migration, le
-- client de démo se retrouverait bloqué. On les marque donc vérifiés s'ils ne
-- le sont pas encore (COALESCE : on ne touche jamais une valeur déjà posée).
-- Ne concerne que ces trois adresses connues, jamais un vrai client.
UPDATE users
   SET email_verified_at = COALESCE(email_verified_at, NOW())
 WHERE email IN ('admin@pincloud.ch', 'client@demo.ch', 'staff@demo.ch');
