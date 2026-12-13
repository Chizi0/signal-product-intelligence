# SIGNAL feedback digest

> **MOCK ANALYSIS OF SYNTHETIC DATA.** Labels come from keyword rules, not AI. Do not use for real product decisions.

**Period:** 2026-11-12 up to, but not including, 2026-12-12 (UTC, 30 days)  
**Saved calculation:** version 1

## At a glance

- Critical reports needing urgent triage: 1
- Recurring problems: 1
- Problems ranked: 4
- Feedback analyzed: 8 of 8 stored records

## Critical reports

- **ticket:t2** (login access, 2026-12-04): "I cannot sign in and have no workaround." Task blocked, customer states there is no workaround. Not verified as an incident.

## Changes since the previous period

Compared with 2026-10-13 up to, but not including, 2026-11-12. Feedback analyzed: 7 before, 8 now.

| Problem | Before | Now | Change |
|---|---|---|---|
| login access | 0 | 1 | new |
| exports reporting | 2 | 4 | growing |
| notifications | 1 | 1 | unchanged |
| latency | 3 | 1 | shrinking |
| billing | 1 | 0 | not reported |

These are record counts. Small differences can be chance, and more feedback overall raises every count.

## Ranked problems

Scores rank what to investigate first. They do not measure reach, revenue or effort.

### 1. Exports and reporting: 4 record(s) from 3 source(s)

- **Priority score:** 43 of 100 (frequency 8, severity 15.3125, sources 15, recency 5; formula discovery-priority-v1)
- **Status:** recurring; pending PM review
- **Known customers:** 3
- **Next step:** Review the evidence, reproduce the reported problems and interview affected customers.
- **Uncertainty:** 1 record(s) have no customer ID, so the number of affected customers is unknown. Records in one theme may have different root causes. Labels come from mock keyword rules.
- **All evidence IDs:** ticket:t1, survey:s1, review:r2, ticket:t4

Evidence:

- ticket:t1 (2026-12-01, severity 4): "CSV export fails every time. I cannot complete my weekly report."
- ticket:t4 (2026-12-08, severity 4): "CSV export fails every time. I cannot complete my weekly report."
- review:r2 (2026-12-07, severity 2): "The export button is hard to find."
- survey:s1 (2026-12-02, severity 1): "Please add scheduled CSV exports."

### 2. Login and access: 1 record(s) from 1 source(s)

- **Priority score:** 42 of 100 (frequency 2, severity 35, sources 5, recency 0; formula discovery-priority-v1)
- **Status:** contains a critical report, sparse evidence; pending PM review
- **Known customers:** 1
- **Next step:** Triage the critical report urgently and verify it with the reporting customer, whatever the score.
- **Uncertainty:** Sparse evidence: fewer than 3 records or only one source. Records in one theme may have different root causes. Labels come from mock keyword rules.
- **All evidence IDs:** ticket:t2

Evidence:

- ticket:t2 (2026-12-04, severity 5): "I cannot sign in and have no workaround."

### 3. Notifications: 1 record(s) from 1 source(s)

- **Priority score:** 26 of 100 (frequency 2, severity 8.75, sources 5, recency 10; formula discovery-priority-v1)
- **Status:** sparse evidence; pending PM review
- **Known customers:** 1
- **Next step:** Check for more evidence before investing. Contact the reporting customer(s) if known.
- **Uncertainty:** Sparse evidence: fewer than 3 records or only one source. Records in one theme may have different root causes. Labels come from mock keyword rules.
- **All evidence IDs:** ticket:t3

Evidence:

- ticket:t3 (2026-12-06, severity 2): "Notification settings are confusing."

### 4. Speed and loading: 1 record(s) from 1 source(s)

- **Priority score:** 25 of 100 (frequency 2, severity 17.5, sources 5, recency 0; formula discovery-priority-v1)
- **Status:** sparse evidence; pending PM review
- **Known customers:** 1
- **Next step:** Check for more evidence before investing. Contact the reporting customer(s) if known.
- **Uncertainty:** Sparse evidence: fewer than 3 records or only one source. Records in one theme may have different root causes. Labels come from mock keyword rules.
- **All evidence IDs:** review:r1

Evidence:

- review:r1 (2026-12-03, severity 3): "Reports take two minutes to load."

## Praise

- survey:s2 (onboarding): "Love the new onboarding."

## Needs a human check

- ticket:t1: confirm whether workaround exists
- ticket:t2: critical severity
- review:r2: possible prompt injection
- ticket:t4: confirm whether workaround exists

## Data quality

| Stored records | Analyzed | Duplicates | Waiting for analysis | Analysis failed | Edited, needs review |
|---|---|---|---|---|---|
| 8 | 8 | 0 | 0 | 0 | 0 |

Every stored record is accounted for.

## Limitations

- Scores rank discovery work. They do not measure reach, revenue, effort or business impact.
- Counts describe stored feedback only, not the whole customer base.
- Severity reflects what customers stated. No incident has been verified.
- Rows rejected during import are not counted here, because they may have no valid date.
- "New" means not reported in the previous period. It may have been reported earlier.

