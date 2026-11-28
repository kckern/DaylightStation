// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlaybackRiskRepository } from "./PlaybackRiskRepository.mjs";

const key = { contentId: 'plex:778763', scopeKey: 'garage-display', environmentVersion: 'tp-1' };
const entry = (over = {}) => ({ ...key, rung: { maxResolution: '720', maxVideoBitrate: 4000 }, recordedAt: '2026-11-28T06:00:00.000Z', healthyCount: 0, ...over });
const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const recordEntry = (next) => () => ({ entry: next, change: 'recorded' });

describe('PlaybackRiskRepository (durable)', () => {
  let dir;
  let filePath;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'risk-memory-'));
    filePath = path.join(dir, 'playback', 'risk-memory.yml');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('a write is read by a second instance, and the writer refreshes its own snapshot', async () => {
    const a = new PlaybackRiskRepository({ filePath, logger: logger() });
    await a.load();
    expect(a.findEntry(key)).toBeNull();
    const result = await a.applyOutcome({ incidentId: 'inc-1', key, kind: 'stepped', decide: recordEntry(entry()) });
    expect(result).toEqual({ duplicate: false, change: 'recorded', entry: entry() });
    expect(a.findEntry(key)).toEqual(entry());

    const b = new PlaybackRiskRepository({ filePath, logger: logger() });
    await b.load();
    expect(b.findEntry(key)).toEqual(entry());
    expect(b.entries()).toEqual([entry()]);
    expect(b.hasIncident('inc-1')).toBe(true);
  });

  it('a write merges with what another instance wrote since this one loaded', async () => {
    const a = new PlaybackRiskRepository({ filePath, logger: logger() });
    const b = new PlaybackRiskRepository({ filePath, logger: logger() });
    await a.load();
    await b.load();
    await a.applyOutcome({ incidentId: 'inc-1', key, kind: 'stepped', decide: recordEntry(entry()) });
    const other = { ...key, contentId: 'plex:1' };
    let seen;
    await b.applyOutcome({ incidentId: 'inc-2', key: other, kind: 'floor', decide: (current) => { seen = current; return { entry: entry(other), change: 'recorded' }; } });
    expect(seen).toBeNull();
    const c = new PlaybackRiskRepository({ filePath, logger: logger() });
    await c.load();
    expect(c.entries()).toHaveLength(2);
    // b's snapshot is refreshed from disk after its own write, so it sees a's entry too.
    expect(b.findEntry(key)).toEqual(entry());
  });

  it('is idempotent on incidentId, across instances', async () => {
    const a = new PlaybackRiskRepository({ filePath, logger: logger() });
    await a.load();
    await a.applyOutcome({ incidentId: 'inc-1', key, kind: 'stepped', decide: recordEntry(entry()) });
    const b = new PlaybackRiskRepository({ filePath, logger: logger() });
    await b.load();
    const decide = vi.fn();
    expect(await b.applyOutcome({ incidentId: 'inc-1', key, kind: 'stepped', decide })).toEqual({ duplicate: true, change: 'none', entry: entry() });
    expect(decide).not.toHaveBeenCalled();
  });

  it('a decision returning null removes the entry', async () => {
    const a = new PlaybackRiskRepository({ filePath, logger: logger() });
    await a.load();
    await a.applyOutcome({ incidentId: 'inc-1', key, kind: 'stepped', decide: recordEntry(entry()) });
    await a.applyOutcome({ incidentId: 'inc-2', key, kind: 'healthy', decide: () => ({ entry: null, change: 'forgotten' }) });
    expect(a.findEntry(key)).toBeNull();
    expect(a.hasIncident('inc-2')).toBe(true);
  });

  it('ignores a Dropbox conflicted copy beside the file', async () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(filePath), "risk-memory (host's conflicted copy 2026-11-28).yml"),
      `version: 1\nentries:\n  - contentId: plex:778763\n    scopeKey: garage-display\n    environmentVersion: tp-1\n    rung: {maxResolution: '480', maxVideoBitrate: 2000}\n    recordedAt: '2026-11-28T06:00:00.000Z'\n    healthyCount: 0\n`);
    const a = new PlaybackRiskRepository({ filePath, logger: logger() });
    await a.load();
    expect(a.entries()).toEqual([]);
    await a.applyOutcome({ incidentId: 'inc-1', key, kind: 'stepped', decide: recordEntry(entry()) });
    expect(a.findEntry(key).rung.maxResolution).toBe('720');
  });

  it('a corrupt file reads as empty, is logged, and the next write replaces it', async () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, 'entries: [unclosed\n  : : :');
    const log = logger();
    const a = new PlaybackRiskRepository({ filePath, logger: log });
    await a.load();
    expect(a.entries()).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith('playback.risk-memory.unreadable', expect.objectContaining({ error: expect.any(String) }));
    await a.applyOutcome({ incidentId: 'inc-1', key, kind: 'stepped', decide: recordEntry(entry()) });
    const b = new PlaybackRiskRepository({ filePath, logger: logger() });
    await b.load();
    expect(b.findEntry(key)).toEqual(entry());
  });

  it('a structurally wrong document drops the bad rows only', async () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `version: 1\nentries:\n  - nope\n  - contentId: plex:778763\n    scopeKey: garage-display\n    environmentVersion: tp-1\n    rung: {maxResolution: '720', maxVideoBitrate: 4000}\n    recordedAt: '2026-11-28T06:00:00.000Z'\n    healthyCount: 0\nincidents: [1, 2]\n`);
    const a = new PlaybackRiskRepository({ filePath, logger: logger() });
    await a.load();
    expect(a.entries()).toEqual([entry()]);
    expect(a.hasIncident('1')).toBe(false);
  });

  it('writes atomically: no staging file is left behind', async () => {
    const a = new PlaybackRiskRepository({ filePath, logger: logger() });
    await a.load();
    await a.applyOutcome({ incidentId: 'inc-1', key, kind: 'stepped', decide: recordEntry(entry()) });
    expect(fs.readdirSync(path.dirname(filePath))).toEqual(['risk-memory.yml']);
  });

  it('serializes concurrent writes from one instance', async () => {
    const a = new PlaybackRiskRepository({ filePath, logger: logger() });
    await a.load();
    await Promise.all(Array.from({ length: 5 }, (_, i) => a.applyOutcome({
      incidentId: `inc-${i}`, key: { ...key, contentId: `plex:${i}` }, kind: 'stepped',
      decide: recordEntry(entry({ contentId: `plex:${i}` })),
    })));
    const b = new PlaybackRiskRepository({ filePath, logger: logger() });
    await b.load();
    expect(b.entries()).toHaveLength(5);
  });

  it('prunes the incident log to its retention', async () => {
    const a = new PlaybackRiskRepository({ filePath, logger: logger(), maxIncidents: 3, now: () => Date.parse('2026-11-28T06:00:00Z') });
    await a.load();
    for (let i = 0; i < 5; i += 1) {
      await a.applyOutcome({ incidentId: `inc-${i}`, key, kind: 'healthy', decide: () => ({ entry: null, change: 'none' }) });
    }
    expect(['inc-0', 'inc-1'].map((id) => a.hasIncident(id))).toEqual([false, false]);
    expect(['inc-2', 'inc-3', 'inc-4'].map((id) => a.hasIncident(id))).toEqual([true, true, true]);
  });
});

describe('PlaybackRiskRepository legacy evidence methods (in-memory state)', () => {
  it('retrieves rules and recorded outcomes in the exact profile/environment scope', async () => {
    const repository = new PlaybackRiskRepository({ state: {} });
    const scoped = { scope: { profileKey: 'browser-a', environmentVersion: 'env-1' }, status: 'active' };
    await repository.record({ incidentId: 'incident-1', profileKey: 'browser-a', environmentVersion: 'env-1' });
    await repository.save(scoped);
    await repository.save({ scope: { profileKey: 'browser-a', environmentVersion: 'env-2' }, status: 'active' });
    expect(await repository.find({ profileKey: 'browser-a', environmentVersion: 'env-1' })).toEqual([scoped, { incidentId: 'incident-1', profileKey: 'browser-a', environmentVersion: 'env-1' }]);
    expect(await repository.find({ profileKey: 'browser-a', environmentVersion: 'env-3' })).toEqual([]);
  });

  it('does not duplicate an observation incident and leaves caller objects immutable', async () => {
    const state = {};
    const repository = new PlaybackRiskRepository({ state });
    const outcome = { incidentId: 'incident-1', profileKey: 'browser-a', environmentVersion: 'env-1', media: { codec: 'hevc' } };
    await repository.record(outcome);
    await repository.record(outcome);
    outcome.media.codec = 'h264';
    expect(state.outcomes).toHaveLength(1);
    expect(state.outcomes[0].media.codec).toBe('hevc');
  });

  it('without a file the start-rung memory still works in memory', async () => {
    const repository = new PlaybackRiskRepository({});
    await repository.load();
    await repository.applyOutcome({ incidentId: 'inc-1', key, kind: 'stepped', decide: recordEntry(entry()) });
    expect(repository.findEntry(key)).toEqual(entry());
  });
});
