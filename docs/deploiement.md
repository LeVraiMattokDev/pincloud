# Déploiement en production

Guide de mise en production de PinCloud et checklist de sécurité.

---

## 1. Préparer le serveur

- **Node.js >= 18**
- **PostgreSQL** (managé ou auto-hébergé)
- Un reverse proxy (nginx, Caddy...) pour le HTTPS

```bash
git clone <ton-repo> pincloud
cd pincloud
npm install --omit=dev
cp .env.example .env
```

## 2. Variables d'environnement (`.env`)

```env
NODE_ENV=production
PORT=3000

# Base de données PostgreSQL de production
DATABASE_URL=postgresql://user:password@host:5432/pincloud

# Génère une longue chaîne aléatoire : node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
SESSION_SECRET=une_chaine_aleatoire_tres_longue

# Mets 1 si l'app est derrière un reverse proxy (nginx, Cloudflare...)
TRUST_PROXY=1

# Identifiants du compte admin créé au seed (change-les !)
ADMIN_EMAIL=admin@ton-domaine.ch
ADMIN_PASSWORD=UnMotDePasseFortEtUnique!

# Intégration Pterodactyl
PTERODACTYL_URL=https://panel.ton-domaine.ch
PTERODACTYL_API_KEY=ptlc_ta_cle_application
PTERODACTYL_DEFAULT_NEST_ID=1
PTERODACTYL_DEFAULT_EGG_ID=1
PTERODACTYL_DEFAULT_LOCATION_ID=1

# Fin d'abonnement (réglable aussi dans /admin/settings)
# Jours de tolérance après l'échéance avant suspension (0 = immédiat)
EXPIRY_SUSPEND_GRACE_DAYS=0
# Jours après l'échéance avant suppression définitive (0 = jamais)
EXPIRY_DELETE_AFTER_DAYS=7
EXPIRY_DELETE_WARN_DAYS=3
```

Points importants :

- `NODE_ENV=production` active le cookie de session `Secure` (HTTPS obligatoire)
  et masque les détails d'erreur aux visiteurs.
- `SESSION_SECRET` doit être **unique et secret** : toute fuite permet de falsifier
  des sessions. Le changer invalide toutes les sessions existantes.
- `TRUST_PROXY=1` est indispensable derrière un proxy pour que le rate-limiting et
  les cookies `Secure` fonctionnent correctement.

## 3. Initialiser la base de données

```bash
# Crée les tables puis injecte les données initiales (admin, catalogue, contenu)
npm run db:setup

# Les migrations additives (ex. échéances des serveurs) sont appliquées
# automatiquement au démarrage. Pour les forcer à la main :
node db/run-sql.js db/add-server-expiry.sql
```

> Avec `NODE_ENV=production`, le seed ne crée **que** le compte admin : les
> comptes de démo `staff@demo.ch` / `client@demo.ch` sont ignorés, et le seed
> échoue si `ADMIN_PASSWORD` n'est pas défini (voir [comptes.md](comptes.md)).
> Si tu as déjà seedé cette base avant ce durcissement, supprime ces deux
> comptes depuis `/admin/users`.

## 4. Lancer l'application

```bash
npm start
```

Pour la faire tourner en permanence, utilise **PM2** (voir [pm2.md](pm2.md)) :

```bash
npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

Ou si tu préfères systemd :

```bash
sudo tee /etc/systemd/system/pincloud.service <<'EOF'
[Unit]
Description=PinCloud
After=network.target postgresql.service

[Service]
WorkingDirectory=/opt/pincloud
ExecStart=/usr/bin/node server.js
Restart=always
EnvironmentFile=/opt/pincloud/.env
User=pincloud

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl enable --now pincloud
```

Exemple de vhost nginx :

```nginx
server {
    listen 443 ssl;
    server_name pincloud.ch;
    # ssl_certificate / ssl_certificate_key ...

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## 5. Configurer Pterodactyl

Sans Pterodactyl, le site fonctionne mais **aucun serveur ne peut être déployé**
(le client reçoit un message d'erreur explicite à la commande).

1. Dans ton panel Pterodactyl : **Admin → Application API → Create New**,
   avec les permissions `read` + `write` sur les serveurs et utilisateurs.
2. Renseigne `PTERODACTYL_URL` et `PTERODACTYL_API_KEY` — soit dans `.env`,
   soit directement dans **`/admin/settings`** (la valeur du panel admin est
   prioritaire et modifiable à chaud, sans redémarrage).
3. Note les IDs par défaut : nest, egg et location Pterodactyl
   (visibles dans les URLs de l'admin Pterodactyl).
4. Dans **`/admin/offers`**, configure pour chaque offre ses ressources
   (RAM, CPU, disque, allocations...) et ses eggs. Les champs vides retombent
   sur les IDs par défaut.
5. Dans **`/admin/locations`**, associe chaque location PinCloud à son
   `pterodactyl_location_id`.

Au premier déploiement, PinCloud crée automatiquement le compte Pterodactyl du
client, provisionne le serveur et génère la facture.

## 6. Checklist de sécurité avant ouverture

- [ ] **Mots de passe des 3 comptes par défaut changés** (voir
      [comptes.md](comptes.md)) ou comptes démo supprimés.
- [ ] `SESSION_SECRET` remplacé par une longue chaîne aléatoire unique.
- [ ] `NODE_ENV=production` (cookies `Secure`, erreurs génériques).
- [ ] HTTPS actif sur le domaine (obligatoire avec les cookies `Secure`).
- [ ] `TRUST_PROXY=1` si derrière un reverse proxy.
- [ ] `.env` hors du dépôt git (il est déjà dans `.gitignore` — vérifie).
- [ ] Mot de passe PostgreSQL fort et base non exposée publiquement.
- [ ] Clé API Pterodactyl limitée aux permissions nécessaires.
- [ ] Infos société mises à jour dans `lib/pdf.js` (constante `COMPANY`) pour les
      factures PDF.
- [ ] Contenu, offres, catégories et locations revus dans l'admin.
- [ ] Test de bout en bout : inscription → commande → facture PDF → ticket support
      → réponse admin.

## Sécurité déjà intégrée à l'application

- Mots de passe hashés avec bcrypt (coût 12).
- Sessions stockées en PostgreSQL (`connect-pg-simple`), cookie `HttpOnly` +
  `SameSite=Lax`.
- Protection CSRF sur **tous** les formulaires POST (champ `_csrf`).
- En-têtes de sécurité via Helmet (CSP incluse).
- Rate-limiting sur `/login` et `/register` (20 tentatives / 15 min).
- Requêtes SQL paramétrées partout (pas d'injection SQL).
- Sorties EJS échappées par défaut (pas de XSS sur les contenus utilisateurs).
