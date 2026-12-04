// @vitest-environment node
// `--update --from-report` rewrites the baseline from the last run's report
// without running vitest, and refuses a report that is not of this population.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const vitest = "import { test } from 'vitest'; test('synthetic', () => {});";

function fixture(t, files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'vitest-from-report-')));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const put = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  // Any child launch (vitest, npx) is intercepted and recorded.
  const source = readFileSync(new URL('../../../tools/scripts/gate-vitest.mjs', import.meta.url), 'utf8');
  put('tools/scripts/gate-vitest.mjs', source.replace("from 'node:child_process'", "from './child-stub.mjs'"));
  put('tools/scripts/child-stub.mjs', "import { writeFileSync } from 'node:fs'; export function spawnSync() { writeFileSync(new URL('../../child-started', import.meta.url), 'bad'); throw new Error('Child execution forbidden'); }");
  put('tools/scripts/audit-baseline.vitest.txt', [
    '# old header',
    '# Regenerate with: node tools/scripts/gate-vitest.mjs --update',
    '# Kept because the fixture is slow.',
    'tests/unit/a.test.mjs',
    '',
  ].join('\n'));
  for (const file of files) put(file, vitest);
  const report = (entries) => put('tests/output/results.gate-vitest.json', JSON.stringify({
    numTotalTests: entries.length * 2,
    numPassedTests: entries.filter(([, s]) => s === 'passed').length * 2,
    numFailedTests: entries.filter(([, s]) => s === 'failed').length * 2,
    numPendingTests: 0,
    testResults: entries.map(([file, status]) => ({ name: join(root, file), status, assertionResults: [] })),
  }));
  // The gate's own settings are not inherited: the nightly sets GATE_COVERAGE=1, and the copied gate
  // (in a temp dir with no node_modules) must not try to load the coverage merger (nightly, 2026-11-29).
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GATE_')));
  const run = (...args) => spawnSync(process.execPath, [join(root, 'tools/scripts/gate-vitest.mjs'), ...args], { cwd: root, encoding: 'utf8', env });
  const baseline = () => readFileSync(join(root, 'tools/scripts/audit-baseline.vitest.txt'), 'utf8');
  const childStarted = () => existsSync(join(root, 'child-started'));
  return { report, run, baseline, childStarted };
}

const FILES = ['tests/unit/a.test.mjs', 'tests/unit/b.test.mjs', 'tests/unit/c.test.mjs'];

test('rewrites the baseline from the saved report without running vitest', (t) => {
  const f = fixture(t, FILES);
  f.report([[FILES[0], 'passed'], [FILES[1], 'failed'], [FILES[2], 'passed']]);
  const result = f.run('--update', '--from-report');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.childStarted(), false);
  const lines = f.baseline().split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(lines, ['tests/unit/b.test.mjs']);
  // a.test.mjs passes now; its hand-written note survives as a labelled note.
  assert.match(f.baseline(), /# \(was attached to tests\/unit\/a\.test\.mjs, which no longer fails\)\n# Kept because the fixture is slow\./);
  assert.match(f.baseline(), /# Captured: 6 tests, 4 pass, 2 fail, 0 skipped\./);
});

test('refuses a report from another population and leaves the baseline alone', (t) => {
  const f = fixture(t, FILES);
  const before = f.baseline();
  f.report([[FILES[0], 'passed'], [FILES[1], 'failed']]);
  const result = f.run('--update', '--from-report');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /covers 2 files, the population is 3/);
  assert.equal(f.baseline(), before);
  assert.equal(f.childStarted(), false);
});

test('refuses --from-report without --update', (t) => {
  const f = fixture(t, FILES);
  f.report(FILES.map((file) => [file, 'passed']));
  const result = f.run('--from-report');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /pass --update with it/);
  assert.equal(f.childStarted(), false);
});
