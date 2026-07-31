#!/usr/bin/env bash
#
# Sauvegarde de la base PinCloud.
#
# Les sauvegardes automatiques de lib/autobackup.js concernent les serveurs de
# jeu, via Pterodactyl. Elles ne couvrent pas PostgreSQL : comptes, factures,
# soldes de crédit, tickets, sessions. Ce script comble ce trou.
#
# Usage :
#   ./scripts/backup-db.sh                  # sauvegarde dans ./backups
#   BACKUP_DIR=/var/backups/pincloud ./scripts/backup-db.sh
#
# En cron (tous les jours à 3 h 15, journalisé) :
#   15 3 * * * cd /root/pincloud && BACKUP_DIR=/var/backups/pincloud \
#              ./scripts/backup-db.sh >> /var/log/pincloud-backup.log 2>&1
#
# Restauration :
#   gunzip -c pincloud-2026-07-31-0315.sql.gz | psql "$DATABASE_URL"
#
# set -u : une variable non définie arrête le script plutôt que de produire un
# chemin vide (rm -rf "$VIDE/"* a déjà détruit des serveurs).
# pipefail : sans lui, `pg_dump | gzip` renvoie le code de gzip, donc 0 même
# quand le dump a échoué — on écrirait une archive vide en croyant l'avoir.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"

# DATABASE_URL vient de l'environnement ou du .env du projet.
if [ -z "${DATABASE_URL:-}" ]; then
    ENV_FILE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.env"
    if [ -f "$ENV_FILE" ]; then
        # Lit la seule variable qui nous intéresse, sans sourcer le fichier
        # entier : un .env contient des secrets et parfois des caractères que
        # `source` interpréterait.
        DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | head -1 | cut -d= -f2-)"
        DATABASE_URL="${DATABASE_URL%\"}"
        DATABASE_URL="${DATABASE_URL#\"}"
    fi
fi

if [ -z "${DATABASE_URL:-}" ]; then
    echo "[Sauvegarde] DATABASE_URL introuvable (ni dans l'environnement, ni dans .env)." >&2
    exit 1
fi

if ! command -v pg_dump >/dev/null 2>&1; then
    echo "[Sauvegarde] pg_dump est absent. Installe postgresql-client." >&2
    exit 1
fi

mkdir -p "$BACKUP_DIR"
# Les dumps contiennent tout : hashs de mots de passe, adresses, factures.
chmod 700 "$BACKUP_DIR"

STAMP="$(date +%Y-%m-%d-%H%M)"
TARGET="$BACKUP_DIR/pincloud-$STAMP.sql.gz"
TMP="$TARGET.partial"

echo "[Sauvegarde] Dump vers $TARGET"

# Écrit d'abord dans un fichier .partial : une sauvegarde interrompue ne doit
# pas ressembler à une sauvegarde valide. Le renommage final est atomique.
if ! pg_dump --no-owner --no-privileges --clean --if-exists "$DATABASE_URL" | gzip -9 > "$TMP"; then
    rm -f "$TMP"
    echo "[Sauvegarde] ÉCHEC du dump." >&2
    exit 1
fi

# Un dump vide ou minuscule signale un échec silencieux.
SIZE=$(stat -c%s "$TMP" 2>/dev/null || stat -f%z "$TMP")
if [ "$SIZE" -lt 1024 ]; then
    rm -f "$TMP"
    echo "[Sauvegarde] ÉCHEC : dump de $SIZE octets, manifestement incomplet." >&2
    exit 1
fi

mv "$TMP" "$TARGET"
chmod 600 "$TARGET"
echo "[Sauvegarde] OK — $(du -h "$TARGET" | cut -f1)"

# Rotation. -mtime +N ne supprime que les fichiers strictement plus vieux que
# N jours, et le motif ne matche que nos propres archives.
DELETED=$(find "$BACKUP_DIR" -maxdepth 1 -name 'pincloud-*.sql.gz' -mtime "+$RETENTION_DAYS" -print -delete | wc -l)
if [ "$DELETED" -gt 0 ]; then
    echo "[Sauvegarde] $DELETED archive(s) de plus de $RETENTION_DAYS jours supprimée(s)."
fi

# Nettoie les .partial abandonnés par un plantage précédent.
find "$BACKUP_DIR" -maxdepth 1 -name '*.partial' -mtime +1 -delete 2>/dev/null || true

REMAINING=$(find "$BACKUP_DIR" -maxdepth 1 -name 'pincloud-*.sql.gz' | wc -l)
echo "[Sauvegarde] $REMAINING archive(s) conservée(s) dans $BACKUP_DIR"
