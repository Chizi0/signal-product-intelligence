# Signal — AI product intelligence
Build specification v0.1 | Prototype | December 2026

Signal converts fragmented customer feedback into evidence-backed product opportunities. This repository holds the specification and two working n8n workflows: a mock pipeline that uses keyword rules, not AI (docs/06-mock-pipeline.md), and W01 Ingest, which stores feedback in PostgreSQL (below). See docs/TEST-RESULTS.md for results. All sample data is synthetic. Start with CLAUDE.md, then read docs in numerical order. See START_HERE.md for the kickoff prompt.

Proposed stack: n8n for orchestration, PostgreSQL for persistence, a configurable LLM API for classification, and a lightweight Next.js/TypeScript dashboard after the core pipeline passes tests. Local Docker Compose is the default development environment; cloud hosting is a later decision. No paid integrations or deployment are authorized by this specification.

Official references: https://docs.n8n.io/ ; https://code.claude.com/docs/en/memory ; https://docs.n8n.io/workflows/error-handling/ ; https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.outputparserstructured/

## Run W01 Ingest
You need Docker, Node 22 and the local n8n container, which must be running first because the database joins its network (`n8n_default`).

1. Start the database: `scripts/setup-db.sh`. This creates `.env` with random passwords and sets up the tables. It is safe to run again.
2. In n8n, create a **Postgres** credential: host `signal-db`, port `5432`, database `signal`, user `signal_app`, SSL disabled, and the `SIGNAL_DB_APP_PASSWORD` value from `.env`.
3. On a new n8n, import `workflows/w01-ingest.json` and select the credential in **Start Run**, **Save Feedback** and **Mark Run Failed**.
4. Open **SIGNAL - W01 Ingest** and select **Execute workflow**. **Import Summary** shows the result. Run it again and it should say "Nothing new to save."

n8n does not keep the run data, because it contains unredacted text. To see past runs:

```
docker compose exec db psql -U postgres -d signal -c "SELECT * FROM signal.run ORDER BY started_at DESC LIMIT 10"
```

| Task | Command |
|---|---|
| Test | `node --test tests/*.test.mjs` (recreates a separate `signal_test` database) |
| Export workflows after a change in n8n | `node scripts/export-workflow.mjs` |
| Apply new migrations | `scripts/migrate.sh signal` |
| Back up | `scripts/backup.sh` (saved in `backups/`, not in Git) |
| Restore, replacing current data | `docker compose exec -T db pg_restore -U postgres --clean --if-exists --exit-on-error -d signal < backups/FILE.dump` |
| Stop, keeping data | `docker compose down` |
| Delete all stored data | `scripts/delete-data.sh` (asks first) |

Stop the Signal database before running `docker compose down` in the n8n folder, or Docker cannot remove the shared network.
