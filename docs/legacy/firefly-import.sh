#!/usr/bin/env bash
# RÉFÉRENCE (version ntfy d'origine, avant le bot). Voir deploy/firefly-import.sh pour la nouvelle version.
# Import Firefly III quotidien + notif ntfy.
# Les doublons (déjà importés) sont normaux et ne déclenchent pas d'alerte.
# Install : sudo install -m 755 firefly-import.sh /usr/local/bin/
set -uo pipefail

LOG=/var/log/firefly-import.log
# NTFY_TOKEN (et éventuellement NTFY_IMPORT_URL) lus depuis le même fichier que firefly-notify.py
[ -r /etc/firefly-notify.env ] && set -a && . /etc/firefly-notify.env && set +a
NTFY_IMPORT_URL="${NTFY_IMPORT_URL:-https://ntfy.axelhecht.fr/backups}"

notify() {
  curl -fsS ${NTFY_TOKEN:+-H "Authorization: Bearer $NTFY_TOKEN"} \
    -H "Title: $1" -H "Priority: $2" -d "$3" "$NTFY_IMPORT_URL" >/dev/null \
    || echo "$(date -Is) ntfy KO ($1)" >> "$LOG"
}

OUT=$(docker exec firefly_iii_importer php artisan importer:import /import/config.json 2>&1)
RC=$?
CREATED=$(echo "$OUT" | grep -cE '^Import index [0-9]+: Created')
DUPES=$(echo "$OUT"   | grep -cE '^Import index [0-9]+: .*Duplicate of transaction')
REAL_ERR=$(echo "$OUT" | grep -E '^Import index [0-9]+: ' | grep -vE 'Created|Duplicate of transaction')

{
  echo "===== $(date -Is) exit=$RC créées=$CREATED doublons=$DUPES"
  echo "$OUT" | grep -E '^Import index [0-9]+: Created' | sed -E 's/<[^>]+>//g'
  [ -n "$REAL_ERR" ] && echo "$REAL_ERR"
  echo "$OUT" | grep -q '^Done!' || echo "$OUT" | tail -20
} >> "$LOG"

if [ -n "$REAL_ERR" ] || ! echo "$OUT" | grep -q '^Done!'; then
  notify "Import Firefly KO" "high" "$(echo "${REAL_ERR:-$(echo "$OUT" | grep -E 'ERROR|error' | tail -5)}" | head -c 1500)"
  exit 1
fi

[ "$CREATED" -gt 0 ] && notify "Firefly : $CREATED nouvelle(s) transaction(s)" "low" "$DUPES doublon(s) ignoré(s)"

# Alertes grosses dépenses / budgets, juste après l'import (les règles ont déjà tourné)
# (appel via python3 explicitement : impossible de boucler sur un mauvais fichier)
[ -f /usr/local/bin/firefly-notify.py ] && python3 /usr/local/bin/firefly-notify.py alerts >> "$LOG" 2>&1
exit 0
