// Exports the SIGNAL workflows from the local n8n container to workflows/.
// n8n's raw export includes the owner's name and email, so only the fields below are kept.
// Credential links are removed too: reselect the credential after importing elsewhere.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const WORKFLOWS = {
  'signal-mock-pipeline.json': process.env.SIGNAL_WORKFLOW_ID || 'gOzue6cjufUcX4z2',
  'w01-ingest.json': process.env.SIGNAL_W01_ID || 'signalW01Ingest1',
  'w02-analyze.json': process.env.SIGNAL_W02_ID || 'signalW02Analyz1',
  'w03-aggregate.json': process.env.SIGNAL_W03_ID || 'signalW03Aggreg1',
  'w04-digest.json': process.env.SIGNAL_W04_ID || 'signalW04Digest1',
  'w06-errors.json': process.env.SIGNAL_W06_ID || 'signalW06Errors1'
};
const CONTAINER = process.env.N8N_CONTAINER || 'n8n-n8n-1';
const KEEP = ['id', 'name', 'description', 'active', 'nodes', 'connections', 'settings', 'nodeGroups', 'versionId'];

for (const [file, id] of Object.entries(WORKFLOWS)) {
  const raw = execFileSync('docker', ['exec', CONTAINER, 'n8n', 'export:workflow', `--id=${id}`, '--pretty'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const parsed = JSON.parse(raw.slice(raw.search(/^[[{]/m)));
  const source = Array.isArray(parsed) ? parsed[0] : parsed;
  const clean = Object.fromEntries(KEEP.filter((k) => k in source).map((k) => [k, source[k]]));
  clean.nodes = clean.nodes.map(({ credentials, ...node }) => node);
  writeFileSync(new URL('../workflows/' + file, import.meta.url), JSON.stringify(clean, null, 2) + '\n');
  console.log(`Exported ${clean.nodes.length} nodes to workflows/${file}`);
}
