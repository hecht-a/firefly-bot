#!/usr/bin/env bash
# Import Firefly III quotidien (cron hôte, 21:30), résultat posté sur Discord par le bot.
# Remplace la version ntfy (docs/legacy/firefly-import.sh).
# Les doublons (déjà importés) sont normaux et ne déclenchent pas d'alerte.
# Install : sudo install -m 755 deploy/firefly-import.sh /usr/local/bin/firefly-import.sh
set -uo pipefail

LOG=/var/log/firefly-import.log
BOT_CONTAINER="${BOT_CONTAINER:-firefly-bot}"

OUT=$(docker exec firefly_iii_importer php artisan importer:import /import/config.json 2>&1)
RC=$?
CREATED=$(echo "$OUT" | grep -cE '^Import index [0-9]+: Created')
DUPES=$(echo "$OUT"   | grep -cE '^Import index [0-9]+: .*Duplicate of transaction')
REAL_ERR=$(echo "$OUT" | grep -E '^Import index [0-9]+: ' | grep -vE 'Created|Duplicate of transaction')
DONE=1
echo "$OUT" | grep -q '^Done!' || DONE=0

{
  echo "===== $(date -Is) exit=$RC créées=$CREATED doublons=$DUPES"
  echo "$OUT" | grep -E '^Import index [0-9]+: Created' | sed -E 's/<[^>]+>//g'
  [ -n "$REAL_ERR" ] && echo "$REAL_ERR"
  [ "$DONE" = 1 ] || echo "$OUT" | tail -20
} >> "$LOG"

# Erreurs transmises au bot sur l'entrée standard (jamais en argument : pas de fuite dans ps).
ERRORS="$REAL_ERR"
if [ -z "$ERRORS" ] && [ "$DONE" = 0 ]; then
  ERRORS=$(echo "$OUT" | grep -E 'ERROR|error' | tail -5)
  [ -z "$ERRORS" ] && ERRORS=$(echo "$OUT" | tail -5)
fi

# Le bot poste le résultat dans Discord puis lance un passage F1 à F3 (les règles ont déjà tourné).
printf '%s' "$ERRORS" | head -c 1500 | docker exec -i "$BOT_CONTAINER" \
  node ace firefly:import-result --created="$CREATED" --duplicates="$DUPES" --exit-code="$RC" \
  $( [ "$DONE" = 1 ] && echo --done ) >> "$LOG" 2>&1 \
  || echo "$(date -Is) notification bot KO" >> "$LOG"

{ [ -n "$REAL_ERR" ] || [ "$DONE" = 0 ]; } && exit 1
exit 0
