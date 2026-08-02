-- Avertissement avant suppression et confirmation de suppression.
--
-- La passe d'expiration (lib/maintenance.js) supprimait un serveur et toutes
-- ses données après EXPIRY_DELETE_AFTER_DAYS jours sans envoyer le moindre
-- e-mail : le client passait de « suspendu » au silence, puis à la perte
-- définitive de ses fichiers.
--
-- Cette migration apporte les deux pièces manquantes :
--   * servers.deletion_warned_at : drapeau réclamé atomiquement avant l'envoi
--     de l'avertissement, pour qu'il ne parte qu'une seule fois quelle que soit
--     la fréquence des passes. Remis à NULL dès que l'échéance est repoussée
--     (lib/expiry.js), afin qu'un client qui renouvelle puisse être averti de
--     nouveau lors d'une expiration ultérieure.
--   * les deux gabarits « server.deletion_warning » et « server.deleted ».
--
-- Pas de rattrapage sur les serveurs existants : deletion_warned_at reste NULL,
-- donc un serveur déjà dans la fenêtre de préavis recevra son avertissement à
-- la prochaine passe — c'est précisément ce que l'on veut, il n'en a jamais eu.
--
-- Additive et idempotente : rejouée à chaque démarrage.

ALTER TABLE servers ADD COLUMN IF NOT EXISTS deletion_warned_at TIMESTAMP NULL;

-- La passe ne cherche que les serveurs jamais avertis.
CREATE INDEX IF NOT EXISTS idx_servers_deletion_warning
    ON servers(expires_at)
    WHERE deletion_warned_at IS NULL;

-- Gabarits par défaut. Même contenu que lib/mailer.js, inséré ici pour que la
-- base soit complète même sans passer par ensureTemplates(). ON CONFLICT DO
-- NOTHING : une retouche faite depuis /admin/emails n'est jamais écrasée.

INSERT INTO email_templates (key, label, description, subject, body, variables)
VALUES (
    'server.deletion_warning',
    'Suppression imminente',
    'Dernier avertissement avant la destruction définitive d''un serveur échu.',
    'Dernier avertissement : {{server_name}} sera supprimé le {{deletion_date}}',
    '<div style="background:#f9f9f9;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#1b1b1b;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:4px solid #1b1b1b;">
    <div style="background:#0040e0;color:#ffffff;padding:16px 24px;font-size:20px;font-weight:bold;text-transform:uppercase;">PinCloud</div>
    <div style="padding:24px;">
      <h1 style="font-size:20px;margin:0 0 16px;text-transform:uppercase;">Suppression dans {{days_left}}</h1>
      <p>L''abonnement de <strong>{{server_name}}</strong> est arrivé à échéance le {{expiry_date}} et n''a pas été renouvelé.</p>
      <p><strong>Le serveur et toutes ses données seront définitivement supprimés le {{deletion_date}}.</strong> Il te reste {{days_left}} pour le conserver.</p>
      <p>Après cette date, rien ne pourra être restauré : ni les fichiers, ni les sauvegardes, ni les mondes.</p>
      <p style="margin:24px 0;">
        <a href="{{renew_url}}" style="display:inline-block;background:#fdd400;color:#1b1b1b;border:3px solid #1b1b1b;padding:12px 24px;text-decoration:none;font-weight:bold;text-transform:uppercase;">Renouveler maintenant</a>
      </p>
      <p style="font-size:13px;color:#434656;">Si tu ne souhaites pas garder ce serveur, pense à télécharger tes fichiers avant cette date.</p>
    </div>
    <div style="background:#eeeeee;padding:16px 24px;font-size:12px;color:#434656;">
      PinCloud — hébergement en Suisse, à Sierre (Valais).
    </div>
  </div>
</div>',
    '["client_name","client_email","server_name","expiry_date","deletion_date","days_left","renew_url"]'::jsonb
)
ON CONFLICT (key, locale) DO NOTHING;

INSERT INTO email_templates (key, label, description, subject, body, variables)
VALUES (
    'server.deleted',
    'Serveur supprimé',
    'Envoyé après la suppression définitive d''un serveur échu.',
    'Ton serveur {{server_name}} a été supprimé',
    '<div style="background:#f9f9f9;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#1b1b1b;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:4px solid #1b1b1b;">
    <div style="background:#0040e0;color:#ffffff;padding:16px 24px;font-size:20px;font-weight:bold;text-transform:uppercase;">PinCloud</div>
    <div style="padding:24px;">
      <h1 style="font-size:20px;margin:0 0 16px;text-transform:uppercase;">Serveur supprimé</h1>
      <p>Le serveur <strong>{{server_name}}</strong> a été supprimé : son abonnement était échu depuis le {{expiry_date}} et n''a pas été renouvelé.</p>
      <p>Les données associées — fichiers, sauvegardes et configuration — ont été effacées et ne sont pas récupérables.</p>
      <p>Tu peux déployer un nouveau serveur à tout moment depuis ton espace client.</p>
      <p style="margin:24px 0;">
        <a href="{{dashboard_url}}" style="display:inline-block;background:#fdd400;color:#1b1b1b;border:3px solid #1b1b1b;padding:12px 24px;text-decoration:none;font-weight:bold;text-transform:uppercase;">Ouvrir mon espace client</a>
      </p>
    </div>
    <div style="background:#eeeeee;padding:16px 24px;font-size:12px;color:#434656;">
      PinCloud — hébergement en Suisse, à Sierre (Valais).
    </div>
  </div>
</div>',
    '["client_name","client_email","server_name","expiry_date","dashboard_url"]'::jsonb
)
ON CONFLICT (key, locale) DO NOTHING;
