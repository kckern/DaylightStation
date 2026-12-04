import { describe, it, expect } from 'vitest';
import * as mod from './content-filter-rehearsal-check.cli.mjs';
const { checkRehearsal } = mod;

const snap = (over = {}) => ({
  currentItem: { contentId: 'plex:123', title: 'Film' },
  filter: { contentId: 'plex:123', on: true, profile: 'family', level: 2, part: 'p1' },
  ...over,
});
const review = (over = {}) => ({
  rows: [{ acts: true }, { acts: false }, { acts: true }],
  audit: { fresh: true }, copyPart: 'p1', tvFlags: 0, ...over,
});
const stub = (routes) => {
  const seen = [];
  const fetchJson = async (path) => { seen.push(path); return routes[path] ?? { status: 404, body: {} }; };
  return { fetchJson, seen };
};
const SESSION = '/api/v1/device/tv/session';
const REVIEW = '/api/v1/content-filter/123/review';

describe('checkRehearsal', () => {
  it('passes five checks and leaves the flag round-trip manual', async () => {
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap() }, [REVIEW]: { status: 200, body: review() } });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks.map((c) => c.verdict)).toEqual(['PASS', 'PASS', 'PASS', 'PASS', 'PASS', 'MANUAL']);
    expect(r.checks[0].detail).toBe('plex:123 Film');
    expect(r.ok).toBe(true);
  });

  it('stops at a missing session with the exact sentence', async () => {
    const { fetchJson, seen } = stub({});
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks).toHaveLength(1);
    expect(r.checks[0]).toMatchObject({ name: 'session', verdict: 'FAIL', detail: 'tv has no live session (nothing playing?)' });
    expect(r.ok).toBe(false);
    expect(seen).toEqual([SESSION]);
  });

  it('reports an unreachable app, not a missing session', async () => {
    const r = await checkRehearsal({ screen: 'tv', base: 'http://x:1', fetchJson: async () => ({ status: 0, body: {} }) });
    expect(r.checks).toEqual([{ name: 'session', verdict: 'FAIL', detail: 'app unreachable at http://x:1' }]);
    for (const status of [204, 404]) {
      const q = await checkRehearsal({ screen: 'tv', fetchJson: async () => ({ status, body: {} }) });
      expect(q.checks[0].detail).toBe('tv has no live session (nothing playing?)');
    }
  });

  it('reports an unreachable app on the review fetch', async () => {
    const fetchJson = async (p) => (p === SESSION ? { status: 200, body: snap() } : { status: 0, body: {} });
    const r = await checkRehearsal({ screen: 'tv', base: 'http://x:1', fetchJson });
    expect(r.checks[3]).toEqual({ name: 'review', verdict: 'FAIL', detail: 'app unreachable at http://x:1' });
  });

  it('does not print undefined for missing profile or level', async () => {
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap({ filter: { contentId: 'plex:123', on: true } }) }, [REVIEW]: { status: 200, body: review() } });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks[1].detail).toBe('on=true');
  });

  it('fails when the screen reports no filter state', async () => {
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap({ filter: undefined }) } });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks[1]).toMatchObject({ name: 'filter-reported', verdict: 'FAIL', detail: 'screen does not report filter state — is it on the new bundle? reload it' });
    expect(r.ok).toBe(false);
  });

  it('accepts plex:42 against 42', async () => {
    const { fetchJson } = stub({
      '/api/v1/device/tv/session': { status: 200, body: snap({ currentItem: { contentId: '42', title: 'X' }, filter: { contentId: 'plex:42', on: true, part: 'p1' } }) },
      '/api/v1/content-filter/42/review': { status: 200, body: review() },
    });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks[1].verdict).toBe('PASS');
  });

  it('fails naming both ids on a different film', async () => {
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap({ filter: { contentId: 'plex:9', on: true } }) } });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks[1].verdict).toBe('FAIL');
    expect(r.checks[1].detail).toMatch(/9/);
    expect(r.checks[1].detail).toMatch(/123/);
  });

  it('fails when the filter is off', async () => {
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap({ filter: { contentId: 'plex:123', on: false, level: 0 } }) } });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks[2]).toMatchObject({ name: 'filter-on', verdict: 'FAIL', detail: 'filter is off for this film (level 0)' });
  });

  it('fails the review check with no acting rows', async () => {
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap() }, [REVIEW]: { status: 200, body: review({ rows: [{ acts: false }] }) } });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks[3].verdict).toBe('FAIL');
    expect(r.ok).toBe(false);
  });

  it('copy: unconfirmed passes, mismatch fails naming both parts', async () => {
    let s = stub({ [SESSION]: { status: 200, body: snap({ filter: { contentId: 'plex:123', on: true, part: null } }) }, [REVIEW]: { status: 200, body: review() } });
    let r = await checkRehearsal({ screen: 'tv', fetchJson: s.fetchJson });
    expect(r.checks[4]).toMatchObject({ verdict: 'PASS', detail: 'copy unconfirmed (transcode)' });
    s = stub({ [SESSION]: { status: 200, body: snap({ filter: { contentId: 'plex:123', on: true, part: 'p2' } }) }, [REVIEW]: { status: 200, body: review() } });
    r = await checkRehearsal({ screen: 'tv', fetchJson: s.fetchJson });
    expect(r.checks[4].verdict).toBe('FAIL');
    expect(r.checks[4].detail).toMatch(/p1/);
    expect(r.checks[4].detail).toMatch(/p2/);
  });

  it('review: a stale audit fails and says to wait', async () => {
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap() }, [REVIEW]: { status: 200, body: review({ audit: { fresh: false } }) } });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks[3]).toMatchObject({ name: 'review', verdict: 'FAIL', detail: 'the parts list is being rebuilt — wait and run again' });
    expect(r.ok).toBe(false);
  });

  it('review: a queued or running refine blocks flags', async () => {
    for (const status of ['queued', 'running']) {
      const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap() }, [REVIEW]: { status: 200, body: review({ job: { status } }) } });
      const r = await checkRehearsal({ screen: 'tv', fetchJson });
      expect(r.checks[3]).toMatchObject({ verdict: 'FAIL', detail: `a refine is ${status} on this film — flags are blocked until it finishes` });
    }
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap() }, [REVIEW]: { status: 200, body: review({ job: { status: 'done' } }) } });
    expect((await checkRehearsal({ screen: 'tv', fetchJson })).ok).toBe(true);
  });

  it('session: 503 means offline; 204 and 404 mean no live session', async () => {
    const off = await checkRehearsal({ screen: 'tv', fetchJson: async () => ({ status: 503, body: {} }) });
    expect(off.checks[0]).toMatchObject({ verdict: 'FAIL', detail: 'tv is offline' });
    for (const status of [204, 404]) {
      const q = await checkRehearsal({ screen: 'tv', fetchJson: async () => ({ status, body: {} }) });
      expect(q.checks[0].detail).toBe('tv has no live session (nothing playing?)');
    }
  });

  it('copy: a review with no copyPart passes as unrecorded, not matching', async () => {
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap() }, [REVIEW]: { status: 200, body: review({ copyPart: null }) } });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks[4]).toMatchObject({ verdict: 'PASS', detail: 'copy unrecorded' });
  });

  it('filter-on FAIL never prints undefined', async () => {
    const { fetchJson } = stub({ [SESSION]: { status: 200, body: snap({ filter: { contentId: 'plex:123', on: false } }) } });
    const r = await checkRehearsal({ screen: 'tv', fetchJson });
    expect(r.checks[2].verdict).toBe('FAIL');
    expect(r.checks[2].detail).not.toMatch(/undefined/);
  });

  it('only ever asks for paths and exposes no write helper', async () => {
    const { fetchJson, seen } = stub({ [SESSION]: { status: 200, body: snap() }, [REVIEW]: { status: 200, body: review() } });
    await checkRehearsal({ screen: 'tv', fetchJson });
    expect(seen.every((p) => typeof p === 'string' && p.startsWith('/api/'))).toBe(true);
    expect(Object.keys(mod).filter((k) => /post|put|delete|write|send/i.test(k))).toEqual([]);
  });
});
