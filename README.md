# PinCloud

Hébergeur suisse néo-brutaliste avec backend Node.js/Express, authentification, panel client et panel admin paramétrable.

**Propriétaire** : PinStudio — Mathys Cerdeira — contact@mattok.ch

## Stack

- Node.js + Express
- PostgreSQL (production) / embedded-postgres (développement local)
- EJS + ejs-mate (layouts)
- Tailwind CSS (CDN)
- Sessions avec `connect-pg-simple`
- bcrypt, helmet, express-rate-limit, CSRF maison

## Prérequis

- Node.js >= 18

## Installation

```bash
npm install
cp .env.example .env
```

## Configuration

Variables d'environnement dans `.env` :

```env
NODE_ENV=development
PORT=3000
DATABASE_URL=postgresql://pincloud_user:pincloud_password@localhost:5433/pincloud_db
SESSION_SECRET=un_secret_tres_long_et_aleatoire
TRUST_PROXY=0
ADMIN_EMAIL=admin@pincloud.ch
ADMIN_PASSWORD=PinCloud2026!

# Pterodactyl panel integration (optional)
PTERODACTYL_URL=https://panel.pincloud.ch
PTERODACTYL_API_KEY=ptlc_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
PTERODACTYL_DEFAULT_NEST_ID=1
PTERODACTYL_DEFAULT_EGG_ID=1
PTERODACTYL_DEFAULT_LOCATION_ID=1
```

## Démarrage rapide (développement local)

PinCloud inclut `embedded-postgres` pour faire tourner une base PostgreSQL locale sans installation système.

```bash
# Une seule fois : crée la base, les tables et les données de démo
npm run db:setup:local

# Démarre PostgreSQL ET le serveur web en une seule commande
npm run dev:full
```

Ou séparément :

```bash
# Terminal 1
npm run db:start

# Terminal 2
npm run dev
```

## Utilisation avec PostgreSQL existant

Si tu as déjà PostgreSQL installé, adapte `DATABASE_URL` dans `.env` puis :

```bash
npm run db:setup
npm run dev
```

## Lancer en production

```bash
npm start
```

## Déploiement (Render / Railway)

1. Crée un service Web à partir de ce repo.
2. Ajoute une base de données PostgreSQL.
3. Définis les variables d'environnement :
   - `DATABASE_URL`
   - `SESSION_SECRET`
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
4. Lance les migrations/seeds via la console ou un script de build :
   ```bash
   npm run db:setup
   ```

## Comptes par défaut

| Rôle   | Email                 | Mot de passe      |
|--------|----------------------|-------------------|
| Admin  | admin@pincloud.ch    | PinCloud2026!     |
| Client | client@demo.ch       | DemoClient2026!   |

Change ces credentials immédiatement en production.

## Structure du panel admin

Accessible uniquement aux utilisateurs avec `role = 'admin'` :
- `/admin` : dashboard avec statistiques
- `/admin/users` : gestion des utilisateurs
- `/admin/offers` : gestion des offres (CRUD) avec ressources Pterodactyl
- `/admin/content` : édition des textes du site

## Intégration Pterodactyl

PinCloud peut créer automatiquement des serveurs sur un panel Pterodactyl existant :

1. Crée une clé API Application dans Pterodactyl (Admin → Application API).
2. Renseigne `PTERODACTYL_URL` et `PTERODACTYL_API_KEY` dans `.env`.
3. Définis les IDs par défaut (`PTERODACTYL_DEFAULT_NEST_ID`, `PTERODACTYL_DEFAULT_EGG_ID`, `PTERODACTYL_DEFAULT_LOCATION_ID`).
4. Dans `/admin/offers`, chaque offre peut surcharger ces IDs et définir ses propres ressources (RAM, CPU, disque, etc.).
5. Quand un client déploie un serveur, PinCloud crée un compte Pterodactyl et un serveur associé, puis affiche le lien vers le panel dans l'espace client.

Si Pterodactyl n'est pas configuré, le déploiement affichera une erreur explicite.

## Sécurité

- Mots de passe hashés avec bcrypt (coût 12)
- Sessions stockées en base PostgreSQL
- Protection CSRF sur tous les formulaires POST
- Helmet pour les en-têtes de sécurité
- Rate limiting sur `/login` et `/register`
- Requêtes SQL paramétrées
