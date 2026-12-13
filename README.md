# Signal — AI product intelligence
Build specification v0.1 | Prototype | December 2026

Signal converts fragmented customer feedback into evidence-backed product opportunities. This repository holds the specification and working n8n workflows: a self-contained mock pipeline (docs/06-mock-pipeline.md), W01 Ingest, which stores feedback in PostgreSQL, and W02 Analyze, which labels it and saves the results (both below). Analysis uses keyword rules, not AI. See docs/TEST-RESULTS.md for results. All sample data is synthetic. Start with CLAUDE.md, then read docs in numerical order. See START_HERE.md for the kickoff prompt.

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
| Test | `node --test tests/*.test.mjs` (recreates separate test databases) |
| Try failed records again, after fixing the cause | `docker compose exec db psql -U postgres -d signal -c "SELECT signal.requeue_failed()"` |
| Export workflows after a change in n8n | `node scripts/export-workflow.mjs` |
| Apply new migrations | `scripts/migrate.sh signal` |
| Back up | `scripts/backup.sh` (saved in `backups/`, not in Git) |
| Restore, replacing current data | `docker compose exec -T db pg_restore -U postgres --clean --if-exists --exit-on-error -d signal < backups/FILE.dump` |
| Stop, keeping data | `docker compose down` |
| Delete all stored data | `scripts/delete-data.sh` (asks first) |

## Run W02 Analyze
1. Update the database if you set it up before W02 existed: `scripts/migrate.sh signal`.
2. On a new n8n, import `workflows/w06-errors.json`, then `workflows/w02-analyze.json`, and select the Postgres credential in every Postgres node.
3. Run W01 Ingest first, then open **SIGNAL - W02 Analyze** and select **Execute workflow**. **Analysis Summary** shows the result.

It works through pending records in batches of 20, up to 100 claims per run. Running it again analyzes only what is new or unfinished. To see results:

```
docker compose exec db psql -U postgres -d signal -c "SELECT f.source, f.external_id, f.status, a.theme_key, a.severity, a.review_flags FROM signal.feedback f LEFT JOIN signal.analysis a ON a.feedback_id = f.id ORDER BY 1, 2"
```

To rehearse failures, set `simulated_faults` in **Run Settings**, for example `{"ticket:t1": ["timeout"]}`, and set it back to `{}` afterwards.

**W06 Errors** is not active. n8n starts error workflows for automatic runs only, and Signal has none. If automatic runs are approved later, publish W06 first, then select it as the error workflow in W01 and W02.

Stop the Signal database before running `docker compose down` in the n8n folder, or Docker cannot remove the shared network.
