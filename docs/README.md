# Documentation PinCloud

Bienvenue dans la documentation de personnalisation et de déploiement de PinCloud,
ton hébergeur suisse au style néo-brutaliste (Node.js / Express / EJS / PostgreSQL).

## Sommaire

| Fichier | Contenu |
|---------|---------|
| [comptes.md](comptes.md) | Comptes par défaut (admin, client, staff) et changement de mots de passe |
| [personnalisation.md](personnalisation.md) | Modifier les textes, images, couleurs, offres, catégories, locations et le template PDF |
| [deploiement.md](deploiement.md) | Mise en production, variables d'environnement, Pterodactyl et checklist de sécurité |
| [pm2.md](pm2.md) | Déploiement et gestion avec PM2 (process manager Node.js) |
| [stripe.md](stripe.md) | Configuration Stripe pour les paiements en ligne |

## Démarrage rapide (rappel)

```bash
npm install
cp .env.example .env

# Une seule fois : crée la base locale, les tables et les données de démo
npm run db:setup:local

# Démarre PostgreSQL ET le serveur web
npm run dev:full
```

Le site est ensuite accessible sur http://localhost:3000 et le panel admin sur
http://localhost:3000/admin.

## Pages principales

- **Public** : `/` (accueil), `/configurer` (configurateur de serveur), `/login`, `/register`
- **Client** : `/dashboard`, `/profile`, `/invoices`, `/support`, `/servers/:id`
- **Admin** : `/admin` (dashboard, utilisateurs, offres, catégories, locations,
  factures, codes promo, tickets, paramètres, template PDF, contenu)
