-- Ressources propres à un serveur, indépendantes de son offre.
--
-- Jusqu'ici les ressources (RAM, CPU, disque, swap, IO, bases, sauvegardes,
-- allocations) n'existaient que sur l'offre (table offers) et n'étaient
-- poussées vers Pterodactyl qu'au déploiement. Un administrateur ne pouvait
-- donc pas ajuster un serveur au cas par cas sans toucher à l'offre entière,
-- ni relire les ressources réelles quand le panel est injoignable.
--
-- Ces colonnes portent les valeurs propres au serveur : renseignées lors d'un
-- réglage manuel depuis le panel admin, poussées vers Pterodactyl, et servant
-- de source d'affichage même hors ligne.
--
-- NULL = valeur héritée de l'offre (serveurs créés avant cette migration, ou
-- jamais réglés à la main) : l'affichage retombe alors sur les colonnes de
-- l'offre via COALESCE. Nullable et additif : sans effet sur l'existant.

ALTER TABLE servers ADD COLUMN IF NOT EXISTS memory_mb INTEGER;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS cpu_limit INTEGER;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS disk_mb INTEGER;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS swap_mb INTEGER;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS io INTEGER;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS databases INTEGER;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS backups INTEGER;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS allocations INTEGER;
