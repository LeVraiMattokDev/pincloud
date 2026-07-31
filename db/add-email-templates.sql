-- Gabarits d'e-mails, modifiables depuis /admin/emails.
--
-- Additive et idempotente : rejouée à chaque démarrage. Les valeurs par défaut
-- ne sont PAS insérées ici mais par lib/mailer.js (ON CONFLICT DO NOTHING), afin
-- que le catalogue reste lisible en JavaScript et qu'une retouche faite depuis
-- l'admin ne soit jamais écrasée.

SELECT pg_advisory_xact_lock(874104);

CREATE TABLE IF NOT EXISTS email_templates (
    id SERIAL PRIMARY KEY,
    key VARCHAR(100) UNIQUE NOT NULL,
    label VARCHAR(150) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    subject VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    -- Variables acceptées par ce gabarit, pour les afficher à l'éditeur.
    variables JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- Un gabarit désactivé n'est jamais envoyé, même si l'envoi global est actif.
    active BOOLEAN NOT NULL DEFAULT true,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_templates_key ON email_templates(key);
