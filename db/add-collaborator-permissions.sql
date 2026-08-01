-- Permissions granulaires des collaborateurs.
--
-- Jusqu'ici un collaborateur avait tout ou rien : dès qu'il était ajouté, il
-- pouvait piloter la console, gérer les fichiers, les sauvegardes, les bases de
-- données et les tâches planifiées. L'admin exigeant de la campagne voulait
-- pouvoir accorder un sous-ensemble (p. ex. « console seulement »).
--
-- Quatre drapeaux, correspondant aux domaines qu'un collaborateur pouvait DÉJÀ
-- atteindre avant cette migration : console/alimentation, fichiers/SFTP,
-- sauvegardes (création, restauration, téléchargement) et tâches planifiées.
--
-- Volontairement PAS de drapeau « bases de données » ni « suppression de
-- sauvegarde » : ces actions étaient déjà réservées au propriétaire
-- (ownerOnly), elles le restent. Un drapeau à DEFAULT true les aurait ouvertes
-- d'un coup à tous les collaborateurs existants — une régression de sécurité.
--
-- Restent aussi hors de portée quoi qu'il arrive : facturation, renouvellement,
-- changement de gamme, réinstallation, résiliation, gestion des collaborateurs.
--
-- DEFAULT true : les collaborateurs déjà en place gardent exactement l'accès
-- qu'ils avaient avant cette migration. On ne retire de droit à personne
-- silencieusement.
ALTER TABLE server_collaborators
    ADD COLUMN IF NOT EXISTS perm_console   BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS perm_files     BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS perm_backups   BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS perm_schedules BOOLEAN NOT NULL DEFAULT true;
