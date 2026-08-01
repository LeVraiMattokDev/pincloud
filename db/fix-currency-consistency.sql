-- Cohérence de devise entre la boutique, les offres et l'encaissement.
--
-- Le problème, et pourquoi il était invisible.
--
-- db/init.sql déclarait à l'origine « currency VARCHAR(3) NOT NULL DEFAULT
-- 'CHF' » sur offers et invoices. Le fichier a été corrigé en EUR, mais
-- init.sql commence par des DROP TABLE : il n'est JAMAIS rejoué sur une base
-- existante. Toute base créée avant cette correction a donc gardé le défaut
-- CHF.
--
-- Or le formulaire d'offre de l'admin n'écrit pas la colonne `currency` : son
-- INSERT ne la mentionne pas. Chaque offre créée depuis l'admin naissait donc
-- en CHF, silencieusement.
--
-- Rien ne se voyait à l'écran : formatPriceAuto() n'applique aucune conversion
-- et affiche tous les prix dans la devise de la boutique. Mais la devise de
-- l'offre remontait jusqu'à la facture, et Stripe encaisse dans la devise de
-- la facture. Le client voyait « 15.00 EUR » et était débité de 15.00 CHF.
--
-- Trois corrections, dans cet ordre.

-- 1. Le défaut de colonne, pour que le problème ne se reproduise pas.
ALTER TABLE offers   ALTER COLUMN currency SET DEFAULT 'EUR';
ALTER TABLE invoices ALTER COLUMN currency SET DEFAULT 'EUR';

-- 2. Les offres existantes sont réalignées sur la devise de la boutique.
--
-- Une offre est un tarif affiché, pas une écriture comptable : sa colonne
-- `currency` doit dire la même chose que le prix montré au client. On lit la
-- devise dans les réglages (table settings), avec repli sur EUR — exactement
-- la logique de lib/currency.js.
UPDATE offers
SET currency = COALESCE(
    NULLIF((SELECT value FROM settings WHERE key = 'CURRENCY'), ''),
    'EUR'
)
WHERE currency IS DISTINCT FROM COALESCE(
    NULLIF((SELECT value FROM settings WHERE key = 'CURRENCY'), ''),
    'EUR'
);

-- 3. Les FACTURES ne sont volontairement PAS touchées.
--
-- Une facture est une écriture comptable : elle dit ce qui a été facturé, et
-- pour une facture payée, ce qui a réellement été encaissé par Stripe. Ré-
-- étiqueter « 30.00 CHF » en « 30.00 EUR » changerait le montant dû d'environ
-- 7 % sans qu'aucun paiement ne le justifie, et falsifierait l'historique.
--
-- Les factures IMPAYÉES dont la devise ne correspond pas à la boutique sont en
-- revanche un vrai problème : elles seront encaissées dans leur devise. Elles
-- doivent être arbitrées à la main (annuler et réémettre, ou assumer). La vue
-- ci-dessous les liste ; elle ne coûte rien et évite d'avoir à retrouver la
-- requête le jour où la question se pose.
-- 4. Libellés d'administration qui nomment une devise en dur.
--
-- Ils vivent dans content_blocks, pas dans le code : corriger db/seed.js ne
-- change rien sur une base déjà remplie, le seed n'étant pas rejoué en
-- production. L'éditeur de contenu affichait donc « Prix extra backups (CHF) »
-- au-dessus d'un montant facturé en euros.
UPDATE content_blocks
SET label = 'Prix extra backups (par mois, dans la devise de la boutique)'
WHERE key = 'configurer.extras.backups.price'
  AND label LIKE '%CHF%';

CREATE OR REPLACE VIEW invoices_currency_mismatch AS
SELECT i.id,
       i.invoice_number,
       i.status,
       i.amount,
       i.currency AS invoice_currency,
       COALESCE(NULLIF((SELECT value FROM settings WHERE key = 'CURRENCY'), ''), 'EUR') AS shop_currency,
       i.created_at
FROM invoices i
WHERE i.currency IS DISTINCT FROM COALESCE(
    NULLIF((SELECT value FROM settings WHERE key = 'CURRENCY'), ''),
    'EUR'
);
