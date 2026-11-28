#!/bin/sh
# Applique les migrations SQLite (serveur uniquement) puis lance la commande.
# SQLite n'a pas de verrou de migration : le worker démarre avec
# RUN_MIGRATIONS=false pour ne jamais migrer en même temps que le serveur.
set -e
if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  node ace migration:run --force
fi
exec "$@"
