-- Numérotation fiable des factures
--
-- invoices.invoice_number est UNIQUE et doit conserver le format historique
-- INV-AAAAMMJJ-NNNN (il figure sur les PDF déjà émis et dans les e-mails).
-- Le suffixe était dérivé de COUNT(*) des factures du jour + 1, ce qui casse
-- de deux façons :
--   a) deux createInvoice concurrents lisent le même COUNT et produisent le
--      même numéro -> INSERT en erreur 23505, commande client perdue ;
--   b) supprimer une facture du jour (purge RGPD, suppression de compte) fait
--      redescendre le COUNT sur un numéro déjà attribué -> plus aucune facture
--      n'est créable jusqu'à minuit.
--
-- Cette table porte, pour chaque journée, le dernier suffixe attribué. Elle
-- n'est jamais décrémentée : une facture supprimée laisse un trou mais son
-- numéro n'est jamais réattribué. L'incrément se fait par un unique
-- « UPDATE ... RETURNING » atomique (voir lib/billing.js).
--
-- À appliquer avec :  node db/run-sql.js db/fix-invoice-numbering.sql

CREATE TABLE IF NOT EXISTS invoice_number_counters (
    day DATE PRIMARY KEY,
    last_seq BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Amorçage à partir des factures déjà émises : sans cela, une base existante
-- repartirait à 0001 et heurterait immédiatement la contrainte d'unicité.
-- (lib/billing.js sait aussi amorcer une journée à la volée, mais autant que
-- la migration laisse la base dans un état cohérent.)
INSERT INTO invoice_number_counters (day, last_seq)
SELECT to_date(split_part(invoice_number, '-', 2), 'YYYYMMDD') AS day,
       MAX(split_part(invoice_number, '-', 3)::bigint) AS last_seq
  FROM invoices
 WHERE invoice_number ~ '^INV-[0-9]{8}-[0-9]+$'
 GROUP BY 1
ON CONFLICT (day) DO UPDATE
    SET last_seq = GREATEST(invoice_number_counters.last_seq, EXCLUDED.last_seq),
        updated_at = NOW();
