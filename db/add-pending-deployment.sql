-- Migration : flux "paiement avant déploiement"
-- Ajoute la colonne qui stocke les données de déploiement en attente de paiement.
-- À appliquer sur une base existante avec : node db/run-sql.js db/add-pending-deployment.sql

ALTER TABLE invoices
    ADD COLUMN IF NOT EXISTS pending_deployment JSONB DEFAULT NULL;
