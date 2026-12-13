# Labeled evaluation set
`labels.csv` holds 120 synthetic feedback examples with the expected category, theme and severity: 60 for development and 60 held out.

**Where the labels came from:** Claude wrote the examples and suggested the labels. On 2026-12-13 the product owner approved all 120 as drafted, as a set. There was one reviewer, no label was changed, and no second person labeled them independently.

**Rules used**
- Billing and integration problems keep those categories, even when they are also bugs.
- Mixed messages are labeled by the part a product manager could act on.
- A blocked task is severity 4 if there is another way or the customer does not say, and 5 only if there is clearly no way around it. Data loss and security or privacy problems are also 5.

**Using it**
- Run `node scripts/evaluate.mjs`. It tests the classifier in `workflows/w02-analyze.json` and needs no database.
- Improve a classifier with the development half only. The held-out half is for a final check, so the script prints its totals but never its individual mistakes. Do not read held-out mistakes to tune rules or prompts.

**Limits:** the author knew how the keyword rules work, the text is invented, and 12 critical examples are too few for a precise result. Duplicates and malformed rows are covered by the automated tests, not here.
