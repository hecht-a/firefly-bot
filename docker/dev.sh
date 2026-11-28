#!/bin/sh
# Lance une commande dans le conteneur de dev (Node 26 + pnpm).
# Usage : docker/dev.sh pnpm install
exec docker run --rm -i -v "$(cd "$(dirname "$0")/.." && pwd)":/app -w /app \
  -e CI=true -e TZ=Europe/Paris firefly-bot-dev "$@"
