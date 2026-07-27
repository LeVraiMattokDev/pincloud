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
