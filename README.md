# Signal — AI product intelligence
Build specification v0.1 | Prototype | December 2026

Signal converts fragmented customer feedback into evidence-backed product opportunities. This repository holds the specification and working n8n workflows: a self-contained mock pipeline (docs/06-mock-pipeline.md) and a stored pipeline (below) that imports feedback into PostgreSQL (W01), labels it (W02), scores it by period (W03) and builds a digest of what changed (W04). Analysis uses keyword rules, not AI. See docs/TEST-RESULTS.md for functional tests and docs/EVALUATION-RESULTS.md for label accuracy. All sample data is synthetic. Start with CLAUDE.md, then read docs in numerical order. See START_HERE.md for the kickoff prompt.

Proposed stack: n8n for orchestration, PostgreSQL for persistence, a configurable LLM API for classification, and a lightweight Next.js/TypeScript dashboard after the core pipeline passes tests. Local Docker Compose is the default development environment; cloud hosting is a later decision. No paid integrations or deployment are authorized by this specification.

Official references: https://docs.n8n.io/ ; https://code.claude.com/docs/en/memory ; https://docs.n8n.io/workflows/error-handling/ ; https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.outputparserstructured/

## Product requirements (PRD)

> [!IMPORTANT]
> **Who it's for:** Product managers and product teams at small B2B SaaS companies.  
> **Problem:** Fragmented feedback makes roadmap discovery slow, inconsistent and vulnerable to bias.  
> **Success:** Reduce feedback synthesis time by at least 50% without sacrificing evidence quality or human control. This is a proposed validation target, not an achieved outcome.

### Problem statement
Customer feedback lives across support tickets, surveys, reviews and interviews. Teams spend time manually consolidating and interpreting it, while duplicate complaints and vocal customers can distort priorities. Signal aims to turn this information into traceable discovery opportunities rather than automatically dictate the roadmap.

### Target users
- **Primary:** Product managers at small B2B SaaS teams with hundreds of feedback items and limited research capacity.
- **Secondary:** Product operations, customer experience, product marketing and founders.

The initial persona is a hypothesis to validate through user research.

### Goals and non-goals
| Goals | Non-goals (v1) |
|---|---|
| Unify, normalize and classify feedback | Autonomous roadmap changes or ticket creation |
| Surface recurring themes and critical issues | Live competitor scraping or real-time monitoring |
| Rank discovery opportunities with transparent evidence | Revenue prediction or invented reach estimates |
| Enable human review and traceable decisions | Multi-tenant SaaS or real patient data |

### User stories
| As a… | I want to… | So that… |
|---|---|---|
| Product manager | Import and deduplicate feedback | I can review a reliable dataset. |
| Product manager | See themes, severity and supporting evidence | I can prioritize discovery confidently. |
| Product operations manager | Inspect failures and replay imports safely | I can maintain a reliable workflow. |
| Product manager | Approve, reject or defer recommendations | I retain ownership of roadmap decisions. |
| Product marketing or CX manager | Review a weekly intelligence digest | I can understand emerging customer needs. |

### Requirements
| ID | MVP requirement |
|---|---|
| R1 | Validate CSV inputs, quarantine malformed rows, redact sensitive information and prevent duplicate imports. |
| R2 | Produce schema-valid classifications or an explicit failure status for each accepted record. |
| R3 | Aggregate themes with counts, date windows, source diversity and supporting record IDs. |
| R4 | Provide transparent priority scores, inputs, uncertainty and formula version; flag critical issues for human review. |
| R5 | Capture approval, rejection or deferral with a reason, timestamp and actor. |
| R6 | Generate a local weekly Markdown digest with evidence and limitations. |
| R7 | Provide bounded retries, failure reasons and run IDs without duplicate results. |
| R8 | Show redacted evidence excerpts and resolvable source IDs; never fabricate quotations or identities. |

**Current status:** The repository contains a working rule-based mock pipeline, plus n8n workflows that store feedback in PostgreSQL, save rule-based analysis with bounded retries and crash recovery, score each period, and build a digest of what changed since the previous one. All of it uses synthetic data. Live LLM classification, persistent review decisions and the dashboard are planned capabilities, not claims of completed functionality. The keyword rules are not accurate enough for real use: on 60 held-out synthetic examples they scored 0.31 macro-F1 against a 0.80 target and caught 0 of 5 critical reports ([evaluation results](docs/EVALUATION-RESULTS.md)).

### Success metrics
All figures below are proposed validation targets; see [test results](docs/TEST-RESULTS.md) for observed prototype results.

| Metric | Target | Measurement |
|---|---|---|
| Feedback processing | ≥95% of valid records | Valid records processed / valid inputs |
| Duplicate prevention | 100% on fixture suite | Replay imports and check for duplicate records |
| Classification quality | Macro-F1 ≥0.80 | Held-out human-labeled feedback |
| Evidence traceability | 100% resolvable evidence IDs | Validate references against source records |
| Fabricated quotations | Zero in evaluation set | Compare generated quotations with source text |
| PM efficiency | ≥50% reduction in median report preparation time | Compare manual and Signal-assisted tasks |
| Processing cost | ≤$1 per 100 records, subject to model selection | Track model usage and cost |

### Launch plan
1. **Local prototype:** Demonstrate ingestion, mock analysis, prioritization and reporting with synthetic feedback.
2. **AI validation:** Integrate a configurable LLM, evaluate classification and evidence grounding, and verify failure handling.
3. **Usability test:** Recruit 3–5 product managers to compare manual and assisted synthesis using synthetic or consented redacted feedback.
4. **Iterate:** Refine taxonomy, scoring and review experience using test findings.
5. **Opt-in pilot:** Consider limited real-world use only after acceptance tests and human review; expand integrations based on validated demand.

See the [full product requirements document](docs/01-PRD.md) for the detailed acceptance criteria and scope.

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

## Run W03 Aggregate and W04 Digest
Run W01 and W02 first. On a new n8n, also import `workflows/w03-aggregate.json` and `workflows/w04-digest.json`, and select the Postgres credential in every Postgres node.

1. Open **SIGNAL - W03 Aggregate** and select **Execute workflow**. It scores the period in **Run Settings**: the 30 days before `window_end_utc`.
2. Open **SIGNAL - W04 Digest** and select **Execute workflow**. Copy `digest_markdown` from **Digest Result**.

The digest compares with the period of the same length just before. To score that one too, run W03 with `window_end_utc` set to the start of the current period, then set it back. For the sample data, that is `2026-11-12T00:00:00Z`. Use the same **Run Settings** in W03 and W04.

`fixtures/feedback-previous-period.csv` holds synthetic feedback for the earlier period, and `outputs/sample-period-digest.mock.md` is the resulting digest.

Recalculating a period keeps the earlier version, and adds a new one only if something changed. To read the latest saved digest:

```
docker compose exec -T db psql -U postgres -d signal -At -c "SELECT markdown FROM signal.digest ORDER BY created_at DESC LIMIT 1"
```

## Measure label accuracy
Run `node scripts/evaluate.mjs`. It tests the classifier in `workflows/w02-analyze.json` against 120 labeled synthetic examples, without the database. See `evaluation/README.md` for how the labels were made and how to use the held-out half.

## Errors, scheduling and shutdown
**W06 Errors** is not active. n8n starts error workflows for automatic runs only, and Signal has none. If automatic runs are approved later, publish W06 first, then select it as the error workflow in W01 to W04.

Stop the Signal database before running `docker compose down` in the n8n folder, or Docker cannot remove the shared network.
