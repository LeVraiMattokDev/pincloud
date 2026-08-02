-- Doublon des caractéristiques d'offre sur la page d'accueil.
--
-- La fiche d'offre affiche d'un côté une grille de specs chiffrées (vCPU, RAM,
-- stockage, tirées des colonnes vcpu/ram_gb/storage_gb) et de l'autre la liste
-- `features`. Or `features` REPÉTAIT ces mêmes specs (« 2 vCPU », « 4 Go RAM »,
-- « 80 Go NVMe »…) en plus du vrai différenciateur (« Protection DDoS »,
-- « Accès root »…). Résultat : chaque offre montrait deux fois la même chose.
--
-- On retire de `features` les entrées qui ne font que redire une spec, pour ne
-- garder que ce qui distingue vraiment l'offre. Idempotent : seules les lignes
-- qui contiennent encore une spec sont retouchées.
UPDATE offers
SET features = (
    SELECT COALESCE(jsonb_agg(elem), '[]'::jsonb)
    FROM jsonb_array_elements_text(features) AS elem
    WHERE elem !~* '(vCPU|Go\s*RAM|Go\s*NVMe|Go\s*SSD|Go\s*Stockage|Go\s*disque)'
)
WHERE features::text ~* '(vCPU|Go\s*RAM|Go\s*NVMe|Go\s*SSD|Go\s*Stockage|Go\s*disque)';
