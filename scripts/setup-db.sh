#!/bin/bash
# Starts Signal's database and creates its tables. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -f .env ]; then
  (umask 077; printf 'SIGNAL_DB_ADMIN_PASSWORD=%s\nSIGNAL_DB_APP_PASSWORD=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 24)" > .env)
  echo "Created .env with new random passwords."
fi
docker compose up -d --wait
scripts/migrate.sh signal
echo "Database ready. n8n reaches it at host signal-db, port 5432, database signal, user signal_app."
