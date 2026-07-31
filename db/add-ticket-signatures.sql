-- Signatures de l'équipe support.
--
-- users.support_signature : la signature courante d'un membre de l'équipe,
-- qu'il modifie depuis son profil.
--
-- ticket_messages.signature : la COPIE de cette signature au moment de l'envoi.
-- On la fige volontairement : si un membre change sa signature (nouveau poste,
-- nouveau numéro), les messages déjà envoyés doivent continuer à afficher ce
-- que le client a réellement reçu. Une jointure sur users.support_signature
-- réécrirait l'historique à chaque modification.
--
-- Additif et idempotent : rejoué à chaque démarrage.

ALTER TABLE users ADD COLUMN IF NOT EXISTS support_signature TEXT;
ALTER TABLE ticket_messages ADD COLUMN IF NOT EXISTS signature TEXT;

-- La conversation est toujours lue par ticket, triée chronologiquement.
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket_created
    ON ticket_messages(ticket_id, created_at);

-- Les listes trient par date de mise à jour, filtrées par statut.
CREATE INDEX IF NOT EXISTS idx_tickets_status_updated
    ON tickets(status, updated_at DESC);
