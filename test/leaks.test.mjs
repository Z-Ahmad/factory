// The suite must leave nothing running: scratch cleanup kills the stand-ins a test started (and their process groups), and
// `npm test` (run-suite.mjs) fails when any process whose command line mentions the suite's temp folder outlives the suite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KIT, killMentioning, processesMentioning, scratch } from './helpers.mjs';
import { alive, waitFor } from './procs.mjs';

const SUITE = join(KIT, 'test', 'run-suite.mjs');

/** A stand-in that loops for ever and mentions `dir` in its command line, in a process group of its own, with a child. */
function standIn(dir) {
  const c = spawn('sh', ['-c', 'sleep 60 & while :; do sleep 1; done', join(dir, 'bin', 'standin')], { detached: true, stdio: 'ignore' });
  c.unref();
  return c;
}

test('scratch cleanup kills a stand-in started in the scratch dir, with its process group', async () => {
  const t = scratch();
  const c = standIn(t.dir);
  assert.ok(await waitFor(() => processesMentioning(t.dir).length > 0), 'the stand-in is visible by its command line');
  const kids = () => processesMentioning(t.dir);
  assert.ok(alive(c.pid));
  t.cleanup();
  assert.ok(await waitFor(() => !alive(c.pid)), 'the stand-in is gone');
  assert.deepEqual(kids(), []);
  // its background child (`sleep 60`) was in the same group and is gone with it
  const left = spawnSync('ps', ['-Ao', 'pgid=,command='], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.trim().startsWith(`${c.pid} `));
  assert.deepEqual(left, []);
});

test('killMentioning finds processes by path, never matches an unrelated directory, and reports the count', async () => {
  const a = mkdtempSync(join(tmpdir(), 'fk-test-leak-a-'));
  const b = mkdtempSync(join(tmpdir(), 'fk-test-leak-b-'));
  const c = standIn(a);
  try {
    assert.ok(await waitFor(() => processesMentioning(a).length > 0));
    assert.equal(processesMentioning(b).length, 0);
    assert.ok(killMentioning(a) >= 1);
    assert.ok(await waitFor(() => !alive(c.pid)));
  } finally {
    killMentioning(a);
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test('the suite runner fails when a process outlives the suite, and passes when none does', () => {
  const t = scratch();
  try {
    const mk = (name, body) => { const f = join(t.dir, name); writeFileSync(f, body); return f; };
    const leaky = mk('leaky.test.mjs', `import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
test('leaves a waiter behind', () => {
  spawn('sh', ['-c', 'sleep 30; true', join(process.env.TMPDIR, 'fk-test-left-behind', 'go-a')], { detached: true, stdio: 'ignore' }).unref();
});
`);
    const clean = mk('clean.test.mjs', `import { test } from 'node:test';
test('leaves nothing', () => {});
`);
    const run = (file) => spawnSync(process.execPath, [SUITE, file], { encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')), TMPDIR: tmpdir() } });
    const bad = run(leaky);
    assert.equal(bad.status, 1, bad.stdout + bad.stderr);
    assert.match(bad.stderr, /LEAK: 1 process\(es\) outlived the suite/);
    assert.match(bad.stderr, /go-a/);
    const ok = run(clean);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.doesNotMatch(ok.stderr, /LEAK/);
  } finally {
    t.cleanup();
  }
});
