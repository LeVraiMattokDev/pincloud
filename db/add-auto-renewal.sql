-- Renouvellement automatique.
--
-- Jusqu'ici, un client devait revenir payer à la main chaque mois : la passe de
-- maintenance envoyait un rappel, puis suspendait. Un client en vacances
-- perdait son serveur.
--
-- Choix d'architecture : on N'utilise PAS les abonnements Stripe. Le moyen de
-- paiement est enregistré au moment du paiement (setup_future_usage), et la
-- passe de maintenance débite hors session quand une facture de renouvellement
-- arrive à échéance. Les factures PinCloud restent la source unique de vérité —
-- un abonnement Stripe créerait une seconde comptabilité à réconcilier, avec
-- ses propres prorata et ses propres montants.
--
-- Additif et idempotent : rejoué à chaque démarrage.

-- --- Moyen de paiement enregistré --------------------------------------------
-- Aucune donnée de carte n'est stockée : seulement les identifiants opaques
-- Stripe et de quoi afficher « Visa •••• 4242 » au client.
ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_customer_id VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_payment_method_id VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS payment_method_brand VARCHAR(40);
ALTER TABLE users ADD COLUMN IF NOT EXISTS payment_method_last4 VARCHAR(4);
ALTER TABLE users ADD COLUMN IF NOT EXISTS payment_method_exp VARCHAR(7);

CREATE INDEX IF NOT EXISTS idx_users_stripe_customer ON users(stripe_customer_id);

-- --- Renouvellement par serveur ----------------------------------------------
-- Défaut false, y compris pour les serveurs existants : on ne débite pas
-- automatiquement quelqu'un qui n'a jamais donné son accord. L'activation est
-- un geste explicite, à la commande ou depuis la fiche du serveur.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS auto_renew BOOLEAN NOT NULL DEFAULT false;

-- Trace de la dernière tentative, pour ne pas réessayer en boucle sur une carte
-- refusée et pour afficher au client ce qui s'est passé.
ALTER TABLE servers ADD COLUMN IF NOT EXISTS auto_renew_last_attempt_at TIMESTAMP NULL;
ALTER TABLE servers ADD COLUMN IF NOT EXISTS auto_renew_last_error TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_servers_auto_renew
    ON servers(expires_at) WHERE auto_renew = true;

-- --- Prélèvements hors session -----------------------------------------------
-- Une ligne par tentative. L'index unique sur invoice_id garantit qu'une
-- facture n'est jamais débitée deux fois, même si deux passes de maintenance se
-- chevauchent ou si le serveur redémarre au mauvais moment.
CREATE TABLE IF NOT EXISTS auto_renewal_attempts (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'requires_action')),
    payment_intent_id VARCHAR(255),
    error TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    settled_at TIMESTAMP NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uniq_auto_renewal_per_invoice
    ON auto_renewal_attempts(invoice_id);

CREATE INDEX IF NOT EXISTS idx_auto_renewal_user ON auto_renewal_attempts(user_id, created_at DESC);
