# Implementation milestones
M0: inspect environment, confirm n8n version and local/cloud choice, decide dependency pins and provider budget. Human approval before implementation.
M1: repository skeleton, Docker Compose or documented equivalent, migrations, ingestion workflow export, synthetic fixture, test runner and README. Demonstrate import, invalid-row quarantine and idempotent replay. No paid AI required.
M2: analysis workflow with deterministic mock adapter, schema validation, evidence checking, retry/error handling and prompt version. Optional provider only after approval. Add evaluation harness.
M3: aggregation workflow, deterministic score, critical flag, Markdown digest and integration tests. Demonstrate full pipeline on fixtures.
M4: lightweight dashboard, filterable theme list, evidence detail, review actions and run status. No production exposure; add access controls before deployment.
M5: usability study, documentation, demo video/storyboard, portfolio case study distinguishing actual measurements from hypotheses. Optional authorized live source connector.
## Expected output tree
workflows/ (exported JSON); db/migrations/; src/ (adapter, scoring, validation, optional UI); tests/; fixtures/; schemas/; docs/; docker-compose.yml; .env.example; .gitignore; README.md. Exact organization may change with justification. Do not create empty implementation files just to appear complete.
## Definition of done per milestone
Runnable instructions; automated tests and actual output; documented versions and assumptions; no secrets; clear limitations; product-owner approval before moving to next milestone.
