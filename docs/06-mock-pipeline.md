# Mock pipeline guide
The first working SIGNAL workflow. It turns synthetic feedback into a ranked, evidence-backed JSON report and a readable Markdown digest.

**This is mock analysis, not AI.** Fixed keyword rules label the feedback. There are no API calls, no cost and no external messages. The results show that the pipeline works, not that its labels would be accurate on real feedback.

## Run it
1. Open http://localhost:5678/workflow/gOzue6cjufUcX4z2 and select **Execute workflow**.
2. Open **Build Markdown Digest** and copy `digest_markdown` to read or share the digest. `outputs/sample-digest.mock.md` is an example.
3. Open **Build Intelligence Report** to see the JSON. `outputs/sample-report.mock.json` is a saved copy from a live run.

To use other synthetic data, replace the CSV in **Load Synthetic Feedback**. Keep the same header row. The reporting window is fixed in **Run Settings**, so results are repeatable; change `window_end_utc` if your data has other dates.

## What each node does
| Node | Purpose for a PM |
|---|---|
| Run Signal Manually | Starts a run. Nothing runs on a schedule. |
| Run Settings | Holds the reporting window, limits, formula version and mock setting in one place. |
| Load Synthetic Feedback | Holds the sample CSV, a copy of `fixtures/feedback.csv`. |
| Parse and Validate Rows | Checks each row. Bad rows are set aside with a reason, not lost. |
| Normalize and Redact | Tidies text and hides emails, phone numbers and obvious secrets before analysis. |
| Flag Duplicates | Stops one complaint counting twice. Different customers saying the same thing still count separately. An edited record goes to review. |
| Is Record Accepted? | Sends clean records to analysis. The rest skip ahead to be reported. |
| MOCK Classify Feedback (No AI) | Labels theme, category, sentiment and severity, and picks a supporting quote. A real AI step would replace this node. |
| Validate Analysis and Evidence | Rejects labels outside the agreed list and quotes the customer did not write. |
| Collect All Records | Brings both paths together so every row is accounted for. |
| Group Recurring Problems | Counts records, sources and known customers per theme. |
| Score Discovery Priority | Applies the documented formula and ranks themes. |
| Any Critical Reports? | Checks for severity 5 reports, whatever their score. |
| Prepare Critical Escalations | Lists critical reports for urgent human triage. It does not notify anyone. |
| Build Intelligence Report | Produces the JSON report with evidence, score workings, data quality and limitations. |
| Build Markdown Digest | Turns the report into a readable page from a fixed template. Shows up to 5 quotes per problem and lists every evidence ID. Nothing is sent or saved to disk. |

## Not built yet
In this workflow: PostgreSQL storage and memory between runs (W01 Ingest and W02 Analyze now provide both, with retries and leases, but this demo does not use them), real AI, digest comparison with earlier periods (W03 Aggregate and W04 Digest now do this), saved PM decisions, error workflow and dashboard. This is a slice across M1 to M3. W01 Ingest covers M1. W02 Analyze and `scripts/evaluate.mjs` cover M2, apart from the optional AI provider. W03 Aggregate and W04 Digest cover M3.

## Export and test
```
node scripts/export-workflow.mjs
node --test tests/pipeline.test.mjs   # this workflow only; needs no database
```
Needs Node 22 and the local n8n container. The export script removes the owner name and email that n8n adds. Export again after any change in n8n: the tests read the exported file.

To import elsewhere, use **Import from file** in n8n. Close the workflow in your browser before importing over the existing copy, because the editor's autosave can overwrite the import.
