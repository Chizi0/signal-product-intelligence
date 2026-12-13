// Runs the JavaScript from the exported W01 to W04 workflows against a separate signal_test_periods database.
// Needs the database container (scripts/setup-db.sh). It recreates that database and never touches signal.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DB = 'signal_test_periods';
const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const load = (f) => JSON.parse(read('workflows/' + f));
const mock = load('signal-mock-pipeline.json');
const w01 = load('w01-ingest.json');
const w02 = load('w02-analyze.json');
const w03 = load('w03-aggregate.json');
const w04 = load('w04-digest.json');
const node = (wf, name) => wf.nodes.find((n) => n.name === name);
const settingsOf = (wf) => Object.fromEntries(node(wf, 'Run Settings').parameters.assignments.assignments.map((a) => [a.name, a.value]));
const CURRENT = read('fixtures/feedback.csv');
const PREVIOUS = read('fixtures/feedback-previous-period.csv');
const HEADER = 'source,external_id,customer_key,occurred_at,text\n';
const NOW = '2026-12-12T00:00:00Z';
const BEFORE = '2026-11-12T00:00:00Z';

const args = (user, db) => ['compose', 'exec', '-T', 'db', 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db];
const opts = (input) => ({ cwd: root, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1e8 });
const admin = (sql, db = DB) => execFileSync('docker', args('postgres', db), opts(sql)).trim();
const app = (sql) => execFileSync('docker', args('signal_app', DB), opts(sql)).trim();
const appFails = (sql) => {
  const r = spawnSync('docker', args('signal_app', DB), opts(sql));
  assert.notEqual(r.status, 0, 'expected the database to refuse: ' + sql.slice(0, 200));
  return r.stderr;
};
const lit = (v) => (v === null ? 'NULL' : "'" + String(v).replaceAll("'", "''") + "'");
const json = (v) => lit(JSON.stringify(v)) + '::jsonb';
// Runs one Code node. `outputs` holds what earlier nodes returned, for $('Node name').
const code = (wf, name, items, outputs = {}) => {
  const all = { 'Run Settings': settingsOf(wf), ...outputs };
  const $ = (n) => { assert.ok(n in all, 'unknown node ' + n); return { first: () => ({ json: all[n] }) }; };
  return new Function('$input', '$', '$execution', node(wf, name).parameters.jsCode)({ all: () => items, first: () => items[0] }, $, { id: 'test' });
};
const startRun = (w) => app(`SELECT signal.start_run(${lit(w)}, 'test')`);
const count = (table, where = 'true') => Number(admin(`SELECT count(*) FROM signal.${table} WHERE ${where}`));
const reset = () => admin('TRUNCATE signal.digest, signal.theme_snapshot_evidence, signal.theme_snapshot, signal.period_snapshot, signal.analysis, signal.errors, signal.feedback_revision, signal.feedback, signal.run');

function ingest(csv) {
  let items = [{ json: { csv_text: csv } }];
  for (const name of ['Parse and Validate Rows', 'Normalize and Redact', 'Build Import Batch']) items = code(w01, name, items);
  app(`SELECT signal.ingest_batch(${lit(startRun('W01 Ingest'))}, 'redact-v1', ${json(items[0].json.rows)})`);
}
function analyze() {
  const run = startRun('W02 Analyze');
  for (;;) {
    const batch = JSON.parse(app(`SELECT signal.claim_batch(${lit(run)}, 20, 1000, 120, 3)`));
    if (!batch.count) break;
    let items = [{ json: { batch } }];
    for (const name of ['Unpack Records', 'MOCK Classify Feedback (No AI)', 'Simulate Provider Faults (Test Only)', 'Validate Analysis and Evidence', 'Build Results']) items = code(w02, name, items);
    const b = items[0].json;
    app(`SELECT signal.save_analysis(${lit(run)}, ${json(b.results)}, ${lit(b.model_id)}, ${lit(b.prompt_version)}, 3)`);
  }
  app(`SELECT signal.finish_run(${lit(run)})`);
}
const seed = (...csvs) => { reset(); csvs.forEach(ingest); analyze(); };
const bounds = (end, days) => `${lit(end)}::timestamptz - make_interval(days => ${days}), ${lit(end)}::timestamptz`;

function buildSnapshot(end, days = 30) {
  const settings = { ...settingsOf(w03), window_end_utc: end, window_days: days };
  const period = JSON.parse(app(`SELECT signal.load_period(${bounds(end, days)})`));
  const out = { 'Run Settings': settings, 'Load Period': { period } };
  let items = code(w03, 'Unpack Period Records', [{ json: { period } }], out);
  for (const name of ['Group Recurring Problems', 'Score Discovery Priority']) items = code(w03, name, items, out);
  if (items[0].json.critical_records.length) items = code(w03, 'Prepare Critical Escalations', items, out);
  items = code(w03, 'Build Intelligence Report', items, out);
  return { full: items[0].json, ...code(w03, 'Build Period Snapshot', items, out)[0].json };
}
const saveSql = (run, s, end, days = 30, formula = 'discovery-priority-v1') => `SELECT signal.save_snapshot(${lit(run)}, ${bounds(end, days)}, ${lit(formula)}, ${json(s.report)}, ${json(s.themes)})`;
const aggregate = (end, days) => { const s = buildSnapshot(end, days); return { ...s, saved: JSON.parse(app(saveSql(startRun('W03 Aggregate'), s, end, days))) }; };
function digest(end = NOW, days = 30) {
  const data = JSON.parse(app(`SELECT signal.load_digest(${bounds(end, days)}, 'discovery-priority-v1')`));
  const compared = code(w04, 'Compare Periods', [{ json: { data } }]);
  const d = code(w04, 'Build Markdown Digest', compared)[0].json;
  const saved = JSON.parse(app(`SELECT signal.save_digest(${lit(startRun('W04 Digest'))}, ${lit(d.snapshot_id)}, ${lit(d.previous_id)}, ${lit(d.digest_markdown)})`));
  return { md: d.digest_markdown, comparison: compared[0].json.comparison, saved };
}

function mockReport(csv) {
  const run = (name, items) => code(mock, name, items);
  let items = run('Flag Duplicates', run('Normalize and Redact', run('Parse and Validate Rows', [{ json: { csv_text: csv } }])));
  const ok = items.filter((i) => i.json.status === 'accepted');
  items = [...run('Validate Analysis and Evidence', run('MOCK Classify Feedback (No AI)', ok)), ...items.filter((i) => i.json.status !== 'accepted')];
  items = run('Score Discovery Priority', run('Group Recurring Problems', items));
  if (items[0].json.critical_records.length) items = run('Prepare Critical Escalations', items);
  return run('Build Intelligence Report', items)[0].json;
}

before(() => {
  admin(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`, 'postgres');
  admin(`CREATE DATABASE ${DB}`, 'postgres');
  execFileSync('scripts/migrate.sh', [DB], opts());
});
after(() => admin(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`, 'postgres'));

test('W03 reuses the mock pipeline code, and W03 and W04 share settings', () => {
  for (const name of ['Group Recurring Problems', 'Score Discovery Priority', 'Prepare Critical Escalations', 'Build Intelligence Report']) assert.equal(node(w03, name).parameters.jsCode, node(mock, name).parameters.jsCode, name);
  assert.deepEqual(settingsOf(w03), settingsOf(w04));
  const escape = (wf) => node(wf, 'Build Markdown Digest').parameters.jsCode.match(/const safe = [\s\S]*?;\n/)[0];
  assert.equal(escape(w04), escape(mock));
});

test('stored feedback gives the same problems, scores and evidence as the mock pipeline', () => {
  seed(CURRENT);
  const { report } = buildSnapshot(NOW);
  const expected = mockReport(CURRENT);
  for (const key of ['window', 'summary', 'critical_escalations', 'opportunities', 'unscored_themes', 'praise']) assert.deepEqual(report[key], expected[key], key);
  assert.deepEqual(report.review_queue.map((r) => r.record_id).sort(), expected.review_queue.map((r) => r.record_id).sort());
});

test('T14/T20 saved themes match hand calculation and link to their evidence', () => {
  aggregate(NOW);
  assert.deepEqual(admin('SELECT theme_key, rank, score, record_count, distinct_sources, distinct_customers, round(severity_mean, 2) FROM signal.theme_snapshot ORDER BY rank').split('\n'),
    ['exports_reporting|1|43|4|3|3|2.75', 'login_access|2|42|1|1|1|5.00', 'notifications|3|26|1|1|1|2.00', 'latency|4|25|1|1|1|3.00']);
  assert.equal(count('theme_snapshot t', 't.record_count <> (SELECT count(*) FROM signal.theme_snapshot_evidence e WHERE e.theme_snapshot_id = t.id)'), 0);
});

test('T17 recalculating with no change adds nothing; a change adds a version and keeps the old one', () => {
  seed(CURRENT);
  assert.deepEqual([aggregate(NOW).saved.version, count('period_snapshot')], [1, 1]);
  const first = admin('SELECT * FROM signal.period_snapshot');
  const again = aggregate(NOW).saved;
  assert.deepEqual([again.version, again.is_new, count('period_snapshot'), count('theme_snapshot')], [1, false, 1, 4]);
  ingest(HEADER + 'ticket,new1,c20,2026-12-09T12:00:00Z,CSV export fails again');
  analyze();
  const next = aggregate(NOW).saved;
  assert.deepEqual([next.version, next.is_new], [2, true]);
  assert.equal(admin('SELECT * FROM signal.period_snapshot WHERE version = 1'), first);
  assert.equal(admin("SELECT string_agg(t.record_count::text, ',' ORDER BY p.version) FROM signal.theme_snapshot t JOIN signal.period_snapshot p ON p.id = t.period_snapshot_id WHERE t.theme_key = 'exports_reporting'"), '4,5');
});

test('T15 a period includes its start and excludes its end, so no record is in two periods', () => {
  seed(HEADER + ['a,2026-11-12T00:00:00Z', 'b,2026-12-11T23:59:59Z', 'c,2026-12-12T00:00:00Z', 'd,2026-11-11T23:59:59Z', 'e,2026-12-12T00:30:00+01:00'].map((r, i) => `ticket,${r.split(',')[0]},c${i},${r.split(',')[1]},CSV export fails`).join('\n'));
  const ids = (end) => buildSnapshot(end).report.opportunities.flatMap((o) => o.evidence_ids);
  assert.deepEqual(ids(NOW), ['ticket:a', 'ticket:e', 'ticket:b']);
  assert.deepEqual(ids(BEFORE), ['ticket:d']);
});

test('the digest shows new, growing, shrinking, unchanged and no longer reported problems', () => {
  seed(PREVIOUS, CURRENT);
  aggregate(BEFORE);
  aggregate(NOW);
  const { md, comparison } = digest();
  assert.deepEqual(comparison.themes.map((t) => [t.theme_key, t.before, t.now, t.change]), [
    ['login_access', 0, 1, 'new'], ['exports_reporting', 2, 4, 'growing'], ['notifications', 1, 1, 'unchanged'], ['latency', 3, 1, 'shrinking'], ['billing', 1, 0, 'not reported']]);
  assert.ok(md.includes('| exports reporting | 2 | 4 | growing |'));
  assert.ok(md.includes('Feedback analyzed: 7 before, 8 now.'));
});

test('T20 digest totals match the saved snapshot', () => {
  const { md } = digest();
  for (const row of admin("SELECT t.rank, t.score, t.record_count FROM signal.theme_snapshot t JOIN signal.period_snapshot p ON p.id = t.period_snapshot_id WHERE p.window_end = '2026-12-12Z'").split('\n')) {
    const [rank, score, records] = row.split('|');
    const section = md.split('### ' + rank + '. ')[1].split('\n#')[0];
    assert.ok(section.includes(`**Priority score:** ${score} of 100`) && section.includes(`: ${records} record(s) from`), row);
  }
  assert.ok(md.includes('Feedback analyzed: 8 of 8 stored records'));
  assert.ok(md.includes('Every stored record is accounted for.'));
});

test('the same digest is stored once', () => {
  const before = count('digest');
  assert.equal(digest().saved.is_new, false);
  assert.equal(count('digest'), before);
});

test('a missing or empty earlier period is explained, not reported as all new', () => {
  seed(CURRENT);
  aggregate(NOW);
  const none = digest();
  assert.equal(none.comparison.status, 'no_previous_period');
  assert.match(none.md, /window ending 2026-11-12/);
  aggregate(BEFORE);
  const empty = digest();
  assert.equal(empty.comparison.status, 'previous_period_empty');
  assert.match(empty.md, /has no analyzed feedback/);
  assert.ok(!/\| new \|/.test(none.md + empty.md));
});

test('periods of a different length are not compared', () => {
  seed(PREVIOUS, CURRENT);
  aggregate(BEFORE, 7);
  aggregate(NOW);
  assert.equal(digest().comparison.status, 'no_previous_period');
});

test('T12 critical reports outside the period still appear, and gaps in the data are stated', () => {
  seed(CURRENT, HEADER + 'ticket,old,c30,2026-01-05T00:00:00Z,You deleted all our data!');
  aggregate(NOW);
  const { md } = digest();
  assert.match(md, /Critical reports needing urgent triage: 2/);
  assert.match(md, /\*\*ticket:old\*\* \([^)]*outside the reporting period\)/);
  ingest(HEADER + 'ticket,late,c31,2026-12-09T00:00:00Z,Reports take ages to load');
  assert.equal(buildSnapshot(NOW).report.data_quality.waiting_for_analysis, 1);
  analyze();
  assert.match(digest().md, /\*\*Out of date:\*\* 1 record/);
});

test('customer text cannot add links, HTML or formatting to the digest', () => {
  seed(HEADER + 'ticket,1,c1,2026-12-10,You deleted all our data! See [refund](http://evil.example) <img src=x> # now www.evil.example');
  aggregate(NOW);
  const { md } = digest();
  assert.ok(md.includes('deleted all our data'));
  for (const bad of [/(?<!\\)\[refund/, /(?<!\\)\]\(/, /http:\/\//, /(?<!\\)<img/, /(?<!\\)# now/, /www\.evil/]) assert.doesNotMatch(md, bad);
});

test('invented or mismatched evidence is refused and nothing is saved', () => {
  seed(PREVIOUS, CURRENT);
  const s = buildSnapshot(NOW);
  const other = buildSnapshot(BEFORE);
  const bad = [
    s.themes.map((t, i) => (i ? t : { ...t, record_count: t.record_count + 1 })),
    s.themes.map((t, i) => (i ? t : { ...t, analysis_ids: [...t.analysis_ids.slice(1), other.themes[0].analysis_ids[0]] })),
    s.themes.map((t, i) => (i ? t : { ...t, analysis_ids: [...t.analysis_ids.slice(1), s.themes[1].analysis_ids[0]] }))
  ];
  for (const themes of bad) assert.match(appFails(saveSql(startRun('W03 Aggregate'), { ...s, themes }, NOW)), /evidence_does_not_match_count/);
  assert.deepEqual([count('period_snapshot'), count('theme_snapshot')], [0, 0]);
});

test('analysis from another model is refused rather than labelled as mock', () => {
  seed(CURRENT);
  admin("UPDATE signal.analysis SET model_id = 'some-model', is_ai_generated = true WHERE severity = 5");
  assert.throws(() => buildSnapshot(NOW), /another model/);
});

test('a digest needs a saved period', () => {
  seed(CURRENT);
  assert.match(appFails(`SELECT signal.load_digest(${bounds(NOW, 30)}, 'discovery-priority-v1')`), /no_snapshot_for_period/);
});

test('two calculations at the same time save one version', async () => {
  seed(CURRENT);
  const s = buildSnapshot(NOW);
  const go = (run) => new Promise((resolve, reject) => {
    const p = spawn('docker', args('signal_app', DB), { cwd: root });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (c) => (c === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
    p.stdin.end(`BEGIN; ${saveSql(run, s, NOW)}; SELECT pg_sleep(1) \\g /dev/null\nCOMMIT;`);
  });
  const results = await Promise.all([startRun('W03 Aggregate'), startRun('W03 Aggregate')].map(go));
  assert.deepEqual(results.map((r) => r.is_new).sort(), [false, true]);
  assert.equal(count('period_snapshot'), 1);
});

test('the n8n user cannot change saved periods or digests directly', () => {
  for (const t of ['period_snapshot', 'theme_snapshot', 'theme_snapshot_evidence', 'digest']) assert.match(appFails(`DELETE FROM signal.${t}`), /permission denied/, t);
  assert.match(appFails('UPDATE signal.theme_snapshot SET score = 100'), /permission denied/);
});

test('T18 W03 and W04 exports hold no credentials, run only by hand, and save no run data', () => {
  for (const w of [w03, w04]) {
    assert.ok(w.nodes.every((n) => !n.credentials) && !('shared' in w));
    assert.equal(w.active, false);
    assert.deepEqual(w.nodes.filter((n) => /trigger|webhook/i.test(n.type)).map((n) => n.type), ['n8n-nodes-base.manualTrigger']);
    for (const k of ['saveDataErrorExecution', 'saveDataSuccessExecution']) assert.equal(w.settings[k], 'none');
    assert.equal(w.settings.saveManualExecutions, false);
  }
});
