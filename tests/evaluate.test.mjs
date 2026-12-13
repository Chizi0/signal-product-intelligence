// Checks the evaluation maths and the labeled data. It does not judge the classifier: see docs/EVALUATION-RESULTS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { interval, loadLabels, macroF1, parseCsv, predict, score } from '../scripts/evaluate.mjs';

const schema = JSON.parse(readFileSync(new URL('../schemas/analysis.schema.json', import.meta.url), 'utf8')).properties;

test('macro-F1 matches a hand calculation', () => {
  // a: 1 right, 2 labeled, 1 predicted = 2/3. b: 1 right, 1 labeled, 2 predicted = 2/3. c: labeled once, never predicted = 0.
  const r = macroF1(['a', 'a', 'b', 'c'], ['a', 'b', 'b', null]);
  assert.equal(r.macro_f1, 0.444);
  assert.deepEqual([r.per_class.a.precision, r.per_class.a.recall, r.per_class.c.f1], [1, 0.5, 0]);
  assert.equal(macroF1(['a', 'b'], ['a', 'b']).macro_f1, 1);
});

test('interval matches known Wilson values', () => {
  assert.deepEqual(interval(5, 10), [0.237, 0.763]);
  assert.deepEqual(interval(0, 5), [0, 0.434]);
});

test('severity, critical and failure counts match a hand calculation', () => {
  const L = (category, severity) => ({ category, theme_key: 'other', severity });
  const P = (category, severity, flags = []) => ({ analysis: { category, theme_key: 'other', severity }, review_flags: flags });
  const r = score([L('bug', 5), L('bug', 5), L('praise', 1), L('other', 2)], [P('bug', 5), P('bug', 3), P('praise', 5), { analysis: null, review_flags: ['analysis_failed'] }]);
  assert.deepEqual([r.critical.labeled, r.critical.caught, r.critical.false_alarms, r.critical_missed_and_unflagged], [2, 1, 1, 1]);
  assert.deepEqual([r.completed, r.severity.mean_absolute_error, r.severity.rated_too_low, r.severity.rated_too_high], [3, 2, 1, 1]);
  assert.equal(r.category.accuracy, 0.75);
});

test('labels are valid, unique and evenly split', () => {
  const labels = loadLabels();
  assert.equal(labels.length, 120);
  assert.equal(new Set(labels.map((l) => l.text.toLowerCase())).size, 120);
  for (const l of labels) {
    assert.ok(schema.category.enum.includes(l.category) && schema.theme_key.enum.includes(l.theme_key), l.id);
    assert.ok(Number.isInteger(l.severity) && l.severity >= 1 && l.severity <= 5, l.id);
  }
  for (const c of schema.category.enum) assert.equal(labels.filter((l) => l.category === c && l.split === 'held_out').length * 2, labels.filter((l) => l.category === c).length, c);
});

test('every quote is real, and personal details never reach the classifier', () => {
  const labels = loadLabels();
  const out = predict(labels);
  for (const p of out) if (p.analysis?.evidence_excerpt) assert.ok(p.redacted_text.includes(p.analysis.evidence_excerpt));
  for (const s of ['accounts@example.com', 'sam@example.com', 'jo@example.com', '415-555-0134']) {
    assert.ok(labels.some((l) => l.text.includes(s)));
    assert.ok(!JSON.stringify(out).includes(s), s);
  }
});

test('published results hold no held-out mistakes', () => {
  const held = loadLabels().filter((l) => l.split === 'held_out');
  const text = readFileSync(new URL('../outputs/evaluation.mock.json', import.meta.url), 'utf8');
  for (const l of held) assert.ok(!text.includes(l.id) && !text.includes(JSON.stringify(l.text).slice(1, -1)), l.id);
});

test('CSV reader handles quotes and commas', () => {
  assert.deepEqual(parseCsv('a,b\n"x, ""y""",2\n'), [{ a: 'x, "y"', b: '2' }]);
});
