# Test results: mock pipeline
Run 2026-12-13 UTC on n8n 3.5.6 (local Docker) and Node 22.11.0. Synthetic data and mock analysis only. These are functional checks, not accuracy or business results.

## Live n8n runs
| Run | Input | Result |
|---|---|---|
| 2 | `fixtures/feedback.csv` | Pass. 10 rows: 8 analyzed, 1 quarantined, 1 duplicate. 1 recurring problem, 1 escalation. |
| 3 | Every row invalid | Pass. Both rows quarantined, report still produced. |
| 4 | Every row valid, nothing critical | Pass. Escalation step skipped, `exports_reporting` scored 40. |
| 5 | Data loss, old security report, edited record, broken row | Pass. Both critical reports escalated, including one outside the window. |
| 6 | `fixtures/feedback.csv`, with the digest node added | Pass. Same counts and scores as run 2. Digest matches the report. |
| 7 | Critical report outside the window with a link and HTML in its text, plus a broken row | Pass. Digest escalated it and escaped the link and HTML. |

Runs 2 to 5 predate the digest node; the earlier nodes have not changed since. Runs 3 to 5 and 7 replaced the CSV with pinned test data. Run 1 was the version before the fixes below.

## Fixture scores, checked by hand
| Theme | Frequency | Severity | Sources | Recency | Total | Score |
|---|---|---|---|---|---|---|
| exports_reporting | 8 | 15.3125 | 15 | 5 | 43.3125 | 43 |
| login_access | 2 | 35 | 5 | 0 | 42 | 42 |
| notifications | 2 | 8.75 | 5 | 10 | 25.75 | 26 |
| latency | 2 | 17.5 | 5 | 0 | 24.5 | 25 |

## Automated tests
27 of 27 pass. They run the code inside the exported workflow.

| Evaluation plan case | Status |
|---|---|
| T01, T02, T04, T05, T06, T07, T11, T12, T13, T14, T15, T18, T19 | Pass |
| T03 replay | Partial. Passes within one run; replay across runs needs the database. |
| T08 malformed model output | Partial. Bad output is rejected; the repair attempt needs a real model. |
| T20 totals match | Partial. Digest totals match the report, and report totals match records. Stored snapshots are not built. |
| T09 retries, T10 leases, T16 decision history, T17 failed batch rerun | Not tested, not built. |

T18 covers the exported file. Logs were not audited.

## Problems found and fixed
1. A critical login report was told to "check for more evidence before investing". It now asks for urgent triage.
2. A field listing matching earlier records had a misleading name. It is now `same_text_as_earlier_records`.
3. n8n's raw export contained the owner's name and email. The export script removes them.
4. An import was overwritten by autosave from an open browser tab. The fixes were reapplied through the n8n MCP server and checked by exporting again.

n8n's importer accepted an earlier copy of the exported file. The final file uses the same format but was not re-imported.

# Test results: W01 Ingest (M1)
Run 2026-12-13 UTC on n8n 3.5.6, PostgreSQL 17.12 and Node 22.11.0. Synthetic data only.

## Live n8n runs
| Run | Input | Result |
|---|---|---|
| 8 | `fixtures/feedback.csv` | Pass. 10 rows: 8 saved, 1 replay, 1 quarantined. |
| 9 | Same file again | Pass. Nothing added, 9 replays. |
| 10 | One valid row and one row too long to store | Pass. Failed as intended, nothing saved, failed step recorded. |
| 11 | CSV without the required columns | Pass. Failed as intended, failed step recorded. |
| 12 | Same file again, final version | Pass. Nothing added, 9 replays. |

Runs 10 and 11 used temporary test data in the workflow, since reverted.

## Automated tests
42 of 42 pass: 15 for ingest, 27 for the mock pipeline. The ingest tests run the exported workflow code against a separate database.

| Evaluation plan case | Status |
|---|---|
| T01, T02, T03, T04, T05, T06 | Pass, including across runs |
| T17 failed batch rerun | Pass for imports. Analysis is stage B. |
| T18 no credentials in exports or logs | Pass for the exported files and the database log. n8n's own logs were not audited. |

Also tested: simultaneous imports, database permissions, and backup and restore.

## Operations
- Stored data was identical before and after a database restart.
- The database used 13 to 23 MB of its 256 MB limit. n8n stayed responsive.

## Problem found and fixed
PostgreSQL cannot store null characters, so one in a single row would have blocked the whole import. W01 now removes them.

# Test results: W02 Analyze and W06 Errors (stage B, part of M2)
Run 2026-12-13 UTC on n8n 3.5.6, PostgreSQL 17.12 and Node 22.11.0. Synthetic data and mock analysis only. These are functional checks, not accuracy results.

## Live n8n runs
| Run | Setup | Result |
|---|---|---|
| 16 | 8 pending records; simulated timeout then rate limit on `t1`, one bad output on `t4`, two on `t3` | Pass. 7 analyzed. `t1` succeeded on attempt 3, `t4` on attempt 2, and `t3` was set aside. The run took 18 seconds, including real waits. |
| 17 | `t3` requeued, then held by a simulated crashed run | Pass. Recovered after the claim expired, and analyzed. |
| 18 | W06 with sample crash data and the database step replaced | Pass, wiring only. |
| 19 | Invalid batch size | Pass. Failed as intended, failed step recorded. |
| 20 | Final version, nothing new | Pass. Nothing analyzed, nothing changed. |

Runs 16 and 19 used temporary settings, since reverted.

## Automated tests
56 of 56 pass: 14 for analysis, 15 for ingest, 27 for the mock pipeline.

| Evaluation plan case | Status |
|---|---|
| T08 bad output repaired once, then set aside | Pass, simulated |
| T09 timeout and rate limit retries bounded | Pass, simulated. No real provider was called. |
| T10 expired claim recovered | Pass, simulated crash |
| T17 failed batch rerun without duplicates | Pass for imports and analysis |

Also tested: two runs at once, batch and run limits, late results, and database permissions.

**Not tested:** W06 started by a real n8n crash, because that needs an automatic run. Its database function and its data handling are covered by automated tests.

## Problem found and fixed
With no work left, the first version of the claim function told n8n to wait 1 second, repeatedly. A test caught it before it reached the real database.

# Test results: W03 Aggregate and W04 Digest (stage C, M3)
Run 2026-12-13 UTC on n8n 3.5.6, PostgreSQL 17.12 and Node 22.11.0. Synthetic data and mock analysis only.

## Live n8n runs
| Run | Workflow and setup | Result |
|---|---|---|
| 23 | W03, current period | Pass. Scores 43, 42, 26 and 25, the same as the mock pipeline. |
| 24 | W04, no earlier period saved | Pass. Digest saved with no earlier period linked. |
| 25, 26 | W01 and W02, 7 synthetic records for the earlier period | Pass. 7 saved and analyzed. |
| 27 | W03, earlier period | Pass. |
| 28 | W04, both periods saved | Pass. 1 new, 1 growing, 1 unchanged, 1 shrinking, 1 no longer reported. |
| 29 | W04, period never scored | Pass. Failed as intended, failed step recorded. |
| 30, 31 | W03 and W04 again, final settings | Pass. No new version or digest added. |

Runs 25, 27 and 29 used temporary settings, since reverted.

## Automated tests
74 of 74 pass: 18 for periods and digests, 14 for analysis, 15 for ingest, 27 for the mock pipeline.

| Evaluation plan case | Status |
|---|---|
| T12 critical reports shown whatever the period | Pass |
| T14 scores match hand calculation | Pass |
| T15 period boundaries in UTC | Pass |
| T17 rerun without duplicates | Pass for imports, analysis, periods and digests |
| T20 digest totals match snapshots | Pass |

Still not built: T16, decision history.

# Test results: evaluation tools
Run 2026-12-13 UTC. 81 of 81 automated tests pass: 7 for the evaluation calculations and labeled data, 18 for periods and digests, 14 for analysis, 15 for ingest, 27 for the mock pipeline.

These tests check that the measurements are calculated correctly. The measurements themselves are in docs/EVALUATION-RESULTS.md.
