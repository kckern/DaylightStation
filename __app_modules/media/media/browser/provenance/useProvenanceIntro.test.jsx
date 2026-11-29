import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, renderHook } from '@testing-library/react';

const state = { data: null, status: 'idle', calls: [] };
vi.mock('./useProvenance.js', async (importOriginal) => ({
  provenanceRatingKey: (await importOriginal()).provenanceRatingKey,
  provenanceLookupKey: (await importOriginal()).provenanceLookupKey,
  useProvenance: (contentId, opts) => { state.calls.push({ contentId, ...opts }); return { data: state.data, status: state.status }; },
}));

const { useProvenanceIntro, provenanceOptedOut } = await import('./useProvenanceIntro.jsx');

const PROV = { provider: 'hoopla', tier: 'free', logoUrl: '/logo?variant=white' };
const PLEX = { media: { assetId: 'plex:42' }, isPlex: true };

beforeEach(() => { state.data = null; state.status = 'idle'; state.calls = []; });
afterEach(() => { window.history.replaceState({}, '', '/'); });

describe('provenanceOptedOut', () => {
  it('reads ?provenance=0', () => {
    expect(provenanceOptedOut('?provenance=0')).toBe(true);
    expect(provenanceOptedOut('?a=1&provenance=0&b=2')).toBe(true);
    expect(provenanceOptedOut('?provenance=1')).toBe(false);
    expect(provenanceOptedOut('')).toBe(false);
  });
});

describe('useProvenanceIntro', () => {
  it('looks a live channel up by its whole content id', () => {
    state.status = 'loading';
    const { result } = renderHook(() => useProvenanceIntro({ media: { assetId: 'plex-live:nfl-channel', metadata: { live: true } }, isPlex: false }));
    expect(result.current?.status).toBe('pending');
    expect(state.calls.at(-1)).toMatchObject({ contentId: 'plex-live:nfl-channel', enabled: true, live: true });
  });

  it('has no intro for a non-live, non-Plex title even with a content id', () => {
    const { result } = renderHook(() => useProvenanceIntro({ media: { assetId: 'youtube:abc' }, isPlex: false }));
    expect(result.current).toBeNull();
  });

  it('has no intro for a non-Plex title', () => {
    const { result } = renderHook(() => useProvenanceIntro({ media: { assetId: 'x' }, isPlex: false }));
    expect(result.current).toBeNull();
    expect(state.calls.at(-1)).toMatchObject({ contentId: null, enabled: false });
  });

  it('has no intro for a Plex id the lookup can never answer (not a numeric rating key)', () => {
    const { result } = renderHook(() => useProvenanceIntro({ media: { assetId: 'plex:abc' }, isPlex: true }));
    expect(result.current).toBeNull();
    expect(state.calls.at(-1)).toMatchObject({ enabled: false });
  });

  it('has no intro when opted out with ?provenance=0', () => {
    window.history.replaceState({}, '', '/?provenance=0');
    state.status = 'ready'; state.data = PROV;
    const { result } = renderHook(() => useProvenanceIntro(PLEX));
    expect(result.current).toBeNull();
    expect(state.calls.at(-1)).toMatchObject({ enabled: false });
  });

  it('is pending while the provider loads', () => {
    state.status = 'loading';
    const { result } = renderHook(() => useProvenanceIntro(PLEX));
    expect(result.current.status).toBe('pending');
    expect(state.calls.at(-1)).toMatchObject({ contentId: 'plex:42', enabled: true });
  });

  it('is pending before the fetch starts (idle)', () => {
    const { result } = renderHook(() => useProvenanceIntro(PLEX));
    expect(result.current.status).toBe('pending');
  });

  it('is ready with a 5-10 s hold that stays put across rerenders', () => {
    state.status = 'ready'; state.data = PROV;
    const { result, rerender } = renderHook(() => useProvenanceIntro(PLEX));
    const first = result.current;
    expect(first.status).toBe('ready');
    expect(first.minHoldMs).toBeGreaterThanOrEqual(5000);
    expect(first.minHoldMs).toBeLessThanOrEqual(10000);
    rerender();
    expect(result.current).toBe(first);
    expect(result.current.minHoldMs).toBe(first.minHoldMs);
  });

  it('is none when nothing is confirmed or the lookup failed', () => {
    state.status = 'none';
    const { result, rerender } = renderHook(() => useProvenanceIntro(PLEX));
    expect(result.current.status).toBe('none');
    state.status = 'failed';
    rerender();
    expect(result.current.status).toBe('none');
  });

  it('renders the linking scene while covering', () => {
    state.status = 'ready'; state.data = PROV;
    const { result } = renderHook(() => useProvenanceIntro(PLEX));
    const { container } = render(<>{result.current.render('covering')}</>);
    expect(container.querySelector('.provenance-handoff--linking')).toBeInTheDocument();
  });

  it('renders nothing before the intro covers', () => {
    state.status = 'ready'; state.data = PROV;
    const { result } = renderHook(() => useProvenanceIntro(PLEX));
    const { container } = render(<>{result.current.render('waiting')}</>);
    expect(container.querySelector('.provenance-handoff')).toBeNull();
  });
});

describe('useProvenanceIntro: one scene per run of the same show', () => {
  let resetRun;
  beforeEach(async () => { ({ resetRun } = await import('./provenanceRun.js')); resetRun(); });

  const episode = (n) => ({ media: { assetId: `plex:${n}`, duration: 400 }, isPlex: true });
  const ready = (titleKey) => { state.status = 'ready'; state.data = { ...PROV, titleKey, startSec: 0 }; };

  it('the first episode of a show opens with the scene; the next one straight after does not', () => {
    ready('show-1');
    const first = renderHook(() => useProvenanceIntro(episode(101)));
    expect(first.result.current.status).toBe('ready');
    first.unmount();
    const second = renderHook(() => useProvenanceIntro(episode(102)));
    expect(second.result.current.status).toBe('none');
  });

  it('another show opens with its own scene', () => {
    ready('show-1');
    renderHook(() => useProvenanceIntro(episode(101))).unmount();
    ready('show-2');
    expect(renderHook(() => useProvenanceIntro(episode(201))).result.current.status).toBe('ready');
  });

  it('the same show after the run has lapsed opens with the scene again', () => {
    vi.useFakeTimers();
    try {
      ready('show-1');
      renderHook(() => useProvenanceIntro(episode(101))).unmount();
      vi.advanceTimersByTime((400 + 16 * 60) * 1000);
      expect(renderHook(() => useProvenanceIntro(episode(102))).result.current.status).toBe('ready');
    } finally { vi.useRealTimers(); }
  });

  it('the first episode keeps its scene on a re-render after it extends the run', () => {
    ready('show-1');
    const first = renderHook(() => useProvenanceIntro(episode(101)));
    first.rerender();
    expect(first.result.current.status).toBe('ready');
  });
});
