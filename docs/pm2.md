# Déploiement avec PM2

PM2 est le gestionnaire de processus recommandé pour faire tourner PinCloud en
production. Il redémarre l'application automatiquement en cas de crash et gère
les logs.

---

## 1. Installation

```bash
# Sur le serveur de production
npm install --omit=dev

# PM2 en global
npm install -g pm2
```

## 2. Configuration

Le fichier **`ecosystem.config.js`** est déjà inclus :

```javascript
module.exports = {
  apps: [
    {
      name: "pincloud",
      script: "./server.js",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "512M",
      env: {
        NODE_ENV: "production",
        PORT: 3000
      },
      error_file: "./logs/pincloud-error.log",
      out_file: "./logs/pincloud-out.log",
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      merge_logs: true
    }
  ]
};
```

**Options à connaître :**

| Option | Rôle |
|--------|------|
| `instances: 1` | Un seul processus (les sessions sont en base PostgreSQL, pas besoin de cluster). |
| `max_memory_restart: "512M"` | Redémarre si l'app dépasse 512 Mo de RAM. |
| `error_file` / `out_file` | Logs d'erreur et de sortie dans `./logs/`. |
| `autorestart` | Redémarre automatiquement en cas de crash. |

## 3. Démarrer

```bash
# Démarrer l'application
pm2 start ecosystem.config.js

# Vérifier qu'elle tourne
pm2 status

# Voir les logs en direct
pm2 logs pincloud
```

## 4. Commandes utiles

```bash
# Redémarrer
pm2 restart pincloud

# Arrêter
pm2 stop pincloud

# Supprimer de PM2
pm2 delete pincloud

# Recharger après une modification (redémarre sans coupure)
pm2 reload pincloud

# Voir les métriques (CPU, RAM, requêtes)
pm2 monit
```

## 5. Démarrage automatique au boot

Pour que PinCloud redémarre si le serveur redémarre :

```bash
# Génère la commande systemd adaptée à ton système
pm2 startup

# Exécute la commande affichée (elle ressemble à :
# sudo env PATH=... pm2 startup systemd -u ton_utilisateur --hp /home/ton_utilisateur)

# Sauvegarde la liste des processus actuels
pm2 save
```

## 6. Mise à jour du code

```bash
# Récupérer la dernière version
git pull

# Installer les nouvelles dépendances
npm install --omit=dev

# Recharger l'application sans coupure
pm2 reload pincloud

# Ou redémarrer complètement si besoin
pm2 restart pincloud
```

## 7. Logs

Les logs sont dans le dossier `./logs/` :

- `logs/pincloud-out.log` : sortie standard (console.log)
- `logs/pincloud-error.log` : erreurs (console.error)

Rotation des logs (optionnel) :

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
```

## 8. Reverse proxy (nginx)

PinCloud écoute sur le port 3000. Un reverse proxy est nécessaire pour le HTTPS :

```nginx
server {
    listen 443 ssl;
    server_name ton-domaine.ch;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Pense à définir `TRUST_PROXY=1` dans `.env` pour que le rate-limiting et les
cookies `Secure` fonctionnent correctement derrière le proxy.
