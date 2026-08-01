-- Notification de déploiement différée.
--
-- L'e-mail « ton serveur est en ligne » partait immédiatement après la
-- création, avec l'adresse telle qu'elle était connue à cet instant. Quand le
-- panel n'avait pas encore attribué d'allocation, le client recevait
-- « Adresse : en cours d'attribution » — un message inutile, et jamais suivi
-- d'un second e-mail avec la vraie adresse.
--
-- Cette colonne permet de n'envoyer qu'une fois l'adresse connue, et de ne
-- l'envoyer qu'une seule fois.
--
-- Additif et idempotent : rejoué à chaque démarrage.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS deployment_notified_at TIMESTAMP NULL;

-- Les serveurs déjà déployés avant cette migration ont reçu leur e-mail :
-- on les marque comme notifiés pour ne pas leur en renvoyer un.
UPDATE servers SET deployment_notified_at = COALESCE(created_at, NOW())
 WHERE deployment_notified_at IS NULL;

-- La passe cherche les serveurs en attente de notification ou d'adresse.
CREATE INDEX IF NOT EXISTS idx_servers_awaiting_address
    ON servers(created_at)
    WHERE deployment_notified_at IS NULL OR ip_address IS NULL;
