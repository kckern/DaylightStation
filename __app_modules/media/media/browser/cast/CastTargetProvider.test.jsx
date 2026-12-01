import React, { useLayoutEffect } from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { CastTargetProvider, CAST_TARGET_KEY } from "./CastTargetProvider.jsx";
import { useCastTarget } from "./useCastTarget.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";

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

  it('This device is an explicit, persisted choice distinct from nothing aimed', () => {
    localStorage.setItem(CAST_TARGET_KEY, JSON.stringify({ mode: 'transfer', targetIds: [], here: false }));
    const { unmount } = render(<CastTargetProvider><Probe /></CastTargetProvider>);
    expect(screen.getByTestId('here')).toHaveTextContent('unaimed');
    act(() => { screen.getByTestId('set-here').click(); });
    expect(screen.getByTestId('here')).toHaveTextContent('here');
    expect(screen.getByTestId('targets')).toHaveTextContent('');
    unmount();

    const second = render(<CastTargetProvider><Probe /></CastTargetProvider>);
    expect(screen.getByTestId('here')).toHaveTextContent('here');
    // Aiming at a screen ends it; Start fresh returns to This device.
    act(() => { screen.getByTestId('set-two').click(); });
    expect(screen.getByTestId('here')).toHaveTextContent('unaimed');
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
    const fleet = { devices: [{ id: 'piano-tablet', name: 'Piano Tablet', appScreen: 'piano' }] };
    render(<FleetContext.Provider value={fleet}><CastTargetProvider><Probe /></CastTargetProvider></FleetContext.Provider>);
    expect(screen.getByTestId('targets')).toHaveTextContent('');
    expect(screen.getByTestId('here')).toHaveTextContent('here');
    expect(mediaLogStub.aimAppScreenReleased).toHaveBeenCalledWith({ targetIds: ['piano-tablet'], kept: [] });
  });

  it('another app\'s screen picked on this page stays the destination', () => {
    const fleet = { devices: [{ id: 'piano-tablet', name: 'Piano Tablet', appScreen: 'piano' }] };
    function PickPiano() {
      const { setTargets, targetIds } = useCastTarget();
      return <button data-testid="pick" onClick={() => setTargets(['piano-tablet'])}>{targetIds.join(',')}</button>;
    }
    render(<FleetContext.Provider value={fleet}><CastTargetProvider><PickPiano /></CastTargetProvider></FleetContext.Provider>);
    act(() => { screen.getByTestId('pick').click(); });
    expect(screen.getByTestId('pick')).toHaveTextContent('piano-tablet');
  });
});
