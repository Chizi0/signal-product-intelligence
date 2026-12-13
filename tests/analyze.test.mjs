// Runs the JavaScript from the exported W02 workflow against a separate signal_test_analyze database.
// Needs the database container (scripts/setup-db.sh). It recreates that database and never touches signal.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DB = 'signal_test_analyze';
const root = fileURLToPath(new URL('..', import.meta.url));
const load = (f) => JSON.parse(readFileSync(new URL('../workflows/' + f, import.meta.url), 'utf8'));
const w01 = load('w01-ingest.json');
const wf = load('w02-analyze.json');
const w06 = load('w06-errors.json');
const mock = load('signal-mock-pipeline.json');
const node = (from, name) => from.nodes.find((n) => n.name === name);
const setValues = (from, name) => Object.fromEntries(node(from, name).parameters.assignments.assignments.map((a) => [a.name, a.value]));
const SETTINGS = setValues(wf, 'Run Settings');
const fixture = setValues(w01, 'Load Synthetic Feedback').csv_text;

const args = (user, db) => ['compose', 'exec', '-T', 'db', 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db];
const opts = (input) => ({ cwd: root, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const admin = (sql, db = DB) => execFileSync('docker', args('postgres', db), opts(sql)).trim();
const app = (sql) => execFileSync('docker', args('signal_app', DB), opts(sql)).trim();
const appFails = (sql) => {
  const r = spawnSync('docker', args('signal_app', DB), opts(sql));
  assert.notEqual(r.status, 0, 'expected the database to refuse: ' + sql);
  return r.stderr;
};
const lit = (v) => "'" + String(v).replaceAll("'", "''") + "'";
const runCode = (from, name, items, settings) => {
  const $ = () => ({ first: () => ({ json: settings }) });
  return new Function('$input', '$', node(from, name).parameters.jsCode)({ all: () => items, first: () => items[0] }, $);
};

// Same steps and limits as the workflow. Retry pauses are skipped by making retries due at once.
const claimSql = (run, s = SETTINGS) => `SELECT signal.claim_batch(${lit(run)}, ${s.batch_size}, ${s.max_claims}, ${s.lease_seconds}, ${s.max_attempts})`;
const claim = (run, s = {}) => JSON.parse(app(claimSql(run, { ...SETTINGS, ...s })));
const startRun = () => app("SELECT signal.start_run('W02 Analyze', 'test')");
function analyze(batch, s = SETTINGS) {
  let items = runCode(wf, 'Unpack Records', [{ json: { batch } }], s);
  for (const name of ['MOCK Classify Feedback (No AI)', 'Simulate Provider Faults (Test Only)', 'Validate Analysis and Evidence', 'Build Results']) items = runCode(wf, name, items, s);
  return items[0].json;
}
const saveSql = (run, b) => `SELECT signal.save_analysis(${lit(run)}, ${lit(JSON.stringify(b.results))}::jsonb, ${lit(b.model_id)}, ${lit(b.prompt_version)}, ${SETTINGS.max_attempts})`;
const save = (run, built) => JSON.parse(app(saveSql(run, built)));
function fullRun(faults = {}, overrides = {}) {
  const s = { ...SETTINGS, ...overrides, simulated_faults: JSON.stringify(faults) };
  const run = startRun();
  for (let i = 0; i < 50; i++) {
    const batch = claim(run, s);
    if (batch.count) save(run, analyze(batch, s));
    else if (batch.wait_seconds) admin('UPDATE signal.feedback SET next_attempt_at = now() WHERE next_attempt_at IS NOT NULL');
    else return { i, ...JSON.parse(app(`SELECT signal.finish_run(${lit(run)})`)) };
  }
  throw new Error('the run did not finish');
}
function seed(csv = fixture) {
  admin('TRUNCATE signal.digest, signal.theme_snapshot_evidence, signal.theme_snapshot, signal.period_snapshot, signal.analysis, signal.errors, signal.feedback_revision, signal.feedback, signal.run');
  const s = setValues(w01, 'Run Settings');
  let items = [{ json: { csv_text: csv } }];
  for (const name of ['Parse and Validate Rows', 'Normalize and Redact', 'Build Import Batch']) items = runCode(w01, name, items, s);
  app(`SELECT signal.ingest_batch(signal.start_run('W01 Ingest', 'test'), 'redact-v1', ${lit(JSON.stringify(items[0].json.rows))}::jsonb)`);
}
const many = (n) => 'source,external_id,customer_key,occurred_at,text\n' + Array.from({ length: n }, (_, i) => `ticket,${i},c${i},2026-12-01,CSV export fails`).join('\n');
const status = (id) => admin(`SELECT status || '|' || attempts FROM signal.feedback WHERE source || ':' || external_id = ${lit(id)}`);
const codes = (id) => admin(`SELECT e.code || '|' || e.attempt FROM signal.errors e JOIN signal.feedback f ON f.id = e.feedback_id WHERE f.source || ':' || f.external_id = ${lit(id)} ORDER BY e.id`).split('\n');
const count = (table, where = 'true') => Number(admin(`SELECT count(*) FROM signal.${table} WHERE ${where}`));

before(() => {
  admin(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`, 'postgres');
  admin(`CREATE DATABASE ${DB}`, 'postgres');
  execFileSync('scripts/migrate.sh', [DB], opts());
});
after(() => admin(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`, 'postgres'));

test('W02 uses the same classifier and quote check as the mock pipeline', () => {
  for (const name of ['MOCK Classify Feedback (No AI)', 'Validate Analysis and Evidence']) assert.equal(node(wf, name).parameters.jsCode, node(mock, name).parameters.jsCode, name);
  assert.equal(SETTINGS.simulated_faults, '{}');
});

test('fixture is analyzed once, with the same labels as the mock pipeline', () => {
  seed();
  const r = fullRun();
  assert.deepEqual([r.claimed, r.analyzed, r.retried, r.failed, r.still_waiting, r.critical], [8, 8, 0, 0, 0, 1]);
  const rows = admin("SELECT f.source || ':' || f.external_id, a.theme_key, a.severity FROM signal.analysis a JOIN signal.feedback f ON f.id = a.feedback_id ORDER BY 1").split('\n');
  assert.deepEqual(rows, ['review:r1|latency|3', 'review:r2|exports_reporting|2', 'survey:s1|exports_reporting|1', 'survey:s2|onboarding|1', 'ticket:t1|exports_reporting|4', 'ticket:t2|login_access|5', 'ticket:t3|notifications|2', 'ticket:t4|exports_reporting|4']);
  assert.equal(count('analysis a JOIN signal.feedback f ON f.id = a.feedback_id', 'strpos(f.redacted_text, a.evidence_excerpt) = 0'), 0);
  assert.equal(count('analysis', 'is_ai_generated'), 0);
});

test('running again analyzes nothing and changes nothing', () => {
  const before = admin('SELECT * FROM signal.analysis ORDER BY id');
  const r = fullRun();
  assert.deepEqual([r.claimed, r.analyzed], [0, 0]);
  assert.equal(admin('SELECT * FROM signal.analysis ORDER BY id'), before);
});

test('T08 bad output gets one repair attempt, then is set aside', () => {
  seed();
  const r = fullRun({ 'ticket:t1': ['bad_output'], 'ticket:t4': ['bad_output', 'bad_output', 'bad_output'] });
  assert.equal(status('ticket:t1'), 'analyzed|2');
  assert.equal(status('ticket:t4'), 'analysis_failed|2');
  assert.deepEqual([r.analyzed, r.failed], [7, 1]);
  assert.ok(codes('ticket:t4').includes('invalid_value:category|2'));
  assert.equal(count("analysis a JOIN signal.feedback f ON f.id = a.feedback_id", "f.external_id = 't4'"), 0);
});

test('T09 timeouts and rate limits retry at most 3 times, with growing waits', () => {
  seed();
  const r = fullRun({ 'ticket:t1': ['timeout', 'rate_limit'], 'ticket:t2': ['timeout', 'timeout', 'timeout', 'timeout'] });
  assert.equal(status('ticket:t1'), 'analyzed|3');
  assert.equal(status('ticket:t2'), 'analysis_failed|3');
  assert.deepEqual(codes('ticket:t2'), ['timeout|1', 'timeout|2', 'timeout|3']);
  assert.deepEqual([r.claimed, r.analyzed, r.retried, r.failed], [12, 7, 4, 1]);
  // A mix of bad output and timeouts shares the same limit of 3
  seed();
  fullRun({ 'ticket:t1': ['bad_output', 'timeout', 'timeout', 'timeout'] });
  assert.equal(status('ticket:t1'), 'analysis_failed|3');

  seed(many(1));
  const run = startRun();
  for (const [low, high] of [[1, 3], [2, 6]]) {
    save(run, analyze(claim(run), { ...SETTINGS, simulated_faults: '{"ticket:0":["timeout","timeout"]}' }));
    const wait = Number(admin('SELECT extract(epoch FROM next_attempt_at - (SELECT max(created_at) FROM signal.errors)) FROM signal.feedback'));
    assert.ok(wait >= low && wait <= high, 'wait was ' + wait);
    const paused = claim(run);
    assert.equal(paused.count, 0);
    assert.ok(paused.wait_seconds >= 1 && paused.wait_seconds <= high);
    admin('UPDATE signal.feedback SET next_attempt_at = now()');
  }
});

test('T10 records held by a crashed run are released when the claim expires', () => {
  seed();
  const crashed = startRun();
  const held = claim(crashed, { batch_size: 5 });
  const late = analyze(held);
  const next = startRun();
  assert.equal(claim(next).count, 3, 'held records are not handed out early');
  assert.equal(claim(next).count, 0);
  admin("UPDATE signal.feedback SET lease_until = now() - interval '1 second' WHERE lease_run_id = " + lit(crashed));
  const recovered = claim(next);
  assert.equal(recovered.count, 5);
  assert.ok(recovered.records.every((r) => r.attempt === 2));
  // The crashed run wakes up late: its results must not be saved
  assert.deepEqual(save(crashed, late), { analyzed: 0, retry: 0, failed: 0, stale: 5 });
  assert.equal(save(next, analyze(recovered)).analyzed, 5);
});

test('a record that keeps crashing runs is set aside, and a person can requeue it', () => {
  seed(many(1));
  for (let i = 0; i < 3; i++) {
    const run = startRun();
    assert.equal(claim(run).count, 1);
    app(`SELECT signal.fail_run(${lit(run)}, 'MOCK Classify Feedback (No AI)', 'step_failed')`);
  }
  const r = fullRun();
  assert.deepEqual([r.claimed, r.failed], [0, 1]);
  assert.equal(status('ticket:0'), 'analysis_failed|3');
  assert.match(appFails('SELECT signal.requeue_failed()'), /permission denied/);
  assert.equal(admin('SELECT signal.requeue_failed()'), '1');
  assert.equal(fullRun().analyzed, 1);
});

test('T17 a failed save keeps nothing from that batch, and the next run finishes the work', () => {
  seed();
  const run = startRun();
  const built = analyze(claim(run));
  built.results[4].analysis.evidence_excerpt = 'the customer never said this';
  assert.match(appFails(saveSql(run, built)), /evidence_not_in_source/);
  assert.equal(count('analysis'), 0);
  app(`SELECT signal.fail_run(${lit(run)}, 'Save Results', 'step_failed')`);
  assert.equal(fullRun().analyzed, 8);
  assert.equal(count('analysis'), 8);
});

test('two runs at the same time never share a record', async () => {
  seed(many(40));
  const go = (run) => new Promise((resolve, reject) => {
    const p = spawn('docker', args('signal_app', DB), { cwd: root });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (c) => (c === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
    p.stdin.end(`BEGIN; ${claimSql(run)}; SELECT pg_sleep(1) \\g /dev/null\nCOMMIT;`);
  });
  const [a, b] = await Promise.all([startRun(), startRun()].map(go));
  assert.equal(new Set([...a.records, ...b.records].map((r) => r.feedback_id)).size, 40);
});

test('batches hold at most 20 records and a run stops at its limit', () => {
  seed(many(45));
  const run = startRun();
  assert.equal(claim(run).count, 20);
  seed(many(45));
  const r = fullRun({}, { max_claims: 30 });
  assert.deepEqual([r.analyzed, r.still_waiting], [30, 15]);
  assert.equal(fullRun().analyzed, 15);
});

test('duplicates are skipped, and no customer ID is passed to analysis', () => {
  seed('source,external_id,customer_key,occurred_at,text\nticket,1,c1,2026-12-01,CSV export fails\nreview,2,c1,2026-12-02,CSV export fails');
  const batch = claim(startRun());
  assert.equal(batch.count, 1);
  assert.deepEqual(Object.keys(batch.records[0]).sort(), ['attempt', 'feedback_id', 'is_repair', 'record_id', 'redacted_text', 'text_truncated']);
});

test('W06 records where a crash happened and never the error text', () => {
  seed(many(1));
  const run = startRun();
  claim(run);
  const pick = (name, id) => runCode(w06, 'Pick Safe Details', [{ json: { workflow: { name }, execution: { id, lastNodeExecuted: 'Save Results', error: { message: 'secret customer words' } } } }])[0].json;
  const d = pick('SIGNAL - W02 Analyze', 'test');
  assert.ok(!JSON.stringify(d).includes('secret'));
  const record = (x) => app(`SELECT signal.record_crash(${lit(x.workflow)}, ${lit(x.execution_id)}, ${lit(x.stage)})`);
  assert.equal(record(d), 'run_closed');
  assert.equal(record(d), 'already_recorded');
  assert.equal(record(pick('SIGNAL - W01 Ingest', 'no-run-yet')), 'crash_recorded');
  assert.equal(claim(startRun()).count, 1, 'the crashed run released its record');
});

test('the n8n user still cannot change analysis or feedback directly', () => {
  for (const sql of ['DELETE FROM signal.analysis', 'UPDATE signal.analysis SET severity = 1', "UPDATE signal.feedback SET status = 'pending'"]) assert.match(appFails(sql), /permission denied/, sql);
});

test('T18 W02 and W06 exports hold no credentials, start no automatic runs, and save no run data', () => {
  for (const w of [wf, w06]) {
    assert.ok(w.nodes.every((n) => !n.credentials) && !('shared' in w));
    assert.equal(w.settings.saveManualExecutions, false);
    assert.equal(w.settings.saveDataErrorExecution, 'none');
    assert.equal(w.settings.saveDataSuccessExecution, 'none');
    assert.ok(!w.nodes.some((n) => /schedule|webhook/i.test(n.type)));
  }
  assert.equal(wf.active, false);
});
