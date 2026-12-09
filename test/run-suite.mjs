// `npm test`: runs the suite with TMPDIR pointing at a folder of its own, so every scratch directory and every stand-in
// process the tests make carries that folder in its path. When the suite is over, any process whose command line still
// mentions the folder outlived it: it is listed, killed, and the run fails.
//   node test/run-suite.mjs [test files or globs]    default: "test/*.test.mjs"
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KIT, killMentioning, processesMentioning } from './helpers.mjs';

const args = process.argv.slice(2);
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'fk-suite-')));
const cleanup = () => { killMentioning(dir); rmSync(dir, { recursive: true, force: true }); };
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(sig, () => { cleanup(); process.exit(code); });

const r = spawnSync(process.execPath, ['--test', ...(args.length ? args : ['test/*.test.mjs'])], {
  cwd: KIT,
  stdio: 'inherit',
  env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')), TMPDIR: dir }, // no NODE_TEST_CONTEXT: a runner started from a test is a new run, not a nested one
});

// processes get a moment to leave on their own once their directories are removed
const leaked = () => processesMentioning(dir);
const end = Date.now() + 3000;
while (leaked().length && Date.now() < end) spawnSync('sleep', ['0.2']);
const left = leaked();
if (left.length) {
  const ps = spawnSync('ps', ['-p', left.map((p) => p.pid).join(','), '-o', 'pid=,etime=,command='], { encoding: 'utf8' }).stdout;
  console.error(`\nLEAK: ${left.length} process(es) outlived the suite (their command line mentions ${dir}):\n${ps}`);
}
cleanup();
process.exit(left.length ? 1 : (r.status ?? 1));
