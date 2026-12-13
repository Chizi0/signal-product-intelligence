#!/bin/bash
# Saves a backup of the signal database to backups/, which Git ignores.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
mkdir -p backups
file="backups/signal-$(date -u +%Y%m%dT%H%M%SZ).dump"
docker compose exec -T db pg_dump -U postgres -Fc signal > "$file.part"
mv "$file.part" "$file"
echo "Saved $file"
