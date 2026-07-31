-- Parrainage : un code promo peut appartenir à un parrain, qui touche un crédit
-- à chaque commande payée avec son code.
--
-- Additif et idempotent : rejoué à chaque démarrage.

-- --- Solde de crédit ---------------------------------------------------------
-- users.credit_balance est le solde qui fait foi ; credit_transactions est le
-- grand livre qui l'explique. Les deux sont écrits dans la même transaction.
-- Un solde dénormalisé permet de débiter atomiquement (UPDATE ... WHERE
-- credit_balance >= montant), ce qu'une somme recalculée ne garantit pas sans
-- verrou.
ALTER TABLE users ADD COLUMN IF NOT EXISTS credit_balance DECIMAL(10,2) NOT NULL DEFAULT 0;

-- --- Parrainage sur les codes promo ------------------------------------------
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS reward_type VARCHAR(10);
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS reward_value DECIMAL(10,2);

-- Base de calcul d'une récompense en pourcentage :
--   'service' — prix du service commandé (offre + options), avant toute remise
--   'paid'    — montant réellement encaissé, après remises
-- La distinction n'est pas cosmétique : avec un code à -100 %, 'paid' vaut zéro
-- et la récompense aussi. Défaut 'service', qui correspond à la lecture
-- naturelle de « x % de la valeur du service ».
ALTER TABLE promo_codes ADD COLUMN IF NOT EXISTS reward_basis VARCHAR(10);

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'promo_codes_reward_type_check') THEN
        ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_reward_type_check
            CHECK (reward_type IS NULL OR reward_type IN ('percent', 'fixed'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'promo_codes_reward_basis_check') THEN
        ALTER TABLE promo_codes ADD CONSTRAINT promo_codes_reward_basis_check
            CHECK (reward_basis IS NULL OR reward_basis IN ('service', 'paid'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_promo_codes_owner ON promo_codes(owner_user_id);

-- --- Grand livre des crédits --------------------------------------------------
-- amount > 0 : crédit gagné. amount < 0 : crédit dépensé.
CREATE TABLE IF NOT EXISTS credit_transactions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount DECIMAL(10,2) NOT NULL,
    currency VARCHAR(3) NOT NULL DEFAULT 'EUR',
    type VARCHAR(20) NOT NULL CHECK (type IN ('referral', 'spend', 'refund', 'admin')),
    description TEXT,
    promo_code_id INTEGER REFERENCES promo_codes(id) ON DELETE SET NULL,
    invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
    -- Le filleul : qui a utilisé le code. Sert à l'historique du parrain.
    referred_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credit_tx_user ON credit_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_tx_invoice ON credit_transactions(invoice_id);

-- Une seule récompense de parrainage par facture : le déploiement peut être
-- déclenché deux fois (webhook Stripe et page /success). La réclamation
-- atomique de pending_deployment protège déjà, cet index le garantit en base.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_referral_reward_per_invoice
    ON credit_transactions(invoice_id)
    WHERE type = 'referral';

-- Un seul remboursement par facture, pour la même raison : /deploy/cancel et
-- une annulation admin peuvent se croiser.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_credit_refund_per_invoice
    ON credit_transactions(invoice_id)
    WHERE type = 'refund';
