// A picked scope that finds nothing (or very little) looks everywhere else in
// the background and reports what it found there, labelled, never silently
// mixed into the scope's own results.
//
// 2026-12-02: a search for a film ran in the Music scope (picked hours earlier)
// and came back empty twice; the film was one Plex call away in Movies.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const { mockLog } = vi.hoisted(() => {
  const mockLog = {
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
    sampled: vi.fn(), child: () => mockLog,
  };
  return { mockLog };
});

vi.mock("../../../../frontend/src/lib/logging/singleton.js", () => (
  { getChildLogger: () => mockLog, getDaylightLogger: () => mockLog, default: () => mockLog }
));
vi.mock("./notify.js", () => ({ notifyWarning: vi.fn() }));

import { useContentCombobox } from "./useContentCombobox.js";

class MockEventSource {
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    MockEventSource.instances.push(this);
  }
  close() { this.readyState = 2; }
  simulateMessage(data) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(data) });
  }
}
MockEventSource.instances = [];

const FILM = { id: 'plex:656443', title: "Donald's Snow Fight", source: 'plex', type: 'movie', metadata: { librarySectionID: 6 } };
const SHORT = { id: 'plex:700001', title: "Donald's Snow Day", source: 'plex', type: 'movie', metadata: { librarySectionID: 12 } };
const SONG = { id: 'plex:800001', title: 'Snow Song', source: 'plex', type: 'track', metadata: { librarySectionID: 5 } };

// What the Media surface supplies: which scope each item belongs to.
const describeCrossScope = (items) => [{ key: 'video-movies', label: 'Movies', count: items.length }];

function setup(extra = {}) {
  return renderHook((props) => useContentCombobox(props), {
    initialProps: {
      value: '', onChange: vi.fn(),
      searchParams: 'source=plex&plex.libraryId=5', fallbackSearchParams: 'take=50',
      scopeKey: 'music', scopeLabel: 'Music', widenOnEmpty: 'offer',
      crossScopeOnEmpty: true, describeCrossScope,
      ...extra,
    },
  });
}

async function typeAndSettle(result, text, items = []) {
  act(() => { result.current.handleInput(text); });
  await act(async () => { vi.advanceTimersByTime(350); });
  const scoped = MockEventSource.instances.at(-1);
  act(() => {
    if (items.length) scoped.simulateMessage({ event: 'results', source: 'plex', items, pending: [] });
    scoped.simulateMessage({ event: 'complete' });
  });
  return scoped;
}

describe('useContentCombobox cross-scope lookup', () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal('EventSource', MockEventSource);
    vi.useFakeTimers();
    mockLog.info.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('an empty scoped settle searches everywhere in the background and keeps the scope', async () => {
    const { result } = setup();
    await typeAndSettle(result, "donald's snow");

    expect(MockEventSource.instances).toHaveLength(2);
    const cross = MockEventSource.instances[1];
    expect(cross.url).toContain("text=donald's%20snow");
    expect(cross.url).toContain('take=50');
    expect(cross.url).not.toContain('libraryId=5');
    // Still the Music search: nothing widened, the offer still stands.
    expect(result.current.fellBackToAll).toBe(false);
    expect(result.current.scopeEmpty).toBe(true);
    expect(result.current.state.results).toEqual([]);
    expect(result.current.crossScope).toMatchObject({ active: true, searching: true, items: [] });
  });

  it("shows each source's matches as they arrive, labelled with their scopes, and logs search.cross-scope-found once", async () => {
    const { result } = setup();
    await typeAndSettle(result, "donald's snow");
    const cross = MockEventSource.instances[1];

    act(() => { cross.simulateMessage({ event: 'results', source: 'plex', items: [FILM, SHORT], pending: ['abs', 'files'] }); });
    expect(result.current.crossScope.items.map((item) => item.id)).toEqual([FILM.id, SHORT.id]);
    expect(result.current.crossScope.searching).toBe(true);
    expect(result.current.crossScope.pending).toEqual(['abs', 'files']);
    expect(result.current.crossScope.groups).toEqual([{ key: 'video-movies', label: 'Movies', count: 2 }]);
    expect(mockLog.info).not.toHaveBeenCalledWith('search.cross-scope-found', expect.anything());

    act(() => {
      cross.simulateMessage({ event: 'results', source: 'abs', items: [], pending: ['files'] });
      cross.simulateMessage({ event: 'results', source: 'files', items: [], pending: [] });
      cross.simulateMessage({ event: 'complete' });
    });
    expect(result.current.crossScope.searching).toBe(false);
    expect(mockLog.info).toHaveBeenCalledWith('search.cross-scope-found', expect.objectContaining({
      textLength: 13, scopeKey: 'music', total: 2,
      scopes: [{ key: 'video-movies', label: 'Movies', count: 2 }],
    }));
    expect(mockLog.info.mock.calls.filter(([event]) => event === 'search.cross-scope-found')).toHaveLength(1);
  });

  it('a scope with very few results also looks elsewhere, without repeating what it already shows', async () => {
    const { result } = setup();
    await typeAndSettle(result, 'snow', [SONG]);

    expect(result.current.scopeEmpty).toBe(false);
    expect(MockEventSource.instances).toHaveLength(2);
    act(() => {
      MockEventSource.instances[1].simulateMessage({ event: 'results', source: 'plex', items: [SONG, FILM], pending: [] });
      MockEventSource.instances[1].simulateMessage({ event: 'complete' });
    });
    expect(result.current.crossScope.items.map((item) => item.id)).toEqual([FILM.id]);
  });

  it('a scope with plenty of results does not look elsewhere', async () => {
    const { result } = setup();
    const many = Array.from({ length: 3 }, (_, i) => ({ ...SONG, id: `plex:9${i}`, title: `Snow ${i}` }));
    await typeAndSettle(result, 'snow', many);
    expect(MockEventSource.instances).toHaveLength(1);
    expect(result.current.crossScope.active).toBe(false);
  });

  it('new words close the background lookup and clear its results', async () => {
    const { result } = setup();
    await typeAndSettle(result, "donald's snow");
    const cross = MockEventSource.instances[1];
    act(() => { cross.simulateMessage({ event: 'results', source: 'plex', items: [FILM], pending: ['abs'] }); });

    act(() => { result.current.handleInput('donald'); });
    expect(cross.readyState).toBe(2);
    expect(result.current.crossScope.active).toBe(false);
    expect(result.current.crossScope.items).toEqual([]);
  });

  it('Search everything takes over: the background lookup closes and the wide search runs', async () => {
    const { result } = setup();
    await typeAndSettle(result, "donald's snow");
    const cross = MockEventSource.instances[1];

    act(() => { result.current.widenSearch('tap'); });
    expect(cross.readyState).toBe(2);
    expect(result.current.crossScope.active).toBe(false);
    expect(result.current.fellBackToAll).toBe(true);
  });

  it('is off unless the surface asks for it, and never runs for the catalog-wide scope', async () => {
    const off = setup({ crossScopeOnEmpty: false });
    await typeAndSettle(off.result, "donald's snow");
    expect(MockEventSource.instances).toHaveLength(1);

    MockEventSource.instances = [];
    const all = setup({ searchParams: 'take=50', scopeKey: 'all', scopeLabel: 'All' });
    await typeAndSettle(all.result, "donald's snow");
    expect(MockEventSource.instances).toHaveLength(1);
  });
});
