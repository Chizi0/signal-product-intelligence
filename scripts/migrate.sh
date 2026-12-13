#!/bin/bash
# Applies new files in db/migrations to a Signal database. Safe to run again.
# Usage: scripts/migrate.sh [signal|signal_test|signal_test_analyze|signal_test_periods]
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${1:-signal}"
case "$DB" in signal|signal_test|signal_test_analyze|signal_test_periods) ;; *) echo "Unknown database: $DB" >&2; exit 1;; esac
sql() { docker compose exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$DB" "$@"; }

# Roles are shared by every database in the container. The password is read inside the container, not passed as an argument.
sql <<'SQL'
SELECT 'CREATE ROLE signal_owner NOLOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'signal_owner') \gexec
SELECT 'CREATE ROLE signal_app LOGIN CONNECTION LIMIT 15' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'signal_app') \gexec
SELECT format('GRANT CREATE ON DATABASE %I TO signal_owner', current_database()) \gexec
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE TABLE IF NOT EXISTS public.schema_migrations (name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
SQL

# Only the real database sets the password, so test databases can be set up side by side.
if [ "$DB" = signal ]; then sql <<'SQL'
\getenv app_password SIGNAL_DB_APP_PASSWORD
ALTER ROLE signal_app PASSWORD :'app_password';
SQL
fi

for file in db/migrations/*.sql; do
  name="$(basename "$file")"
  hash="$(shasum -a 256 "$file" | cut -d' ' -f1)"
  done_hash="$(sql -At -c "SELECT sha256 FROM public.schema_migrations WHERE name = '$name'")"
  if [ -n "$done_hash" ]; then
    [ "$done_hash" = "$hash" ] || { echo "$name changed after it was applied. Add a new migration instead." >&2; exit 1; }
    echo "$DB: $name already applied"
    continue
  fi
  { echo 'BEGIN; SET LOCAL ROLE signal_owner;'; cat "$file"; echo "RESET ROLE; INSERT INTO public.schema_migrations (name, sha256) VALUES ('$name', '$hash'); COMMIT;"; } | sql
  echo "$DB: $name applied"
done
