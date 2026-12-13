// Measures the classifier in the exported W02 workflow against evaluation/labels.csv.
// Prints results and writes outputs/evaluation.mock.json. No database, no AI and no network.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { rows.push([...row, cell]); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

export const loadLabels = () => parseCsv(read('evaluation/labels.csv')).map((r) => ({ ...r, severity: Number(r.severity) }));

// Runs the same nodes as n8n: redact (W01), classify, then check the quote (W02).
export function predict(labels) {
  const w01 = JSON.parse(read('workflows/w01-ingest.json'));
  const w02 = JSON.parse(read('workflows/w02-analyze.json'));
  const run = (wf, name, items) => {
    const settings = Object.fromEntries(wf.nodes.find((n) => n.name === 'Run Settings').parameters.assignments.assignments.map((a) => [a.name, a.value]));
    const $ = () => ({ first: () => ({ json: settings }) });
    return new Function('$input', '$', wf.nodes.find((n) => n.name === name).parameters.jsCode)({ all: () => items, first: () => items[0] }, $);
  };
  let items = labels.map((l) => ({ json: { source: l.source, external_id: l.id, customer_key: null, raw_text: l.text, status: 'accepted', reasons: [] } }));
  items = run(w01, 'Normalize and Redact', items);
  items = run(w02, 'Validate Analysis and Evidence', run(w02, 'MOCK Classify Feedback (No AI)', items));
  return items.map((i) => i.json);
}

const round = (n) => (n === null ? null : Number(n.toFixed(3)));

// A class is scored if it appears in the labels or the predictions. A failed analysis counts as wrong.
export function macroF1(expected, actual) {
  const perClass = {};
  for (const c of [...new Set([...expected, ...actual.filter((a) => a !== null)])].sort()) {
    const tp = expected.filter((e, i) => e === c && actual[i] === c).length;
    const labeled = expected.filter((e) => e === c).length;
    const predicted = actual.filter((a) => a === c).length;
    perClass[c] = { labeled, predicted, correct: tp, precision: round(predicted ? tp / predicted : 0), recall: round(labeled ? tp / labeled : 0), f1: labeled + predicted ? (2 * tp) / (labeled + predicted) : 0 };
  }
  const f1s = Object.values(perClass).map((p) => p.f1);
  for (const p of Object.values(perClass)) p.f1 = round(p.f1);
  return { macro_f1: round(f1s.reduce((a, b) => a + b, 0) / f1s.length), per_class: perClass };
}

// 95% Wilson interval: the plausible range for a proportion from a small sample.
export function interval(k, n) {
  if (!n) return null;
  const z = 1.96;
  const p = k / n;
  const mid = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / (1 + (z * z) / n);
  return [round(Math.max(0, mid - half)), round(Math.min(1, mid + half))];
}

export function score(labels, predictions) {
  const a = predictions.map((p) => p.analysis);
  const n = labels.length;
  const done = a.filter(Boolean).length;
  const same = (key) => labels.filter((l, i) => a[i] && a[i][key] === l[key]).length;
  const critical = labels.map((l, i) => [l.severity === 5, a[i]?.severity === 5]);
  const real = critical.filter(([e]) => e).length;
  const caught = critical.filter(([e, p]) => e && p).length;
  const category = macroF1(labels.map((l) => l.category), a.map((x) => (x ? x.category : null)));
  const tally = (c) => labels.filter((l) => l.category === c).length;
  const common = [...new Set(labels.map((l) => l.category))].sort((x, y) => tally(y) - tally(x))[0];
  return {
    examples: n,
    completed: done,
    category: { accuracy: round(same('category') / n), ...category, always_most_common_macro_f1: macroF1(labels.map((l) => l.category), labels.map(() => common)).macro_f1 },
    theme_accuracy: round(same('theme_key') / n),
    severity: {
      exact: round(same('severity') / n),
      mean_absolute_error: done ? round(labels.reduce((s, l, i) => s + (a[i] ? Math.abs(a[i].severity - l.severity) : 0), 0) / done) : null,
      rated_too_low: labels.filter((l, i) => a[i] && a[i].severity < l.severity).length,
      rated_too_high: labels.filter((l, i) => a[i] && a[i].severity > l.severity).length
    },
    critical: { labeled: real, caught, recall: real ? round(caught / real) : null, recall_95_percent_interval: interval(caught, real), false_alarms: critical.filter(([e, p]) => !e && p).length },
    flagged_for_review: predictions.filter((p) => p.review_flags.length).length,
    critical_missed_and_unflagged: labels.filter((l, i) => l.severity === 5 && a[i]?.severity !== 5 && !predictions[i].review_flags.length).length
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const labels = loadLabels();
  const predictions = predict(labels);
  const pick = (split) => labels.map((l, i) => i).filter((i) => labels[i].split === split);
  const part = (idx) => score(idx.map((i) => labels[i]), idx.map((i) => predictions[i]));
  const provenance = predictions[0].provenance;
  const result = {
    classifier: { model_id: provenance.model_id, prompt_version: provenance.prompt_version, is_ai_generated: provenance.is_ai_generated, cost_usd: 0 },
    data: 'Synthetic. Labels drafted by Claude and approved as drafted by the product owner.',
    held_out: part(pick('held_out')),
    development: part(pick('development')),
    // Development only. Held-out mistakes are never written out.
    development_mistakes: pick('development').filter((i) => predictions[i].analysis?.category !== labels[i].category || (labels[i].severity === 5) !== (predictions[i].analysis?.severity === 5))
      .map((i) => ({ id: labels[i].id, text: labels[i].text, tags: labels[i].tags, expected: [labels[i].category, labels[i].severity], got: predictions[i].analysis && [predictions[i].analysis.category, predictions[i].analysis.severity] }))
  };
  writeFileSync(new URL('../outputs/evaluation.mock.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 1));
}
