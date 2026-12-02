import { describe, it, expect } from 'vitest';
import { ContentFilterJobs, JobConflict } from './ContentFilterJobs.mjs';
import { GAINED_EDL_TEXT } from '../../../domain/content-filter/subtitleCues.mjs';

const memStore = (init = {}) => {
  const m = new Map(Object.entries(init));
  return { m, load: async (rk) => (m.has(rk) ? structuredClone(m.get(rk)) : null), save: async (rk, r) => { m.set(rk, structuredClone({ ...r, ratingKey: rk })); }, list: async () => [...m.values()].map((r) => structuredClone(r)) };
};
const fakeCli = (fail = {}, gates = {}) => {
  const calls = [];
  return { calls, run: async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (gates[cmd]) await gates[cmd];
    if (fail[cmd]) return { code: 2, stdout: '', stderrTail: fail[cmd] };
    if (cmd === 'audit') return { code: 0, stdout: JSON.stringify({ ok: true, rows: [{ id: 'cue:a' }], certification: { level: 'machine' }, checks: {} }), stderrTail: '' };
    return { code: 0, stdout: '', stderrTail: '' };
  } };
};
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };
const make = (o = {}) => new ContentFilterJobs({
  store: o.store || memStore(), cli: o.cli || fakeCli(), executor: 'inline', auditDebounceMs: 0, schedule: (fn, ms) => setTimeout(fn, ms),
  film: o.film || (async () => ({ hasEdl: true, hasScenes: false, exportArgs: ['slug'] })),
  digestOf: async () => 'd1', draftCards: 'draftCards' in o ? o.draftCards : (async () => ({ drafted: 2 })),
  clearNudges: o.clearNudges || (async () => {}), logPath: () => null, logger: { info() {}, warn() {}, debug() {} },
});

describe('ContentFilterJobs', () => {
  it('stores redo reasons on the send-back run record and logs them', async () => {
    const jobs = make();
    const run = await jobs.enqueue({ ratingKey: '1', kind: 'send-back', cues: ['a'], reasons: { 'cue:a': 'edges' }, by: 'owner' });
    expect(run.reasons).toEqual({ 'cue:a': 'edges' });
    expect((await jobs.record('1')).runs[0]).toMatchObject({ cues: ['a'], reasons: { 'cue:a': 'edges' } });
    await jobs.idle();
  });

  it('a subtitles run reads the subtitles then audits', async () => {
    const cli = fakeCli(); const jobs = make({ cli, film: async () => ({ hasEdl: false }) });
    const run = await jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: [5, 2] }, by: 'owner' });
    expect(run.subtitle).toEqual({ streamIds: [5, 2] });
    await jobs.idle();
    expect(cli.calls.map((c) => c[0])).toEqual(['subtitles', 'audit']);
    const args = cli.calls[0];
    expect(args).toContain('--streams');
    expect(args).toContain('5,2');
    expect(args).toEqual(['subtitles', '1', '--streams', '5,2', '--write']);
    expect((await jobs.record('1')).runs[0].status).toBe('done');
  });

  it('a subtitles run on a film that now has an EDL fails without calling the CLI', async () => {
    const cli = fakeCli(); const jobs = make({ cli, film: async () => ({ hasEdl: true }) });
    await jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: [5] } });
    await jobs.idle();
    const run = (await jobs.record('1')).runs[0];
    expect(run).toMatchObject({ status: 'failed', step: 'subtitles' });
    expect(run.steps.find((s) => s.name === 'subtitles').error).toBe(GAINED_EDL_TEXT);
    expect(cli.calls.filter((c) => c[0] === 'subtitles')).toEqual([]);
  });

  it('enqueue refuses a subtitles run without stream ids', async () => {
    const jobs = make();
    await expect(jobs.enqueue({ ratingKey: '1', kind: 'subtitles' })).rejects.toMatchObject({ status: 400, message: 'subtitles needs stream ids' });
    await expect(jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: [] } })).rejects.toMatchObject({ status: 400 });
    await expect(jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: ['x'] } })).rejects.toMatchObject({ status: 400 });
    await expect(jobs.enqueue({ ratingKey: '1', kind: 'subtitles', subtitle: { streamIds: [5, null] } })).rejects.toMatchObject({ status: 400 });
    expect(await jobs.record('1')).toBeNull();
  });

  it('subtitleFilms lists a film whose latest run is an open or failed subtitles run, not a cancelled one', async () => {
    const sub = (id, status) => ({ id, kind: 'subtitles', subtitle: { streamIds: [5] }, status, step: null, steps: [] });
    const store = memStore({
      1: { ratingKey: '1', runs: [sub('a', 'failed')] },
      2: { ratingKey: '2', runs: [sub('b', 'cancelled')] },
      3: { ratingKey: '3', runs: [sub('c', 'failed'), { id: 'd', kind: 'make', status: 'done', steps: [] }] },
      4: { ratingKey: '4', runs: [sub('e', 'interrupted')] },
      5: { ratingKey: '5', runs: [sub('f', 'done')] },
      6: { ratingKey: '6', runs: [sub('g', 'queued')] },
      7: { ratingKey: '7', runs: [sub('h', 'running')] },
    });
    const jobs = make({ store });
    const out = await jobs.subtitleFilms();
    expect(out.map((x) => x.ratingKey).sort()).toEqual(['1', '4', '6', '7']);
    expect(out.find((x) => x.ratingKey === '1').run).toMatchObject({ id: 'a', status: 'failed' });
  });

  it('a make run walks the steps in order and skips export when the EDL exists', async () => {
    const cli = fakeCli(); const jobs = make({ cli });
    await jobs.enqueue({ ratingKey: '1', kind: 'make', by: 'owner' });
    await jobs.idle();
    expect(cli.calls.map((c) => c[0])).toEqual(['preflight', 'refine', 'scenes', 'audit']);
    const rec = await jobs.record('1');
    expect(rec.runs[0].status).toBe('done');
    expect(rec.runs[0].steps.map((s) => [s.name, s.status])).toEqual([
      ['preflight', 'done'], ['export', 'skipped'], ['refine', 'done'], ['scenes', 'done'], ['cards', 'done'], ['audit', 'done']]);
    expect(rec.audit).toMatchObject({ ok: true, digest: 'd1', level: 'machine', rows: [{ id: 'cue:a' }] });
  });
  it('skips scenes when the refined EDL has scenes, and cards when there is no card writer', async () => {
    const cli = fakeCli();
    const jobs = make({ cli, film: async () => ({ hasEdl: true, hasScenes: true }), draftCards: null });
    await jobs.enqueue({ ratingKey: '1', kind: 'make' }); await jobs.idle();
    const steps = (await jobs.record('1')).runs[0].steps;
    expect(steps.find((s) => s.name === 'scenes').status).toBe('skipped');
    expect(steps.find((s) => s.name === 'cards').status).toBe('skipped');
  });
  it('a failing step stops the run with its name and stderr tail', async () => {
    const jobs = make({ cli: fakeCli({ refine: 'x'.repeat(600) }) });
    await jobs.enqueue({ ratingKey: '1', kind: 'make' }); await jobs.idle();
    const run = (await jobs.record('1')).runs[0];
    expect(run).toMatchObject({ status: 'failed', step: 'refine' });
    expect(run.steps.find((s) => s.name === 'refine').error.length).toBeLessThanOrEqual(500);
    expect(run.steps.map((s) => s.name)).not.toContain('scenes');
  });
  it('preflight failure names the dependency and runs nothing else', async () => {
    const cli = fakeCli({ preflight: 'Refine cannot run here: faster-whisper is not installed' }); const jobs = make({ cli });
    await jobs.enqueue({ ratingKey: '1', kind: 'make' }); await jobs.idle();
    const run = (await jobs.record('1')).runs[0];
    expect(run.steps[0].error).toBe('Refine cannot run here: faster-whisper is not installed');
    expect(cli.calls).toHaveLength(1);
  });
  it('queues films FIFO with one running, and refuses a second run for the same film', async () => {
    const gate = deferred(); const cli = fakeCli({}, { refine: gate.p }); const jobs = make({ cli });
    await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    await jobs.enqueue({ ratingKey: '2', kind: 'make' });
    await expect(jobs.enqueue({ ratingKey: '1', kind: 'make' })).rejects.toBeInstanceOf(JobConflict);
    await new Promise((r) => setTimeout(r, 10));
    const s = await jobs.state();
    expect(s.running).toEqual([{ ratingKey: '1', runId: expect.any(String), step: 'refine' }]);
    expect(s.queued.map((q) => q.ratingKey)).toEqual(['2']);
    expect(await jobs.busyWriting('1')).toBe(true);
    expect(await jobs.busyWriting('2')).toBe(false);
    gate.resolve(); await jobs.idle();
    expect(cli.calls.filter((c) => c[0] === 'refine').map((c) => c[1])).toEqual(['1', '2']);
  });
  it('recover() marks running and queued runs interrupted and starts nothing', async () => {
    const store = memStore({ 1: { ratingKey: '1', runs: [{ id: 'a', kind: 'make', status: 'running', step: 'refine', steps: [] }] },
      2: { ratingKey: '2', runs: [{ id: 'b', kind: 'make', status: 'queued', step: null, steps: [] }] } });
    const cli = fakeCli(); const jobs = make({ store, cli });
    await jobs.recover();
    expect((await jobs.record('1')).runs[0]).toMatchObject({ status: 'interrupted', step: 'refine' });
    expect((await jobs.record('2')).runs[0].status).toBe('interrupted');
    await jobs.idle();
    expect(cli.calls).toEqual([]);
  });
  it('send-back clears the cues\' nudges, refines only those cues, then audits', async () => {
    const cleared = []; const cli = fakeCli();
    const jobs = make({ cli, clearNudges: async (rk, ids) => { cleared.push([rk, ids]); } });
    await jobs.enqueue({ ratingKey: '1', kind: 'send-back', cues: ['va1', 'va2'] }); await jobs.idle();
    expect(cleared).toEqual([['1', ['va1', 'va2']]]);
    expect(cli.calls).toEqual([['preflight', '1'], ['refine', '1', '--cues', 'va1,va2', '--write'], ['audit', '1', '--json']]);
  });
  it('an audit requested during a long refine runs at once on the light lane', async () => {
    const gate = deferred(); const cli = fakeCli({}, { refine: gate.p }); const jobs = make({ cli });
    await jobs.enqueue({ ratingKey: '1', kind: 'make' });
    await new Promise((r) => setTimeout(r, 10));
    await jobs.audit('2');
    expect(cli.calls.map((c) => c.slice(0, 2))).toContainEqual(['audit', '2']);
    expect((await jobs.record('2')).audit.ok).toBe(true);
    gate.resolve(); await jobs.idle();
  });
  it('a stage run runs that one step, then audits; an unknown stage is refused', async () => {
    const cli = fakeCli(); const jobs = make({ cli });
    await jobs.enqueue({ ratingKey: '1', kind: 'stage', stage: 'scenes' }); await jobs.idle();
    expect(cli.calls).toEqual([['preflight', '1'], ['scenes', '1', '--write'], ['audit', '1', '--json']]);
    await expect(jobs.enqueue({ ratingKey: '1', kind: 'stage', stage: 'nope' })).rejects.toThrow('Unknown stage');
  });
  it('a send-back whose preflight fails keeps the hand fix', async () => {
    const cleared = [];
    const jobs = make({ cli: fakeCli({ preflight: 'Refine cannot run here: torch and torchaudio are not installed' }), clearNudges: async (rk, ids) => { cleared.push(ids); } });
    await jobs.enqueue({ ratingKey: '1', kind: 'send-back', cues: ['va1'] }); await jobs.idle();
    expect(cleared).toEqual([]);
    expect((await jobs.record('1')).runs[0]).toMatchObject({ status: 'failed', step: 'preflight' });
  });

  it('inline: refine\'s lines become the step\'s progress', async () => {
    const gate = deferred(); const seen = [];
    const cli = { run: async (cmd, args, opts = {}) => {
      if (cmd === 'refine') { opts.onLine?.('Sync: x'); opts.onLine?.('  [1/2] va1 visual refined 1–2'); opts.onLine?.('  [2/2] va2 visual unknown y'); await gate.p; }
      if (cmd === 'audit') return { code: 0, stdout: JSON.stringify({ ok: true, rows: [], certification: { level: 'none' }, checks: {} }), stderrTail: '' };
      return { code: 0, stdout: '', stderrTail: '' };
    } };
    const store = memStore(); const jobs = make({ cli, store });
    await jobs.enqueue({ ratingKey: '1', kind: 'stage', stage: 'refine' });
    for (let i = 0; i < 50 && !seen.length; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const step = (await jobs.record('1'))?.runs[0]?.steps?.find((x) => x.name === 'refine');
      if (step?.progress?.done === 2) seen.push(step.progress);
    }
    gate.resolve();
    expect(seen[0]).toMatchObject({ phase: 'measure', done: 2, total: 2 });
    expect(seen[0].recent.map((o) => o.cue)).toEqual(['va2', 'va1']);
  });

  it('a failed audit is stored on the record and logged; the next good one clears it (review 2026-11-12)', async () => {
    const warns = []; let fail = true;
    const cli = { run: async (cmd) => (cmd === 'audit' && fail ? { code: 1, stdout: '', stderrTail: 'bad override' }
      : { code: 0, stdout: JSON.stringify({ ok: true, rows: [], certification: { level: 'none' }, checks: {} }), stderrTail: '' }) };
    const store = memStore();
    const jobs = new ContentFilterJobs({ store, cli, executor: 'inline', auditDebounceMs: 0, schedule: (fn, ms) => setTimeout(fn, ms),
      film: async () => ({}), digestOf: async () => 'd', logPath: () => null, logger: { info() {}, warn: (e, d) => warns.push([e, d]), debug() {} } });
    expect(await jobs.audit('5')).toBe(false);
    expect((await jobs.record('5')).auditError).toMatchObject({ error: 'bad override' });
    expect(warns.find(([e]) => e === 'content-filter.audit.failed')?.[1]).toMatchObject({ ratingKey: '5', error: 'bad override' });
    fail = false;
    expect(await jobs.audit('5')).toBe(true);
    expect((await jobs.record('5')).auditError).toBeUndefined();
  });

  it('inline: a stop between steps ends the run there and it stays cancelled', async () => {
    const gate = deferred(); const ran = [];
    const cli = { run: async (cmd) => { ran.push(cmd); if (cmd === 'preflight') await gate.p; return { code: 0, stdout: JSON.stringify({ ok: true, rows: [], certification: { level: 'none' }, checks: {} }), stderrTail: '' }; } };
    const jobs = make({ cli });
    const run = await jobs.enqueue({ ratingKey: '1', kind: 'stage', stage: 'refine' });
    for (let i = 0; i < 50 && !ran.length; i++) await new Promise((r) => setTimeout(r, 5));
    await jobs.cancel({ ratingKey: '1', runId: run.id });
    gate.resolve();
    await jobs.idle?.();
    await new Promise((r) => setTimeout(r, 30));
    expect(ran).toEqual(['preflight']);
    expect((await jobs.record('1')).runs[0].status).toBe('cancelled');
  });
});
