# Comptes par défaut

PinCloud est livré avec trois comptes de démonstration créés par le seed
(`npm run db:setup:local` ou `npm run db:seed`).

## Liste des comptes

| Rôle   | Email              | Mot de passe       | Accès |
|--------|--------------------|--------------------|-------|
| Admin  | `admin@pincloud.ch` | `PinCloud2026!`    | Panel admin complet (`/admin`) |
| Staff  | `staff@demo.ch`     | `Staff2026!`       | Dashboard admin, tickets (complet), utilisateurs / factures / serveurs en lecture seule |
| Client | `client@demo.ch`    | `DemoClient2026!`  | Espace client (`/dashboard`, `/invoices`, `/support`...) |

Les identifiants admin peuvent aussi être définis **avant le seed** via les
variables `ADMIN_EMAIL` et `ADMIN_PASSWORD` du fichier `.env`.

## ⚠️ Avertissement production

> **Change TOUS ces mots de passe avant toute mise en production.**
> Ces identifiants sont publics (ils figurent dans ce dépôt). Les laisser
> inchangés revient à laisser la porte d'administration ouverte à tout le monde.

Depuis le durcissement du seed, `NODE_ENV=production` applique automatiquement
deux garde-fous :

- les comptes de démo `staff@demo.ch` et `client@demo.ch` ne sont **pas créés**
  (le compte staff donnait accès au panel admin avec un mot de passe public) ;
- le seed **échoue** si `ADMIN_PASSWORD` n'est pas défini, au lieu de retomber
  silencieusement sur `PinCloud2026!`.

Pour créer quand même les comptes de démo en production (déconseillé, par
exemple sur un environnement de recette), passe `SEED_DEMO_ACCOUNTS=true`.

Attention : en développement, relancer `npm run db:seed` **réinitialise** les
mots de passe des comptes de démo à leurs valeurs par défaut.

## Comment changer un mot de passe

### Son propre mot de passe (tous les rôles)

1. Connecte-toi.
2. Va sur **Mon profil** (`/profile`).
3. Dans la section « Changer le mot de passe », saisis le mot de passe actuel
   puis le nouveau (8 caractères minimum), deux fois.

### Le mot de passe d'un autre utilisateur (admin)

1. Connecte-toi en tant qu'admin.
2. Va sur `/admin/users`.
3. Clique sur l'utilisateur à modifier.
4. Dans le formulaire, remplis le champ **Mot de passe** (laisser vide = pas de
   changement) puis enregistre.

### Directement en base de données (dépannage)

Si tu es complètement verrouillé hors de l'admin, génère un hash bcrypt puis
mets à jour l'utilisateur :

```bash
# Générer un hash pour le nouveau mot de passe
node -e "console.log(require('bcryptjs').hashSync('NouveauMotDePasse2026!', 12))"

# Puis en SQL (adapter la connexion à ta base)
psql "$DATABASE_URL" -c \
  "UPDATE users SET password_hash = '<hash_généré>' WHERE email = 'admin@pincloud.ch';"
```

Le mot de passe doit contenir **au moins 8 caractères**.
