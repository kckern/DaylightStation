// frontend/src/modules/Media/search/SearchMode.test.jsx
// Full-screen mobile search surface (spec D1-D2). Mounts the REAL
// SearchProvider (not a mock) so the "scope resets to All on every open"
// requirement is proven against the actual shared scope state a mounted
// SearchMode and its nested ScopeChips both read — a per-component mock of
// useSearchContext can't express "two components share one scope" the way a
// real Provider does. ScopeChips and the destination chip mount as-is (per Task
// 13's interface contract); only their own leaf dependencies (fleet devices,
// the dismiss-layer registrar, the device picker sheet body) are stubbed.
// useContentCombobox and useContentDispatch are mocked at the hook boundary:
// this suite exercises SearchMode's own wiring (autofocus, scope-reset,
// open/close/back, playback retention, navigation exits), not the combobox's search
// machine (already covered by its own tests) or the dispatch routing table
// (useContentDispatch.test.jsx).
import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

// ── useContentDispatch: capture what SearchMode hands off, control the route ──
const dispatchMock = vi.fn();
const dispatchLeafVerbMock = vi.fn();
const playContainerAsQueueMock = vi.fn();
const addToScreenMock = vi.fn();
vi.mock("./useContentDispatch.js", () => ({
  useContentDispatch: () => ({ dispatch: dispatchMock, dispatchLeafVerb: dispatchLeafVerbMock, playContainerAsQueue: playContainerAsQueueMock, addToScreen: addToScreenMock }),
}));

// ── useSessionController: the ⋯ verb menu's four queue actions ──
const queuePlayNow = vi.fn();
const queuePlayNext = vi.fn();
const queueAddUpNext = vi.fn();
const queueAdd = vi.fn();
vi.mock("../controller/useSessionController.js", () => ({
  useSessionController: () => ({
    queue: { playNow: queuePlayNow, playNext: queuePlayNext, addUpNext: queueAddUpNext, add: queueAdd },
  }),
}));

// ── NavProvider: "Open detail" push ──
const navPush = vi.fn();
vi.mock("../shell/NavProvider.jsx", () => ({
  useNav: () => ({ push: navPush }),
}));

// ── useContentCombobox: SearchMode uses the HOOK directly (not the popover
// component). `select` mimics the real hook's select(): it calls the
// `onChange` SearchMode passed in — the same callback that drives dispatch +
// close — so a row tap in these tests exercises the real wiring, not a stub
// that merely records a call. ──
let comboState = { search: null, results: [] };
let comboExtra = {};
let comboArgs = null;
const handleInputSpy = vi.fn();
vi.mock("../../../../../__capabilities/content-catalog/browser/picker-controller.mjs", () => ({
  useContentCombobox: (args) => (comboArgs = args, {
    state: { search: comboState.search, results: comboState.results },
    handleInput: (text) => handleInputSpy(text),
    select: (item) => args.onChange(item.id, item),
    isSearching: comboExtra.isSearching ?? false,
    pendingSources: comboExtra.pendingSources ?? [],
    sourceErrors: comboExtra.sourceErrors ?? [],
    fellBackToAll: comboExtra.fellBackToAll ?? false,
    scopeEmpty: comboExtra.scopeEmpty ?? false,
    widenSearch: comboExtra.widenSearch ?? (() => {}),
    crossScope: comboExtra.crossScope,
  }),
}));

// ── mediaLog: assert entered/exited without touching the real transport ──
vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub };
});

// ── notifications: capture the local-dispatch toast ──
const notificationsShow = vi.fn();
vi.mock('@mantine/notifications', () => ({
  notifications: { show: (...a) => notificationsShow(...a) },
}));

// ── DestinationLine's own leaf deps (mounted for real otherwise) ──
let fleetDevices = [];
vi.mock("../fleet/useFleetContext.js", () => ({
  useFleetContext: () => ({ devices: fleetDevices }),
}));
vi.mock("@/lib/ui/dismiss/useDismissLayer.js", () => ({
  useDismissLayer: () => {},
}));
vi.mock("../cast/DispatchTargetPicker.jsx", () => ({
  DispatchTargetPicker: () => <div data-testid="picker-stub" />,
}));

// SearchMode and the resource reader log through the same child logger.
vi.mock("../../../../../frontend/src/lib/logging/Logger.js", () => {
  const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const getLogger = () => ({ child: () => logger });
  return { default: getLogger, getLogger };
});

// ── SearchProvider's config fetch ──
let scopeConfig = [
  { key: 'all', label: 'All', params: '' },
  { key: 'ambient', label: 'Ambient', params: 'source=plex&plex.libraryId=9' },
];
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({
  DaylightAPI: vi.fn(async (path) => (path === 'api/v1/media/config' ? { searchScopes: scopeConfig } : {})),
}));

// ── A pasted link's card (link/useLinkResult.js has its own suite) ──
let linkResult = { item: null, rowLabels: null, onAction: () => false, playPrimary: () => {} };
const linkWords = vi.fn();
vi.mock("./link/useLinkResult.js", () => ({
  useLinkResult: (words) => { linkWords(words); return linkResult; },
  isLinkItem: (item) => String(item?.id ?? '').startsWith('share-link:'),
}));

import mediaLog from "../logging/mediaLog.js";
import { SearchProvider } from "./SearchProvider.jsx";
import { CastTargetProvider } from "../cast/CastTargetProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { SearchMode } from "./SearchMode.jsx";
import { Button } from '@/lib/ui/Button.jsx';
import { habitsStore as seedHabits } from "../habits/mediaHabits.js";
import { rememberSearch, recentSearches, resetRecentSearchesCache } from "./recentSearches.js";

// These tests describe a browser that has chosen to watch here: with nothing
// chosen, a film's ▶ asks where (Play on…) instead — see habits/playDestination.js.
beforeEach(() => { seedHabits().recordScreen('video', []); });

// Mirrors how MediaAppShell actually wires this: SearchProvider/CastTargetProvider
// stay mounted across the app's life; only SearchMode's presence toggles.
function Harness({ initialOpen = true }) {
  const [open, setOpen] = useState(initialOpen);
  const [returned, setReturned] = useState(false);
  return (
    <MantineProvider>
      <CastTargetProvider>
        <SearchProvider>
          <Button bare data-testid="harness-reopen" onClick={() => { setReturned(false); setOpen(true); }}>reopen</Button>
          <Button bare data-testid="harness-return" onClick={() => { setReturned(true); setOpen(true); }}>return</Button>
          {open && <SearchMode keepScope={returned} onClose={() => setOpen(false)} />}
        </SearchProvider>
      </CastTargetProvider>
    </MantineProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  dispatchLeafVerbMock.mockReset();
  playContainerAsQueueMock.mockReset();
  navPush.mockReset();
  localStorage.clear(); resetRecentSearchesCache(); seedHabits().recordScreen('video', []);
  comboState = { search: null, results: [] };
  comboExtra = {};
  fleetDevices = [];
  linkResult = { item: null, rowLabels: null, onAction: () => false, playPrimary: () => {} };
  scopeConfig = [
    { key: 'all', label: 'All', params: '' },
    { key: 'ambient', label: 'Ambient', params: 'source=plex&plex.libraryId=9' },
  ];
});

describe('SearchMode', () => {
  it('autofocuses the input on open', async () => {
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('search-mode-input')).toHaveFocus());
  });

  it('keeps focus on Close when the opening focus callback runs after keyboard interaction', () => {
    vi.useFakeTimers();
    try {
      const view = render(<Harness />);
      const close = screen.getByRole('button', { name: 'Close search' });
      act(() => close.focus());

      act(() => vi.advanceTimersByTime(0));
      expect(close).toHaveFocus();
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs search.mode_entered on open', async () => {
    render(<Harness />);
    await waitFor(() => expect(mediaLog.searchModeEntered).toHaveBeenCalledWith({}));
  });

  it('pushes a history entry on open', async () => {
    const pushSpy = vi.spyOn(window.history, 'pushState');
    render(<Harness />);
    await screen.findByTestId('search-mode');
    expect(pushSpy).toHaveBeenCalled();
    pushSpy.mockRestore();
  });

  it('renders chips with All selected on every open, resetting after a scope change', async () => {
    render(<Harness />);
    await screen.findByTestId('scope-chip-all');
    expect(screen.getByTestId('scope-chip-all')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('scope-chip-ambient'));
    expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('scope-chip-all')).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(screen.getByTestId('search-mode-close'));
    expect(screen.queryByTestId('search-mode')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('harness-reopen'));
    await screen.findByTestId('scope-chip-all');
    expect(screen.getByTestId('scope-chip-all')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'false');
  });

  it('coming back from an info view the search opened keeps the narrowing (same search session)', async () => {
    render(<Harness />);
    fireEvent.click(await screen.findByTestId('scope-chip-ambient'));
    expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'true');
    // The sheet unmounts while the info view shows, then comes back.
    fireEvent.click(screen.getByTestId('search-mode-close'));
    fireEvent.click(screen.getByTestId('harness-return'));
    await screen.findByTestId('scope-chip-ambient');
    expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('scope-chip-all')).toHaveAttribute('aria-pressed', 'false');
  });

  // Review fix (2026-12-02): the box mounts empty and restores its words a
  // moment later. That empty first render must not read as "the box was
  // emptied", or coming back with words drops the scope they were searched in.
  it('coming back with words in the box keeps the scope they were searched in', async () => {
    comboState = { search: 'gentle', results: [] };
    sessionStorage.setItem('media-app.last-search', 'gentle');
    render(<Harness />);
    fireEvent.click(await screen.findByTestId('scope-chip-ambient'));
    expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('search-mode-close'));
    // The real hook mounts with an empty box, then the restore types the words.
    comboState = { search: '', results: [] };
    fireEvent.click(screen.getByTestId('harness-return'));
    await screen.findByTestId('scope-chip-ambient');
    expect(handleInputSpy).toHaveBeenCalledWith('gentle');
    expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'true');
    sessionStorage.clear();
  });

  it('✕ closes the surface', async () => {
    render(<Harness />);
    await screen.findByTestId('search-mode');
    fireEvent.click(screen.getByTestId('search-mode-close'));
    expect(screen.queryByTestId('search-mode')).not.toBeInTheDocument();
  });

  it('closing restores the exact prior focus and scroll position', async () => {
    render(<Harness initialOpen={false} />);
    const launcher = screen.getByTestId('harness-reopen');
    launcher.focus();
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 246 });
    fireEvent.click(launcher);
    await waitFor(() => expect(screen.getByTestId('search-mode-input')).toHaveFocus());

    fireEvent.click(screen.getByTestId('search-mode-close'));

    expect(launcher).toHaveFocus();
    expect(window.scrollY).toBe(246);
  });

  it('logs search.mode_exited with reason "dismiss" on ✕', async () => {
    render(<Harness />);
    await screen.findByTestId('search-mode');
    fireEvent.click(screen.getByTestId('search-mode-close'));
    expect(mediaLog.searchModeExited).toHaveBeenCalledWith({ reason: 'dismiss' });
  });

  it('browser back (popstate) closes the surface', async () => {
    render(<Harness />);
    await screen.findByTestId('search-mode');
    act(() => { window.dispatchEvent(new Event('popstate')); });
    expect(screen.queryByTestId('search-mode')).not.toBeInTheDocument();
    expect(mediaLog.searchModeExited).toHaveBeenCalledWith({ reason: 'back' });
  });

  it('a leaf Play keeps the exact query and narrowing open after dispatch', async () => {
    comboState = {
      search: 'bluey',
      results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
    };
    dispatchMock.mockReturnValue('local');
    render(<Harness />);
    await screen.findByTestId('search-mode-result-plex:685088');
    fireEvent.click(await screen.findByTestId('scope-chip-ambient'));

    fireEvent.click(screen.getByTestId('search-mode-result-plex:685088'));

    // The third arg is the fix-round history option: a route this dispatch
    // pushes must REPLACE the surface's marker entry (see
    // SearchMode.history.test.jsx, which exercises that end to end against the
    // real NavProvider — this suite mocks both sides of it).
    expect(dispatchMock).toHaveBeenCalledWith(
      'plex:685088',
      expect.objectContaining({ id: 'plex:685088', title: 'Bluey' }),
      { replaceHistoryEntry: true, from: 'search', via: 'tap' }
    );
    expect(screen.getByTestId('search-mode')).toBeInTheDocument();
    expect(screen.getByTestId('search-mode-input')).toHaveValue('bluey');
    expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'true');
  });

  // Playback retains the marker SearchMode pushed on open. The later explicit
  // close must consume that same entry exactly once; consuming it during Play
  // loses the query, while failing to consume it on close creates a no-op Back.
  it('retains the marker after Play, then explicit close consumes it in one Back step', async () => {
    comboState = {
      search: 'bluey',
      results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
    };
    dispatchMock.mockReturnValue('local');
    const pushSpy = vi.spyOn(window.history, 'pushState');
    const backSpy = vi.spyOn(window.history, 'back');

    render(<Harness />);
    await screen.findByTestId('search-mode-result-plex:685088');
    expect(pushSpy).toHaveBeenCalledTimes(1); // one entry pushed on open

    fireEvent.click(screen.getByTestId('search-mode-result-plex:685088'));

    // Playback is not navigation. Search still owns its one marker entry so
    // its query/scope remain mounted and the eventual close has one entry to
    // consume.
    expect(screen.getByTestId('search-mode')).toBeInTheDocument();
    expect(backSpy).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(window.history.state.mediaSearchMode).toBe(true);

    fireEvent.click(screen.getByTestId('search-mode-close'));
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('search-mode')).not.toBeInTheDocument();
    expect(mediaLog.searchModeExited).toHaveBeenCalledTimes(1);
    expect(mediaLog.searchModeExited).toHaveBeenCalledWith({ reason: 'dismiss' });

    // happy-dom does not replay the prior history.state after back(), so the
    // one push / one back parity is the reliable assertion in this suite.

    pushSpy.mockRestore();
    backSpy.mockRestore();
  });

  it('leaves a local dispatch outcome to the one outcome system (no toast)', async () => {
    comboState = {
      search: 'bluey',
      results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
    };
    dispatchMock.mockReturnValue('local');
    render(<Harness />);
    await screen.findByTestId('search-mode-result-plex:685088');
    fireEvent.click(screen.getByTestId('search-mode-result-plex:685088'));

    expect(dispatchMock).toHaveBeenCalled();
    expect(notificationsShow).not.toHaveBeenCalled();
  });

  it('does not double-toast or close for an aimed cast route', async () => {
    comboState = {
      search: 'bluey',
      results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
    };
    dispatchMock.mockReturnValue('cast');
    render(<Harness />);
    await screen.findByTestId('search-mode-result-plex:685088');
    fireEvent.click(screen.getByTestId('search-mode-result-plex:685088'));

    expect(notificationsShow).not.toHaveBeenCalled();
    expect(screen.getByTestId('search-mode')).toBeInTheDocument();
  });

  it('mounts ScopeChips and the compact destination control in the input row', async () => {
    render(<Harness />);
    await screen.findByTestId('search-mode');
    expect(screen.getByTestId('scope-chips')).toBeInTheDocument();
    const chip = screen.getByTestId('search-destination-chip');
    expect(chip.closest('.search-mode-header')).toContainElement(screen.getByTestId('search-mode-input'));
    expect(chip).toHaveTextContent('This device');
    expect(screen.queryByTestId('destination-line')).toBeNull();
    expect(screen.queryByTestId('search-learned-where')).toBeNull();
  });

  it('Alt+↓ in the input opens the destination list; a pick sets the destination and focus returns to the box', async () => {
    const devices = [
      { id: 'office-tv', type: 'linux-pc', name: 'Office Screen', content_control: { provider: 'ws' } },
      { id: 'livingroom-tv', type: 'shield-tv', name: 'Living Room TV', content_control: { provider: 'fully-kiosk' } },
    ];
    seedHabits().recordScreen('video', ['office-tv']);
    render(
      <FleetContext.Provider value={{ devices, loading: false, error: null, identity: { deviceId: 'browser:me' } }}>
        <Harness />
      </FleetContext.Provider>
    );
    const input = await screen.findByTestId('search-mode-input');
    act(() => { fireEvent.keyDown(input, { key: 'ArrowDown', altKey: true }); });
    expect(screen.getByTestId('dest-list')).toBeInTheDocument();
    act(() => { fireEvent.click(screen.getByTestId('dest-list-row-livingroom-tv')); });
    expect(screen.queryByTestId('dest-list')).toBeNull();
    expect(screen.getByTestId('search-destination-chip')).toHaveTextContent('Living Room TV');
    expect(document.activeElement).toBe(input);
    // Still searching: the pick never closes Search.
    expect(screen.getByTestId('search-mode')).toBeInTheDocument();
  });

  it('Tab in the input is not captured; a tap on the control opens the list and changes nothing', async () => {
    const devices = [
      { id: 'office-tv', type: 'linux-pc', name: 'Office Screen', content_control: { provider: 'ws' } },
      { id: 'livingroom-tv', type: 'shield-tv', name: 'Living Room TV', content_control: { provider: 'fully-kiosk' } },
    ];
    render(
      <FleetContext.Provider value={{ devices, loading: false, error: null, identity: { deviceId: 'browser:me' } }}>
        <Harness />
      </FleetContext.Provider>
    );
    const input = await screen.findByTestId('search-mode-input');
    const chip = () => screen.getByTestId('search-destination-chip');
    expect(chip()).toHaveTextContent('This device');
    expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(true);
    expect(chip()).toHaveTextContent('This device');
    act(() => { fireEvent.click(chip()); });
    expect(screen.getByTestId('dest-list')).toBeInTheDocument();
    expect(chip()).toHaveTextContent('This device');
    expect(screen.getByTestId('search-mode')).toBeInTheDocument();
  });

  // Owner ruling 2026-11-27: the empty box shows recent searches (and
  // Continue), and words are remembered only when acted on.
  describe('recent searches in the empty box', () => {
    it('lists them with their scope tag; a tap reruns the words in that scope; × and Clear forget', async () => {
      rememberSearch({ text: 'bluey', scopeKey: 'all', scopeLabel: 'All' }, 1);
      rememberSearch({ text: 'rain', scopeKey: 'ambient', scopeLabel: 'Ambient' }, 2);
      comboState = { search: '', results: [] };
      render(<Harness />);
      const first = await screen.findByTestId('search-mode-recent-0');
      expect(first).toHaveTextContent('rain');
      expect(first).toHaveTextContent('· Ambient');
      expect(screen.getByTestId('search-mode-recent-1')).toHaveTextContent('bluey');
      expect(screen.queryByTestId('search-mode-hint')).toBeNull();

      fireEvent.click(first);
      expect(handleInputSpy).toHaveBeenCalledWith('rain');
      await waitFor(() => expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'true'));

      fireEvent.click(screen.getByTestId('search-mode-recent-forget-1'));
      expect(recentSearches().map((e) => e.text)).toEqual(['rain']);
      fireEvent.click(screen.getByTestId('search-mode-recent-clear'));
      expect(recentSearches()).toEqual([]);
      await waitFor(() => expect(screen.queryByTestId('search-mode-recents')).toBeNull());
      expect(screen.getByTestId('search-mode-hint')).toBeInTheDocument();
    });

    it('ArrowDown from the box goes into the list', async () => {
      rememberSearch({ text: 'rain', scopeKey: 'ambient', scopeLabel: 'Ambient' }, 1);
      comboState = { search: '', results: [] };
      render(<Harness />);
      await screen.findByTestId('search-mode-recent-0');
      fireEvent.keyDown(screen.getByTestId('search-mode-input'), { key: 'ArrowDown' });
      expect(document.activeElement).toBe(screen.getByTestId('search-mode-recent-0'));
    });

    it('remembers the words with their scope only when a result is acted on', async () => {
      comboState = { search: 'bluey', results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }] };
      dispatchMock.mockReturnValue('local');
      render(<Harness />);
      await screen.findByTestId('search-mode-result-plex:685088');
      fireEvent.click(await screen.findByTestId('scope-chip-ambient'));
      expect(recentSearches()).toEqual([]);
      fireEvent.click(screen.getByTestId('search-mode-result-plex:685088'));
      expect(recentSearches().map((e) => [e.text, e.scopeKey, e.scopeLabel])).toEqual([['bluey', 'ambient', 'Ambient']]);
    });
  });

  // ── Fix round (Important 2): the D5 widening notice. The hook widened
  // correctly and ContentCombobox rendered a notice on DESKTOP, but this
  // surface — the mobile one the whole remediation exists for — destructured
  // everything from the hook EXCEPT fellBackToAll and rendered nothing. The
  // 2026-08-21 acceptance scenario (scope "Ambient", empty settle, silent
  // catalog-wide re-run, Ambient chip still aria-pressed) therefore shipped
  // inert here. ──
  describe('D5 widening notice', () => {
    async function renderWidened({ results, fellBackToAll = true, isSearching = false }) {
      comboState = { search: 'bluey', results };
      comboExtra = { fellBackToAll, isSearching };
      render(<Harness />);
      await screen.findByTestId('search-mode');
      // The notice must name the scope that came up empty, so put the surface
      // on the Ambient chip the way the incident did.
      //
      // AWAITED, not `getBy`: the chips mount a beat after `search-mode`
      // itself, so a synchronous get here is a race the test only loses when
      // the machine is busy — it was the last roaming failure of the full
      // parallel sweep, and passed every time this file ran alone.
      fireEvent.click(await screen.findByTestId('scope-chip-ambient'));
    }

    it('names the empty scope and the widened result count once the widened search has landed', async () => {
      await renderWidened({ results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }] });

      const notice = screen.getByTestId('search-mode-widening-notice');
      expect(notice).toHaveTextContent('Not in Ambient — From everything: 1 result');
      // The chip that came up empty is still the pressed one — that is exactly
      // why the notice has to exist.
      expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'true');
    });

    it('pluralizes the widened result count', async () => {
      await renderWidened({
        results: [
          { id: 'plex:1', title: 'Bluey', type: 'episode', thumbnail: null },
          { id: 'plex:2', title: 'Bluey 2', type: 'episode', thumbnail: null },
        ],
      });
      expect(screen.getByTestId('search-mode-widening-notice'))
        .toHaveTextContent('Not in Ambient — From everything: 2 results');
    });

    it('says nothing was found anywhere when the widened search is also empty, and suppresses the generic empty line', async () => {
      await renderWidened({ results: [] });
      expect(screen.getByTestId('search-mode-widening-notice'))
        .toHaveTextContent('Not in Ambient — From everything: no matches. Check the spelling or browse Ambient.');
      expect(screen.queryByTestId('search-mode-empty')).toBeNull();
    });

    it('stays hidden while the widened search is still in flight', async () => {
      await renderWidened({ results: [], isSearching: true });
      expect(screen.queryByTestId('search-mode-widening-notice')).toBeNull();
    });

    // 2026-11-27: a picked scope is honoured — the phone says the scope came
    // up empty and offers the wider search; it never runs it unasked.
    it('asks the hook to offer, not widen, for a picked scope', async () => {
      await renderWidened({ results: [], fellBackToAll: false });
      expect(comboArgs.widenOnEmpty).toBe('offer');
    });

    it('an empty picked scope names the words and the scope, with one Search everything action', async () => {
      const widenSearch = vi.fn();
      comboState = { search: 'nephi', results: [] };
      comboExtra = { scopeEmpty: true, widenSearch };
      render(<Harness />);
      fireEvent.click(await screen.findByTestId('scope-chip-ambient'));

      expect(screen.getByTestId('search-mode-scope-empty')).toHaveTextContent('Nothing for “nephi” in Ambient');
      expect(screen.queryByTestId('search-mode-empty')).toBeNull();
      expect(screen.getByTestId('search-mode-empty-announcement')).toHaveTextContent('Nothing for “nephi” in Ambient');
      fireEvent.click(screen.getByTestId('search-mode-widen'));
      expect(widenSearch).toHaveBeenCalledWith('tap');
    });

    it('renders no notice when the search never widened', async () => {
      await renderWidened({
        results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
        fellBackToAll: false,
      });
      expect(screen.queryByTestId('search-mode-widening-notice')).toBeNull();
    });
  });

  // ── Task 14 (spec D6): the ONE tap grammar, wired via ResultRow ──
  describe('tap grammar (Task 14)', () => {
    it('a container row taps through dispatch (browse), never playContainerAsQueue', async () => {
      comboState = {
        search: 'tuttle',
        results: [{ id: 'plex:663508', title: 'Tuttle Twins', type: 'show', thumbnail: null }],
      };
      dispatchMock.mockReturnValue('browse');
      render(<Harness />);
      await screen.findByTestId('search-mode-result-plex:663508');
      fireEvent.click(screen.getByTestId('search-mode-result-plex:663508'));

      expect(dispatchMock).toHaveBeenCalledWith(
        'plex:663508',
        expect.objectContaining({ id: 'plex:663508' }),
        { replaceHistoryEntry: true, from: 'search', via: 'tap' }
      );
      expect(playContainerAsQueueMock).not.toHaveBeenCalled();
    });

    it('▶ on a container calls playContainerAsQueue and keeps the surface open', async () => {
      comboState = {
        search: 'tuttle',
        results: [{ id: 'plex:663508', title: 'Tuttle Twins', type: 'show', thumbnail: null }],
      };
      playContainerAsQueueMock.mockReturnValue('cast');
      render(<Harness />);
      await screen.findByTestId('result-play-all-plex:663508');
      fireEvent.click(screen.getByTestId('result-play-all-plex:663508'));

      expect(playContainerAsQueueMock).toHaveBeenCalledWith('plex:663508', expect.objectContaining({ id: 'plex:663508' }), expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) }));
      expect(screen.getByTestId('search-mode')).toBeInTheDocument();
    });

    it('a container row also offers the common queue action menu', async () => {
      comboState = {
        search: 'tuttle',
        results: [{ id: 'plex:663508', title: 'Tuttle Twins', type: 'show', thumbnail: null }],
      };
      render(<Harness />);
      await screen.findByTestId('search-mode-result-plex:663508');
      expect(screen.getByTestId('result-more-plex:663508')).toBeInTheDocument();
    });

    it('a leaf row has its own ▶, which names where it plays', async () => {
      comboState = {
        search: 'bluey',
        results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
      };
      render(<Harness />);
      await screen.findByTestId('search-mode-result-plex:685088');
      expect(screen.getByTestId('result-play-all-plex:685088')).toHaveAccessibleName(/^Play Bluey (here|on .+)$/);
    });

    it('⋯ on a leaf: Play Next follows the aim and keeps the surface open', async () => {
      comboState = {
        search: 'bluey',
        results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
      };
      render(<Harness />);
      await screen.findByTestId('result-more-plex:685088');
      fireEvent.click(screen.getByTestId('result-more-plex:685088'));
      fireEvent.click(await screen.findByTestId('result-action-playNext-plex:685088'));

      expect(dispatchLeafVerbMock).toHaveBeenCalledWith('playNext', 'plex:685088', expect.objectContaining({ id: 'plex:685088' }), expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) }));
      expect(screen.getByTestId('search-mode')).toBeInTheDocument();
    });

    it('⋯ Play First follows the aim', async () => {
      comboState = {
        search: 'bluey',
        results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
      };
      render(<Harness />);
      await screen.findByTestId('result-more-plex:685088');
      fireEvent.click(screen.getByTestId('result-more-plex:685088'));
      fireEvent.click(await screen.findByTestId('result-action-more-plex:685088-more'));
      fireEvent.click(await screen.findByTestId('result-action-upNext-plex:685088'));

      expect(dispatchLeafVerbMock).toHaveBeenCalledWith('playFirst', 'plex:685088', expect.objectContaining({ id: 'plex:685088' }), expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) }));
      expect(screen.getByTestId('search-mode')).toBeInTheDocument();
    });

    it('⋯ Play Now routes the leaf through the current aim and keeps search open', async () => {
      comboState = {
        search: 'bluey',
        results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
      };
      dispatchLeafVerbMock.mockReturnValue('cast');
      render(<Harness />);
      await screen.findByTestId('result-more-plex:685088');
      fireEvent.click(screen.getByTestId('result-more-plex:685088'));
      fireEvent.click(await screen.findByTestId('result-action-playNow-plex:685088'));

      expect(dispatchLeafVerbMock).toHaveBeenCalledWith('playNow', 'plex:685088', expect.objectContaining({ id: 'plex:685088' }), expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) }));
      expect(queuePlayNow).not.toHaveBeenCalled();
      expect(screen.getByTestId('search-mode')).toBeInTheDocument();
    });

    it('⋯ Add to Queue uses the same destination router and preserves the query and narrowing', async () => {
      comboState = {
        search: 'bluey',
        results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
      };
      render(<Harness />);
      await screen.findByTestId('result-more-plex:685088');
      fireEvent.click(await screen.findByTestId('scope-chip-ambient'));
      fireEvent.click(screen.getByTestId('result-more-plex:685088'));
      fireEvent.click(await screen.findByTestId('result-action-add-plex:685088'));

      expect(dispatchLeafVerbMock).toHaveBeenCalledWith('add', 'plex:685088', expect.objectContaining({ id: 'plex:685088' }), expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) }));
      expect(queueAdd).not.toHaveBeenCalled();
      expect(screen.getByTestId('search-mode')).toBeInTheDocument();
      expect(screen.getByTestId('search-mode-input')).toHaveValue('bluey');
      expect(screen.getByTestId('scope-chip-ambient')).toHaveAttribute('aria-pressed', 'true');
    });

    it('⋯ Open detail pushes the detail view and closes the surface, touching no queue applier', async () => {
      comboState = {
        search: 'bluey',
        results: [{ id: 'plex:685088', title: 'Bluey', type: 'episode', thumbnail: null }],
      };
      render(<Harness />);
      await screen.findByTestId('result-more-plex:685088');
      fireEvent.click(screen.getByTestId('result-more-plex:685088'));
      fireEvent.click(await screen.findByTestId('result-action-more-plex:685088-more'));
      fireEvent.click(await screen.findByTestId('result-action-detail-plex:685088'));

      // `replaceEntry` (fix round, Critical 1): "Open detail" navigates, so it
      // must take OVER the surface's marker history entry rather than stack on
      // top of an entry the close path would then traverse back over.
      expect(navPush).toHaveBeenCalledWith('detail', { contentId: 'plex:685088' }, { replaceEntry: true });
      expect(queuePlayNow).not.toHaveBeenCalled();
      expect(screen.queryByTestId('search-mode')).not.toBeInTheDocument();
    });
  });
});


describe('SearchMode — Add to this queue (STEER.1b/AC7)', () => {
  function AddToHarness() {
    const [open, setOpen] = useState(true);
    return (
      <MantineProvider>
        <CastTargetProvider>
          <SearchProvider>
            {open && <SearchMode addTo={{ deviceId: 'livingroom-tv', name: 'Living Room TV' }} onClose={() => setOpen(false)} />}
          </SearchProvider>
        </CastTargetProvider>
      </MantineProvider>
    );
  }

  it('says where the addition goes, adds the pick to that screen only, and closes', async () => {
    localStorage.setItem('media-app.cast-target', JSON.stringify({ version: 2, targetIds: ['kitchen'], mode: 'fork', activityAt: Date.now(), exemptionStartedAt: null }));
    comboState = { search: 'hos', results: [{ id: 'plex:266151', title: 'Hospital', type: 'episode' }] };
    render(<AddToHarness />);
    expect(await screen.findByTestId('search-add-to-banner')).toHaveTextContent('Adding to the queue on Living Room TV');
    expect(screen.queryByTestId('search-destination-chip')).toBeNull();
    fireEvent.click(screen.getByTestId('search-mode-result-plex:266151').querySelector('button') ?? screen.getByTestId('search-mode-result-plex:266151'));
    await waitFor(() => expect(addToScreenMock).toHaveBeenCalledWith('livingroom-tv', 'plex:266151', expect.objectContaining({ title: 'Hospital' })));
    expect(dispatchMock).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('search-mode')).toBeNull());
    expect(mediaLog.addToQueueClosed).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'livingroom-tv', reason: 'added' }));
    // The aim is untouched.
    expect(JSON.parse(localStorage.getItem('media-app.cast-target')).targetIds).toEqual(['kitchen']);
  });
});

describe('SearchMode: smart long list (eight, then Show all N)', () => {
  it('shows eight results and Show all N; expanding focuses the ninth and stays until search closes', async () => {
    comboState = {
      search: 'sonic',
      results: Array.from({ length: 11 }, (_, i) => ({ id: `plex:${i}`, title: `Sonic ${i}`, type: 'movie', thumbnail: null })),
    };
    render(<Harness />);
    await screen.findByTestId('search-mode-result-plex:0');
    expect(screen.getAllByTestId(/^search-mode-result-plex:\d+$/)).toHaveLength(8);
    const more = screen.getByTestId('search-mode-results-more');
    expect(more).toHaveTextContent('Show all 11');
    fireEvent.click(more);
    expect(screen.getAllByTestId(/^search-mode-result-plex:\d+$/)).toHaveLength(11);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('search-mode-result-plex:8')));
    expect(mediaLog.listMoreExpanded).toHaveBeenCalledWith({ surface: 'search-mode', shown: 8, hidden: 3 });
  });
});


describe('SearchMode: a pasted video link', () => {
  const URL = 'https://youtu.be/jNQXAC9IVRw?si=x';
  const item = { id: `share-link:${URL}`, title: 'Me at the zoo', thumbnail: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg', mediaType: 'video', itemType: 'leaf' };

  it('shows ONE card above the results, with no "No results" line, and its ▶ and ⋯ play it on a screen', async () => {
    const playPrimary = vi.fn();
    const onAction = vi.fn(() => true);
    linkResult = {
      item, playPrimary, onAction,
      rowLabels: { play: 'Office', playTitle: 'Play Me at the zoo on Office', playElsewhere: true, subtitle: 'jawed · 0:19', menu: [{ kind: 'linkPlayOn:office-tv', label: 'Play on Office' }] },
    };
    comboState = { search: URL, results: [] };
    render(<Harness />);
    expect(linkWords).toHaveBeenLastCalledWith(URL);
    const card = await screen.findByTestId('search-mode-link');
    expect(card.textContent).toContain('Me at the zoo');
    expect(card.textContent).toContain('jawed · 0:19');
    expect(screen.queryByTestId('search-mode-empty')).toBeNull();
    fireEvent.click(screen.getByTestId(`result-play-all-${item.id}`));
    expect(playPrimary).toHaveBeenCalledTimes(1);
    expect(dispatchLeafVerbMock).not.toHaveBeenCalled();
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('sits above the normal results, which still show', async () => {
    linkResult = { item, playPrimary: vi.fn(), onAction: vi.fn(), rowLabels: { play: 'Office', playElsewhere: true, menu: [] } };
    comboState = { search: URL, results: [{ id: 'plex:1', title: 'Zoo Day', type: 'movie', itemType: 'leaf' }] };
    render(<Harness />);
    const list = await screen.findByTestId('search-mode-results');
    const rows = [...list.querySelectorAll('li.result-row')];
    expect(rows[0].getAttribute('data-testid')).toBe('search-mode-link');
    expect(list.textContent).toContain('Zoo Day');
  });
});

// 2026-12-02: a film searched under a Music scope came back empty twice. A
// picked scope that finds nothing now looks elsewhere in the background and
// shows what it found under a heading that names where.
describe('SearchMode cross-scope matches', () => {
  const film = { id: 'plex:656443', title: "Donald's Snow Fight", type: 'movie', thumbnail: null, source: 'plex', metadata: { librarySectionID: 6 } };
  beforeEach(() => {
    scopeConfig = [
      { key: 'all', label: 'All', params: 'take=50' },
      { key: 'music', label: 'Music', params: 'source=plex&plex.libraryId=5' },
      { key: 'video-movies', label: 'Movies', params: 'source=plex&plex.libraryId=6,12' },
    ];
  });

  async function inMusic(crossScope, extra = {}) {
    comboState = { search: "donald's snow", results: [] };
    comboExtra = { scopeEmpty: true, crossScope, ...extra };
    render(<Harness />);
    fireEvent.click(await screen.findByTestId('scope-chip-music'));
  }

  it('asks the hook to look elsewhere, and names the scope each match belongs to', async () => {
    await inMusic(undefined);
    expect(comboArgs.crossScopeOnEmpty).toBe(true);
    expect(comboArgs.describeCrossScope([film])).toEqual([{ key: 'video-movies', label: 'Movies', count: 1 }]);
  });

  it('under "Not in Music — found in Movies", one ▶ plays the match; Search everything stays', async () => {
    dispatchLeafVerbMock.mockReturnValue('cast');
    await inMusic({ active: true, searching: false, pending: [], items: [film], groups: [{ key: 'video-movies', label: 'Movies', count: 1 }] });

    expect(screen.getByTestId('search-mode-scope-empty')).toHaveTextContent('Nothing for “donald\'s snow” in Music');
    expect(screen.getByTestId('search-mode-widen')).toBeInTheDocument();
    expect(screen.getByTestId('search-mode-cross-scope-heading')).toHaveTextContent('Not in Music — found in Movies');
    fireEvent.click(screen.getByTestId('result-play-all-plex:656443'));
    expect(dispatchLeafVerbMock).toHaveBeenCalledWith('playNow', 'plex:656443', expect.objectContaining({ id: 'plex:656443' }), expect.anything());
  });

  it('while other places are still answering, says how many', async () => {
    await inMusic({ active: true, searching: true, pending: ['abs', 'files'], items: [film], groups: [{ key: 'video-movies', label: 'Movies', count: 1 }] });
    expect(screen.getByTestId('search-mode-cross-scope-pending')).toHaveTextContent('Still looking in 2 sources');
  });

  it('cross rows put what was picked for these words before first, and list editions once', async () => {
    const picked = { id: 'plex:2', title: "Donald's Snow Fight (1942)", type: 'movie', thumbnail: null, source: 'plex' };
    seedHabits().recordPick("donald's snow", picked);
    const editions = [
      film,
      { ...film, id: 'plex:656444' },
    ];
    await inMusic({ active: true, searching: false, pending: [], items: [...editions, picked], groups: [{ key: 'video-movies', label: 'Movies', count: 3 }] });
    const rows = screen.getByTestId('search-mode-cross-scope').querySelectorAll('[data-testid^="search-mode-cross-"]');
    const ids = [...rows].map((row) => row.getAttribute('data-testid')).filter((id) => /^search-mode-cross-plex:/.test(id));
    expect(ids).toEqual(['search-mode-cross-plex:2', 'search-mode-cross-plex:656443']);
  });

  it('shows nothing extra when the lookup found nothing', async () => {
    await inMusic({ active: true, searching: false, pending: [], items: [], groups: [] });
    expect(screen.queryByTestId('search-mode-cross-scope')).toBeNull();
  });

  it('the box says which scope it searches while one is on', async () => {
    comboState = { search: '', results: [] };
    render(<Harness />);
    expect(screen.getByTestId('search-mode-input')).toHaveAttribute('placeholder', 'Search media…');
    fireEvent.click(await screen.findByTestId('scope-chip-music'));
    expect(screen.getByTestId('search-mode-input')).toHaveAttribute('placeholder', 'Search Music…');
  });

  it('emptying the box after a search in Music returns the scope to All', async () => {
    // The box mounts empty, then the words arrive (as with the real hook).
    comboState = { search: '', results: [] };
    const view = render(<Harness />);
    await screen.findByTestId('scope-chip-music');
    comboState = { search: 'gentle christmas', results: [] };
    view.rerender(<Harness />);
    fireEvent.click(screen.getByTestId('scope-chip-music'));
    expect(screen.getByTestId('scope-chip-music')).toHaveAttribute('aria-pressed', 'true');
    comboState = { search: '', results: [] };
    view.rerender(<Harness />);
    await waitFor(() => expect(screen.getByTestId('scope-chip-all')).toHaveAttribute('aria-pressed', 'true'));
  });
});

// Item 2 of the 2026-12-02 report: an everything search shows each source's
// results as they arrive, with a quiet line while others are still answering.
describe('SearchMode partial results', () => {
  it('renders the Plex answer while slower sources are still pending', async () => {
    comboState = { search: 'donald', results: [{ id: 'plex:656443', title: "Donald's Snow Fight", type: 'movie', thumbnail: null }] };
    comboExtra = { isSearching: true, pendingSources: ['abs', 'files', 'singalong'] };
    render(<Harness />);
    expect(await screen.findByTestId('search-mode-result-plex:656443')).toBeInTheDocument();
    expect(screen.queryByTestId('search-mode-loading')).toBeNull();
    expect(screen.getByTestId('stream-status-line')).toHaveTextContent('3 sources still answering');
  });
});
