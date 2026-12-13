#!/bin/bash
# Permanently deletes Signal's database, after asking. n8n is not affected.
set -euo pipefail
cd "$(dirname "$0")/.."
read -r -p "This permanently deletes all stored Signal data. Type DELETE to continue: " answer
[ "$answer" = "DELETE" ] || { echo "Nothing deleted."; exit 1; }
docker compose down --volumes
