// @vitest-environment node
// Piano and board-game writers tell the economy's Gem Board their evidence
// changed (`onEvidenceChanged`), and the piano achievement provider reads the
// same week whether it shares the piano module's stores or builds its own.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { createPianoRungLog } from './rungLog.mjs';
import { createPianoPieceLog } from './pieceLog.mjs';
import { createPianoAchievementEvidence } from './achievements.mjs';
import { YamlPianoAttemptStore } from '../adapters/persistence/YamlPianoAttemptStore.mjs';
import { DataServicePianoGameRepository } from '../adapters/game-platform/DataServicePianoGameRepository.mjs';
import { studyDayForInstant } from '../../../school/server/domain-study-day.mjs';

let root;
afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); root = null; });

/** A data tree on disk behind the two DataService facets the piano uses. */
function tree() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'piano-evidence-'));
  const file = (p) => (p.endsWith('.yml') ? p : `${p}.yml`);
  const read = (p) => (fs.existsSync(file(p)) ? YAML.parse(fs.readFileSync(file(p), 'utf8')) : null);
  const write = (p, v) => { fs.mkdirSync(path.dirname(file(p)), { recursive: true }); fs.writeFileSync(file(p), YAML.stringify(v)); return true; };
  const userPath = (rel, id) => path.join(root, 'users', id, rel);
  const dataService = {
    user: { read: (rel, id) => read(userPath(rel, id)), write: (rel, v, id) => write(userPath(rel, id), v), resolveDir: (rel, id) => userPath(rel, id) },
    household: { read: (rel) => read(path.join(root, 'household', rel)), write: (rel, v) => write(path.join(root, 'household', rel), v), resolveDir: (rel) => path.join(root, 'household', rel) },
  };
  const configService = { getDataDir: () => root, getHouseholdAppConfig: () => ({}) };
  return { dataService, configService, write, userPath };
}

describe('piano earnings evidence writers', () => {
  it('a rung reached tells the economy; a note that records nothing does not', () => {
    const { dataService } = tree();
    const onEvidenceChanged = vi.fn();
    const log = createPianoRungLog({ dataService, onEvidenceChanged });
    log.note({ userId: 'kid1', game: 'checkers', ladder: 'match', from: 1, to: 2 });
    expect(onEvidenceChanged).toHaveBeenCalledWith('piano.rung-log');
    onEvidenceChanged.mockClear();
    log.note({ userId: 'kid1', game: 'checkers', ladder: 'match', from: 2, to: 2 });
    expect(onEvidenceChanged).not.toHaveBeenCalled();
  });

  it('a piece or Polish entry tells the economy once; a repeat does not', () => {
    const { configService } = tree();
    const onEvidenceChanged = vi.fn();
    const log = createPianoPieceLog({ configService, onEvidenceChanged });
    log.note({ userId: 'kid1', scoreId: 'files:a/minuet.mxl', level: 'silver' });
    log.note({ userId: 'kid1', scoreId: 'files:a/minuet.mxl', level: 'polish-diamond' });
    log.note({ userId: 'kid1', scoreId: 'files:a/minuet.mxl', level: 'silver' });
    expect(onEvidenceChanged.mock.calls).toEqual([['piano.piece-log'], ['piano.piece-log']]);
  });

  it('a board game saved (per player or archived) tells the economy', () => {
    const { dataService, configService } = tree();
    const onEvidenceChanged = vi.fn();
    const repo = new DataServicePianoGameRepository({ dataService, configService, onEvidenceChanged });
    repo.saveRecord('checkers', 'kid1', { result: 'win', completed: true, opponent: { level: 2 } });
    repo.saveArchive('checkers', 'kid1', { result: 'win', completed: true, played_on: '2026-11-04' });
    expect(onEvidenceChanged.mock.calls).toEqual([['piano.board-game'], ['piano.board-game']]);
  });

  it('a challenge attempt saved or voided tells the economy; a practice attempt does not', () => {
    const { configService } = tree();
    const onEvidenceChanged = vi.fn();
    const store = new YamlPianoAttemptStore({ usersDir: path.join(configService.getDataDir(), 'users'), onEvidenceChanged });
    store.save('kid1', { attempt_id: 'a1', purpose: 'practice' });
    expect(onEvidenceChanged).not.toHaveBeenCalled();
    store.save('kid1', { attempt_id: 'a2', challenge_id: 'c1', verdict: { passed: true } });
    expect(onEvidenceChanged).toHaveBeenCalledWith('piano.challenge-attempt');
    onEvidenceChanged.mockClear();
    store.void('kid1', 'a2', { reason: 'grader wrong' });
    expect(onEvidenceChanged).toHaveBeenCalledWith('piano.challenge-attempt');
  });

  it('a writer whose hook throws still writes', () => {
    const { dataService } = tree();
    const log = createPianoRungLog({ dataService, onEvidenceChanged: () => { throw new Error('boom'); } });
    expect(log.note({ userId: 'kid1', game: 'checkers', ladder: 'match', from: 1, to: 2 })).toMatchObject({ to: 2 });
  });
});

describe('the piano achievement provider, shared stores vs its own', () => {
  it('reads the same week either way', async () => {
    const { dataService, configService, write, userPath } = tree();
    const at = (iso) => iso;
    const attempts = (day) => path.join(userPath('apps/piano/attempts', 'kid1'), day);
    write(path.join(attempts('2026-11-04'), 'a1'), { attempt_id: 'a1', user_id: 'kid1', challenge_id: 'c1', verdict: { passed: true }, created_at: at('2026-11-04T18:00:00.000Z') });
    write(path.join(attempts('2026-11-05'), 'a2'), { attempt_id: 'a2', user_id: 'kid1', purpose: 'practice', created_at: at('2026-11-05T18:00:00.000Z') });
    write(path.join(attempts('2026-11-06'), 'a3'), { attempt_id: 'a3', user_id: 'kid1', challenge_id: 'c1', verdict: { passed: true }, created_at: at('2026-11-06T18:00:00.000Z'), voided: { at: 'x', reason: 'y' } });
    write(userPath('apps/piano/piece-log', 'kid1'), { schema: 'piano.piece-log/v1', entries: [
      { at: '2026-11-04T19:00:00.000Z', scoreId: 'files:a/minuet.mxl', level: 'silver' },
      { at: '2026-11-05T19:00:00.000Z', scoreId: 'files:a/minuet.mxl', level: 'polish-diamond' }] });
    write(userPath('apps/piano/rung-log', 'kid1'), { schema: 'piano.rung-log/v1', entries: [{ at: '2026-11-04T20:00:00.000Z', game: 'checkers', ladder: 'match', from: 1, to: 3 }] });
    write(path.join(userPath('apps/checkers/games', 'kid1'), '1'), { user_id: 'kid1', result: 'win', completed: true, opponent: { level: 2 }, ended_at: '2026-11-05T21:00:00.000Z' });

    const tz = 'America/Los_Angeles';
    const args = {
      learnerIds: ['kid1'], week: { from: '2026-11-02', to: '2026-11-08' }, today: '2026-11-06',
      schoolMs: { fromMs: Date.parse('2026-11-02T12:00:00.000Z'), toMs: Date.parse('2026-11-09T12:00:00.000Z') },
      studyDay: (ms) => studyDayForInstant(ms, { timezone: tz, boundaryHour: 4 }),
    };
    const own = createPianoAchievementEvidence({ configService, dataService });
    const moduleStore = new YamlPianoAttemptStore({ usersDir: path.join(root, 'users') });
    moduleStore.listRecent('kid1', { shared: true }); // warm, as the kiosk keeps it
    const shared = createPianoAchievementEvidence({ configService, dataService, attemptStore: moduleStore, pieceLog: createPianoPieceLog({ configService }) });
    const a = await own.week(args);
    const b = await shared.week(args);
    expect(b).toEqual(a);
    expect(a.unavailable).toEqual([]);
    expect(a.learners.kid1.days['piano-practice']).toEqual(['2026-11-04']);
    expect(a.learners.kid1.milestones['piano-rung']).toHaveLength(2);
    expect(a.learners.kid1.milestones['board-game-level']).toHaveLength(1);
    expect(a.learners.kid1.milestones['piano-polish-diamond']).toHaveLength(1);
  });
});
