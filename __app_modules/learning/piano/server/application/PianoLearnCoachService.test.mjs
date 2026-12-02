// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PianoLearnCoachService } from './PianoLearnCoachService.mjs';
import { pianoCoachFixture } from '../../../../../tests/_lib/pianoCoachFixture.mjs';

import captured from '../../../../../shared/music/__fixtures__/learnCoachCapturedPractice.json';
import { createCoachPlan, makeCoachTask, MAX_DRILL_DEPTH } from '../../../../../shared/music/learnCoach.mjs';
import { OLD_SILVER_POLICY } from '../../../../../shared/music/__fixtures__/oldSilverPolicy.mjs';

const SCORE = 'files-test-musicxml';
describe('acknowledged piano coaching', () => {
  it('keeps the application readable when timezone configuration is missing and refuses an ambiguous-day write', async () => {
    const f = pianoCoachFixture();const s = new PianoLearnCoachService({ ...f, timezone: null });
    expect((await s.get('learner4', SCORE)).state).toBeNull();
    await expect(s.record('learner4', SCORE, f.outcome('attempt-one'))).rejects.toMatchObject({ status: 503 });
    expect(f.records.size).toBe(0);
  });
  it('persists equivalent passes once while preserving unrelated legacy progress', async () => {
    const f = pianoCoachFixture();
    f.records.set(`learner4/${SCORE}`, { learn: { revision: 'old', passages: { opening: { complete: false } } }, measures: { 0: { rh: { passes: 3 } } }, polish: { both: { full: 62 } } });
    const service = new PianoLearnCoachService(f);const body = f.outcome('attempt-one');
    const first = await service.record('learner4', SCORE, body);
    const duplicate = await service.record('learner4', SCORE, structuredClone(body));
    expect(duplicate).toMatchObject({ revision: first.revision, duplicate: true });
    await service.record('learner4', SCORE, f.outcome('attempt-two'));
    const record = f.records.get(`learner4/${SCORE}`);
    expect(record.learnCoach.evidence).toHaveLength(2);
    expect(record.measures['0'].rh.passes).toBe(3);
    expect(record.polish.both.full).toBe(62);
    expect(record.learn.revision).toBe('old');
  });

  describe('mastery summary', () => {
    const silverTask = (f) => f.plan.tasks.find((task) => task.skill === 'silver');
    const withLog = (f) => { const info = []; return { info, service: new PianoLearnCoachService({ ...f, logger: { info: (name, data) => info.push([name, data]), warn() {} } }) }; };

    it('stores per-passage certification with each saved event', async () => {
      const f = pianoCoachFixture(); const { service } = withLog(f);
      await service.record('learner4', SCORE, f.outcome('silver-take', { task: silverTask(f) }));
      // A one-passage piece: this check is piece Silver, and with no overnight Gold hold (the default) its Gold is next.
      expect(f.records.get(`learner4/${SCORE}`).learnCoach.summary).toMatchObject({ total: 1, silver: 1, gold: 0, nextPassageId: 'opening',
        passages: [{ id: 'opening', start: 0, end: 3, silver: '2026-10-26T18:00:00.000Z', gold: null }], updatedAt: '2026-10-26T18:00:00.000Z' });
    });

    it('records a warm-up take (R4) as the day\'s warm-up, with no evidence, counts or achievement', async () => {
      const f = pianoCoachFixture(); const { service } = withLog(f);
      await service.record('learner4', SCORE, f.outcome('silver-take', { task: silverTask(f) }));
      const before = structuredClone(f.records.get(`learner4/${SCORE}`).learnCoach);
      const warm = makeCoachTask(f.plan, { passageId: 'opening', skill: 'warm-up', label: 'Warm up', parts: ['rh', 'lh'], range: { start: 0, end: 3 }, mode: 'free', track: 'gold', reason: 'warm-up' });
      await service.record('learner4', SCORE, f.outcome('warm-take', { task: warm, result: { criteria: { completeness: 0.5, cleanliness: 0.5, placement: 0.5 } } }));
      const after = f.records.get(`learner4/${SCORE}`).learnCoach;
      expect(after.warmups).toEqual({ opening: '2026-10-26' });
      expect(after.evidence).toEqual(before.evidence);
      expect(after.counts).toEqual(before.counts);
      expect(after.achievements).toEqual(before.achievements);
    });

    it('keeps the summary through pending-write recovery', async () => {
      const f = pianoCoachFixture(); const { service } = withLog(f);
      f.failNextSave();
      await expect(service.record('learner4', SCORE, f.outcome('silver-take', { task: silverTask(f) }))).rejects.toThrow('disk full');
      await new PianoLearnCoachService(f).get('learner4', SCORE);
      expect(f.records.get(`learner4/${SCORE}`).learnCoach.summary.silver).toBe(1);
    });

    it('logs the check and a new certification once', async () => {
      const f = pianoCoachFixture(); const { service, info } = withLog(f);
      await service.record('learner4', SCORE, f.outcome('one', { task: silverTask(f) }));
      await service.record('learner4', SCORE, f.outcome('two', { task: silverTask(f) }));
      expect(info.filter(([name]) => name === 'piano.learn.silver-check')).toHaveLength(2);
      expect(info.find(([name]) => name === 'piano.learn.silver-check')[1]).toMatchObject({ passageId: 'opening', passed: true, cleanliness: 1 });
      expect(info.filter(([name]) => name === 'piano.learn.certified').map(([, data]) => data)).toEqual([expect.objectContaining({ userId: 'learner4', level: 'silver', passageId: 'opening', provenance: 'check' })]);
    });

    it('accepts and persists set-aside', async () => {
      const f = pianoCoachFixture(); const { service, info } = withLog(f);
      await service.record('learner4', SCORE, { plan: f.plan, event: { id: 'aside', type: 'set-aside', profileId: 'learner4', task: silverTask(f) } });
      const stored = f.records.get(`learner4/${SCORE}`).learnCoach;
      expect(stored.setAside).toEqual({ opening: '2026-10-26' });
      expect(stored.summary.setAside).toEqual({ opening: '2026-10-26' });
      expect(info.find(([name]) => name === 'piano.learn.set-aside')[1]).toMatchObject({ passageId: 'opening' });
    });

    it('accepts and persists review-skip', async () => {
      const f = pianoCoachFixture(); const { service, info } = withLog(f);
      const review = { ...silverTask(f), review: true, reason: 'freshness' };
      await service.record('learner4', SCORE, { plan: f.plan, event: { id: 'skip-review', type: 'review-skip', profileId: 'learner4', task: review } });
      const stored = f.records.get(`learner4/${SCORE}`).learnCoach;
      expect(stored.reviewSkipped).toEqual({ opening: '2026-10-26' });
      expect(stored.achievements).toEqual({});
      expect(info.find(([name]) => name === 'piano.learn.review.skip')[1]).toMatchObject({ passageId: 'opening' });
    });

    it('a review take pays nothing: no piece note, no certification, no new achievement', async () => {
      const f = pianoCoachFixture(); const notes = []; const info = [];
      const service = new PianoLearnCoachService({ ...f, pieceLog: { note: (entry) => notes.push(entry) }, logger: { info: (name, data) => info.push([name, data]), warn() {} } });
      await service.record('learner4', SCORE, f.outcome('silver-take', { task: silverTask(f) }));
      expect(notes).toHaveLength(1);
      const before = structuredClone(f.records.get(`learner4/${SCORE}`).learnCoach.achievements);
      info.length = 0;
      await service.record('learner4', SCORE, f.outcome('review-take', { task: { ...silverTask(f), review: true, reason: 'freshness' } }));
      expect(notes).toHaveLength(1);
      expect(info.filter(([name]) => name === 'piano.learn.certified')).toEqual([]);
      expect(f.records.get(`learner4/${SCORE}`).learnCoach.achievements).toEqual(before);
    });

    it('round-trips the step-back count (regressions) and clears it on set-aside', async () => {
      const f = pianoCoachFixture(); const { service } = withLog(f);
      await service.record('learner4', SCORE, f.outcome('attempt-one'));
      const key = `learner4/${SCORE}`;
      const record = f.records.get(key);
      f.records.set(key, { ...record, learnCoach: { ...record.learnCoach, regressions: { opening: { dayKey: '2026-10-26', count: 2 } } } });
      await service.record('learner4', SCORE, f.outcome('attempt-two'));
      expect(f.records.get(key).learnCoach.regressions).toEqual({ opening: { dayKey: '2026-10-26', count: 2 } });
      await service.record('learner4', SCORE, { plan: f.plan, event: { id: 'aside2', type: 'set-aside', profileId: 'learner4', task: silverTask(f) } });
      expect(f.records.get(key).learnCoach.regressions).toEqual({});
    });

    it('round-trips the Silver bar state (silverBar, silverFails)', async () => {
      const f = pianoCoachFixture(); const { service } = withLog(f);
      await service.record('learner4', SCORE, f.outcome('attempt-one'));
      const key = `learner4/${SCORE}`;
      const bar = { opening: { clean: 1, allowed: 1, lastDay: '2026-10-26' } }; const fails = { opening: { dayKey: '2026-10-26', count: 3 } };
      const record = f.records.get(key);
      f.records.set(key, { ...record, learnCoach: { ...record.learnCoach, silverBar: bar, silverFails: fails } });
      await service.record('learner4', SCORE, f.outcome('attempt-two'));
      const stored = f.records.get(key).learnCoach;
      expect(stored.silverBar).toEqual(bar);
      expect(stored.silverFails).toEqual(fails);
    });

    it('rejects unknown event types and assist values', async () => {
      const f = pianoCoachFixture(); const { service } = withLog(f);
      await expect(service.record('learner4', SCORE, { plan: f.plan, event: { id: 'x', type: 'other', profileId: 'learner4', task: silverTask(f) } })).rejects.toMatchObject({ status: 400 });
      await expect(service.record('learner4', SCORE, { plan: f.plan, event: { id: 'y', type: 'selection', profileId: 'learner4', task: { ...silverTask(f), assist: 'some' } } })).rejects.toMatchObject({ status: 400 });
    });
  });

  describe('reviews played today in the learner\'s other pieces (Stage 5: one household cap across pieces)', () => {
    const retentionOn = (lastDay, ids) => ({ learnCoach: { retention: Object.fromEntries(ids.map((id) => [id, { level: 1, lapses: 0, lastDay, dueDay: '2026-11-01' }])) } });
    it('counts them for the household day, leaving out this piece', async () => {
      const f = pianoCoachFixture();
      f.records.set(`learner4/${SCORE}`, retentionOn('2026-10-26', ['x']));
      f.records.set('learner4/other-piece', retentionOn('2026-10-26', ['a', 'b']));
      f.records.set('learner4/older-piece', retentionOn('2026-10-25', ['a']));
      f.records.set('learner5/theirs', retentionOn('2026-10-26', ['a']));
      // The fixture clock is 2026-10-26 18:00 UTC: 11:00 that day in the household's timezone.
      expect((await new PianoLearnCoachService(f).get('learner4', SCORE)).reviewsToday).toEqual({ dayKey: '2026-10-26', elsewhere: 2 });
    });
    it('is null without a household timezone, or when the records cannot be listed', async () => {
      const f = pianoCoachFixture();
      expect((await new PianoLearnCoachService({ ...f, timezone: null }).get('learner4', SCORE)).reviewsToday).toBeNull();
      const broken = { ...f.datastore, listPractice: () => { throw new Error('disk'); } };
      expect((await new PianoLearnCoachService({ ...f, datastore: broken }).get('learner4', SCORE)).reviewsToday).toBeNull();
    });
  });
  it('rejects reuse of an event ID with a different task payload', async () => {
    const f = pianoCoachFixture();const s = new PianoLearnCoachService(f);const body = f.outcome('attempt-one');
    await s.record('learner4', SCORE, body);
    await expect(s.record('learner4', SCORE, { ...body, event: { ...body.event, task: { ...body.event.task, tempoPercent: 20 } } })).rejects.toMatchObject({ status: 409 });
  });

  it('recovers a durable pending event after a summary write fails, including after restart', async () => {
    const f = pianoCoachFixture();const s = new PianoLearnCoachService(f);const body = f.outcome('attempt-one');
    f.failNextSave();
    await expect(s.record('learner4', SCORE, body)).rejects.toThrow('disk full');
    expect(f.pending.size).toBe(1);
    const restarted = new PianoLearnCoachService(f);
    const state = await restarted.get('learner4', SCORE);
    expect(state.state.evidence).toHaveLength(1);
    expect((await restarted.record('learner4', SCORE, body)).duplicate).toBe(true);
    expect(f.pending.size).toBe(0);
  });

  it('serializes simultaneous takes without dropping either achievement input', async () => {
    const f = pianoCoachFixture();const s = new PianoLearnCoachService(f);
    await Promise.all(['one', 'two', 'three'].map((id) => s.record('learner4', SCORE, f.outcome(`attempt-${id}`))));
    const result = await s.get('learner4', SCORE);
    expect(result.state.evidence).toHaveLength(3);
    expect(result.revision).toBe(3);
  });

  it('checks the saved attempt rather than accepting a forged passed verdict in the coaching request', async () => {
    const f = pianoCoachFixture();const s = new PianoLearnCoachService(f);
    const body = f.outcome('attempt-one', { result: { criteria: { completeness: 0, cleanliness: 0, placement: 0 }, verdict: { passed: false } } });
    body.event.result.criteria = { completeness: 1, cleanliness: 1, placement: 1 };
    await s.record('learner4', SCORE, body);
    const result = await s.get('learner4', SCORE);
    expect(Object.keys(result.state.achievements)).toHaveLength(0);
    expect(result.state.evidence[0].passedCredits).toHaveLength(0);
  });

  it('requires acknowledged attempt evidence before applying an outcome', async () => {
    const f = pianoCoachFixture();const s = new PianoLearnCoachService(f);const body = f.outcome('attempt-missing');f.attempts.clear();
    await expect(s.record('learner4', SCORE, body)).rejects.toMatchObject({ status: 409 });
    expect(f.records.size).toBe(0);
  });

  it('never uses a voided assessment to establish achievement', async () => {
    const f = pianoCoachFixture();const s = new PianoLearnCoachService(f);
    for (const id of ['void-one', 'void-two']) {
      const body = f.outcome(id);f.attempts.get(id).voided = { reason: 'grader fault' };
      await s.record('learner4', SCORE, body);
    }
    expect((await s.get('learner4', SCORE)).state.evidence).toHaveLength(0);
  });

  it('rejects cross-profile, invalid task, unsupported policy and mismatched score identities', async () => {
    const f = pianoCoachFixture();const s = new PianoLearnCoachService(f);const body = f.outcome('attempt-one');
    await expect(s.record('learner5', SCORE, body)).rejects.toMatchObject({ status: 400 });
    await expect(s.record('learner4', 'another-score', body)).rejects.toMatchObject({ status: 400 });
    await expect(s.record('learner4', SCORE, { ...body, plan: { ...body.plan, version: 999 } })).rejects.toMatchObject({ status: 400 });
    await expect(s.record('learner4', SCORE, { ...body, event: { ...body.event, task: { ...body.event.task, range: { start: -1, end: 999 } } } })).rejects.toMatchObject({ status: 400 });
  });

  it('preserves different score content states and deduplicates old IDs after evidence eviction', async () => {
    const f = pianoCoachFixture();const s = new PianoLearnCoachService(f);const first = f.outcome('attempt-first');
    await s.record('learner4', SCORE, first);
    for (let i = 0; i < 130; i++)await s.record('learner4', SCORE, f.outcome(`attempt-${i}`));
    expect((await s.record('learner4', SCORE, first)).duplicate).toBe(true);
    expect((await s.get('learner4', SCORE)).state.evidence).toHaveLength(128);
    const next = f.outcome('attempt-new');next.plan = { ...next.plan, fingerprint: 'content-b' };
    next.event.task = { ...next.event.task, fingerprint: 'content-b' };
    f.attempts.get('attempt-new').context.learnCoachTask = next.event.task;
    await s.record('learner4', SCORE, next);
    expect((await s.get('learner4', SCORE, { scoreId: f.plan.scoreId, fingerprint: 'content-a' })).state.evidence).toHaveLength(128);
    expect((await s.get('learner4', SCORE, { scoreId: f.plan.scoreId, fingerprint: 'content-b' })).state.evidence).toHaveLength(1);
  });
  it('preserves all thirteen captured legacy summaries through an idempotent coaching write', async () => {
    for (const [index, fixture] of captured.entries()) {
      const f = pianoCoachFixture(); const key = `files-captured-score-${index}-musicxml`;
      const scoreId = `files:captured-score-${index}.musicxml`;
      f.records.set(`learner4/${key}`, structuredClone(fixture.record));
      const plan = createCoachPlan({ scoreId, fingerprint: fixture.record.fingerprint.contentSha256, certification: OLD_SILVER_POLICY,
        segments: [{ id: 'm0-3', inMeasure: 0, outMeasure: 3, playableParts: ['rh', 'lh'] }] });
      const body = { plan, event: { id: `migration-${index}`, profileId: 'learner4', type: 'selection', task: plan.tasks[0] } };
      const service = new PianoLearnCoachService(f);
      await service.record('learner4', key, body); await service.record('learner4', key, body);
      const saved = f.records.get(`learner4/${key}`);
      for (const field of ['learn', 'measures', 'polish', 'fingerprint']) expect(saved[field]).toEqual(fixture.record[field]);
      expect(saved.learnCoach.revision).toBe(1);
    }
  });


  describe('whole-piece log', () => {
    const twoPassages = (f) => createCoachPlan({ scoreId: f.plan.scoreId, fingerprint: f.plan.fingerprint, tempoMap: f.plan.tempoMap, certification: OLD_SILVER_POLICY,
      segments: [{ id: 'a', inMeasure: 0, outMeasure: 1, playableParts: ['rh', 'lh'] }, { id: 'b', inMeasure: 2, outMeasure: 3, playableParts: ['rh', 'lh'] }] });
    const setup = () => {
      const f = pianoCoachFixture(); const plan = twoPassages(f); const notes = []; const info = [];
      // `open`: these takes go straight to score tempo, which the default mode holds behind Silver.
      const service = new PianoLearnCoachService({ ...f, skipping: { default: 'open' }, pieceLog: { note: (entry) => { notes.push(entry); return entry; } },
        logger: { info: (name, data) => info.push([name, data]), warn() {} } });
      const take = (id, passage, skill) => { const body = f.outcome(id, { task: plan.tasks.find((task) => task.passageId === passage && task.skill === skill) }); return { ...body, plan }; };
      return { f, plan, notes, info, service, take };
    };

    it('notes Silver when one saved take finishes the final join, and only once', async () => {
      const { notes, info, service, take } = setup();
      await service.record('learner4', SCORE, take('silver-a', 'a', 'silver'));
      await service.record('learner4', SCORE, take('silver-b', 'b', 'silver'));
      expect(notes).toEqual([]); // every passage Bronze is not the piece played through
      const last = take('silver-join', 'join:a:b', 'silver');
      await service.record('learner4', SCORE, last);
      expect(notes).toEqual([{ userId: 'learner4', scoreId: 'files:test.musicxml', level: 'silver', passages: 2, fingerprint: 'content-a', at: '2026-10-26T18:00:00.000Z' }]);
      expect(info).toContainEqual(['piano.learn.piece-certified', { userId: 'learner4', scoreId: 'files:test.musicxml', level: 'silver', passages: 2 }]);
      await service.record('learner4', SCORE, structuredClone(last)); // replayed receipt
      await service.record('learner4', SCORE, take('silver-join-again', 'join:a:b', 'silver')); // already piece Silver
      expect(notes).toHaveLength(1);
    });

    it('logs the takes a passage cost to reach Bronze, and marks a join', async () => {
      const { info, service, take } = setup();
      await service.record('learner4', SCORE, take('bronze-a1', 'a', 'right'));
      await service.record('learner4', SCORE, take('bronze-a2', 'a', 'silver'));
      await service.record('learner4', SCORE, take('bronze-b', 'b', 'silver'));
      await service.record('learner4', SCORE, take('join', 'join:a:b', 'silver'));
      const certified = info.filter(([name]) => name === 'piano.learn.certified').map(([, data]) => data);
      expect(certified.find((entry) => entry.passageId === 'a')).toMatchObject({ level: 'silver', takes: 2 });
      expect(certified.find((entry) => entry.passageId === 'b')).toMatchObject({ level: 'silver', takes: 1 });
      expect(certified.find((entry) => entry.passageId === 'join:a:b')).toMatchObject({ level: 'silver', join: true });
      expect(certified.find((entry) => entry.passageId === 'join:a:b')).not.toHaveProperty('takes');
    });

    it('accepts a drill at the deepest allowed level (its chain is one longer than its depth)', async () => {
      const { f, plan, service } = setup();
      const base = plan.tasks.find((task) => task.passageId === 'a' && task.skill === `timed-${plan.goldTempos[0]}`);
      const chain = (depth) => { let task = base; for (let level = 1; level <= depth; level += 1) task = { ...task, depth: level, parent: task, reason: 'focus-bars' }; return task; };
      for (const depth of [0, 1, 2, MAX_DRILL_DEPTH]) {
        const body = f.outcome(`deep-${depth}`, { task: chain(depth) });
        await expect(service.record('learner4', SCORE, { ...body, plan })).resolves.toBeTruthy();
      }
      await expect(service.record('learner4', SCORE, { ...f.outcome('too-deep', { task: chain(MAX_DRILL_DEPTH + 1) }), plan })).rejects.toThrow(/Invalid coaching task/);
    });

    it('accepts a step down that plays exactly its half, and refuses one that names bars it does not cover', async () => {
      const { f, plan, service } = setup();
      const join = plan.tasks.find((task) => task.passageId === 'join:a:b' && task.assist === 'none');
      const down = { ...join, assist: undefined, depth: 1, parent: join, reason: 'smaller-join', stepDown: 'b', range: { start: 2, end: 3 } };
      await expect(service.record('learner4', SCORE, { ...f.outcome('down', { task: down }), plan })).resolves.toBeTruthy();
      await expect(service.record('learner4', SCORE, { ...f.outcome('down-bad', { task: { ...down, range: { start: 1, end: 3 } } }), plan })).rejects.toThrow(/Invalid coaching task/);
    });

    it('notes Gold when a tempo take finishes every passage, and Silver only with the final join', async () => {
      const { notes, service, take } = setup();
      // Score tempo is earned on two passing takes out of three.
      for (const id of ['gold-a1', 'gold-a2']) await service.record('learner4', SCORE, take(id, 'a', 'mastery'));
      await service.record('learner4', SCORE, take('gold-b1', 'b', 'mastery'));
      expect(notes).toEqual([]);
      await service.record('learner4', SCORE, take('gold-b2', 'b', 'mastery'));
      expect(notes.map((note) => note.level)).toEqual(['gold']);
      await service.record('learner4', SCORE, take('join-silver', 'join:a:b', 'silver'));
      expect(notes.map((note) => note.level)).toEqual(['gold', 'silver']);
    });

    it('never notes a piece that legacy credit already finished, a failed take, or a selection', async () => {
      const { f, plan, notes, service, take } = setup();
      f.records.set(`learner4/${SCORE}`, { learn: { passages: { a: { complete: true }, b: { complete: true } } } });
      await service.record('learner4', SCORE, take('silver-a', 'a', 'silver'));
      await service.record('learner4', SCORE, take('gold-a', 'a', 'mastery'));
      expect(notes).toEqual([]);
      const fresh = setup();
      await fresh.service.record('learner4', SCORE, fresh.take('silver-a', 'a', 'silver'));
      const missed = fresh.f.outcome('silver-b-miss', { task: fresh.plan.tasks.find((task) => task.passageId === 'b' && task.skill === 'silver'),
        result: { criteria: { completeness: 0.5, cleanliness: 1, placement: 1 } } });
      await fresh.service.record('learner4', SCORE, { ...missed, plan: fresh.plan });
      await fresh.service.record('learner4', SCORE, { plan: fresh.plan, event: { id: 'pick-b', type: 'selection', profileId: 'learner4', task: fresh.plan.tasks.find((task) => task.passageId === 'b' && task.skill === 'silver') } });
      expect(fresh.notes).toEqual([]);
      void plan;
    });

    it('still saves the take when there is no piece log', async () => {
      const f = pianoCoachFixture(); const service = new PianoLearnCoachService(f);
      const saved = await service.record('learner4', SCORE, f.outcome('silver-take', { task: f.plan.tasks.find((task) => task.skill === 'silver') }));
      expect(saved.state.summary.silver).toBe(1);
    });
  });

  describe('skipping steps', () => {
    const logged = (f, skipping) => { const warn = []; return { warn, service: new PianoLearnCoachService({ ...f, skipping: () => skipping, logger: { info() {}, warn: (name, data) => warn.push([name, data]) } }) }; };
    const of = (f, skill) => f.plan.tasks.find((task) => task.skill === skill);
    const select = (f, id, task) => ({ plan: f.plan, event: { id, type: 'selection', profileId: 'learner4', task } });

    it('accepts a Gold take before Silver by default and saves it, logging the locked step', async () => {
      const f = pianoCoachFixture(); const { service, warn } = logged(f, undefined);
      const saved = await service.record('learner4', SCORE, f.outcome('early-gold', { task: of(f, 'timed-85') }));
      await service.record('learner4', SCORE, select(f, 'pick-gold', of(f, 'mastery')));
      expect(saved.revision).toBeGreaterThan(0);
      expect(f.records.get(`learner4/${SCORE}`).learnCoach.evidence).toHaveLength(1);
      expect(warn).toEqual([
        ['piano.learn.coach.locked', { userId: 'learner4', scoreId: 'files:test.musicxml', passageId: 'opening', skill: 'timed-85', type: 'outcome', mode: 'open-to-silver' }],
        ['piano.learn.coach.locked', expect.objectContaining({ skill: 'mastery', type: 'selection' })],
      ]);
    });

    it('still rejects a task that is not part of the plan', async () => {
      const f = pianoCoachFixture(); const { service } = logged(f, undefined);
      await expect(service.record('learner4', SCORE, select(f, 'pick-bad', { ...of(f, 'mastery'), passageId: 'nowhere' }))).rejects.toMatchObject({ status: 400 });
    });

    it('accepts a skip to a later note step, and Gold once the passage has Silver', async () => {
      const f = pianoCoachFixture(); const { service, warn } = logged(f, { default: 'open-to-silver' });
      await service.record('learner4', SCORE, select(f, 'pick-together', of(f, 'together')));
      await service.record('learner4', SCORE, f.outcome('check', { task: of(f, 'silver') }));
      await service.record('learner4', SCORE, f.outcome('gold-75', { task: of(f, 'timed-75') }));
      expect(f.records.get(`learner4/${SCORE}`).learnCoach.evidence).toHaveLength(2);
      expect(warn).toEqual([]);
    });

    it('logs a strict learner leaving the current step, but not a drill of it', async () => {
      const f = pianoCoachFixture(); const { service, warn } = logged(f, { learners: { learner4: 'strict' } });
      await service.record('learner4', SCORE, select(f, 'pick-left', of(f, 'left')));
      expect(warn).toEqual([['piano.learn.coach.locked', expect.objectContaining({ skill: 'left', type: 'selection', mode: 'strict' })]]);
      const right = of(f, 'right');
      await service.record('learner4', SCORE, select(f, 'pick-right', right));
      await service.record('learner4', SCORE, select(f, 'pick-drill', { ...right, key: 'drill', range: { start: 0, end: 1 }, depth: 1, parent: right }));
      expect(warn).toHaveLength(1);
    });

    it('lets an open learner start score tempo from nothing', async () => {
      const f = pianoCoachFixture(); const { service } = logged(f, { default: 'strict', learners: { learner4: 'open' } });
      await service.record('learner4', SCORE, f.outcome('straight-to-gold', { task: of(f, 'mastery') }));
      expect(f.records.get(`learner4/${SCORE}`).learnCoach.evidence).toHaveLength(1);
    });
  });

  it('accepts a take recorded at a tempo the child chose above the step, and saves its test-out', async () => {
    const f = pianoCoachFixture(); const service = new PianoLearnCoachService(f);
    const step = f.plan.tasks.find((task) => task.skill === 'rhythm');
    const cued = f.plan.tasks.filter((task) => task.track === 'gold' && task.mode === 'cued' && !task.rhythm && task.tempoPercent < 100);
    const chosen = Math.max(...cued.map((task) => task.tempoPercent));
    const together = cued.find((task) => task.parts.length === 2);
    const task = makeCoachTask(f.plan, { ...together, tempoPercent: chosen, stepTempoPercent: together.tempoPercent });
    await service.record('learner4', SCORE, f.outcome('chosen-tempo', { task }));
    const saved = f.records.get(`learner4/${SCORE}`).learnCoach;
    expect(saved.evidence.at(-1).task).toMatchObject({ tempoPercent: chosen, stepTempoPercent: together.tempoPercent });
    const earned = Object.values(saved.achievements).map((a) => a.provenance);
    expect(earned.length).toBeGreaterThanOrEqual(cued.length);
    expect(saved.achievements[step.key]).toMatchObject({ provenance: 'tested-out' });
    expect(saved.achievements[f.plan.tasks.find((t) => t.mastery && t.track === 'gold').key]).toBeUndefined();
  });
});
