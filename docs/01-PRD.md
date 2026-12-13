# Product requirements document
## Problem and hypothesis
Feedback lives in tickets, surveys, reviews and interviews. Manual synthesis is slow, fragmented and biased toward loud customers. We hypothesize that traceable AI-assisted synthesis reduces review effort without degrading decision quality.
## Users
Primary: PM at a small B2B SaaS team with hundreds of feedback items and limited research capacity. Secondary: product ops, CX, PMM and founders. Initial persona is an assumption to validate, not a researched market claim.
## Jobs to be done
When preparing a roadmap review, I need to see recurring problems, affected customers, source evidence and uncertainty so I can prioritize discovery rather than read every ticket. When new issues appear, I need to distinguish an emerging problem from duplicate complaints.
## Goals and non-goals
Goals: unify feedback, classify it, surface themes, rank discovery opportunities, show evidence and capture human decisions. Non-goals: autonomous roadmap changes, live competitor scraping, real patient data, multi-tenant SaaS, automatic ticket creation, real-time monitoring or revenue prediction in v1.
## MVP user stories and acceptance
| ID | Story | Acceptance |
|---|---|---|
| R1 | Import feedback from CSV | Valid rows accepted; malformed rows quarantined with reason; rerun creates no duplicates. |
| R2 | See consistent classifications | Every accepted record has schema-valid analysis or explicit failed status. |
| R3 | Understand themes | Each theme includes count, date window, distinct source count, available distinct customer count, and links to source record IDs. |
| R4 | Rank opportunities | Display transparent score, inputs, uncertainty and formula version; never invent reach or revenue. |
| R5 | Review recommendations | PM can approve for discovery, reject or defer with reason; decision persists with timestamp and actor. |
| R6 | Receive digest | Generate weekly Markdown report locally; include new themes, changes, evidence and limitations. No automatic sending in MVP. |
| R7 | Recover failures | Failed records retry within limits; failure reasons and run IDs visible; reruns do not duplicate results. |
| R8 | Review evidence | Show redacted excerpts and source IDs; no unsupported quote or invented customer identity. |
## UX
Dashboard: overview cards (volume, new themes, pending review, failures); theme list with date/source filters; theme detail with evidence, score and review actions; run history. Empty, loading, error and sparse-data states required. V1 may use a generated report before a web UI exists.
## Success targets (proposed, not achieved)
At least 95% valid records processed; 100% duplicate replay protection on fixture suite; macro-F1 >=0.80 for primary category on held-out labeled data; 100% evidence IDs resolve; zero fabricated quotes in test set; >=50% reduction in median time to prepare a comparable feedback report in a small PM usability study; cost per 100 records tracked with target <=$1 subject to model selection. No production reliability claim from small tests.
## Launch
Local synthetic demo -> internal usability test with 3–5 PMs using synthetic or consented redacted feedback -> revise taxonomy and scoring -> optional opt-in pilot. Exit each stage only after acceptance tests and human review. Future: approved Zendesk/Intercom integrations, competitor RSS, Slack digest, semantic clustering and workspace auth.
