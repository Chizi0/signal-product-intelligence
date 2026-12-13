# Decision log
Proposed defaults pending product owner approval: B2B SaaS persona; local single workspace; CSV first; PostgreSQL; mock LLM first; deterministic ranking; no live integrations or automatic sends; dashboard after pipeline. These decisions were made to reduce cost, privacy risk and scope. Record changes with date, rationale and alternatives.
Open questions for M0: local versus cloud n8n, OS/Docker availability, actual provider and budget, eventual dashboard hosting, branding. None blocks writing the initial plan.

## 2026-12-12: mock pipeline
The product owner asked for a working n8n workflow across ingestion, analysis, scoring and reporting, on synthetic data. That request replaces the "wait for plan approval" step in START_HERE.md for this slice only.

| Decision | Reason |
|---|---|
| One workflow, no PostgreSQL | Shows the full journey first. Alternative was finishing M1 storage first. Storage is still required for replay across runs. |
| CSV held inside the workflow | Avoids giving the container access to local files. A test checks it matches `fixtures/feedback.csv`. |
| CSV parsed in a Code node | PRD R1 needs malformed rows quarantined with a reason. The native CSV node stops or skips them. |
| Fixed window ending 2026-12-12 UTC | Makes results repeatable. |
| Duplicate = same source and ID, or same customer and same text | The docs ask for duplicate flagging but forbid merging different customers. Same text from unknown customers is kept. |

Assumptions to confirm:
- "Recurring" means at least 3 records from at least 2 sources. The docs define sparse evidence but not recurring.
- A blocked task with no mention of a workaround is severity 4 and flagged for review. The rubric does not cover this case.
- Praise about a feature keeps that feature's theme but is left out of scoring.
- Critical reports outside the reporting window are still escalated.

Gaps found in the docs:
- The taxonomy has no theme for data loss or security, so critical reports about them land in `other`.
- `confidence` and `ambiguous` are in the analysis schema but missing from the `analysis` table in docs/02-architecture.md.

## 2026-12-12: Markdown digest
The product owner approved adding a digest to the mock workflow.

| Decision | Reason |
|---|---|
| Digest is a field in the n8n output, not a file | Writing files would need the container to have local file access. W04's stored local artifact is deferred until storage is built. |
| Fixed template, no AI prose | Every line traces to the JSON report. Matches W04. |
| Customer text is escaped | Feedback is untrusted and could otherwise add links, images or HTML to the digest. |
| Up to 5 quotes per problem, most severe first | Keeps the digest readable. All evidence IDs are still listed. |

PRD R6 is only partly met: the digest cannot show new themes or changes until earlier runs are stored.

## 2026-12-12: stage A storage (M1)
The product owner approved stage A of docs/07-storage-plan.md, the PostgreSQL image download, and a separate local Git repository for Signal.

| Decision | Reason |
|---|---|
| Separate Compose project joined to n8n's network | n8n's own setup is untouched, and no database port is opened on the Mac. |
| One database function saves each import | Separate n8n Postgres nodes cannot share a transaction. |
| n8n's user can only read and call three functions | Stronger than the planned limited write access. |
| An edited record seen twice creates one revision | Replaying an edit should not fill the review list. |
| Letter case is ignored when comparing text | Matches the mock pipeline. An edit that only changes case counts as a replay. |
| Failures store the step name and a code, not the error message | Error messages can quote feedback. |
| `run` has no token or cost columns yet | Nothing uses them until a real model is approved. |

Changes to the data model in docs/02-architecture.md are listed in docs/07-storage-plan.md.

Known limits:
- An edit that only changes redacted details (a different email address) or text past 4,000 characters is not detected.
- If the database is down when a run starts, there is no run record. The error appears in n8n only.
- A run interrupted by a crash stays `running` until the next import closes it.

## 2026-12-12: stage B analysis (part of M2)
The product owner approved stage B of docs/07-storage-plan.md.

| Decision | Reason |
|---|---|
| Retry state is kept in the database, not in n8n | Retries survive a crash, and limits hold across runs. |
| A claim counts as an attempt, limit 3 | A record that keeps crashing runs is also set aside. |
| Bad output gets one repair attempt within that limit | Matches W02 in docs/02-architecture.md. With mock rules a repair only runs the rules again. |
| Claims last 2 minutes | Long enough for a batch, short enough to recover soon. |
| Late results from an expired claim are ignored | Prevents two runs from saving the same record. |
| The database also checks that quotes exist in the source | A second check, independent of the workflow. |
| Customer IDs are not passed to analysis | Analysis does not need them. |
| Retrying failed records is a manual command | A person should look at the cause first. |
| W06 is not published | It would never run: n8n starts error workflows for automatic runs only, and Signal has none. |

Known limits:
- If step failures use up all 3 attempts because of a workflow bug, records are marked failed and need `signal.requeue_failed()`.
- Edited records in `feedback_revision` are not analyzed. They wait for a person.
- A new prompt or model version does not yet re-analyze old records.

## 2026-12-13: stage C periods (M3)
The product owner approved stage C of docs/07-storage-plan.md.

| Decision | Reason |
|---|---|
| Every recalculation that changes something is saved as a new version | Changes the unique key in docs/02-architecture.md. PM decisions will need the evidence that was shown at the time. |
| W03 reuses the mock pipeline's grouping, scoring and report code unchanged | Tests confirm both give the same result on the fixture. |
| Change is judged on record counts only | Simple and traceable. Scores also move with severity and recency, so they are harder to read as a trend. |
| A missing or empty earlier period is stated | Otherwise every problem would look new. |
| Only adjacent periods of the same length and formula are compared | Other comparisons would mislead. |
| Critical reports from any date appear in the digest | One report outside the period still needs triage. They stay listed until PM decisions are built. |
| Digests are saved in the database | Replaces the local file in W04 of docs/02-architecture.md, which would need container file access. |
| W03 refuses analysis from another model | The report is labelled as mock, so mixing in AI results would mislabel them. |

Known limits:
- The period is set by hand in both workflows. There is no schedule.
- Small counts change easily by chance. The digest says so but does not test for significance.
- Rows rejected during import are not in the digest, because they may have no valid date. They are in `signal.errors`.

## 2026-12-13: label evaluation (completes M2 without AI)
| Decision | Reason |
|---|---|
| Product owner approved all 120 drafted labels unchanged, as a set | Recorded as it happened. The review spreadsheet was not marked row by row. |
| Billing and integration problems keep those categories even when they are bugs | Approved labeling rule. The docs did not settle it. |
| Mixed messages are labeled by the part that can be acted on | Approved labeling rule. |
| A blocked task is severity 5 only if there is clearly no way around it | Approved labeling rule. Matches the assumption made for the mock pipeline. |
| Keyword rules were measured as they were and not tuned | They are a baseline. Tuning them to these examples would inflate the score. |
| Held-out mistakes are never printed or saved | Keeps that half usable for testing AI. |

The rules fail the M2 accuracy targets. An AI provider still needs separate approval for provider, budget and data handling.
