import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { YamlCardLadderStore } from "./YamlCardLadderStore.mjs";

let dir;
const configService = { getUserDir: (id) => path.join(dir, id), getUserProfile: (id) => (id === 'test-learner' ? { id } : null) };
const base = () => path.join(dir, 'test-learner', 'apps', 'school', 'card-ladder', 'korean-vocab');
// The pre-rename (2026-09-23) directory a package is moved out of on first use.
const legacyBase = () => path.join(dir, 'test-learner', 'apps', 'school', 'word-ladder', 'korean-vocab');

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('YamlCardLadderStore v3', () => {
  it('empty status and day for a new learner', () => {
    const store = new YamlCardLadderStore({ configService });
    expect(store.readStatus('test-learner', 'korean-vocab').schema).toBe('school.card-ladder-status/v3');
    expect(store.readDay('test-learner', 'korean-vocab', '2026-09-22').day).toBe('2026-09-22');
  });
  it('migrates a v1 file and writes v3 + the day file on transact', () => {
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(path.join(base(), 'status.yml'), yaml.dump({ schema: 'school.word-ladder-status/v1', words: { gawi: { state: 'known', step: 0, nextCheckDay: '2026-09-25' } } }));
    const store = new YamlCardLadderStore({ configService });
    expect(store.readStatus('test-learner', 'korean-vocab').words.gawi).toMatchObject({ state: 'mastered', stage: 1 });
    store.transact('test-learner', 'korean-vocab', '2026-09-22', ({ status, dayFile }) => ({ status, dayFile: { ...dayFile, activeMs: 5 } }));
    expect(yaml.load(fs.readFileSync(path.join(base(), 'status.yml'), 'utf8')).schema).toBe('school.card-ladder-status/v3');
    expect(yaml.load(fs.readFileSync(path.join(base(), 'days', '2026-09-22.yml'), 'utf8')).activeMs).toBe(5);
  });
  it('a v3 file written before the sign-off flags loads with them (ruling 2026-09-23); old mastered words are grandfathered', () => {
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(path.join(base(), 'status.yml'), yaml.dump({
      schema: 'school.word-ladder-status/v3', decksSeen: [],
      words: { gawi: { state: 'mastered', stage: 2, dueDay: '2026-09-25' }, pul: { state: 'familiar' } },
    }));
    const { words } = new YamlCardLadderStore({ configService }).readStatus('test-learner', 'korean-vocab');
    expect(words.gawi).toMatchObject({ state: 'mastered', recognizedCount: 2, matched: true, typedSignedOff: null });
    expect(words.pul).toMatchObject({ state: 'familiar', recognizedCount: 0, matched: false, typedSignedOff: null });
  });
  it('a transaction that leaves a missing day file empty writes status only (a day file means the day was opened)', () => {
    const store = new YamlCardLadderStore({ configService });
    store.transact('test-learner', 'korean-vocab', '2026-09-22', ({ status, dayFile }) => ({ status: { ...status, decksSeen: ['deck'] }, dayFile }));
    expect(yaml.load(fs.readFileSync(path.join(base(), 'status.yml'), 'utf8')).decksSeen).toEqual(['deck']);
    expect(fs.existsSync(path.join(base(), 'days', '2026-09-22.yml'))).toBe(false);
    expect(store.listDays('test-learner', 'korean-vocab')).toEqual([]);
    // An existing day file is still rewritten, even unchanged.
    store.transact('test-learner', 'korean-vocab', '2026-09-22', ({ status, dayFile }) => ({ status, dayFile: { ...dayFile, activeMs: 3 } }));
    store.transact('test-learner', 'korean-vocab', '2026-09-22', (x) => x);
    expect(yaml.load(fs.readFileSync(path.join(base(), 'days', '2026-09-22.yml'), 'utf8')).activeMs).toBe(3);
  });
  it('refuses to overwrite a corrupt status', () => {
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(path.join(base(), 'status.yml'), 'schema: [broken');
    const store = new YamlCardLadderStore({ configService, logger: { error() {} } });
    expect(() => store.transact('test-learner', 'korean-vocab', '2026-09-22', (x) => x)).toThrow(/corrupt/);
  });
});

describe('YamlCardLadderStore typing recovery', () => {
  const learnerId = 'test-learner';
  const pkg = 'korean-vocab';
  const day = '2026-12-02';
  const itemId = 'recheck:audio:gawi';
  const outcome = {
    itemId, wordId: 'gawi', kind: 'origin', result: 'dont-know', day,
    cycle: { wordId: 'gawi', queuedDay: day, queuedOrder: 0 },
  };
  const statusFile = () => path.join(base(), 'status.yml');
  const dayFilePath = () => path.join(base(), 'days', day + '.yml');

  function seedStatus() {
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(statusFile(), yaml.dump({
      schema: 'school.word-ladder-status/v3', words: {
        gawi: { state: 'mastered', stage: 2, recognizedCount: 3, matched: true, typedSignedOff: '2026-11-28' },
      },
    }));
  }

  function recordResponse(store) {
    return store.transact(learnerId, pkg, day, ({ status, dayFile }) => {
      const before = status.words.gawi;
      const after = {
        ...before, stage: 1, missStreak: 1, dueDay: '2026-12-03', typedSignedOff: null,
        typingRecovery: {
          phase: 'support', queuedDay: day, queuedOrder: 0, supportedDay: null,
          recognitionPassedDay: null, originTask: '1.4', originOutcome: 'dont-know',
        },
      };
      return {
        status: { ...status, words: { ...status.words, gawi: after } },
        dayFile: {
          ...dayFile,
          typingRecovery: { slots: [], outcomes: [outcome], pendingWordWrites: { [itemId]: { wordId: 'gawi', before, after } } },
        },
      };
    });
  }

  function failRename(file, { occurrence = 1 } = {}) {
    const originalRename = fs.renameSync;
    let matches = 0;
    return vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === file && ++matches === occurrence) throw new Error('interrupted publication');
      return originalRename(from, to);
    });
  }

  function recordInterruptedResponse(file, options) {
    const store = new YamlCardLadderStore({ configService });
    const rename = failRename(file, options);
    try {
      expect(() => recordResponse(store)).toThrow('interrupted publication');
    } finally {
      rename.mockRestore();
    }
  }

  it('round-trips legacy status and a reopened recovery slot', () => {
    seedStatus();
    const store = new YamlCardLadderStore({ configService });
    expect(store.readStatus(learnerId, pkg).words.gawi.typingRecovery).toBeNull();

    const slot = { wordId: 'gawi', step: 'audio', copyItemId: 'copy:gawi', audioItemId: 'audio:gawi' };
    store.transact(learnerId, pkg, day, ({ status, dayFile }) => ({
      status, dayFile: { ...dayFile, typingRecovery: { slots: [slot], outcomes: [], pendingWordWrites: {} } },
    }));

    const reopened = new YamlCardLadderStore({ configService });
    expect(reopened.readDay(learnerId, pkg, day).typingRecovery.slots).toEqual([slot]);
  });

  it('repairs a response when status publication fails after the day write', () => {
    seedStatus();
    recordInterruptedResponse(statusFile());
    expect(yaml.load(fs.readFileSync(statusFile(), 'utf8')).words.gawi.typedSignedOff).toBe('2026-11-28');
    expect(yaml.load(fs.readFileSync(dayFilePath(), 'utf8')).typingRecovery.outcomes).toEqual([outcome]);

    const reopened = new YamlCardLadderStore({ configService });
    expect(reopened.readStatus(learnerId, pkg).words.gawi).toMatchObject({
      typedSignedOff: null, missStreak: 1, typingRecovery: { phase: 'support' },
    });
    expect(reopened.readDay(learnerId, pkg, day).typingRecovery).toEqual({
      slots: [], outcomes: [outcome], pendingWordWrites: {},
    });
    expect(new YamlCardLadderStore({ configService }).readStatus(learnerId, pkg).words.gawi.missStreak).toBe(1);
  });

  it('recovers both word snapshots from an interrupted matching response', () => {
    seedStatus();
    const store = new YamlCardLadderStore({ configService });
    const before = store.readStatus(learnerId, pkg).words.gawi;
    const after = { ...before, matched: !before.matched };
    const rename = failRename(statusFile());
    try {
      expect(() => store.transact(learnerId, pkg, day, ({ status, dayFile }) => ({
        status: { ...status, words: { gawi: after, pul: after } },
        dayFile: { ...dayFile, items: { 'r1:m': { result: { ok: true } } }, typingRecovery: {
          slots: [], outcomes: [], pendingWordWrites: { 'r1:m': [
            { wordId: 'gawi', before, after }, { wordId: 'pul', before: null, after },
          ] },
        } },
      }))).toThrow('interrupted publication');
    } finally {
      rename.mockRestore();
    }
    const reopened = new YamlCardLadderStore({ configService });
    expect(reopened.readStatus(learnerId, pkg).words).toEqual({ gawi: after, pul: after });
    expect(reopened.readDay(learnerId, pkg, day).typingRecovery.pendingWordWrites).toEqual({});
  });

  it('preserves a newer teacher edit and the recorded outcome when the journal is stale', () => {
    seedStatus();
    recordInterruptedResponse(statusFile());
    const status = yaml.load(fs.readFileSync(statusFile(), 'utf8'));
    status.words.gawi.excluded = true;
    fs.writeFileSync(statusFile(), yaml.dump(status));

    const reopened = new YamlCardLadderStore({ configService, logger: { warn() {} } });
    expect(reopened.readDay(learnerId, pkg, day).typingRecovery).toEqual({
      slots: [], outcomes: [outcome], pendingWordWrites: {},
    });
    expect(reopened.readStatus(learnerId, pkg).words.gawi).toMatchObject({
      excluded: true, typedSignedOff: '2026-11-28', typingRecovery: null,
    });
  });

  it('retires the journal after an interrupted cleanup without reapplying the response', () => {
    seedStatus();
    recordInterruptedResponse(dayFilePath(), { occurrence: 2 });
    expect(yaml.load(fs.readFileSync(statusFile(), 'utf8')).words.gawi.missStreak).toBe(1);

    const reopened = new YamlCardLadderStore({ configService });
    expect(reopened.readDay(learnerId, pkg, day).typingRecovery).toEqual({
      slots: [], outcomes: [outcome], pendingWordWrites: {},
    });
    expect(reopened.readStatus(learnerId, pkg).words.gawi.missStreak).toBe(1);
  });

  it('replays a prior-day response before the next day transaction starts', () => {
    seedStatus();
    recordInterruptedResponse(statusFile());
    const reopened = new YamlCardLadderStore({ configService });
    const next = reopened.transact(learnerId, pkg, '2026-12-03', ({ status, dayFile }) => ({
      status,
      dayFile: { ...dayFile, activeMs: 1 },
    }));

    expect(next.status.words.gawi).toMatchObject({ missStreak: 1, typingRecovery: { phase: 'support' } });
    expect(yaml.load(fs.readFileSync(dayFilePath(), 'utf8')).typingRecovery.pendingWordWrites).toEqual({});
  });

  it.each(['readDay', 'transact'])('replays a directly readable day through %s when listing is denied', operation => {
    seedStatus();
    recordInterruptedResponse(statusFile());
    const daysDir = path.dirname(dayFilePath());
    const readdir = fs.readdirSync;
    const spy = vi.spyOn(fs, 'readdirSync').mockImplementation((dir, ...options) => {
      if (dir === daysDir) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return readdir(dir, ...options);
    });
    try {
      const reopened = new YamlCardLadderStore({ configService, logger: { warn() {} } });
      const dayFile = operation === 'readDay'
        ? reopened.readDay(learnerId, pkg, day)
        : reopened.transact(learnerId, pkg, day, ({ status, dayFile }) => {
          expect(status.words.gawi.missStreak).toBe(1);
          expect(dayFile.typingRecovery.pendingWordWrites).toEqual({});
          return { status, dayFile: { ...dayFile, activeMs: 1 } };
        }).dayFile;
      expect(dayFile.typingRecovery).toEqual({ slots: [], outcomes: [outcome], pendingWordWrites: {} });
      expect(yaml.load(fs.readFileSync(statusFile(), 'utf8')).words.gawi).toMatchObject({
        missStreak: 1, typedSignedOff: null, typingRecovery: { phase: 'support' },
      });
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['ordinary file', 'unreadable directory'])('still reads status when days is an %s', kind => {
    seedStatus();
    const daysDir = path.dirname(dayFilePath());
    const readdir = fs.readdirSync;
    const spy = vi.spyOn(fs, 'readdirSync').mockImplementation((dir, ...options) => {
      if (kind === 'unreadable directory' && dir === daysDir) {
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      }
      return readdir(dir, ...options);
    });
    try {
      if (kind === 'ordinary file') fs.writeFileSync(daysDir, 'not a directory');
      else fs.mkdirSync(daysDir);
      const store = new YamlCardLadderStore({ configService, logger: { warn() {} } });
      expect(store.readStatus(learnerId, pkg).words.gawi.typedSignedOff).toBe('2026-11-28');
    } finally {
      spy.mockRestore();
    }
  });

  it.each([false, true])('retries a corrupt day repaired in place (intervening transaction: %s)', interveningTransaction => {
    seedStatus();
    recordInterruptedResponse(statusFile());
    const journal = fs.readFileSync(dayFilePath(), 'utf8');
    fs.writeFileSync(dayFilePath(), 'schema: [broken');
    const reopened = new YamlCardLadderStore({ configService, logger: { error() {} } });
    expect(reopened.readStatus(learnerId, pkg).words.gawi.typedSignedOff).toBe('2026-11-28');

    if (interveningTransaction) {
      reopened.transact(learnerId, pkg, '2026-12-03', ({ status, dayFile }) => ({
        status, dayFile: { ...dayFile, activeMs: 1 },
      }));
    }
    const daysDir = path.dirname(dayFilePath());
    const previousDirectoryMtime = fs.statSync(daysDir).mtimeMs;
    fs.writeFileSync(dayFilePath(), journal);
    expect(fs.statSync(daysDir).mtimeMs).toBe(previousDirectoryMtime);
    expect(reopened.readStatus(learnerId, pkg).words.gawi).toMatchObject({
      missStreak: 1, typingRecovery: { phase: 'support' },
    });
    expect(reopened.readDay(learnerId, pkg, day).typingRecovery.pendingWordWrites).toEqual({});
  });

  it('retries a temporarily unreadable day without caching it as settled', () => {
    seedStatus();
    recordInterruptedResponse(statusFile());
    const store = new YamlCardLadderStore({ configService, logger: { error() {} } });
    const stat = fs.statSync;
    const spy = vi.spyOn(fs, 'statSync').mockImplementation((file, ...options) => {
      if (file === dayFilePath()) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
      return stat(file, ...options);
    });
    try {
      expect(store.readStatus(learnerId, pkg).words.gawi.typedSignedOff).toBe('2026-11-28');
    } finally {
      spy.mockRestore();
    }
    expect(store.readStatus(learnerId, pkg).words.gawi.missStreak).toBe(1);
  });

  it('avoids rescanning an unchanged day history for each new read-only view', () => {
    seedLegacyPackage();
    const store = new YamlCardLadderStore({ configService });
    const view = store.readOnlyView();
    expect(view.readStatus(learnerId, pkg).decksSeen).toEqual(['deck']);

    const readdir = vi.spyOn(fs, 'readdirSync');
    try {
      expect(store.readOnlyView().readStatus(learnerId, pkg).decksSeen).toEqual(['deck']);
      expect(readdir.mock.calls.filter(([dir]) => dir === path.join(legacyBase(), 'days'))).toHaveLength(0);
    } finally {
      readdir.mockRestore();
    }
  });

  it('projects a pending word write through a read-only view without changing the files', () => {
    seedStatus();
    recordInterruptedResponse(statusFile());
    const before = snapshot(base());
    const view = new YamlCardLadderStore({ configService }).readOnlyView();

    expect(view.readStatus(learnerId, pkg).words.gawi).toMatchObject({ missStreak: 1, typingRecovery: { phase: 'support' } });
    expect(view.readDay(learnerId, pkg, day).typingRecovery.outcomes).toEqual([outcome]);
    expect(snapshot(base())).toEqual(before);
  });
});

describe('YamlCardLadderStore tuning + study days', () => {
  it('reads an empty tuning record when there is no tuning.yml', () => {
    const store = new YamlCardLadderStore({ configService });
    expect(store.readTuning('test-learner', 'korean-vocab')).toEqual({
      schema: 'school.card-ladder-tuning/v1', values: {}, lastChanged: {}, lastTunedDay: null, history: [],
    });
  });
  it('writes tuning.yml beside status.yml and keeps only the last 60 history rows', () => {
    const store = new YamlCardLadderStore({ configService });
    const history = Array.from({ length: 65 }, (_, i) => ({ day: `d${i}`, status: 'on-track', notes: '', applied: [], dropped: [] }));
    store.writeTuning('test-learner', 'korean-vocab', { values: { 'round.size': 6 }, lastChanged: { 'round.size': '2026-09-21' }, lastTunedDay: '2026-09-21', history });
    const raw = yaml.load(fs.readFileSync(path.join(base(), 'tuning.yml'), 'utf8'));
    expect(raw.schema).toBe('school.card-ladder-tuning/v1');
    expect(raw.history).toHaveLength(60);
    expect(raw.history[0].day).toBe('d5');
    const back = store.readTuning('test-learner', 'korean-vocab');
    expect(back).toMatchObject({ values: { 'round.size': 6 }, lastChanged: { 'round.size': '2026-09-21' }, lastTunedDay: '2026-09-21' });
  });
  it('a corrupt tuning.yml reads as empty, reports its state, logs per file kind and is never overwritten', () => {
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(path.join(base(), 'tuning.yml'), 'values: [broken');
    const logger = { error: vi.fn() };
    const store = new YamlCardLadderStore({ configService, logger });
    expect(store.tuningState('test-learner', 'korean-vocab')).toBe('corrupt');
    expect(store.readTuning('test-learner', 'korean-vocab').values).toEqual({});
    expect(logger.error).toHaveBeenCalledWith('school.card-ladder.store-corrupt', expect.objectContaining({ kind: 'tuning', file: 'tuning', learnerId: 'test-learner' }));
    expect(() => store.writeTuning('test-learner', 'korean-vocab', { values: {} })).toThrow(/corrupt/);
  });
  it('tuningState is missing / ok', () => {
    const store = new YamlCardLadderStore({ configService });
    expect(store.tuningState('test-learner', 'korean-vocab')).toBe('missing');
    store.writeTuning('test-learner', 'korean-vocab', { values: {} });
    expect(store.tuningState('test-learner', 'korean-vocab')).toBe('ok');
  });
  it('coerces hand-edited unquoted dates to YYYY-MM-DD strings', () => {
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(path.join(base(), 'tuning.yml'), [
      'schema: school.word-ladder-tuning/v1', 'values: { round.size: 6 }', 'lastChanged: { round.size: 2026-09-20 }',
      'lastTunedDay: 2026-09-21', 'history:', '  - { day: 2026-09-21, status: on-track, notes: [], applied: [], dropped: [] }', '',
    ].join('\n'));
    const t = new YamlCardLadderStore({ configService }).readTuning('test-learner', 'korean-vocab');
    expect(t.lastTunedDay).toBe('2026-09-21');
    expect(t.lastChanged).toEqual({ 'round.size': '2026-09-20' });
    expect(t.history[0].day).toBe('2026-09-21');
  });
  it('a corrupt status logs store-corrupt with kind status', () => {
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(path.join(base(), 'status.yml'), 'schema: [broken');
    const logger = { error: vi.fn() };
    new YamlCardLadderStore({ configService, logger }).readStatus('test-learner', 'korean-vocab');
    expect(logger.error).toHaveBeenCalledWith('school.card-ladder.store-corrupt', expect.objectContaining({ kind: 'status', file: 'status' }));
  });
  it('an unknown learner reads empty tuning and cannot write', () => {
    const store = new YamlCardLadderStore({ configService });
    expect(store.readTuning('nobody', 'korean-vocab').lastTunedDay).toBeNull();
    expect(() => store.writeTuning('nobody', 'korean-vocab', { values: {} })).toThrow();
  });
  it('lists the study days that have a day file, oldest first', () => {
    const store = new YamlCardLadderStore({ configService });
    expect(store.listDays('test-learner', 'korean-vocab')).toEqual([]);
    for (const day of ['2026-09-22', '2026-09-19', '2026-09-20']) store.transact('test-learner', 'korean-vocab', day, ({ status, dayFile }) => ({ status, dayFile: { ...dayFile, activeMs: 1 } }));
    fs.writeFileSync(path.join(base(), 'days', 'notes.yml'), 'x: 1');
    expect(store.listDays('test-learner', 'korean-vocab')).toEqual(['2026-09-19', '2026-09-20', '2026-09-22']);
    expect(store.listDays('nobody', 'korean-vocab')).toEqual([]);
  });
});

/** Every file under a directory with its bytes and mtime — to prove a tree was not touched. */
function snapshot(root) {
  if (!fs.existsSync(root)) return null;
  const out = {};
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(root, full)] = { bytes: fs.readFileSync(full, 'utf8'), mtimeMs: fs.statSync(full).mtimeMs };
    }
  };
  walk(root);
  return out;
}

/** A learner's package as the engine left it before the rename: status, a day, tuning, legacy schema names. */
function seedLegacyPackage() {
  fs.mkdirSync(path.join(legacyBase(), 'days'), { recursive: true });
  fs.writeFileSync(path.join(legacyBase(), 'status.yml'), yaml.dump({
    schema: 'school.word-ladder-status/v3', decksSeen: ['deck'], lastFoldedDay: null, paperAttemptsFolded: [],
    words: { gawi: { state: 'familiar', recognizedCount: 1, matched: false, typedSignedOff: null } },
  }));
  fs.writeFileSync(path.join(legacyBase(), 'days', '2026-09-21.yml'), yaml.dump({ schema: 'school.word-ladder-day/v1', day: '2026-09-21', activeMs: 42, items: {} }));
  fs.writeFileSync(path.join(legacyBase(), 'tuning.yml'), yaml.dump({ schema: 'school.word-ladder-tuning/v1', values: { 'round.size': 6 }, lastChanged: {}, lastTunedDay: null, history: [] }));
  return snapshot(legacyBase());
}

describe('YamlCardLadderStore — the one-time move out of word-ladder/', () => {
  it('the first read copies the whole package to card-ladder/ and reads from the copy; the old files are untouched', () => {
    const before = seedLegacyPackage();
    const logger = { info: vi.fn(), error: vi.fn() };
    const store = new YamlCardLadderStore({ configService, logger });
    expect(store.readStatus('test-learner', 'korean-vocab')).toMatchObject({ schema: 'school.card-ladder-status/v3', decksSeen: ['deck'], words: { gawi: { state: 'familiar' } } });
    expect(snapshot(base())).toEqual(expect.objectContaining({ 'status.yml': expect.anything(), 'days/2026-09-21.yml': expect.anything(), 'tuning.yml': expect.anything() }));
    expect(store.readDay('test-learner', 'korean-vocab', '2026-09-21')).toMatchObject({ schema: 'school.card-ladder-day/v1', activeMs: 42 });
    expect(store.readTuning('test-learner', 'korean-vocab').values).toEqual({ 'round.size': 6 });
    expect(store.listDays('test-learner', 'korean-vocab')).toEqual(['2026-09-21']);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('school.card-ladder.store-migrated', { learnerId: 'test-learner', package: 'korean-vocab', from: 'word-ladder', to: 'card-ladder' });
    expect(snapshot(legacyBase())).toEqual(before);
  });

  it('is idempotent: later reads and writes use the copy, never copy again, and never touch the old files', () => {
    const before = seedLegacyPackage();
    const logger = { info: vi.fn(), error: vi.fn() };
    const store = new YamlCardLadderStore({ configService, logger });
    store.readStatus('test-learner', 'korean-vocab');
    store.transact('test-learner', 'korean-vocab', '2026-09-21', ({ status, dayFile }) => ({ status: { ...status, decksSeen: ['deck', 'deck-2'] }, dayFile: { ...dayFile, activeMs: 99 } }));
    store.writeTuning('test-learner', 'korean-vocab', { values: { 'round.size': 7 } });
    const again = new YamlCardLadderStore({ configService, logger });
    expect(again.readStatus('test-learner', 'korean-vocab').decksSeen).toEqual(['deck', 'deck-2']);
    expect(again.readDay('test-learner', 'korean-vocab', '2026-09-21').activeMs).toBe(99);
    expect(again.readTuning('test-learner', 'korean-vocab').values).toEqual({ 'round.size': 7 });
    expect(logger.info).toHaveBeenCalledTimes(1);
    const written = yaml.load(fs.readFileSync(path.join(base(), 'days', '2026-09-21.yml'), 'utf8'));
    expect(written.schema).toBe('school.card-ladder-day/v1');
    expect(snapshot(legacyBase())).toEqual(before);
  });

  it('a package already under card-ladder/ is never replaced by the old one', () => {
    seedLegacyPackage();
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(path.join(base(), 'status.yml'), yaml.dump({ schema: 'school.card-ladder-status/v3', decksSeen: ['newer'], words: {} }));
    expect(new YamlCardLadderStore({ configService }).readStatus('test-learner', 'korean-vocab').decksSeen).toEqual(['newer']);
    expect(fs.existsSync(path.join(base(), 'tuning.yml'))).toBe(false);
  });

  it('readOnlyView reads the old directory in place and writes nothing anywhere', () => {
    const before = seedLegacyPackage();
    const view = new YamlCardLadderStore({ configService }).readOnlyView();
    expect(view.readStatus('test-learner', 'korean-vocab').decksSeen).toEqual(['deck']);
    expect(view.readDay('test-learner', 'korean-vocab', '2026-09-21').activeMs).toBe(42);
    expect(view.readTuning('test-learner', 'korean-vocab').values).toEqual({ 'round.size': 6 });
    expect(view.listDays('test-learner', 'korean-vocab')).toEqual(['2026-09-21']);
    expect(view.transact).toBeUndefined();
    expect(view.writeTuning).toBeUndefined();
    expect(fs.existsSync(path.join(dir, 'test-learner', 'apps', 'school', 'card-ladder'))).toBe(false);
    expect(snapshot(legacyBase())).toEqual(before);
  });
});


describe('YamlCardLadderStore.listPackages', () => {
  it('lists packages under both directory names, without moving the legacy one', () => {
    const root = path.join(dir, 'test-learner', 'apps', 'school');
    fs.mkdirSync(path.join(root, 'card-ladder', 'korean-vocab'), { recursive: true });
    fs.mkdirSync(path.join(root, 'word-ladder', 'korean-vocab'), { recursive: true });
    fs.mkdirSync(path.join(root, 'word-ladder', 'korean-3-2'), { recursive: true });
    fs.mkdirSync(path.join(root, 'card-ladder', 'Not A Slug'), { recursive: true });
    const store = new YamlCardLadderStore({ configService });
    expect(store.listPackages('test-learner')).toEqual(['korean-3-2', 'korean-vocab']);
    expect(store.readOnlyView().listPackages('test-learner')).toEqual(['korean-3-2', 'korean-vocab']);
    expect(fs.existsSync(path.join(root, 'card-ladder', 'korean-3-2'))).toBe(false);
    expect(store.listPackages('nobody')).toEqual([]);
  });
});

describe('YamlCardLadderStore dictation progress (the list comes from lexicon week tags — spec Revision 2)', () => {
  it('reads a missing progress file as empty', () => {
    const store = new YamlCardLadderStore({ configService });
    expect(store.readDictationProgress('test-learner', 'korean-vocab')).toEqual({ week: null, words: {} });
  });
  it('round-trips the progress', () => {
    const store = new YamlCardLadderStore({ configService });
    store.writeDictationProgress('test-learner', 'korean-vocab', { week: '2026-W46', words: { gawi: { step: 'copy', blindPasses: 1, lastAttemptAt: '2026-11-06T10:00:00.000Z' } } });
    expect(store.readDictationProgress('test-learner', 'korean-vocab').words.gawi).toMatchObject({ step: 'copy', blindPasses: 1 });
    expect(fs.existsSync(path.join(base(), 'dictation-progress.yml'))).toBe(true);
  });
  it('has no per-learner list file any more', () => {
    const store = new YamlCardLadderStore({ configService });
    expect(store.readDictation).toBeUndefined();
    expect(store.writeDictation).toBeUndefined();
    expect(store.readOnlyView().readDictation).toBeUndefined();
  });
  it('the read-only view reads the progress and has no writer', () => {
    const store = new YamlCardLadderStore({ configService });
    const view = store.readOnlyView();
    expect(view.readDictationProgress('test-learner', 'korean-vocab')).toEqual({ week: null, words: {} });
    expect(view.writeDictationProgress).toBeUndefined();
  });
  it('refuses to overwrite a corrupt progress file', () => {
    fs.mkdirSync(base(), { recursive: true });
    fs.writeFileSync(path.join(base(), 'dictation-progress.yml'), 'week: [broken');
    const store = new YamlCardLadderStore({ configService, logger: { error() {} } });
    expect(() => store.writeDictationProgress('test-learner', 'korean-vocab', { week: 'w', words: {} })).toThrow(/corrupt/);
  });
  it('dictationFileState covers progress only: missing, ok, corrupt, also through the read-only view', () => {
    const store = new YamlCardLadderStore({ configService, logger: { error() {} } });
    expect(store.dictationFileState('test-learner', 'korean-vocab')).toEqual({ progress: 'missing' });
    store.writeDictationProgress('test-learner', 'korean-vocab', { week: 'w', words: {} });
    expect(store.dictationFileState('test-learner', 'korean-vocab')).toEqual({ progress: 'ok' });
    fs.writeFileSync(path.join(base(), 'dictation-progress.yml'), 'week: [broken');
    expect(store.readOnlyView().dictationFileState('test-learner', 'korean-vocab')).toEqual({ progress: 'corrupt' });
  });
});
