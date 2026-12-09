// Shared helpers for the test files. Zero dependencies: node:test and node:assert only.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURES = join(KIT, 'test', 'fixtures');
export const fixture = (name) => join(FIXTURES, name);

/** process.env without any GIT_* variable (a hook's GIT_DIR must never reach a test's scratch repository). */
export const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

/** Run a program; returns { status, stdout, stderr }. */
export function run(cmd, args = [], opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Run bin/factory (from this kit, or from `kit` when a test copies it). */
export function factory(args, opts = {}) {
  const { kit = KIT, env = {}, ...rest } = opts;
  return run(join(kit, 'bin', 'factory'), args, {
    ...rest,
    env: { ...cleanEnv(), FACTORY_TOML: '', ...env },
  });
}

/** The prefix of every scratch directory a test makes (and so of every stand-in process's command line). */
export const SCRATCH_PREFIX = 'fk-test-';

/**
 * Processes whose command line contains `needle`, as [{ pid, pgid }], never this process or its parent.
 * `ps` may show a path as given or resolved, so both spellings of a directory are looked for.
 */
export function processesMentioning(needle) {
  const needles = [needle];
  try { needles.push(realpathSync(needle)); } catch { /* not there any more: the given path is all there is */ }
  const r = spawnSync('ps', ['-Ao', 'pid=,pgid=,command='], { encoding: 'utf8' });
  const found = [];
  for (const line of (r.stdout ?? '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const [pid, pgid] = [Number(m[1]), Number(m[2])];
    if (pid === process.pid || pid === process.ppid) continue;
    if (needles.some((n) => m[3].includes(n))) found.push({ pid, pgid });
  }
  return found;
}

const ownGroup = () => Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).stdout) || 0;

/** Kill every process whose command line mentions `needle`, and its process group (never our own); returns how many were found. */
export function killMentioning(needle) {
  const mine = ownGroup();
  const procs = processesMentioning(needle);
  for (const { pid, pgid } of procs) {
    // a group that holds this runner (or init) is never signalled as a whole
    if (pgid > 1 && pgid !== mine) { try { process.kill(-pgid, 'SIGKILL'); } catch { /* gone */ } }
    try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }
  return procs.length;
}

// Every scratch directory still alive is swept (stand-ins killed, directory removed) when the run ends or is interrupted,
// so a test that fails before its own cleanup, or a Ctrl-C, leaves nothing behind.
const living = new Set();
const sweep = () => {
  for (const dir of living) {
    killMentioning(dir);
    rmSync(dir, { recursive: true, force: true });
  }
  living.clear();
};
process.on('exit', sweep);
for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(sig, () => { sweep(); process.exit(code); });

/** Make a scratch directory; returns { dir, cleanup }. cleanup kills whatever still runs from the directory, then removes it. */
export function scratch() {
  const dir = mkdtempSync(join(tmpdir(), SCRATCH_PREFIX));
  living.add(dir);
  return {
    dir,
    cleanup: () => {
      killMentioning(dir);
      rmSync(dir, { recursive: true, force: true });
      living.delete(dir);
    },
  };
}

/** Copy bin/, cmd/ and lib/ into `dir/kit` so a test can add its own command. */
export function copyKit(dir) {
  const kit = join(dir, 'kit');
  for (const part of ['bin', 'cmd', 'lib']) cpSync(join(KIT, part), join(kit, part), { recursive: true });
  return kit;
}

export function addCommand(kit, name, body) {
  mkdirSync(join(kit, 'cmd'), { recursive: true });
  const file = join(kit, 'cmd', name);
  writeFileSync(file, `#!/usr/bin/env bash\n# desc: test command\nset -euo pipefail\n${body}\n`);
  chmodSync(file, 0o755);
}
