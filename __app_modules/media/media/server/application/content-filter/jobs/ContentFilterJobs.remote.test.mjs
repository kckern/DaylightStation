import { describe, it, expect } from 'vitest';
import { ContentFilterJobs, JobConflict } from './ContentFilterJobs.mjs';
import { GAINED_EDL_TEXT } from '../../../domain/content-filter/subtitleCues.mjs';

const memStore = () => {
  const m = new Map(); const claims = new Set();
  return { m, load: async (rk) => (m.has(rk) ? structuredClone(m.get(rk)) : null), save: async (rk, r) => { m.set(rk, structuredClone({ ...r, ratingKey: rk })); },
    list: async () => [...m.values()].map((r) => structuredClone(r)),
    claim: async (rk, id) => { if (claims.has(`${rk}:${id}`)) return false; claims.add(`${rk}:${id}`); return true; } };
};
const cli = () => { const calls = []; return { calls, run: async (cmd, args) => { calls.push([cmd, ...args]); return { code: 0, stdout: '{"ok":true,"rows":[{"id":"cue:a"}]}', stderrTail: '' }; } }; };
const make = (o = {}) => new ContentFilterJobs({
  store: o.store || memStore(), cli: o.cli || cli(), executor: 'worker', auditDebounceMs: 0, schedule: (fn, ms) => setTimeout(fn, ms),
  film: o.film || (async () => ({ hasEdl: true, hasScenes: false })), digestOf: async () => 'd',
  draftCards: o.draftCards ?? (async () => ({ drafted: 1 })),
  inputsOf: async (rk) => ({ ratingKey: rk, override: { sync: {} } }),
  applyResults: o.applyResults || (async () => {}),
  ...(o.recordUsage ? { recordUsage: o.recordUsage } : {}),
  logPath: () => null, logger: o.logger || { info() {}, warn() {}, debug() {} },
});

describe('remote filter worker API', () => {
  it('claim: nothing queued → null; else the oldest run, running for that worker, with its worker steps and inputs', async () => {
    const jobs = make();
    expect(await jobs.claimRemote({ owner: 'w1' })).toBeNull();
    await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    const c = await jobs.claimRemote({ owner: 'w1' });
    expect(c).toMatchObject({ ratingKey: '1', steps: ['preflight', 'refine', 'scenes'], inputs: { ratingKey: '1' } });
    const run = (await jobs.record('1')).runs[0];
    expect(run).toMatchObject({ status: 'running', worker: 'w1', step: 'claimed' });
    expect(run.steps).toContainEqual(expect.objectContaining({ name: 'export', status: 'skipped' }));
    expect(await jobs.busyWriting('1')).toBe(true);
    expect(await jobs.claimRemote({ owner: 'w2' })).toBeNull();
  });
  it('claim hands a subtitles run only the subtitles step', async () => {
    const jobs = make({ film: async () => ({ hasEdl: false }) });
    await jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: [5, 2] } });
    const c = await jobs.claimRemote({ owner: 'w1' });
    expect(c.steps).toEqual(['subtitles']);
    expect(c.run.subtitle).toEqual({ streamIds: [5, 2] });
  });
  it('claim refuses a subtitles run whose film gained an EDL', async () => {
    const warns = [];
    const jobs = make({ film: async () => ({ hasEdl: true }), logger: { info() {}, debug() {}, warn: (e, d) => warns.push([e, d]) } });
    await jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: [5] } });
    expect(await jobs.claimRemote({ owner: 'w1' })).toBeNull();
    const run = (await jobs.record('1')).runs[0];
    expect(run).toMatchObject({ status: 'failed', step: 'subtitles' });
    expect(run.steps.find((s) => s.name === 'subtitles')).toMatchObject({ status: 'failed', error: GAINED_EDL_TEXT });
    expect(warns.find(([e]) => e === 'content-filter.subtitles.save-refused')?.[1]).toMatchObject({ ratingKey: '1', reason: 'has-edl' });
    expect((await jobs.state()).running).toEqual([]);
  });
  it('a failed worker run still hands its Jev usage to the app; a done one leaves it to applyResults', async () => {
    const recorded = [];
    const jobs = make({ film: async () => ({ hasEdl: false }), recordUsage: async (rk, rows) => { recorded.push([rk, rows]); } });
    await jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: [5] } });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    const rows = [{ provider: 'jev', costUsd: 0.01 }];
    expect(await jobs.complete({ ratingKey: '1', runId: run.id, owner: 'w1', status: 'failed', step: 'subtitles', error: 'Jev did not answer', results: { aiUsage: rows, subtitles: true } }))
      .toEqual({ status: 'failed' });
    expect(recorded).toEqual([['1', rows]]);
    expect((await jobs.record('1')).runs[0]).toMatchObject({ status: 'failed', step: 'subtitles' });
  });
  it('usage from a stopped or interrupted run is recorded once, only from its own worker', async () => {
    const recorded = [];
    const jobs = make({ film: async () => ({ hasEdl: false }), recordUsage: async (rk, rows) => { recorded.push([rk, rows]); } });
    await jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: [5] } });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    const rows = [{ provider: 'jev', costUsd: 0.01 }];
    // Still running: a usage-only report is refused (its spend comes with complete).
    await expect(jobs.reportUsage({ ratingKey: '1', runId: run.id, owner: 'w1', aiUsage: rows })).rejects.toMatchObject({ status: 409 });
    await jobs.cancel({ ratingKey: '1', runId: run.id, by: 'admin' });
    await expect(jobs.reportUsage({ ratingKey: '1', runId: run.id, owner: 'w2', aiUsage: rows })).rejects.toMatchObject({ status: 409 });
    expect(await jobs.reportUsage({ ratingKey: '1', runId: run.id, owner: 'w1', aiUsage: rows })).toEqual({ recorded: 1 });
    await expect(jobs.reportUsage({ ratingKey: '1', runId: run.id, owner: 'w1', aiUsage: rows })).rejects.toMatchObject({ status: 409 });
    expect(recorded).toEqual([['1', rows]]);
  });
  it('usage from an interrupted run is recorded', async () => {
    const recorded = [];
    const store = memStore();
    const jobs = make({ store, film: async () => ({ hasEdl: false }), recordUsage: async (rk, rows) => { recorded.push([rk, rows]); } });
    await jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: [5] } });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    const rec = await store.load('1'); rec.runs[0].status = 'interrupted'; await store.save('1', rec);
    expect(await jobs.reportUsage({ ratingKey: '1', runId: run.id, owner: 'w1', aiUsage: [{ provider: 'jev' }] })).toEqual({ recorded: 1 });
    expect(recorded).toHaveLength(1);
  });
  it('progress records the step and heartbeat; another worker is refused', async () => {
    const jobs = make(); await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    await jobs.progress({ ratingKey: '1', runId: run.id, owner: 'w1', step: { name: 'refine', status: 'running' } });
    expect((await jobs.record('1')).runs[0].step).toBe('refine');
    await expect(jobs.progress({ ratingKey: '1', runId: run.id, owner: 'w2' })).rejects.toBeInstanceOf(JobConflict);
  });
  it('complete done: results applied, then cards and audit in the app, then done', async () => {
    const applied = [];
    const jobs = make({ applyResults: async (rk, r) => { applied.push([rk, r]); } });
    await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    await jobs.complete({ ratingKey: '1', runId: run.id, owner: 'w1', status: 'done', results: { refined: { cues: [] } } });
    expect(applied).toEqual([['1', { refined: { cues: [] } }]]);
    const rec = await jobs.record('1');
    expect(rec.runs[0].status).toBe('done');
    expect(rec.runs[0].steps.map((s) => [s.name, s.status])).toEqual(expect.arrayContaining([['cards', 'done'], ['audit', 'done']]));
    expect(rec.audit.rows).toEqual([{ id: 'cue:a' }]);
  });
  it('complete failed: no results applied; the run fails at the worker\'s step', async () => {
    const applied = [];
    const jobs = make({ applyResults: async () => { applied.push(1); } });
    await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    await jobs.complete({ ratingKey: '1', runId: run.id, owner: 'w1', status: 'failed', step: 'preflight', error: 'Refine cannot run here: torch and torchaudio are not installed' });
    expect(applied).toEqual([]);
    expect((await jobs.record('1')).runs[0]).toMatchObject({ status: 'failed', step: 'preflight' });
  });
  it('a reaped run cannot be completed', async () => {
    const jobs = make(); await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    const store = jobs; void store;
    await jobs.reapStale({ maxAgeMs: -1 });
    await expect(jobs.complete({ ratingKey: '1', runId: run.id, owner: 'w1', status: 'done', results: {} })).rejects.toBeInstanceOf(JobConflict);
  });
});

describe('worker presence', () => {
  it('a worker that asked for work in the last 30 s is alive; none seen is not', async () => {
    let t = Date.parse('2026-11-08T00:00:00Z');
    const jobs = new ContentFilterJobs({ store: memStore(), cli: cli(), executor: 'worker', schedule: (fn, ms) => setTimeout(fn, ms),
      film: async () => ({}), digestOf: async () => 'd', now: () => new Date(t), logger: { info() {} } });
    expect(jobs.workerStatus()).toEqual({ alive: false, owner: null, seenAt: null });
    await jobs.claimRemote({ owner: 'w1' });
    expect(jobs.workerStatus()).toMatchObject({ alive: true, owner: 'w1' });
    t += 31000;
    expect(jobs.workerStatus().alive).toBe(false);
  });

  it('progress keeps refine\'s measured count (cleaned, 8 latest), its start time, and survives a bare heartbeat', async () => {
    let t = Date.parse('2026-11-12T10:00:00Z');
    const jobs = new ContentFilterJobs({ ...{}, store: memStore(), cli: cli(), executor: 'worker', auditDebounceMs: 0, schedule: (fn, ms) => setTimeout(fn, ms),
      film: async () => ({ hasEdl: true }), digestOf: async () => 'd', inputsOf: async () => ({}), logPath: () => null,
      logger: { info() {}, warn() {}, debug() {} }, now: () => new Date(t) });
    await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    await jobs.progress({ ratingKey: '1', runId: run.id, owner: 'w1', step: { name: 'refine', status: 'running' } });
    t += 60e3;
    const recent = Array.from({ length: 20 }, (_, i) => ({ cue: `va${i}`, kind: 'visual', status: 'unknown', detail: 'x'.repeat(200) }));
    await jobs.progress({ ratingKey: '1', runId: run.id, owner: 'w1', step: { name: 'refine', status: 'running', progress: { phase: 'measure', done: 3.7, total: 220, firstAt: 'f', at: 'a', recent, junk: 1 } } });
    await jobs.progress({ ratingKey: '1', runId: run.id, owner: 'w1' });
    const step = (await jobs.record('1')).runs[0].steps.find((x) => x.name === 'refine');
    expect(step.startedAt).toBe('2026-11-12T10:00:00.000Z');
    expect(step.progress).toMatchObject({ phase: 'measure', done: 3, total: 220, firstAt: 'f' });
    expect(step.progress.junk).toBeUndefined();
    expect(step.progress.recent).toHaveLength(8);
    expect(step.progress.recent[0].detail).toHaveLength(80);
  });

  it('stop: a queued run is cancelled at once and leaves the queue', async () => {
    const jobs = make(); const run = await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    const out = await jobs.cancel({ ratingKey: '1', runId: run.id, by: 'admin' });
    expect(out).toMatchObject({ status: 'cancelled', cancelledBy: 'admin' });
    expect((await jobs.state()).queued).toEqual([]);
    expect(await jobs.claimRemote({ owner: 'w1' })).toBeNull();
  });
  it('stop: a running run is cancelled; the worker\'s next report is refused; a second stop is 409', async () => {
    const jobs = make(); await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    await jobs.cancel({ ratingKey: '1', runId: run.id, by: 'admin' });
    expect((await jobs.state()).running).toEqual([]);
    expect(await jobs.busyWriting('1')).toBe(false);
    await expect(jobs.progress({ ratingKey: '1', runId: run.id, owner: 'w1' })).rejects.toBeInstanceOf(JobConflict);
    await expect(jobs.cancel({ ratingKey: '1', runId: run.id })).rejects.toMatchObject({ status: 409 });
    await expect(jobs.cancel({ ratingKey: '1', runId: 'nope' })).rejects.toMatchObject({ status: 404 });
  });

  it('stop after the results are saved is refused; the run settles done (review 2026-11-12)', async () => {
    let releaseAudit;
    const slowCli = { run: async (cmd) => { if (cmd === 'audit') await new Promise((r) => { releaseAudit = r; }); return { code: 0, stdout: '{"ok":true,"rows":[]}', stderrTail: '' }; } };
    const jobs = make({ cli: slowCli }); await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    const { run } = await jobs.claimRemote({ owner: 'w1' });
    const done = jobs.complete({ ratingKey: '1', runId: run.id, owner: 'w1', status: 'done', results: {} });
    for (let i = 0; i < 50 && !releaseAudit; i++) await new Promise((r) => setTimeout(r, 5));
    await expect(jobs.cancel({ ratingKey: '1', runId: run.id })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already saved/) });
    releaseAudit(); await done;
    expect((await jobs.record('1')).runs[0].status).toBe('done');
  });
});
