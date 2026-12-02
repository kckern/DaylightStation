// 2026-12-01 perf: the first listing after a start parses a learner's whole
// attempt history (about 2,000 files for the largest). With the `yaml`
// package that held the event loop for seconds after every deploy, so the
// status board's first reads waited 1.5-7 s. Records are read with js-yaml's
// YAML 1.2 core schema instead: the same values, about ten times faster.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const yamlParse = vi.hoisted(() => ({ calls: 0 }));
vi.mock('yaml', async (importOriginal) => {
  const actual = await importOriginal();
  const parse = (...args) => { yamlParse.calls += 1; return actual.parse(...args); };
  return { ...actual, parse, default: { ...actual.default, parse } };
});

const { default: YAML } = await import('yaml');
const { YamlPianoAttemptStore } = await import('./YamlPianoAttemptStore.mjs');

const scratch = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-attempts-parse-'));
  scratch.push(dir);
  return dir;
}

// Values whose type depends on the YAML schema: YAML 1.1 and js-yaml's default
// schema would turn the timestamp into a Date and yes/on into booleans.
const TRICKY = {
  attempt_id: 'a1',
  status: 'completed',
  verdict: { passed: true, score: 87.5, failed_criteria: ['placement'], failed_gates: [] },
  prompt: { exercise_id: 'ex-1', label: 'Bars 1-4: "hands together"' },
  words: ['yes', 'no', 'on', 'off', 'y', 'n', '~', 'null', 'true'],
  numbers: { zero: '0123', octal: '0o17', exp: '1e3', hex: '0x1F', inf: '.inf', int: 12, float: 0.25, neg: -3 },
  stamps: { iso: '2026-11-30T12:00:00.000Z', date: '2026-11-30', time: '12:30:00' },
  nothing: null,
  empty: '',
  multiline: 'line one\nline two\n',
  unicode: 'Für Elise ♪',
  nested: [{ a: 1 }, [1, 2, [3]], {}],
};

describe('YamlPianoAttemptStore record parsing', () => {
  it('a listing does not parse with the yaml package', () => {
    const usersDir = root();
    new YamlPianoAttemptStore({ usersDir, clock: () => new Date('2026-11-30T12:00:00.000Z') })
      .save('learner1', TRICKY);
    yamlParse.calls = 0;
    // A fresh store: nothing cached, every record is parsed.
    const listed = new YamlPianoAttemptStore({ usersDir }).list('learner1', { limit: 5000, shared: true });
    expect(listed).toHaveLength(1);
    expect(yamlParse.calls).toBe(0);
  });

  it('reads every value exactly as the yaml package does', () => {
    const usersDir = root();
    const store = new YamlPianoAttemptStore({ usersDir, clock: () => new Date('2026-11-30T12:00:00.000Z') });
    store.save('learner1', TRICKY);
    const file = path.join(usersDir, 'learner1', 'apps', 'piano', 'attempts', '2026-11-30', 'a1.yml');
    const expected = YAML.parse(fs.readFileSync(file, 'utf8'), { uniqueKeys: true });
    const [listed] = new YamlPianoAttemptStore({ usersDir }).listRecent('learner1');
    expect(listed).toStrictEqual(expected);
    expect(typeof listed.created_at).toBe('string');
    expect(listed.stamps.iso).toBe('2026-11-30T12:00:00.000Z');
    expect(listed.words).toEqual(['yes', 'no', 'on', 'off', 'y', 'n', '~', 'null', 'true']);
  });

  it('reads plain YAML 1.2 the way the yaml package does when a file is hand-written', () => {
    const usersDir = root();
    const dir = path.join(usersDir, 'learner1', 'apps', 'piano', 'attempts', '2026-11-30');
    fs.mkdirSync(dir, { recursive: true });
    const text = [
      'attempt_id: a1', 'created_at: 2026-11-30T12:00:00.000Z', 'day: 2026-11-30',
      'flag: yes', 'on_off: on', 'yes_bool: true', 'n: ~', 'count: 010', 'oct: 0o17', 'hex: 0x1F', 'big: 1e3', '',
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'a1.yml'), text);
    const [listed] = new YamlPianoAttemptStore({ usersDir }).listRecent('learner1');
    expect(listed).toStrictEqual(YAML.parse(text, { uniqueKeys: true }));
  });

  it('a hand-edited record with a duplicate key still fails the listing', () => {
    const usersDir = root();
    const dir = path.join(usersDir, 'learner1', 'apps', 'piano', 'attempts', '2026-11-30');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a1.yml'), 'attempt_id: a1\nstatus: completed\nstatus: voided\n');
    expect(() => new YamlPianoAttemptStore({ usersDir }).listRecent('learner1')).toThrow();
  });
});
