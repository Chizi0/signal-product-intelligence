# Storage plan: PostgreSQL
Status: **stages A and B approved and built on 2026-12-12.** Stage C is proposed, not approved. Results are in docs/TEST-RESULTS.md.

## Summary
Signal currently forgets everything when a run ends. This plan adds a local PostgreSQL database so that it can:
- import the same feedback twice without counting it twice
- notice when a record was edited after it was first imported
- compare this period's problems with the last period's
- later, keep PM decisions

The work has three stages, each with its own approval. Stage A is free, runs on your Mac, uses synthetic data and has no AI.

| Stage | Build plan milestone | What you could see at the end |
|---|---|---|
| A. Remember feedback | Completes M1 | Import the sample CSV twice. The second import adds nothing and says so. |
| B. Remember analysis | Storage, lease and retry part of M2 | Analysis resumes after a failure without repeating finished records. |
| C. Compare periods | Completes M3 | The digest shows new, growing and shrinking problems. |

The current mock workflow stays as it is, as a working demo, until stage C matches its results.

## Starting point
Checked 2026-12-12.

| Finding | Effect on the plan |
|---|---|
| n8n 3.5.6 runs from its own Docker Compose project | Signal gets a separate Compose file. n8n's is not edited. |
| n8n keeps its own data in SQLite | That stays. The new database holds Signal data only. |
| Docker memory is limited on a typical laptop | Cap PostgreSQL at 256 MB and measure it. |
| Postgres node 2.9 is available, and n8n has no saved credentials | You will create one database credential in n8n. |

## Stage A: remember feedback
### What gets built
| Item | Purpose |
|---|---|
| `docker-compose.yml` | One PostgreSQL container on n8n's existing Docker network. No port is opened on your Mac. |
| `.env.example`, `.gitignore`, `scripts/setup-db.sh` | Setup creates random passwords in an ignored `.env` file and never prints them. |
| `db/migrations/001_init.sql`, `scripts/migrate.sh` | Creates the tables. Safe to run again. |
| `workflows/w01-ingest.json` | New n8n workflow, **SIGNAL - W01 Ingest**. Manual trigger only. |
| `tests/ingest.test.mjs` | Database tests, run in a separate test database. |
| README runbook | Setup, import, test, backup, restore and removal. |

PostgreSQL 17.12 from the official Docker Hub image, pinned by digest in `docker-compose.yml`. Checked with Postgres node 2.9 on n8n 3.5.6.

### How an import works
1. n8n starts a run record, so a crash stays visible.
2. n8n parses, validates and redacts, reusing the tested code from the mock workflow.
3. n8n sends all cleaned rows to one database function, which saves everything or nothing.
4. The function returns counts, and n8n shows a short import summary.

Step 3 uses one function because separate n8n Postgres nodes cannot share a transaction. Values are always passed as parameters, never pasted into SQL.

### What happens to each row
| Incoming row | Result |
|---|---|
| New | Saved as `pending` |
| Same source and ID, same content | Nothing added; counted as a replay |
| Same source and ID, changed content | Original kept; new version saved for human review |
| Same known customer, same text, different ID | Saved, marked as a duplicate, linked to the original |
| Same text, different or unknown customer | Saved as separate feedback |
| Invalid | Row number and reason saved. The text is not saved. |

### Tables
Stage A creates `feedback`, `feedback_revision`, `run` and `errors`. Stage B adds `analysis`; stage C adds `theme_snapshot`. `review` waits for the PM decisions work.

Changes from docs/02-architecture.md:
| Change | Reason |
|---|---|
| Add `feedback_revision` | The spec asks for a review path for edited records but has no table for it. |
| Add `row_number` to `errors` | A row with no ID cannot be stored in `feedback`, but still needs to be traceable. |
| Add `text_truncated` and `redaction_version` to `feedback` | Without the version, a future redaction change could make every old record look edited. |
| SHA-256 fingerprint | The mock's short hash could confuse two different texts. |
| Add `confidence` and `ambiguous` to `analysis` (stage B) | They are in the analysis schema but missing from the table. |

### Safety
- Two database users: one for migrations, and a limited one for n8n that can only read tables and call three save functions.
- Only redacted text is stored.
- W01 does not save its execution data, because n8n would otherwise keep the unredacted CSV. Run records replace it. Saving can be turned on briefly for debugging with synthetic data.
- Before real data: a stronger, keyed hash for customer emails, a retention period, and a privacy review. Today's email hash is **not** adequate for real customers.

### Done when
| Check | Evaluation case |
|---|---|
| Importing the fixture twice gives the same stored records | T03 |
| Same text from different customers is kept | T04 |
| An edited record goes to review and the original is unchanged | T05 |
| No known test email, phone or secret appears in any table | T06 |
| A failure partway through saves no feedback, and rerunning works | T17, import part |
| Exports and container logs contain no passwords | T18 |
| Two imports at the same time create no duplicates | New |
| Data survives a restart, and a backup restores correctly | New |
| PostgreSQL stays under its memory cap and n8n still works | New |

Imports run in live n8n as well as in the automated tests. The existing 27 tests must still pass.

### Undo
Stopping the container leaves n8n as it was and keeps the data. Deleting the stored data is a separate command that asks first.

## Stage B: remember analysis
**SIGNAL - W02 Analyze** takes up to 20 pending records at a time, runs the same mock rules and quote checks, and saves the results. A record claimed by a crashed run is released after a time limit. Temporary failures are retried up to 3 times. Adds an error workflow (W06). Covers T08, T09 and T10 using simulated failures. W06 is built but not active, because n8n starts error workflows for automatic runs only.

Still needed for M2 after this: the evaluation harness and at least 100 labeled examples.

## Stage C: compare periods
**SIGNAL - W03 Aggregate** saves scored problems for a period. **SIGNAL - W04 Digest** builds the digest from them and compares it with the previous period of the same length and formula. Covers T15, T17 and T20.

One issue to settle then: the spec overwrites a saved score when a period is recalculated, but PM decisions will point at that score. I recommend keeping every version, so a decision always shows the evidence the PM saw.

## Risks
| Risk | Response |
|---|---|
| Docker runs short of memory | Cap and measure. If n8n slows down, raise Docker's memory limit, which is your setting to change. |
| Redaction misses something | Synthetic data only until the privacy review. |
| An open n8n tab overwrites a workflow update | Close the tab before updates, then compare the export with the live copy. |
| A local n8n can be reachable from other devices on the network | Before any real data, limit its port to the local machine. |

## Alternatives considered
| Option | Why not |
|---|---|
| n8n data tables | No extra container, but no SQL constraints or multi-table transactions to rely on for replay protection. Would also depart from the spec. |
| SQLite file | Light, but n8n has no built-in node for it and would need file access. |
| Hosted PostgreSQL | Adds an account, possible cost and data leaving your Mac. |

## Decisions made for stage A
Both were approved on 2026-12-12.
1. **Approve stage A?** This includes downloading the official PostgreSQL image from Docker Hub (a few hundred MB on disk) and running one more container.
2. **Give Signal its own local Git repository?** Recommended.

The product owner created the n8n credential.
