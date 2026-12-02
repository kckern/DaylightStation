// frontend/src/modules/Media/search/MediaContentSearch.test.jsx
// The dock's transient content picker: a selection is handed to
// useContentDispatch and the destination it chose is logged.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

// Mutable holders — factories close over these but only read at render time.
const dispatch = vi.fn();
const dispatchLeafVerb = vi.fn();
const playContainerAsQueue = vi.fn();
const addContainerToQueue = vi.fn();
const { info } = vi.hoisted(() => ({ info: vi.fn() }));

vi.mock("./useContentDispatch.js", () => ({
  useContentDispatch: () => ({ dispatch, dispatchLeafVerb, playContainerAsQueue, addContainerToQueue }),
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

const notificationsShow = vi.fn();
vi.mock('@mantine/notifications', () => ({
  notifications: { show: (...a) => notificationsShow(...a) },
}));

// Mutable so a test can point currentScope/currentScopeKey at a narrowed
// scope to check the D5 fallback wiring (scopes[0] is always the catalog-wide
// "All" entry by convention — see SearchProvider.jsx).
let searchContext = {
  scopes: [{ key: 'all', label: 'All', params: '' }],
  currentScopeKey: 'all',
  currentScope: { key: 'all', label: 'All', params: '' },
  scopeError: null,
  setScopeKey: vi.fn(),
  resetScope: vi.fn(),
};

vi.mock("./useSearchContext.js", () => ({
  useSearchContext: () => searchContext,
}));

vi.mock("../cast/DestinationLine.jsx", () => ({
  DestinationLine: ({ surface }) => <div data-testid="destination-line" data-surface={surface} />,
}));

// Stand-in for the real combobox: buttons that fire the same onChange/
// onPlayAll/onMore contracts the real ContentCombobox uses (Task 14 wires
// these through to ResultRowActions — that wiring itself is covered by
// ContentCombobox.test.jsx; this suite only proves MediaContentSearch hands
// off the right callbacks). Captures the props MediaContentSearch threads in
// (fallbackSearchParams/scopeKey/scopeLabel — Task 11 fix round) so tests
// can assert on them directly.
let comboboxProps;
vi.mock("../../../../../__capabilities/content-catalog/browser/picker.mjs", () => ({
  ContentCombobox: (props) => {
    comboboxProps = props;
    const leaf = { id: 'plex:685088', title: 'Episode 3', type: 'episode' };
    const container = { id: 'plex:663508', title: 'Tuttle Twins', type: 'show' };
    return (
      <>
        <Button bare data-testid="pick-episode" onClick={() => props.onChange(leaf.id, leaf)}>pick</Button>
        <Button bare data-testid="pick-container" onClick={() => props.onChange(container.id, container)}>pick container</Button>
        <Button bare data-testid="play-all-container" onClick={() => props.onPlayAll?.(container)}>play all</Button>
        <Button bare data-testid="more-play-next" onClick={() => props.onMore?.('playNext', leaf)}>play next</Button>
        <Button bare data-testid="more-play-now" onClick={() => props.onMore?.('playNow', leaf)}>play now</Button>
        <Button bare data-testid="more-add" onClick={() => props.onMore?.('add', leaf)}>add</Button>
        <Button bare data-testid="more-detail" onClick={() => { globalThis.__lastMoreReturn = props.onMore?.('detail', leaf); }}>open detail</Button>
        <Button bare data-testid="close-search" onClick={() => props.onClose?.('escape')}>close</Button>
        {/* The combobox's own Tab: it closes the search and focus moves on. */}
        <input
          data-testid="mock-search-input"
          onKeyDown={(e) => { if (e.key === 'Tab') props.onClose?.('tab'); }}
        />
        <div role="menu" data-testid="mock-more-menu"><Button bare role="menuitem" data-testid="mock-menu-item">Play next</Button></div>
      </>
    );
  },
}));

vi.mock("../../../../../frontend/src/lib/logging/Logger.js", () => {
  const logger = { info, debug: () => {}, warn: () => {}, error: () => {}, sampled: () => {} };
  logger.child = () => logger;
  const getLogger = () => logger;
  return { default: getLogger, getLogger };
});

// ── A pasted link's card (link/useLinkResult.js has its own suite) ──
let linkResult = { item: null, rowLabels: null, onAction: () => false, playPrimary: () => {} };
const linkWords = vi.fn();
vi.mock("./link/useLinkResult.js", () => ({
  useLinkResult: (words) => { linkWords(words); return linkResult; },
  isLinkItem: (item) => String(item?.id ?? '').startsWith('share-link:'),
}));

import { MediaContentSearch } from "./MediaContentSearch.jsx";
import { Button } from '@/lib/ui/Button.jsx';
import { MantineProvider } from '@mantine/core';
import { CastTargetProvider, CAST_TARGET_KEY } from "../cast/CastTargetProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { resetHabitsStoreForTests } from "../habits/mediaHabits.js";
import { DestinationInteractionContext } from "../cast/destinationInteraction.js";

const office = { id: 'office-tv', type: 'linux-pc', name: 'Office Screen', content_control: { provider: 'ws' } };
const livingRoom = { id: 'livingroom-tv', type: 'shield-tv', name: 'Living Room TV', content_control: { provider: 'fully-kiosk' } };
function fleet(devices = [office, livingRoom]) {
  return { devices, loading: false, error: null, refresh: vi.fn(), identity: { clientId: 'me', deviceId: 'browser:me' } };
}
function withAim(ui, devices) {
  return (
    <MantineProvider>
      <FleetContext.Provider value={fleet(devices)}>
        <CastTargetProvider>{ui}</CastTargetProvider>
      </FleetContext.Provider>
    </MantineProvider>
  );
}

beforeEach(() => {
  dispatch.mockReset();
  dispatchLeafVerb.mockReset();
  playContainerAsQueue.mockReset();
  addContainerToQueue.mockReset();
  info.mockReset();
  queuePlayNow.mockReset();
  queuePlayNext.mockReset();
  queueAddUpNext.mockReset();
  queueAdd.mockReset();
  navPush.mockReset();
  notificationsShow.mockReset();
  comboboxProps = undefined;
  linkResult = { item: null, rowLabels: null, onAction: () => false, playPrimary: () => {} };
  searchContext = {
    scopes: [{ key: 'all', label: 'All', params: '' }],
    currentScopeKey: 'all',
    currentScope: { key: 'all', label: 'All', params: '' },
    scopeError: null,
    setScopeKey: vi.fn(),
    resetScope: vi.fn(),
  };
});

describe('MediaContentSearch', () => {
  it('leaves the destination to the header control (one control, not a copy beside the field)', () => {
    render(<MediaContentSearch />);

    expect(screen.queryByTestId('destination-line')).toBeNull();
    expect(screen.getByTestId('scope-chips')).toBeInTheDocument();
  });

  it('logs the destination a selection was routed to', () => {
    dispatch.mockReturnValue('cast');
    render(<MediaContentSearch />);
    fireEvent.click(screen.getByTestId('pick-episode'));

    expect(dispatch).toHaveBeenCalledWith(
      'plex:685088',
      { id: 'plex:685088', title: 'Episode 3', type: 'episode' },
      { from: 'search', via: 'tap' }
    );
    expect(info).toHaveBeenCalledWith('dispatch', {
      contentId: 'plex:685088',
      route: 'cast',
    });
  });

  it('records a local route distinctly from a cast', () => {
    dispatch.mockReturnValue('local');
    render(<MediaContentSearch />);
    fireEvent.click(screen.getByTestId('pick-episode'));

    expect(info).toHaveBeenCalledWith('dispatch', {
      contentId: 'plex:685088',
      route: 'local',
    });
  });

  // ── Task 11 fix round: D5 wiring — previously this was dead code because
  // nothing passed fallbackSearchParams anywhere. ──

  it('D5: passes scopes[0] (the catalog-wide "All" scope) as fallbackSearchParams to ContentCombobox', () => {
    searchContext = {
      scopes: [
        { key: 'all', label: 'All', params: '' },
        { key: 'music-ambient', label: 'Ambient', params: 'source=plex&plex.libraryId=9' },
      ],
      currentScopeKey: 'music-ambient',
      currentScope: { key: 'music-ambient', label: 'Ambient', params: 'source=plex&plex.libraryId=9' },
      scopeError: null,
      setScopeKey: vi.fn(),
    };
    render(<MediaContentSearch />);

    expect(comboboxProps.searchParams).toBe('source=plex&plex.libraryId=9'); // the narrowed scope
    expect(comboboxProps.fallbackSearchParams).toBe(''); // scopes[0]'s params — catalog-wide
    expect(comboboxProps.scopeKey).toBe('music-ambient');
    expect(comboboxProps.scopeLabel).toBe('Ambient');
  });

  // 2026-12-02: a scope that finds nothing looks everywhere else in the
  // background and names where the matches are; the box names the scope; the
  // words in the box are reported so emptying it returns the scope to All.
  it('cross-scope: asks for the background lookup, names scopes, and titles the section', () => {
    const noteSearchWords = vi.fn();
    searchContext = {
      scopes: [
        { key: 'all', label: 'All', params: 'take=50' },
        { key: 'music', label: 'Music', params: 'source=plex&plex.libraryId=5' },
        { key: 'video-movies', label: 'Movies', params: 'source=plex&plex.libraryId=6,12' },
      ],
      currentScopeKey: 'music',
      currentScope: { key: 'music', label: 'Music', params: 'source=plex&plex.libraryId=5' },
      scopeError: null,
      setScopeKey: vi.fn(),
      noteSearchWords,
    };
    render(<MediaContentSearch />);

    expect(comboboxProps.crossScopeOnEmpty).toBe(true);
    const film = { id: 'plex:656443', source: 'plex', metadata: { librarySectionID: 6 } };
    const groups = comboboxProps.describeCrossScope([film]);
    expect(groups).toEqual([{ key: 'video-movies', label: 'Movies', count: 1 }]);
    expect(comboboxProps.crossScopeTitle({ groups, scopedCount: 0, from: 'Music' })).toBe('Not in Music — found in Movies');
    expect(comboboxProps.placeholder).toBe('Search Music…');
    comboboxProps.onSearchTextChange('');
    expect(noteSearchWords).toHaveBeenCalledWith('');
  });

  it('cross-scope rows: editions collapse, no link card, and the list on screen is left alone', () => {
    linkResult = { ...linkResult, item: { id: 'share-link:abc', title: 'A link' } };
    searchContext = {
      scopes: [{ key: 'all', label: 'All', params: 'take=50' }, { key: 'music', label: 'Music', params: 'source=plex&plex.libraryId=5' }],
      currentScopeKey: 'music',
      currentScope: { key: 'music', label: 'Music', params: 'source=plex&plex.libraryId=5' },
      scopeError: null,
      setScopeKey: vi.fn(),
    };
    render(<MediaContentSearch />);
    // The box holds the words, so the link card would lead the main list.
    fireEvent.input(screen.getByTestId('mock-search-input'), { target: { value: 'persuasion' } });
    const editions = [
      { id: 'plex:1', title: 'Persuasion', type: 'movie', year: 1995 },
      { id: 'plex:2', title: 'Persuasion', type: 'movie', year: 1995 },
    ];
    expect(comboboxProps.transformResults(editions, { query: 'persuasion', searching: false, crossScope: true }).map((r) => r.id))
      .toEqual(['plex:1']);
  });

  it('the box reads "Search media…" in the catalog-wide scope', () => {
    searchContext = {
      scopes: [{ key: 'all', label: 'All', params: '' }],
      currentScopeKey: 'all',
      currentScope: { key: 'all', label: 'All', params: '' },
      scopeError: null,
      setScopeKey: vi.fn(),
    };
    render(<MediaContentSearch />);
    expect(comboboxProps.placeholder).toBe('Search media…');
  });

  it('D5: falls back to an empty-string fallbackSearchParams when scopes[0] carries no params key', () => {
    searchContext = {
      scopes: [{ key: 'all', label: 'All' }], // no `params` key at all
      currentScopeKey: 'all',
      currentScope: { key: 'all', label: 'All' },
      scopeError: null,
      setScopeKey: vi.fn(),
    };
    render(<MediaContentSearch />);

    expect(comboboxProps.fallbackSearchParams).toBe('');
  });

  it('keeps the desktop scope when the search closes (the kept query keeps its scope)', () => {
    const resetScope = vi.fn();
    searchContext = {
      scopes: [{ key: 'all', label: 'All', params: '' }, { key: 'video', label: 'Video', params: 'mediaType=video' }],
      currentScopeKey: 'video',
      currentScope: { key: 'video', label: 'Video', params: 'mediaType=video' },
      scopeError: null,
      setScopeKey: vi.fn(),
      resetScope,
    };
    render(<MediaContentSearch />);

    fireEvent.click(screen.getByTestId('close-search'));
    expect(resetScope).not.toHaveBeenCalled();
  });

  // ── Task 14 (spec D6): the desktop half of the same tap grammar — a
  // container tap still routes through dispatch() (browse, per the hook's
  // own tests); what's new here is the ▶/⋯ verbs MediaContentSearch now
  // hands to ContentCombobox. ──
  describe('tap grammar (Task 14)', () => {
    it('a container tap routes through dispatch(), not playContainerAsQueue', () => {
      dispatch.mockReturnValue('browse');
      render(<MediaContentSearch />);
      fireEvent.click(screen.getByTestId('pick-container'));

      expect(dispatch).toHaveBeenCalledWith('plex:663508', expect.objectContaining({ id: 'plex:663508' }), { from: 'search', via: 'tap' });
      expect(playContainerAsQueue).not.toHaveBeenCalled();
    });

    it('▶ calls playContainerAsQueue; its local outcome is reported by the outcome system, not a toast', () => {
      playContainerAsQueue.mockReturnValue('local');
      render(<MediaContentSearch />);
      fireEvent.click(screen.getByTestId('play-all-container'));

      expect(playContainerAsQueue).toHaveBeenCalledWith('plex:663508', expect.objectContaining({ id: 'plex:663508' }), expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) }));
      expect(notificationsShow).not.toHaveBeenCalled();
    });

    it('▶ does not toast on a cast route (its dispatch outcome reports it)', () => {
      playContainerAsQueue.mockReturnValue('cast');
      render(<MediaContentSearch />);
      fireEvent.click(screen.getByTestId('play-all-container'));

      expect(notificationsShow).not.toHaveBeenCalled();
    });

    it('⋯ Play Next follows the displayed destination', () => {
      render(<MediaContentSearch />);
      fireEvent.click(screen.getByTestId('more-play-next'));

      expect(dispatchLeafVerb).toHaveBeenCalledWith('playNext', 'plex:685088', expect.objectContaining({ id: 'plex:685088' }), expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) }));
    });

    it('⋯ Play Now routes the leaf through the current aim instead of a local applier', () => {
      dispatchLeafVerb.mockReturnValue('cast');
      render(<MediaContentSearch />);
      fireEvent.click(screen.getByTestId('more-play-now'));

      expect(dispatchLeafVerb).toHaveBeenCalledWith(
        'playNow', 'plex:685088', { id: 'plex:685088', title: 'Episode 3', type: 'episode' }, expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) })
      );
      expect(queuePlayNow).not.toHaveBeenCalled();
    });

    it('⋯ Add dispatches the leaf to an aimed target instead of mutating the local queue', () => {
      dispatchLeafVerb.mockReturnValue('cast');
      render(<MediaContentSearch />);
      fireEvent.click(screen.getByTestId('more-add'));

      expect(dispatchLeafVerb).toHaveBeenCalledWith(
        'add', 'plex:685088',
        { id: 'plex:685088', title: 'Episode 3', type: 'episode' }, expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) })
      );
      expect(queueAdd).not.toHaveBeenCalled();
    });

    it('⋯ Add retains the existing local append route when no target is aimed', () => {
      dispatchLeafVerb.mockReturnValue('local');
      render(<MediaContentSearch />);
      fireEvent.click(screen.getByTestId('more-add'));

      expect(dispatchLeafVerb).toHaveBeenCalledWith('add', 'plex:685088', expect.objectContaining({ id: 'plex:685088' }), expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }) }));
      expect(queueAdd).not.toHaveBeenCalled();
      expect(queuePlayNow).not.toHaveBeenCalled();
    });

    it('⋯ Open detail pushes the detail view from search (Back returns), touching no queue applier', () => {
      render(<MediaContentSearch />);
      fireEvent.click(screen.getByTestId('more-detail'));

      expect(navPush).toHaveBeenCalledWith('detail', { contentId: 'plex:685088', from: 'search' });
      // …and asks the picker to close (its words are kept), like a select.
      expect(globalThis.__lastMoreReturn).toBe('close');
      expect(queuePlayNow).not.toHaveBeenCalled();
    });
  });

  // ── Where ▶ plays is not part of the box (owner ruling 2026-12-01) ──
  describe('the destination is beside the box, not in it', () => {
    beforeEach(() => {
      localStorage.clear();
      resetHabitsStoreForTests();
      localStorage.setItem(CAST_TARGET_KEY, JSON.stringify({ mode: 'transfer', targetIds: ['office-tv'] }));
    });

    it('the box carries no destination control', () => {
      render(withAim(<MediaContentSearch />));
      expect(screen.queryByTestId('search-destination-chip')).toBeNull();
    });

    it('Tab moves focus out of the search box (not captured, nothing changes)', () => {
      render(withAim(<MediaContentSearch />));
      const input = screen.getByTestId('mock-search-input');
      fireEvent.change(input, { target: { value: 'termin' } });
      expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(true);
      expect(info).not.toHaveBeenCalledWith('search.destination-cycled', expect.anything());
    });

    it('Alt+↓ in the box opens the dock\'s destination list (not a move through the results)', () => {
      const openList = vi.fn();
      render(withAim(
        <DestinationInteractionContext.Provider value={{ active: false, setActive: () => {}, openList }}>
          <MediaContentSearch />
        </DestinationInteractionContext.Provider>,
      ));
      const input = screen.getByTestId('mock-search-input');
      let notPrevented;
      act(() => { notPrevented = fireEvent.keyDown(input, { key: 'ArrowDown', altKey: true }); });
      expect(notPrevented).toBe(false);
      expect(openList).toHaveBeenCalledTimes(1);
      // A plain ↓ is still the results' own key.
      expect(fireEvent.keyDown(input, { key: 'ArrowDown' })).toBe(true);
      expect(openList).toHaveBeenCalledTimes(1);
    });

    it('while the dock\'s destination list is in use the search stays open', () => {
      render(withAim(
        <DestinationInteractionContext.Provider value={{ active: true, setActive: () => {}, openList: () => {} }}>
          <MediaContentSearch />
        </DestinationInteractionContext.Provider>,
      ));
      expect(comboboxProps.destinationInteractionActive).toBe(true);
    });

    it('a row ▶ is an icon named for where it plays, with the destination list on a right-click', () => {
      render(withAim(<MediaContentSearch />));
      const labels = comboboxProps.resultRowLabels({ id: 'plex:685088', title: 'Episode 3', type: 'episode' });
      expect(labels.playIconOnly).toBe(true);
      expect(labels.playTitle).toBe('Play Episode 3 on Office Screen');
      expect(typeof labels.wrapPlay).toBe('function');
    });

    it('a pick from a row ▶\'s list plays that row there, once', () => {
      render(withAim(<MediaContentSearch />));
      const leaf = { id: 'plex:685088', title: 'Episode 3', type: 'episode' };
      const labels = comboboxProps.resultRowLabels(leaf);
      render(withAim(labels.wrapPlay(<button type="button" data-testid="row-play" onClick={() => comboboxProps.onPlayAll(leaf)}>▶</button>)));
      act(() => { fireEvent.contextMenu(screen.getByTestId('row-play')); });
      act(() => { fireEvent.click(screen.getByTestId('row-dest-list-row-livingroom-tv')); });
      expect(dispatchLeafVerb).toHaveBeenCalledWith('playNow', 'plex:685088', leaf,
        expect.objectContaining({ entry: expect.objectContaining({ point: 'search' }), targetIds: ['livingroom-tv'] }));
    });
  });
});


describe('MediaContentSearch: a pasted video link', () => {
  const URL = 'https://youtu.be/jNQXAC9IVRw';
  const item = { id: `share-link:${URL}`, title: 'Me at the zoo', mediaType: 'video', itemType: 'leaf' };
  const labels = { play: 'Office Screen', playElsewhere: true, menu: [{ kind: 'linkPlayOn:office-tv', label: 'Play on Office Screen' }] };

  it('the box\'s words reach the link lookup; its card leads the results only for those words', () => {
    const playPrimary = vi.fn();
    const onAction = vi.fn(() => true);
    linkResult = { item, rowLabels: labels, playPrimary, onAction };
    render(withAim(<MediaContentSearch />));
    fireEvent.input(screen.getByTestId('mock-search-input'), { target: { value: URL } });
    expect(linkWords).toHaveBeenLastCalledWith(URL);
    const found = [{ id: 'plex:1', title: 'Zoo Day', type: 'movie' }];
    expect(comboboxProps.transformResults(found, { query: URL }).map((r) => r.id)).toEqual([item.id, 'plex:1']);
    expect(comboboxProps.transformResults(found, { query: 'zoo' }).map((r) => r.id)).toEqual(['plex:1']);
    expect(comboboxProps.resultRowLabels(item)).toBe(labels);
    // ▶ and ⋯ play it on a screen; a tap on the card dispatches nothing.
    comboboxProps.onPlayAll(item);
    expect(playPrimary).toHaveBeenCalledTimes(1);
    comboboxProps.onAction({ kind: 'linkPlayOn:office-tv', item });
    expect(onAction).toHaveBeenCalledWith('linkPlayOn:office-tv');
    comboboxProps.onChange(item.id, item);
    expect(dispatch).not.toHaveBeenCalled();
    expect(dispatchLeafVerb).not.toHaveBeenCalled();
  });
});
