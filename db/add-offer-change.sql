-- Changement d'offre en cours d'abonnement (montée et descente en gamme).
--
-- Jusqu'ici un client dont la communauté grandissait devait ouvrir un ticket
-- pour passer à une offre supérieure. C'est le moment où il est le plus
-- disposé à payer davantage, et le support se trouvait sur le chemin.
--
-- Pourquoi une table plutôt qu'une colonne sur `servers` :
--
-- 1. Application « exactement une fois ». La facture de montée en gamme peut
--    être confirmée deux fois (page /success ET webhook Stripe). La colonne
--    `status` est réclamée atomiquement avant d'appliquer quoi que ce soit,
--    sur le modèle de servers.deployment_notified_at.
-- 2. Traçabilité. Un changement de gamme modifie le prix récurrent : savoir
--    qui est passé de quoi à quoi, quand, et contre quelle facture, est
--    indispensable dès la première réclamation.
--
-- La facture de montée en gamme n'est VOLONTAIREMENT pas rattachée au serveur
-- via invoices.server_id : renewServerFromInvoice() prolongerait alors
-- l'échéance à son paiement, alors qu'une montée en gamme ne rallonge rien.
-- Le lien passe donc par cette table.
CREATE TABLE IF NOT EXISTS server_offer_changes (
    id SERIAL PRIMARY KEY,
    server_id INTEGER NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
    from_offer_slug VARCHAR(255) NOT NULL,
    to_offer_slug VARCHAR(255) NOT NULL,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('upgrade', 'downgrade')),
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'cancelled')),
    amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    currency VARCHAR(3) NOT NULL DEFAULT 'EUR',
    applied_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_offer_changes_server ON server_offer_changes(server_id);
CREATE INDEX IF NOT EXISTS idx_offer_changes_invoice ON server_offer_changes(invoice_id);

-- Une seule montée en gamme en attente de paiement par serveur : sinon un
-- client peut empiler trois factures et n'en payer qu'une, en laissant deux
-- changements applicables traîner indéfiniment.
CREATE UNIQUE INDEX IF NOT EXISTS idx_offer_changes_one_pending
    ON server_offer_changes(server_id)
    WHERE status = 'pending';
