import React, { useLayoutEffect } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { CastTargetProvider, CAST_TARGET_KEY } from "./CastTargetProvider.jsx";
import { useCastTarget } from "./useCastTarget.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { usePlayDestination } from "../habits/usePlayDestination.js";

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (target, key) => (target[key] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

function Probe() {
  const { mode, targetIds, here, setMode, toggleTarget, clearTargets, setTargets } = useCastTarget();
  return (
    <div>
      <span data-testid="mode">{mode}</span>
      <span data-testid="here">{here ? 'here' : 'unaimed'}</span>
      <button data-testid="set-here" onClick={() => setTargets([], { here: true })}>here</button>
      <span data-testid="targets">{targetIds.join(',')}</span>
      <button data-testid="set-fork" onClick={() => setMode('fork')}>fork</button>
      <button data-testid="toggle-lr" onClick={() => toggleTarget('lr')}>lr</button>
      <button data-testid="toggle-ot" onClick={() => toggleTarget('ot')}>ot</button>
      <button data-testid="clear" onClick={clearTargets}>clear</button>
      <button data-testid="set-two" onClick={() => setTargets(['a', 'b'])}>two</button>
    </div>
  );
}

function InitialProbe({ onInitial }) {
  const { mode, targetIds } = useCastTarget();
  useLayoutEffect(() => onInitial({ mode, targetIds }), [mode, targetIds, onInitial]);
  return null;
}

import mediaLogStub from "../logging/mediaLog.js";

describe('CastTargetProvider', () => {
  beforeEach(() => { localStorage.clear(); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('a browser with nothing stored starts on This device', () => {
    render(<CastTargetProvider><Probe /></CastTargetProvider>);
    expect(screen.getByTestId('mode')).toHaveTextContent('transfer');
    expect(screen.getByTestId('targets')).toHaveTextContent('');
    expect(screen.getByTestId('here')).toHaveTextContent('here');
  });

  it('toggleTarget adds and removes ids; multi-select is ad-hoc', () => {
    render(<CastTargetProvider><Probe /></CastTargetProvider>);
    act(() => { screen.getByTestId('toggle-lr').click(); });
    act(() => { screen.getByTestId('toggle-ot').click(); });
    expect(screen.getByTestId('targets')).toHaveTextContent('lr,ot');
    act(() => { screen.getByTestId('toggle-lr').click(); });
    expect(screen.getByTestId('targets')).toHaveTextContent('ot');
  });

  it('setMode switches transfer ↔ fork; invalid ignored', () => {
    render(<CastTargetProvider><Probe /></CastTargetProvider>);
    act(() => { screen.getByTestId('set-fork').click(); });
    expect(screen.getByTestId('mode')).toHaveTextContent('fork');
  });

  it('persists mode + targets and restores on mount', () => {
    const { unmount } = render(<CastTargetProvider><Probe /></CastTargetProvider>);
    act(() => { screen.getByTestId('toggle-lr').click(); });
    act(() => { screen.getByTestId('set-fork').click(); });
    expect(localStorage.getItem(CAST_TARGET_KEY)).toContain('fork');
    unmount();

    render(<CastTargetProvider><Probe /></CastTargetProvider>);
    expect(screen.getByTestId('mode')).toHaveTextContent('fork');
    expect(screen.getByTestId('targets')).toHaveTextContent('lr');
  });

  it('setTargets replaces the set (the list that picked it logs the change)', () => {
    render(<CastTargetProvider><Probe /></CastTargetProvider>);
    act(() => { screen.getByTestId('toggle-lr').click(); });
    act(() => { screen.getByTestId('set-two').click(); });
    expect(screen.getByTestId('targets')).toHaveTextContent('a,b');
    expect(JSON.parse(localStorage.getItem(CAST_TARGET_KEY))).toEqual({ mode: 'transfer', targetIds: ['a', 'b'], here: false });
  });

  it('an old record that aimed nowhere is read as This device, once', () => {
    localStorage.setItem(CAST_TARGET_KEY, JSON.stringify({ mode: 'transfer', targetIds: [], here: false }));
    const { unmount } = render(<CastTargetProvider><Probe /></CastTargetProvider>);
    expect(screen.getByTestId('here')).toHaveTextContent('here');
    expect(mediaLogStub.aimRestored).toHaveBeenCalledWith(expect.objectContaining({ migrated: true }));
    expect(JSON.parse(localStorage.getItem(CAST_TARGET_KEY))).toEqual({ mode: 'transfer', targetIds: [], here: true });
    unmount();
    mediaLogStub.aimRestored.mockClear();
    render(<CastTargetProvider><Probe /></CastTargetProvider>);
    expect(mediaLogStub.aimRestored).toHaveBeenCalledWith(expect.objectContaining({ migrated: false }));
  });

  it('This device is a persisted choice; aiming at a screen ends it; Start fresh returns to it', () => {
    const { unmount } = render(<CastTargetProvider><Probe /></CastTargetProvider>);
    act(() => { screen.getByTestId('set-two').click(); });
    expect(screen.getByTestId('here')).toHaveTextContent('unaimed');
    act(() => { screen.getByTestId('set-here').click(); });
    expect(screen.getByTestId('here')).toHaveTextContent('here');
    unmount();
    const second = render(<CastTargetProvider><Probe /></CastTargetProvider>);
    expect(screen.getByTestId('here')).toHaveTextContent('here');
    act(() => { screen.getByTestId('set-two').click(); });
    act(() => { screen.getByTestId('clear').click(); });
    expect(screen.getByTestId('here')).toHaveTextContent('here');
    second.unmount();
  });

  it('clearTargets empties the array', () => {
    render(<CastTargetProvider><Probe /></CastTargetProvider>);
    act(() => { screen.getByTestId('toggle-lr').click(); });
    act(() => { screen.getByTestId('clear').click(); });
    expect(screen.getByTestId('targets')).toHaveTextContent('');
  });

  it('restores an aim set three hours ago (sticky, no idle expiry)', () => {
    const now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    localStorage.setItem(CAST_TARGET_KEY, JSON.stringify({
      mode: 'fork', targetIds: ['office'], activityAt: now - (3 * 60 * 60 * 1000),
    }));
    const onInitial = vi.fn();

    render(<CastTargetProvider><InitialProbe onInitial={onInitial} /></CastTargetProvider>);

    expect(onInitial.mock.calls[0]).toEqual([{ mode: 'fork', targetIds: ['office'] }]);
  });

  it('a restored aim at another app\'s screen is let go, and the destination is This device', () => {
    localStorage.setItem(CAST_TARGET_KEY, JSON.stringify({ mode: 'transfer', targetIds: ['piano-tablet'] }));
    // The roster has not arrived: the app-screen list alone decides.
    const fleet = { devices: [], appScreens: new Map([['piano-tablet', 'piano']]), appScreensStatus: 'loaded' };
    render(<FleetContext.Provider value={fleet}><CastTargetProvider><Probe /></CastTargetProvider></FleetContext.Provider>);
    expect(screen.getByTestId('targets')).toHaveTextContent('');
    expect(screen.getByTestId('here')).toHaveTextContent('here');
    expect(mediaLogStub.aimAppScreenReleased).toHaveBeenCalledWith({ targetIds: ['piano-tablet'], kept: [] });
  });

  it('until the app-screen list answers, a restored aim is unconfirmed and ▶ asks instead of sending', () => {
    localStorage.setItem(CAST_TARGET_KEY, JSON.stringify({ mode: 'transfer', targetIds: ['piano-tablet'] }));
    const piano = { id: 'piano-tablet', name: 'Piano Tablet', type: 'android-tablet', content_control: { provider: 'fully-kiosk' } };
    const FILM = { id: 'plex:1', type: 'movie' };
    function Where() {
      const { unconfirmed } = useCastTarget();
      const { destinationFor } = usePlayDestination();
      return <span data-testid="where">{`${unconfirmed ? 'unconfirmed' : 'confirmed'}:${destinationFor(FILM).source}`}</span>;
    }
    const tree = (fleet) => <FleetContext.Provider value={fleet}><CastTargetProvider><Where /><Probe /></CastTargetProvider></FleetContext.Provider>;
    const view = render(tree({ devices: [piano], appScreens: new Map(), appScreensStatus: 'loading' }));
    expect(screen.getByTestId('where')).toHaveTextContent('unconfirmed:ask');
    expect(screen.getByTestId('targets')).toHaveTextContent('piano-tablet');
    view.rerender(tree({ devices: [piano], appScreens: new Map([['piano-tablet', 'piano']]), appScreensStatus: 'loaded' }));
    expect(screen.getByTestId('targets')).toHaveTextContent('');
    expect(screen.getByTestId('where')).toHaveTextContent('confirmed:here');
  });

  it('when the app-screen list cannot be read, a restored aim is kept (the config is unknowable)', () => {
    localStorage.setItem(CAST_TARGET_KEY, JSON.stringify({ mode: 'transfer', targetIds: ['piano-tablet'] }));
    const piano = { id: 'piano-tablet', name: 'Piano Tablet', type: 'android-tablet', content_control: { provider: 'fully-kiosk' } };
    function Where() {
      const { destinationFor } = usePlayDestination();
      return <span data-testid="where">{destinationFor({ id: 'plex:1', type: 'movie' }).source}</span>;
    }
    render(<FleetContext.Provider value={{ devices: [piano], appScreens: new Map(), appScreensStatus: 'failed' }}><CastTargetProvider><Where /><Probe /></CastTargetProvider></FleetContext.Provider>);
    expect(screen.getByTestId('targets')).toHaveTextContent('piano-tablet');
    expect(screen.getByTestId('where')).toHaveTextContent('aim');
  });

  it('another app\'s screen picked on this page stays the destination', () => {
    const fleet = { devices: [{ id: 'piano-tablet', name: 'Piano Tablet', appScreen: 'piano' }], appScreens: new Map([['piano-tablet', 'piano']]), appScreensStatus: 'loaded' };
    function PickPiano() {
      const { setTargets, targetIds } = useCastTarget();
      return <button data-testid="pick" onClick={() => setTargets(['piano-tablet'])}>{targetIds.join(',')}</button>;
    }
    render(<FleetContext.Provider value={fleet}><CastTargetProvider><PickPiano /></CastTargetProvider></FleetContext.Provider>);
    act(() => { screen.getByTestId('pick').click(); });
    expect(screen.getByTestId('pick')).toHaveTextContent('piano-tablet');
  });
});
