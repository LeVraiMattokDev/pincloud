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

## Durée des serveurs (échéances)

Chaque serveur porte une échéance (`servers.expires_at`) posée au déploiement :
`date de déploiement + durée payée`. Elle est visible côté client (tableau de bord,
fiche serveur) et modifiable dans `/admin/servers/:id`.

Cycle de vie appliqué par la tâche de maintenance (au démarrage puis toutes les 6 h) :

1. **Échéance dépassée** → le serveur est suspendu (Pterodactyl + base).
2. **Après le délai de rétention** → le serveur est supprimé définitivement.
3. **Renouvellement payé** → l'échéance est prolongée de la durée facturée et le
   serveur suspendu pour expiration est réactivé automatiquement.

Le client renouvelle depuis la fiche de son serveur : une facture est générée puis
réglée via Stripe. La durée choisie s'ajoute au temps restant (rien n'est perdu).

Les deux délais se règlent dans `/admin/settings` (section « Fin d'abonnement ») ou
via `.env` :

```env
# Jours de tolérance après l'échéance avant suspension (0 = immédiat)
EXPIRY_SUSPEND_GRACE_DAYS=0
# Jours après l'échéance avant suppression définitive (0 = jamais)
EXPIRY_DELETE_AFTER_DAYS=7
```

Un serveur sans échéance (`expires_at` vide) n'est jamais suspendu ni supprimé
automatiquement : c'est l'option « Retirer l'échéance » du panel admin.

### Migration

La colonne `servers.expires_at` est ajoutée **automatiquement au démarrage**
(`lib/migrate.js`) : aucune commande à lancer après un déploiement. La migration
est idempotente et journalise `[Migration] Schéma à jour`.

À la création de la colonne, les serveurs déjà déployés reçoivent une échéance
(`création + durée payée`), avec un plancher de 7 jours pour qu'aucun ne soit
suspendu ou supprimé immédiatement. Ce calcul n'a lieu qu'à ce moment : rejouer
la migration ne redonne jamais d'échéance à un serveur dont un admin l'a retirée.

Pour l'appliquer à la main (base non accessible depuis l'app, par exemple) :

```bash
node db/run-sql.js db/add-server-expiry.sql
```

## Structure du panel admin

Accessible uniquement aux utilisateurs avec `role = 'admin'` :
- `/admin` : dashboard avec statistiques
- `/admin/users` : gestion des utilisateurs
- `/admin/servers` : fiche serveur — échéance, durée, ressources, alimentation,
  suspension, et **transfert de propriété** (le serveur change de compte côté
  PinCloud et côté Pterodactyl ; les factures impayées suivent, les factures
  déjà payées restent au nom de l'ancien propriétaire)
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
