// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { normalizeQualityLadder } from '#shared/contracts/media/qualityLadder.mjs';
import {
  decideStartRung,
  normalizeRiskMemory,
  hasExplicitQuality,
  applyPlaybackOutcome,
  scopeKeyFor,
  DEFAULT_RISK_MEMORY,
} from './decideStartRung.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-28T06:00:00Z');
const policy = normalizeQualityLadder({ enabled: true });
const riskMemory = normalizeRiskMemory({});
const key = { contentId: 'plex:778763', scopeKey: 'garage-display', environmentVersion: 'tp-1' };
const entry = (over = {}) => ({
  ...key,
  rung: { maxResolution: '720', maxVideoBitrate: 4000 },
  recordedAt: new Date(NOW - DAY).toISOString(),
  healthyCount: 0,
  ...over,
});
const decide = (over = {}) => decideStartRung({ entries: [entry()], key, quality: {}, policy, riskMemory, now: NOW, ...over });

describe('normalizeRiskMemory', () => {
  it('defaults to display scope, 7 days, 3 healthy plays', () => {
    expect(normalizeRiskMemory(undefined)).toEqual(DEFAULT_RISK_MEMORY);
    expect(DEFAULT_RISK_MEMORY).toEqual({ scope: 'display', expiryDays: 7, demoteAfter: 3 });
  });
  it('reads snake_case config and keeps defaults for malformed fields', () => {
    expect(normalizeRiskMemory({ scope: 'client', expiry_days: 3, demote_after: 5 }))
      .toEqual({ scope: 'client', expiryDays: 3, demoteAfter: 5 });
    expect(normalizeRiskMemory({ scope: 'room', expiry_days: -1, demote_after: 'x' })).toEqual(DEFAULT_RISK_MEMORY);
  });
});

describe('scopeKeyFor', () => {
  it('keys by the configured scope, with its kind', () => {
    expect(scopeKeyFor({ display: 'garage', client: 'chrome-131' }, normalizeRiskMemory({}))).toBe('display:garage');
    expect(scopeKeyFor({ display: 'garage', client: 'chrome-131' }, normalizeRiskMemory({ scope: 'client' }))).toBe('client:chrome-131');
    expect(scopeKeyFor({ client: 'chrome-131' }, normalizeRiskMemory({}))).toBeNull();
    expect(scopeKeyFor({ display: '' }, normalizeRiskMemory({}))).toBeNull();
  });
});

describe('hasExplicitQuality', () => {
  it.each([
    [{}, false],
    [{ adaptive: true }, false],
    [{ adaptive: false }, true],
    [{ maxResolution: '1080' }, true],
    [{ maxVideoBitrate: 8000 }, true],
    [{ transcode: 'auto' }, true],
  ])('%o -> %s', (quality, expected) => expect(hasExplicitQuality(quality)).toBe(expected));
});

describe('decideStartRung', () => {
  it('starts a remembered item at the recorded rung', () => {
    expect(decide()).toEqual({ ceiling: { maxResolution: '720', maxVideoBitrate: 4000 }, reason: 'risk-memory' });
  });

  it.each([
    ['explicit maxResolution', { maxResolution: '1080' }],
    ['explicit maxVideoBitrate', { maxVideoBitrate: 8000 }],
    ['explicit transcode', { transcode: 'force' }],
    ['adaptive=false', { adaptive: false }],
  ])('%s wins: no ceiling', (_label, quality) => {
    expect(decide({ quality })).toEqual({ ceiling: null, reason: 'explicit-quality' });
  });

  it('a disabled policy never sets a ceiling', () => {
    expect(decide({ policy: normalizeQualityLadder({ enabled: false }) })).toEqual({ ceiling: null, reason: 'disabled' });
  });

  it('no scope key -> no ceiling', () => {
    expect(decide({ key: { ...key, scopeKey: null } })).toEqual({ ceiling: null, reason: 'no-scope' });
  });

  it('an entry for another scope does not apply', () => {
    expect(decide({ key: { ...key, scopeKey: 'office-tv' } })).toEqual({ ceiling: null, reason: 'no-entry' });
  });

  it('an entry from another environment version does not apply', () => {
    expect(decide({ key: { ...key, environmentVersion: 'tp-2' } })).toEqual({ ceiling: null, reason: 'no-entry' });
  });

  it('an entry older than the expiry does not apply', () => {
    expect(decide({ entries: [entry({ recordedAt: new Date(NOW - 7 * DAY - 1).toISOString() })] }))
      .toEqual({ ceiling: null, reason: 'expired' });
    expect(decide({ entries: [entry({ recordedAt: new Date(NOW - 7 * DAY + 1000).toISOString() })] }).reason).toBe('risk-memory');
    expect(decide({ riskMemory: normalizeRiskMemory({ expiry_days: 1 }), entries: [entry({ recordedAt: new Date(NOW - 2 * DAY).toISOString() })] }).reason)
      .toBe('expired');
  });

  it('three healthy plays raise the start one rung; never above the top rung', () => {
    const at480 = { maxResolution: '480', maxVideoBitrate: 2000 };
    expect(decide({ entries: [entry({ rung: at480, healthyCount: 2 })] }).ceiling).toEqual(at480);
    expect(decide({ entries: [entry({ rung: at480, healthyCount: 3 })] }))
      .toEqual({ ceiling: { maxResolution: '720', maxVideoBitrate: 4000 }, reason: 'risk-memory-demoted' });
    expect(decide({ entries: [entry({ rung: at480, healthyCount: 6 })] }))
      .toEqual({ ceiling: null, reason: 'demoted-to-top' });
    expect(decide({ entries: [entry({ rung: at480, healthyCount: 60 })] }))
      .toEqual({ ceiling: null, reason: 'demoted-to-top' });
    expect(decide({ riskMemory: normalizeRiskMemory({ demote_after: 1 }), entries: [entry({ healthyCount: 1 })] }).reason)
      .toBe('demoted-to-top');
  });

  it('a bitrate-only step (link limit) is remembered at its resolution and lower bitrate', () => {
    const link = { maxResolution: '1080', maxVideoBitrate: 4000 };
    expect(decide({ entries: [entry({ rung: link })] })).toEqual({ ceiling: link, reason: 'risk-memory' });
    expect(decide({ entries: [entry({ rung: link, healthyCount: 3 })] })).toEqual({ ceiling: null, reason: 'demoted-to-top' });
  });

  it('a recorded rung below the floor starts at the floor', () => {
    expect(decide({ entries: [entry({ rung: { maxResolution: '360', maxVideoBitrate: 1000 } })] }).ceiling)
      .toEqual({ maxResolution: '480', maxVideoBitrate: 2000 });
  });

  it('a recorded top rung is no ceiling', () => {
    expect(decide({ entries: [entry({ rung: { maxResolution: '1080', maxVideoBitrate: 8000 } })] }))
      .toEqual({ ceiling: null, reason: 'top-rung' });
  });
});

describe('applyPlaybackOutcome', () => {
  const at = (iso) => Date.parse(iso);
  const apply = (current, outcome, now = NOW) => applyPlaybackOutcome(current, { ...key, ...outcome }, { policy, riskMemory, now });

  it('a step records the rung that held, fresh', () => {
    const { entry: next, change } = apply(null, { kind: 'stepped', rung: { maxResolution: '720', maxVideoBitrate: 4000 } });
    expect(change).toBe('recorded');
    expect(next).toEqual({ ...key, rung: { maxResolution: '720', maxVideoBitrate: 4000 }, recordedAt: new Date(NOW).toISOString(), healthyCount: 0 });
  });

  it('floor records the floor and resets the healthy count', () => {
    const { entry: next } = apply(entry({ healthyCount: 2 }), { kind: 'floor', rung: { maxResolution: '480', maxVideoBitrate: 2000 } });
    expect(next.rung).toEqual({ maxResolution: '480', maxVideoBitrate: 2000 });
    expect(next.healthyCount).toBe(0);
  });

  it('held never raises a remembered rung', () => {
    const lower = entry({ rung: { maxResolution: '480', maxVideoBitrate: 2000 } });
    const { entry: next } = apply(lower, { kind: 'held', rung: { maxResolution: '720', maxVideoBitrate: 4000 } });
    expect(next.rung).toEqual({ maxResolution: '480', maxVideoBitrate: 2000 });
    expect(next.recordedAt).toBe(new Date(NOW).toISOString());
  });

  it('a healthy play at the start rung counts toward demotion', () => {
    const { entry: next, change } = apply(entry(), { kind: 'healthy', rung: { maxResolution: '720', maxVideoBitrate: 4000 } });
    expect(change).toBe('healthy-counted');
    expect(next.healthyCount).toBe(1);
    expect(next.recordedAt).toBe(entry().recordedAt);
  });

  it('a healthy play below the start rung does not count', () => {
    const { entry: next, change } = apply(entry(), { kind: 'healthy', rung: { maxResolution: '480', maxVideoBitrate: 2000 } });
    expect(change).toBe('healthy-ignored');
    expect(next.healthyCount).toBe(0);
  });

  it('healthy with nothing remembered changes nothing', () => {
    expect(apply(null, { kind: 'healthy', rung: { maxResolution: '1080', maxVideoBitrate: 8000 } })).toEqual({ entry: null, change: 'none' });
  });

  it('the healthy play that demotes to the top rung forgets the entry', () => {
    const { entry: next, change } = apply(entry({ healthyCount: 5, rung: { maxResolution: '480', maxVideoBitrate: 2000 } }), { kind: 'healthy', rung: { maxResolution: '720', maxVideoBitrate: 4000 } });
    expect(change).toBe('forgotten');
    expect(next).toBeNull();
  });

  it('an expired entry is replaced, not extended', () => {
    const old = entry({ recordedAt: new Date(at('2026-11-01T00:00:00Z')).toISOString(), rung: { maxResolution: '480', maxVideoBitrate: 2000 } });
    expect(apply(old, { kind: 'healthy', rung: { maxResolution: '1080', maxVideoBitrate: 8000 } })).toEqual({ entry: null, change: 'forgotten' });
    expect(apply(old, { kind: 'held', rung: { maxResolution: '720', maxVideoBitrate: 4000 } }).entry.rung).toEqual({ maxResolution: '720', maxVideoBitrate: 4000 });
  });

  it('a stepped outcome at the top rung records nothing', () => {
    expect(apply(null, { kind: 'stepped', rung: { maxResolution: '1080', maxVideoBitrate: 8000 } })).toEqual({ entry: null, change: 'none' });
  });
});
