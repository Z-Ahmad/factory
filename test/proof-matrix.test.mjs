import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { factory, fixture, scratch } from './helpers.mjs';

// proof-matrix with a fake `factory proof` (FK_PROOF_CORE) and fake xcrun, ps and sysctl: the shooter
// (00000000-...) starts shut down, the slot is always free. The fake core logs its args and the two env flags the
// matrix hands its cells, and writes the verdict VERDICT_<cell> says (default PASS). Fresh cells' simulators are kept in
// sims.txt by the fake xcrun (create, boot, shutdown, delete, list). The fake core also stands in for the failures:
//   NJ_<cell>=once|always   the core reports NOT JUDGED (load) (exit 5) on its first call, or on every call
//   NOREC_<cell>=once|always:<step>   the core produces nothing past <step> (record | extract | judge), exit 1
// and the load the matrix reads: the file `high` holds how many load readings are still high (30), then it is 1.00.
const SHOOTER = '00000000-0000-0000-0000-000000000000';
function project() {
  const s = scratch();
  const dir = realpathSync(s.dir);
  const p = (...a) => join(dir, ...a);
  mkdirSync(p('tools'));
  writeFileSync(p('tools', 'accounts.mjs'), "const SECRET = 'pw';\n");
  writeFileSync(p('factory.toml'), readFileSync(fixture('valid.toml'), 'utf8')
    .replace('"~/example-factory"', JSON.stringify(p('state'))) // run leases and swap samples stay in the scratch dir
    .replace('fail_markers  = ["LAYOUT-LOOP"]\n', `fail_markers  = ["LAYOUT-LOOP"]\nbefore        = "echo seeded >> ${p('before.log')}"\n`));
  mkdirSync(p('dd', 'Build', 'Example.app'), { recursive: true });
  writeFileSync(p('dd', 'Build', 'Example.app', 'Example'), 'bin');
  mkdirSync(p('bin'));
  const stub = (name, body) => { writeFileSync(p('bin', name), `#!/usr/bin/env bash\n${body}\n`); chmodSync(p('bin', name), 0o755); };
  // the fake simulators: sims.txt holds one "udid|name|state|device type" line per created simulator
  writeFileSync(p('simsjson.mjs'), `import { readFileSync } from 'node:fs';
const rows = readFileSync(${JSON.stringify(p('sims.txt'))}, 'utf8').split('\\n').filter(Boolean).map((l) => l.split('|'));
const type = 'com.apple.CoreSimulator.SimDeviceType.';
console.log(JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
  { udid: ${JSON.stringify(SHOOTER)}, name: 'Example Phone', state: 'Shutdown', deviceTypeIdentifier: type + 'iPhone-17' },
  ...rows.map(([udid, name, state, t]) => ({ udid, name, state, deviceTypeIdentifier: t })),
] } }));
`);
  stub('xcrun', `echo "$*" >> '${p('xcrun.log')}'
case "$*" in
  "simctl list devices -j") node '${p('simsjson.mjs')}' ;;
  "simctl list devicetypes -j") echo '{"devicetypes":[{"identifier":"com.apple.CoreSimulator.SimDeviceType.iPhone-17","name":"iPhone 17"},{"identifier":"com.apple.CoreSimulator.SimDeviceType.iPhone-16e","name":"iPhone 16e"}]}' ;;
  "simctl list devices"*) out="    Example Phone (${SHOOTER}) (Shutdown)$(awk -F'|' '{ printf "\\n    %s (%s) (%s)", $2, $1, $3 }' '${p('sims.txt')}')"; echo "$out" ;;
  "simctl create "*) set -- $*; n=$(( $(wc -l < '${p('sims.txt')}') + 1 )); u="AAAAAAAA-0000-0000-0000-00000000000$n"; echo "$u|$3|Shutdown|$4" >> '${p('sims.txt')}'; echo "$u" ;;
  "simctl boot "*) set -- $*; sed -i '' "s/^$3|\\(.*\\)|Shutdown|/$3|\\1|Booted|/" '${p('sims.txt')}' ;;
  "simctl delete "*) set -- $*; sed -i '' "/^$3|/d" '${p('sims.txt')}' ;;
  "simctl io "*" screenshot"*) set -- $*; echo png > "\${@: -1}" ;;
  *" appearance") echo light ;;
esac`);
  writeFileSync(p('sims.txt'), '');
  stub('ps', 'exit 0');
  stub('vm_stat', 'exit 1');
  // the load: high (30) for as many readings as `high` says, then 1.00; 8 CPUs, so max_load is 16
  stub('sysctl', `case "$2" in
  vm.loadavg) n=$(cat '${p('high')}' 2>/dev/null || echo 0)
    if [ "$n" -gt 0 ]; then echo $((n - 1)) > '${p('high')}'; echo "{ 30.00 30.00 30.00 }"; else echo "{ 1.00 1.00 1.00 }"; fi ;;
  hw.ncpu) echo 8 ;; *) exit 1 ;; esac`);
  stub('ffmpeg', 'exit 0');
  stub('ffprobe', 'exit 0');
  stub('swift', 'exit 0');
  writeFileSync(p('core.sh'), `#!/usr/bin/env bash
echo "SLOT_HELD=$FK_SLOT_HELD BEFORE_DONE=$FK_PROOF_BEFORE_DONE $*" >> '${p('core.log')}'
while [[ $# -gt 0 ]]; do case "$1" in --out) out="$2"; shift 2 ;; --udid) udid="$2"; shift 2 ;; --scenario) scn="$2"; shift 2 ;; *) shift ;; esac; done
cell="\${out##*/}"; echo "CORE $cell $udid" >> '${p('xcrun.log')}'
n=$(( $(cat "${p('calls-')}$cell" 2>/dev/null || echo 0) + 1 )); echo $n > "${p('calls-')}$cell"
echo "record: 1-minute load 1.00 as recording starts (max_load 16)"
nr="NOREC_$cell"; nr="\${!nr:-}"
if [[ -n "$nr" ]] && { [[ "\${nr%%:*}" == always ]] || [[ $n == 1 ]]; }; then
  step="\${nr#*:}"
  [[ $step == record ]] || echo mp4 > "$out/$scn.mp4"
  [[ $step != judge ]] || echo png > "$out/contact.png"
  echo "no video written" >&2; exit 1
fi
echo mp4 > "$out/$scn.mp4"
v="VERDICT_$cell"; v="\${!v:-PASS}"
nj="NJ_$cell"; nj="\${!nj:-}"
if [[ "$nj" == always || ( "$nj" == once && $n == 1 ) ]]; then
  echo "VERDICT: NOT JUDGED (load)"
  echo "{\\"verdict\\":\\"NOT JUDGED (load)\\",\\"hold\\":{\\"worstMs\\":10},\\"flash\\":{\\"worstScore\\":0.1},\\"bounce\\":{\\"worstScore\\":0},\\"layoutLoop\\":{\\"count\\":0},\\"load\\":{\\"start\\":30,\\"end\\":30,\\"unreliable\\":true}}" > "$out/verdict.json"
  exit 5
fi
echo "VERDICT: $v"
echo "{\\"verdict\\":\\"$v\\",\\"hold\\":{\\"worstMs\\":10},\\"flash\\":{\\"worstScore\\":0.1},\\"bounce\\":{\\"worstScore\\":0},\\"layoutLoop\\":{\\"count\\":0}}" > "$out/verdict.json"
`);
  chmodSync(p('core.sh'), 0o755);
  const run = (args, env = {}, cmd = 'proof-matrix') => factory([cmd, '--scenario', 'scrub', '--dd', p('dd'), ...args], {
    cwd: dir,
    env: { FACTORY_TOML: p('factory.toml'), FK_UNAME: 'Darwin', PATH: `${p('bin')}:${process.env.PATH}`, FK_PROOF_CORE: p('core.sh'), FK_PROOF_MIN_BOOT_S: '1', ...env },
  });
  const lines = (f) => (existsSync(p(f)) ? readFileSync(p(f), 'utf8').trim().split('\n') : []);
  return { ...s, p, run, lines };
}

test('proof-matrix --cells: only those cells run; the shooter is booted for them and shut down after; before runs once', () => {
  const t = project();
  try {
    const r = t.run(['--cells', 'light,dark', '--out', t.p('out')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^MATRIX: PASS \(2\/2 cells; launches: light warm, dark warm\)$/m);
    const core = t.lines('core.log');
    assert.equal(core.length, 2);
    // the cells neither wait for a slot nor seed again: the matrix did both
    for (const l of core) assert.match(l, /^SLOT_HELD=1 BEFORE_DONE=1 /);
    assert.deepEqual(t.lines('before.log'), ['seeded']);
    const xc = t.lines('xcrun.log');
    assert.ok(xc.includes(`simctl boot ${SHOOTER}`), xc.join('\n'));
    assert.equal(xc.at(-1), `simctl shutdown ${SHOOTER}`);
    assert.match(r.stdout, /shut down the shooter .* \(this run booted it\)/);
    assert.ok(!existsSync(t.p('out', 'small')));
    const bad = t.run(['--cells', 'light,nope', '--out', t.p('out2')]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--cells: matrix default has no cell "nope" \(have: light dark small\)/);
  } finally {
    t.cleanup();
  }
});

test('proof-matrix --rerun-failed: PASS cells are kept from the previous run, the rest run again; all kept boots nothing', () => {
  const t = project();
  try {
    let r = t.run(['--cells', 'light,dark', '--out', t.p('first')], { VERDICT_dark: 'FAIL' });
    assert.equal(r.status, 4, r.stdout + r.stderr);
    const plan = t.run(['--cells', 'light,dark', '--rerun-failed', t.p('first'), '--plan']);
    assert.match(plan.stdout, /^\s+light .*\(kept: PASS in .*first\)$/m);
    assert.doesNotMatch(plan.stdout, /^\s+dark .*kept/m);
    writeFileSync(t.p('core.log'), '');
    r = t.run(['--cells', 'light,dark', '--rerun-failed', t.p('first'), '--out', t.p('second')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^MATRIX: PASS \(2\/2 cells; launches: light kept, dark warm\)$/m);
    assert.deepEqual(t.lines('core.log').map((l) => /--out (\S+)/.exec(l)[1]), [t.p('second', 'dark')]);
    assert.ok(existsSync(t.p('second', 'light', 'verdict.json')));
    assert.match(readFileSync(t.p('second', 'matrix.md'), 'utf8'), /^\| light \| .* \| kept \| light \| bright \| \*\*PASS\*\* /m);
    // every cell kept: no shooter boot, no seed, no proof
    writeFileSync(t.p('xcrun.log'), '');
    writeFileSync(t.p('before.log'), '');
    writeFileSync(t.p('core.log'), '');
    r = t.run(['--cells', 'light', '--rerun-failed', t.p('second'), '--out', t.p('second')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!t.lines('xcrun.log').some((l) => /simctl (boot|shutdown)/.test(l)), t.lines('xcrun.log').join('\n'));
    assert.deepEqual(t.lines('before.log').filter(Boolean), []);
    assert.deepEqual(t.lines('core.log').filter(Boolean), []);
  } finally {
    t.cleanup();
  }
});

test('proof --cells <matrix> is the matrix run; a --cells value that is no matrix name is the old cell list; proof-matrix is an alias', () => {
  const t = project();
  try {
    const named = t.run(['--cells', 'first-launch', '--plan'], {}, 'proof');
    assert.equal(named.status, 0, named.stdout + named.stderr);
    assert.match(named.stdout, /matrix first-launch/);
    assert.ok(!named.stderr.includes('is now'), 'proof itself prints no deprecation');
    const list = t.run(['--cells', 'light,dark', '--out', t.p('out')], {}, 'proof');
    assert.equal(list.status, 0, list.stdout + list.stderr);
    assert.match(list.stdout, /^MATRIX: PASS \(2\/2 cells/m);
    const alias = t.run(['--plan'], {}, 'proof-matrix');
    assert.equal(alias.status, 0, alias.stdout + alias.stderr);
    assert.match(alias.stderr, /'proof-matrix' is now 'factory proof --cells <matrix>'/);
  } finally {
    t.cleanup();
  }
});

// ---- the load, the simulators and the cells with no result

const lines0 = (t, f) => t.lines(f).filter(Boolean);
const matrixMd = (t, dir = 'out') => readFileSync(t.p(dir, 'matrix.md'), 'utf8');

test('proof-matrix: every fresh cell\'s simulator is created and booted at the start, before the first cell records, and deleted after its cell', () => {
  const t = project();
  try {
    const r = t.run(['--out', t.p('out')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^MATRIX: PASS \(3\/3 cells; launches: light warm, dark warm, small warm\)$/m);
    assert.match(r.stdout, /^pre-booted 1 of 1 fresh simulator\(s\) at the start$/m);
    const xc = t.lines('xcrun.log');
    const at = (re) => xc.findIndex((l) => re.test(l));
    assert.ok(at(/^simctl create fk-proof-small-/) >= 0, xc.join('\n'));
    assert.ok(at(/^simctl create /) < at(/^CORE light /), 'the fresh simulator exists before the first cell records');
    assert.ok(at(/^simctl boot AAAAAAAA/) < at(/^CORE light /), 'and is booted');
    assert.ok(at(/^CORE small AAAAAAAA/) > at(/^CORE dark /), 'its own cell records last, on it');
    assert.ok(at(/^simctl delete AAAAAAAA/) > at(/^CORE small /), 'and it is deleted after its cell');
    assert.equal(readFileSync(t.p('sims.txt'), 'utf8'), '', 'no simulator is left');
  } finally {
    t.cleanup();
  }
});

test('proof-matrix: a booted simulator that already matches the cell is reused as found, not created again, and not deleted', () => {
  const t = project();
  try {
    writeFileSync(t.p('sims.txt'), 'BBBBBBBB-0000-0000-0000-000000000001|fk-proof-small-777|Booted|com.apple.CoreSimulator.SimDeviceType.iPhone-16e\n');
    const r = t.run(['--cells', 'small', '--out', t.p('out')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /reusing the booted simulator BBBBBBBB-0000-0000-0000-000000000001 for cell small/);
    const xc = t.lines('xcrun.log');
    assert.ok(!xc.some((l) => /^simctl (create|delete)/.test(l)), xc.join('\n'));
    assert.ok(xc.includes('CORE small BBBBBBBB-0000-0000-0000-000000000001'), xc.join('\n'));
    assert.match(readFileSync(t.p('sims.txt'), 'utf8'), /^BBBBBBBB-0000-0000-0000-000000000001\|/, 'left as it was found');
  } finally {
    t.cleanup();
  }
});

test('proof-matrix: [slot] capacity limits how many simulators boot ahead, and the log says so; the rest boot at their turn', () => {
  const t = project();
  try {
    writeFileSync(t.p('factory.toml'), `${readFileSync(t.p('factory.toml'), 'utf8')}
[proof.cell.small2]
sim          = "fresh"
system       = "dark"
app          = "night"
device_types = ["iPhone-16e"]

[proof.matrix.many]
cells = ["light", "small", "small2"]

[slot]
capacity = 2
`);
    const r = t.run(['--matrix', 'many', '--out', t.p('out')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    // capacity 2 = the shooter and one more
    assert.match(r.stdout, /^pre-booted 1 of 2 fresh simulator\(s\) at the start \(\[slot\] capacity 2 \(proof weight 1\) allows 1 simulator\(s\) booted ahead; the rest boot at their own turn\)$/m);
    const xc = t.lines('xcrun.log');
    const created = xc.map((l, i) => [l, i]).filter(([l]) => /^simctl create /.test(l)).map(([, i]) => i);
    assert.equal(created.length, 2);
    assert.ok(created[0] < xc.findIndex((l) => /^CORE light /.test(l)));
    assert.ok(created[1] > xc.findIndex((l) => /^CORE light /.test(l)), 'the second is created at its own turn');
    assert.match(r.stdout, /^MATRIX: PASS \(3\/3 cells/m);
  } finally {
    t.cleanup();
  }
});

test('proof-matrix: a cell whose load never settles is NOT JUDGED (load): queued to the end, tried again, and only then left unjudged (exit 5, not a FAIL)', () => {
  const t = project();
  try {
    writeFileSync(t.p('factory.toml'), `${readFileSync(t.p('factory.toml'), 'utf8')}\n[slot]\nboot_settle_s = 1\n`);
    // the load comes down by the second try: the cell records then, and is judged
    writeFileSync(t.p('high'), '4'); // the slot wait reads the load once, the settle twice, the note once
    let r = t.run(['--cells', 'small', '--out', t.p('out')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /cell small: NOT JUDGED \(load\): the load did not settle \(30\.00\); queued to run once more at the end of the run/);
    assert.match(r.stdout, /^== cell small: second try at the end of the run/m);
    assert.match(r.stdout, /^MATRIX: PASS \(1\/1 cells; launches: small warm\)$/m);
    assert.equal(lines0(t, 'core.log').length, 1, 'recorded once, on the second try');
    assert.equal(readFileSync(t.p('sims.txt'), 'utf8'), '');

    // the load never comes down: not recorded, not judged, exit 5, and the matrix says so plainly
    writeFileSync(t.p('core.log'), '');
    writeFileSync(t.p('high'), '100000');
    r = t.run(['--cells', 'small', '--out', t.p('out2')]);
    assert.equal(r.status, 5, r.stdout + r.stderr);
    assert.match(r.stdout, /^MATRIX: NOT JUDGED \(0\/1 cells; launches: small warm\)$/m);
    assert.match(r.stdout, /1 cell\(s\) NOT JUDGED \(load\): small\. They need a re-run/);
    assert.match(r.stdout, /--rerun-failed .*out2/);
    assert.deepEqual(lines0(t, 'core.log'), [], 'never recorded over the load');
    const md = matrixMd(t, 'out2');
    assert.match(md, /^\| small \| .* \| \*\*NOT JUDGED \(load\)\*\* \|/m);
    assert.match(md, /\*\*1 cell\(s\) NOT JUDGED \(load\): small\.\*\* They are neither a PASS nor a FAIL/);
    assert.equal(readFileSync(t.p('sims.txt'), 'utf8'), '', 'its simulator is deleted all the same');
    // --rerun-failed runs a not-judged cell again (only a PASS is kept)
    writeFileSync(t.p('high'), '0');
    r = t.run(['--cells', 'small', '--rerun-failed', t.p('out2'), '--out', t.p('out3')]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(lines0(t, 'core.log').length, 1);
  } finally {
    t.cleanup();
  }
});

test('proof-matrix: a cell the core reports NOT JUDGED (load) is re-queued once; unjudged twice it is exit 5, and a FAIL elsewhere still wins (exit 4)', () => {
  const t = project();
  try {
    let r = t.run(['--cells', 'light,dark', '--out', t.p('a')], { NJ_light: 'once' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /cell light: NOT JUDGED \(load\): queued to run once more at the end of the run/);
    assert.match(r.stdout, /^MATRIX: PASS \(2\/2 cells; launches: light warm, dark warm\)$/m);
    const order = lines0(t, 'core.log').map((l) => /--out \S+\/(\w+)/.exec(l)[1]);
    assert.deepEqual(order, ['light', 'dark', 'light'], 'the cell comes back after the others, once');

    r = t.run(['--cells', 'light,dark', '--out', t.p('b')], { NJ_light: 'always' });
    assert.equal(r.status, 5, r.stdout + r.stderr);
    assert.match(r.stdout, /^MATRIX: NOT JUDGED \(1\/2 cells; /m);
    assert.match(matrixMd(t, 'b'), /^\| light \| .* \| \*\*NOT JUDGED \(load\)\*\* \| - \| - \| - \|/m);
    assert.match(matrixMd(t, 'b'), /light: NOT JUDGED \(load\): recorded with the load over \[slot\] max_load/);

    r = t.run(['--cells', 'light,dark', '--out', t.p('c')], { NJ_light: 'always', VERDICT_dark: 'FAIL' });
    assert.equal(r.status, 4, r.stdout + r.stderr);
    assert.match(r.stdout, /^MATRIX: FAIL /m);
    assert.match(r.stdout, /1 cell\(s\) NOT JUDGED \(load\): light/);
  } finally {
    t.cleanup();
  }
});

test('proof-matrix: a cell with no result says which step failed (record, extract or judge) and is retried once before ERROR', () => {
  const t = project();
  try {
    for (const step of ['record', 'extract', 'judge']) {
      writeFileSync(t.p('core.log'), '');
      for (const f of ['calls-light']) rmSync(t.p(f), { force: true });
      // fails every time: ERROR (<step>), after exactly one retry
      let r = t.run(['--cells', 'light', '--out', t.p(`always-${step}`)], { NOREC_light: `always:${step}` });
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.equal(lines0(t, 'core.log').length, 2, `${step}: tried twice`);
      assert.match(matrixMd(t, `always-${step}`), new RegExp(`^\\| light \\| .* \\| \\*\\*ERROR \\(${step}\\)\\*\\* \\|`, 'm'));
      assert.match(matrixMd(t, `always-${step}`), new RegExp(`light: ERROR at the ${step} step, also on the retry`));
      assert.match(r.stderr, new RegExp(`failed for cell light at the ${step} step`));
      // fails once: the retry produces the result
      writeFileSync(t.p('core.log'), '');
      rmSync(t.p('calls-light'), { force: true });
      r = t.run(['--cells', 'light', '--out', t.p(`once-${step}`)], { NOREC_light: `once:${step}` });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(lines0(t, 'core.log').length, 2);
      assert.match(r.stdout, /^MATRIX: PASS \(1\/1 cells/m);
    }
  } finally {
    t.cleanup();
  }
});
