-- Retrait de la TVA des factures PDF.
--
-- PinStudio n'est pas assujettie à la TVA : une facture ne doit alors
-- mentionner ni taux, ni montant de TVA, ni numéro d'assujetti. Les factures
-- émises affichaient pourtant une ligne « TVA (7.7%) » (taux périmé depuis le
-- 1er janvier 2024, remplacé par 8.1 %) calculée sous un numéro fictif
-- « CHE-000.000.000 ».
--
-- Le template par défaut vit dans lib/pdf.js, mais db/seed.js en dépose une
-- copie dans pdf_templates : c'est cette copie que lit getInvoiceTemplate(),
-- et elle masquerait la correction du code. On supprime donc la ligne stockée
-- quand elle porte encore les marqueurs du bloc TVA, pour que le template du
-- code reprenne la main.
--
-- La condition est volontairement étroite : un template réellement retravaillé
-- par l'équipe, sans ces marqueurs, n'est pas touché. S'il en contient malgré
-- tout, la conformité prime sur la personnalisation — le bloc de totaux se
-- régénère de toute façon depuis {{totals_table}}.
DELETE FROM pdf_templates
WHERE key = 'invoice'
  AND (
      template_html LIKE '%TVA (7.7%%'
      OR template_html LIKE '%{{company_vat}}%'
      OR template_html LIKE '%{{vat_amount}}%'
  );
