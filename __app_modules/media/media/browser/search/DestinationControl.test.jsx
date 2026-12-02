// The header's destination control (owner ruling 2026-12-01): "Plays on
// <screen>" beside the search box. A press always opens the destination list
// and never changes where things play by itself; a choice is a pick from the
// list. A screen that leaves the fleet never shows as a raw id.
import React, { useRef } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { CastTargetProvider, CastTargetContext, CAST_TARGET_KEY } from "../cast/CastTargetProvider.jsx";
import { useCastTarget } from "../cast/useCastTarget.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { habitsStore, resetHabitsStoreForTests } from "../habits/mediaHabits.js";
import mediaLog from "../logging/mediaLog.js";
import { usePlayDestination } from "../habits/usePlayDestination.js";
import { DestinationControl, describeDestination } from "./DestinationControl.jsx";

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (target, key) => (target[key] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

const office = { id: 'office-tv', type: 'linux-pc', name: 'Office Screen', content_control: { provider: 'ws' } };
const livingRoom = { id: 'livingroom-tv', type: 'shield-tv', name: 'Living Room TV', content_control: { provider: 'fully-kiosk' } };
const DEVICES = [livingRoom, office];

function fleetValue({ devices = DEVICES, loading = false, error = null } = {}) {
  return { devices, loading, error, refresh: vi.fn(), identity: { clientId: 'me', deviceId: 'browser:me' } };
}

function AimProbe() {
  const { targetIds, here } = useCastTarget();
  return <span data-testid="aim-probe">{here ? 'here' : targetIds.join(',')}</span>;
}

// What a film row's ▶ would do and say — the control must name the same place.
const FILM = { id: 'plex:1', type: 'movie' };
function FilmPlayProbe() {
  const { destinationFor, labelsFor } = usePlayDestination();
  const d = destinationFor(FILM);
  return (
    <>
      <span data-testid="film-source">{d.source}</span>
      <span data-testid="film-label">{labelsFor(FILM).short}</span>
    </>
  );
}

function SearchBox({ compact = false }) {
  const inputRef = useRef(null);
  return (
    <>
      <input ref={inputRef} data-testid="search-input" />
      <DestinationControl compact={compact} />
    </>
  );
}

function tree(fleet = fleetValue(), { compact = false } = {}) {
  return (
    <MantineProvider>
      <FleetContext.Provider value={fleet}>
        <CastTargetProvider>
          <SearchBox compact={compact} />
          <AimProbe />
          <FilmPlayProbe />
        </CastTargetProvider>
      </FleetContext.Provider>
    </MantineProvider>
  );
}

const control = () => screen.getByTestId('search-destination-chip');
const list = () => screen.queryByTestId('dest-list');
const aimAt = (ids, extra = {}) => localStorage.setItem(CAST_TARGET_KEY, JSON.stringify({ mode: 'transfer', targetIds: ids, ...extra }));

beforeEach(() => {
  localStorage.clear();
  resetHabitsStoreForTests();
  vi.clearAllMocks();
});

describe('DestinationControl', () => {
  it('a browser with nothing stored starts on This device', () => {
    render(tree());
    expect(control()).toHaveTextContent('Plays on This device');
    expect(screen.getByTestId('aim-probe')).toHaveTextContent('here');
    expect(screen.getByTestId('film-source')).toHaveTextContent('here');
  });

  it('names an aimed screen as a statement, with its accessible name whole', () => {
    aimAt(['office-tv']);
    render(tree());
    expect(control()).toHaveTextContent('Plays on Office Screen');
    expect(control()).toHaveAccessibleName('Plays on Office Screen. Change where things play');
    expect(screen.getByTestId('search-destination-announcement')).toHaveTextContent('Plays on Office Screen');
  });

  it('a press opens the list and does not change where things play', () => {
    aimAt(['office-tv']);
    render(tree());
    expect(list()).toBeNull();
    act(() => { fireEvent.click(control()); });
    expect(list()).not.toBeNull();
    expect(control()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('aim-probe')).toHaveTextContent('office-tv');
    expect(control()).toHaveTextContent('Plays on Office Screen');
    expect(mediaLog.destListOpened).toHaveBeenCalledWith(expect.objectContaining({ current: 'office-tv', via: 'header', oneOff: false }));
    expect(mediaLog.destListPicked).not.toHaveBeenCalled();
    // A second press closes it, still without a change.
    act(() => { fireEvent.click(control()); });
    expect(list()).toBeNull();
    expect(screen.getByTestId('aim-probe')).toHaveTextContent('office-tv');
  });

  it('ArrowDown on the control opens the list', () => {
    render(tree());
    act(() => { fireEvent.keyDown(control(), { key: 'ArrowDown' }); });
    expect(list()).not.toBeNull();
  });

  it('a pick from the list changes the destination once and logs {from, to, via}', () => {
    render(tree());
    act(() => { fireEvent.click(control()); });
    act(() => { fireEvent.click(screen.getByTestId('dest-list-row-office-tv')); });
    expect(screen.getByTestId('aim-probe')).toHaveTextContent('office-tv');
    expect(control()).toHaveTextContent('Plays on Office Screen');
    expect(mediaLog.destListPicked).toHaveBeenCalledTimes(1);
    expect(mediaLog.destListPicked).toHaveBeenCalledWith(expect.objectContaining({ from: 'local', to: 'office-tv', via: 'header', oneOff: false }));
    expect(list()).toBeNull();
    expect(JSON.parse(localStorage.getItem(CAST_TARGET_KEY))).toEqual({ mode: 'transfer', targetIds: ['office-tv'], here: false });
  });

  it('Tab on the control is not captured', () => {
    render(tree());
    const tab = fireEvent.keyDown(control(), { key: 'Tab' });
    expect(tab).toBe(true); // not default-prevented: focus moves on
    expect(list()).toBeNull();
  });

  // Nothing chosen is no longer stored (an old record reads as This device),
  // but the state still exists in memory: it reads as what ▶ would do.
  const unaimedTree = (compact = false) => (
    <MantineProvider>
      <FleetContext.Provider value={fleetValue()}>
        <CastTargetContext.Provider value={{ targetIds: [], here: false, mode: 'transfer', setTargets: vi.fn() }}>
          <DestinationControl compact={compact} />
          <FilmPlayProbe />
        </CastTargetContext.Provider>
      </FleetContext.Provider>
    </MantineProvider>
  );

  it('nothing chosen, nothing learned: it asks, and a film ▶ asks too', () => {
    render(unaimedTree());
    expect(control()).toHaveTextContent('Choose where to play');
    expect(screen.getByTestId('film-source')).toHaveTextContent('ask');
  });

  it('nothing chosen, a learned film screen: it names it, and that is where a film ▶ goes', () => {
    habitsStore().recordScreen('video', ['office-tv']);
    render(unaimedTree());
    expect(control()).toHaveTextContent('Plays on Office Screen');
    expect(screen.getByTestId('film-source')).toHaveTextContent('learned');
    expect(screen.getByTestId('film-label')).toHaveTextContent('Office Screen');
  });

  it('a press does not take focus from the search field', () => {
    render(tree());
    const down = fireEvent.mouseDown(control());
    expect(down).toBe(false);
  });

  it('a screen that leaves the fleet falls back, never its id, and the aim is let go', () => {
    aimAt(['livingroom-tv']);
    const { rerender } = render(tree());
    expect(control()).toHaveTextContent('Plays on Living Room TV');
    rerender(tree(fleetValue({ devices: [office] })));
    expect(control().textContent).not.toMatch(/livingroom/);
    expect(screen.getByTestId('aim-probe')).toHaveTextContent('here');
    expect(control()).toHaveTextContent('Plays on This device');
    expect(mediaLog.searchDestinationStale).toHaveBeenCalledWith({ targetIds: ['livingroom-tv'] });
  });

  it('keeps a remembered aim while the fleet is still loading, named neutrally', () => {
    aimAt(['office-tv']);
    const { rerender } = render(tree(fleetValue({ devices: [], loading: true })));
    expect(control()).toHaveTextContent('Plays on Screen');
    expect(control().textContent).not.toMatch(/office-tv/);
    act(() => { rerender(tree(fleetValue())); });
    expect(control()).toHaveTextContent('Plays on Office Screen');
  });

  it('compact (the phone): the name only, and the ask reads short', () => {
    render(unaimedTree(true));
    expect(control().textContent).toBe('Choose');
    expect(control()).toHaveAccessibleName('Choose where to play. Choose where things play');
  });

  it('compact keeps a device name as it is', () => {
    aimAt(['office-tv']);
    render(tree(fleetValue(), { compact: true }));
    expect(control().textContent).toBe('Office Screen');
  });

  it('names a several-screen aim by its screens', () => {
    aimAt(['office-tv', 'livingroom-tv']);
    render(tree());
    expect(control()).toHaveTextContent('Plays on Office Screen + Living Room TV');
  });

  it('hands its button to the shell control ref', () => {
    const controlRef = React.createRef();
    render(
      <MantineProvider>
        <FleetContext.Provider value={fleetValue()}>
          <CastTargetProvider><DestinationControl controlRef={controlRef} /></CastTargetProvider>
        </FleetContext.Provider>
      </MantineProvider>,
    );
    expect(controlRef.current).toBe(control());
  });

  it('renders nothing outside an aim provider', () => {
    render(<MantineProvider><DestinationControl /></MantineProvider>);
    expect(screen.queryByTestId('search-destination-chip')).toBeNull();
  });
});

describe('describeDestination (pure)', () => {
  it('an errored or loading fleet is not an answer: the aim is named, not stale', () => {
    const d = describeDestination({ targetIds: ['gone'], devices: [office], settled: false });
    expect(d).toMatchObject({ source: 'aim', label: 'Screen', stale: false });
    expect(describeDestination({ targetIds: ['a', 'b'], devices: [], settled: false }).label).toBe('2 screens');
  });

  it('a settled fleet without the aimed screen reads as stale', () => {
    expect(describeDestination({ targetIds: ['gone'], devices: [office], settled: true, usual: { source: 'here' } }))
      .toMatchObject({ source: 'here', stale: true });
  });
});
