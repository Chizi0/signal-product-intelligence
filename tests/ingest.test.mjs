// Runs the JavaScript from the exported W01 workflow, then saves to a separate signal_test database.
// Needs the database container (scripts/setup-db.sh). It recreates signal_test and never touches signal.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const raw = read('workflows/w01-ingest.json');
const wf = JSON.parse(raw);
const mock = JSON.parse(read('workflows/signal-mock-pipeline.json'));
const node = (name, from = wf) => from.nodes.find((n) => n.name === name);
const setValues = (name) => Object.fromEntries(node(name).parameters.assignments.assignments.map((a) => [a.name, a.value]));
const fixture = setValues('Load Synthetic Feedback').csv_text;
const HEADER = 'source,external_id,customer_key,occurred_at,text\n';

const psqlArgs = (user, db) => ['compose', 'exec', '-T', 'db', 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db];
const opts = (input) => ({ cwd: root, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const admin = (sql, db = 'signal_test') => execFileSync('docker', psqlArgs('postgres', db), opts(sql)).trim();
const app = (sql) => execFileSync('docker', psqlArgs('signal_app', 'signal_test'), opts(sql)).trim(); // the same limited user n8n uses
const appFails = (sql) => {
  const r = spawnSync('docker', psqlArgs('signal_app', 'signal_test'), opts(sql));
  assert.notEqual(r.status, 0, 'expected the database to refuse: ' + sql);
  return r.stderr;
};
const lit = (v) => "'" + String(v).replaceAll("'", "''") + "'";

function buildRows(csv) {
  const run = (name, items) => {
    const $ = () => ({ first: () => ({ json: setValues('Run Settings') }) });
    return new Function('$input', '$', node(name).parameters.jsCode)({ all: () => items, first: () => items[0] }, $);
  };
  return run('Build Import Batch', run('Normalize and Redact', run('Parse and Validate Rows', [{ json: { csv_text: csv } }])))[0].json.rows;
}
const startRun = () => app("SELECT signal.start_run('W01 Ingest', 'test')");
const ingestSql = (runId, rows, version = 'redact-v1') => `SELECT signal.ingest_batch(${lit(runId)}, ${lit(version)}, ${lit(JSON.stringify(rows))}::jsonb)`;
const ingest = (csv, version) => JSON.parse(app(ingestSql(startRun(), buildRows(csv), version)));
const reset = () => admin('TRUNCATE signal.digest, signal.theme_snapshot_evidence, signal.theme_snapshot, signal.period_snapshot, signal.analysis, signal.errors, signal.feedback_revision, signal.feedback, signal.run');
const count = (table, where = 'true') => Number(admin(`SELECT count(*) FROM signal.${table} WHERE ${where}`));
const counts = (r) => [r.added, r.duplicates, r.replays, r.revisions, r.quarantined];
const stored = () => admin('SELECT * FROM signal.feedback ORDER BY source, external_id');

before(() => {
  admin('DROP DATABASE IF EXISTS signal_test WITH (FORCE)', 'postgres');
  admin('CREATE DATABASE signal_test', 'postgres');
  execFileSync('scripts/migrate.sh', ['signal_test'], opts());
});
after(() => admin('DROP DATABASE IF EXISTS signal_test WITH (FORCE)', 'postgres'));

test('W01 uses the same fixture, parsing and redaction as the mock pipeline', () => {
  assert.equal(fixture.trim(), read('fixtures/feedback.csv').replace(/\r/g, '').trim());
  for (const name of ['Parse and Validate Rows', 'Normalize and Redact']) assert.equal(node(name).parameters.jsCode, node(name, mock).parameters.jsCode, name);
});

test('T01/T02 fixture is stored, and bad rows keep a reason but no text', () => {
  reset();
  const r = ingest(fixture);
  // t1 is repeated with the same ID, so the second copy is a replay
  assert.deepEqual(counts(r), [8, 0, 1, 0, 1]);
  assert.equal(r.rows_received, 10);
  assert.equal(count('feedback', "status = 'pending'"), 8);
  assert.deepEqual(admin('SELECT row_number, code FROM signal.errors ORDER BY code').split('\n'), ['9|invalid_date_or_missing_timezone', '9|missing_text']);
  assert.equal(admin("SELECT status || rows_received || added FROM signal.run"), 'succeeded108');
});

test('T03 importing the same file again changes nothing', () => {
  reset();
  ingest(fixture);
  const first = stored();
  assert.deepEqual(counts(ingest(fixture)), [0, 0, 9, 0, 1]);
  assert.equal(stored(), first);
  assert.equal(count('feedback_revision'), 0);
});

test('T04 same text from different or unknown customers is kept; same customer is linked, across runs', () => {
  reset();
  ingest(HEADER + 'ticket,1,c1,2026-12-01,CSV export fails');
  const r = ingest(HEADER + 'ticket,2,c2,2026-12-01,CSV export fails\nticket,3,,2026-12-01,CSV export fails\nticket,4,,2026-12-01,CSV export fails\nreview,5,c1,2026-12-02,csv EXPORT fails');
  assert.deepEqual(counts(r), [3, 1, 0, 0, 0]);
  assert.equal(admin("SELECT o.external_id FROM signal.feedback d JOIN signal.feedback o ON o.id = d.duplicate_of WHERE d.external_id = '5'"), '1');
});

test('T05 an edited record goes to review once, and the original is unchanged', () => {
  reset();
  ingest(HEADER + 'ticket,1,c1,2026-12-01,CSV export fails');
  const original = stored();
  const edited = HEADER + 'ticket,1,c1,2026-12-01,All fine now';
  assert.deepEqual(counts(ingest(edited)), [0, 0, 0, 1, 0]);
  assert.deepEqual(counts(ingest(edited)), [0, 0, 1, 0, 0]);
  assert.equal(stored(), original);
  assert.equal(admin('SELECT redacted_text, status, reason FROM signal.feedback_revision'), 'All fine now|needs_review|content_changed');
  for (const row of ['ticket,1,c2,2026-12-01,CSV export fails', 'ticket,1,c1,2026-12-02,CSV export fails']) assert.equal(ingest(HEADER + row).revisions, 1, row);
});

test('a redaction rule change is not reported as a plain customer edit', () => {
  reset();
  ingest(HEADER + 'ticket,1,c1,2026-12-01,CSV export fails');
  ingest(HEADER + 'ticket,1,c1,2026-12-01,CSV [X] fails', 'redact-v2');
  assert.equal(admin('SELECT reason FROM signal.feedback_revision'), 'content_or_redaction_rules_changed');
});

test('T06 known personal data and secrets do not reach any table', () => {
  reset();
  const secrets = ['jane.doe@mail.example.co.uk', '415) 555-0132', 'sk-abcdefghijklmnop1234', 'hunter2', 'me@example.com'];
  ingest(HEADER + `ticket,1,${secrets[4]},2026-12-01,"Export fails. Email ${secrets[0]} or call +1 (${secrets[1]}. Key ${secrets[2]} and password: ${secrets[3]}"\nticket,2,c,bad-date,Mail ${secrets[0]}`);
  const dump = execFileSync('docker', ['compose', 'exec', '-T', 'db', 'pg_dump', '-U', 'postgres', '--data-only', 'signal_test'], opts());
  assert.ok(dump.includes('[EMAIL]') && dump.includes('[PHONE]') && dump.includes('[SECRET]'));
  for (const s of secrets) assert.ok(!dump.includes(s), s);
});

test('T17 a failure partway saves nothing, is recorded, and a rerun works', () => {
  reset();
  const rows = buildRows(fixture);
  const broken = rows.map((r) => (r.row_number === 6 ? { ...r, redacted_text: '' } : r));
  const run = startRun();
  appFails(ingestSql(run, broken));
  assert.equal(count('feedback'), 0);
  assert.equal(count('errors'), 0);
  app(`SELECT signal.fail_run(${lit(run)}, 'Save Feedback', 'step_failed')`);
  assert.equal(admin('SELECT r.status, e.stage, e.code FROM signal.run r JOIN signal.errors e ON e.run_id = r.id'), 'failed|Save Feedback|step_failed');
  assert.match(appFails(ingestSql(run, rows)), /run_not_open/);
  assert.equal(ingest(fixture).added, 8);
});

test('a null character in one row does not block the import', () => {
  reset();
  assert.equal(ingest(HEADER + 'ticket,1,c1,2026-12-01,CSV\u0000 export fails\nticket,2,c2,2026-12-01,Slow').added, 2);
  assert.equal(admin("SELECT redacted_text FROM signal.feedback WHERE external_id = '1'"), 'CSV export fails');
});

test('a run left open by a crash is closed by the next one', () => {
  reset();
  const crashed = startRun();
  admin("UPDATE signal.run SET started_at = now() - interval '11 minutes'");
  startRun();
  assert.equal(admin(`SELECT status FROM signal.run WHERE id = ${lit(crashed)}`), 'abandoned');
  assert.equal(count('run', "status = 'running'"), 1);
});

test('two imports at the same time create no duplicates', async () => {
  reset();
  const rows = buildRows(HEADER + Array.from({ length: 100 }, (_, i) => `ticket,${i},c${i},2026-12-01,CSV export fails`).join('\n'));
  const go = (runId) => new Promise((resolve, reject) => {
    const p = spawn('docker', psqlArgs('signal_app', 'signal_test'), { cwd: root });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
    // The short pause inside each transaction makes the two imports overlap.
    p.stdin.end(`BEGIN; ${ingestSql(runId, rows)}; SELECT pg_sleep(1) \\g /dev/null\nCOMMIT;`);
  });
  const results = await Promise.all([startRun(), startRun()].map(go));
  assert.deepEqual(results.map((r) => r.added).sort((a, b) => a - b), [0, 100]);
  assert.deepEqual(results.map((r) => r.replays).sort((a, b) => a - b), [0, 100]);
  assert.equal(count('feedback'), 100);
});

test('the n8n user can only read tables and call the three functions', () => {
  for (const sql of ['DELETE FROM signal.feedback', "UPDATE signal.feedback SET status = 'pending'", 'TRUNCATE signal.run CASCADE', 'DROP TABLE signal.errors', 'CREATE TABLE signal.x (a int)', 'CREATE TABLE public.x (a int)', "INSERT INTO signal.run (workflow) VALUES ('x')", 'SET ROLE signal_owner']) {
    assert.match(appFails(sql), /permission denied|must be owner/, sql);
  }
});

test('a backup restores the same data', () => {
  reset();
  ingest(fixture);
  const db = 'signal_restore_test';
  const sh = (cmd) => execFileSync('docker', ['compose', 'exec', '-T', 'db', 'sh', '-c', cmd], opts());
  try {
    admin(`DROP DATABASE IF EXISTS ${db}`, 'postgres');
    admin(`CREATE DATABASE ${db}`, 'postgres');
    sh(`pg_dump -U postgres -Fc signal_test > /tmp/t.dump && pg_restore -U postgres --exit-on-error -d ${db} /tmp/t.dump; s=$?; rm -f /tmp/t.dump; exit $s`);
    assert.equal(admin('SELECT * FROM signal.feedback ORDER BY source, external_id', db), stored());
  } finally {
    admin(`DROP DATABASE IF EXISTS ${db}`, 'postgres');
  }
});

test('T18 exports and container logs contain no passwords, accounts or credentials', () => {
  const logs = spawnSync('docker', ['compose', 'logs', '--no-color', 'db'], opts());
  const all = raw + JSON.stringify(mock) + logs.stdout + logs.stderr;
  const passwords = read('.env').split('\n').filter(Boolean).map((l) => l.split('=')[1]);
  assert.equal(passwords.length, 2);
  // assert.ok, so a failure never prints the password
  for (const p of passwords) assert.ok(p.length > 20 && !all.includes(p), 'a database password leaked');
  assert.ok(wf.nodes.every((n) => !n.credentials) && !('shared' in wf));
  assert.ok(!logs.stdout.includes('CSV export fails'), 'feedback text found in database logs');
});

test('W01 runs only by hand and does not save unredacted run data in n8n', () => {
  assert.equal(wf.active, false);
  assert.deepEqual(wf.nodes.filter((n) => /trigger/i.test(n.type)).map((n) => n.type), ['n8n-nodes-base.manualTrigger']);
  assert.equal(wf.settings.saveManualExecutions, false);
  assert.equal(wf.settings.saveDataErrorExecution, 'none');
  assert.equal(wf.settings.saveDataSuccessExecution, 'none');
});
