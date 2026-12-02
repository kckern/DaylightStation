import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render as renderView, screen, fireEvent, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { createSessionStore } from "../session/sessionStore.js";
import { LocalSessionContext } from "../session/LocalSessionContext.js";

// ── Mocks (hook-level, per repo convention — see FleetPlayPicker.test.jsx) ──
const dispatchToTarget = vi.fn();
vi.mock("./useDispatch.js", () => ({
  useDispatch: () => ({ dispatchToTarget }),
}));

let fleetDevices = [
  { id: 'livingroom-tv', name: 'Living Room TV' },
  { id: 'office-tv', name: 'Office TV' },
];
let fleetEntries = {};
const fleetStore = { getEntry: (id) => fleetEntries[id] ?? null };
const fleetRegistry = {
  screens: [
    { id: 'fleet:livingroom-tv', screenId: 'livingroom-tv', room: 'Living Room' },
    { id: 'fleet:den-speaker', screenId: 'den-speaker', room: 'Living Room' },
    { id: 'fleet:office-tv', screenId: 'office-tv', room: 'Office' },
  ],
  roomAdjacency: {},
};

let fleetIdentity = null;
function withFleet(children, registry = fleetRegistry) {
  return (
    <MantineProvider>
      <FleetContext.Provider value={{ devices: fleetDevices, store: fleetStore, registry, identity: fleetIdentity }}>{children}</FleetContext.Provider>
    </MantineProvider>
  );
}

function render(children) {
  return renderView(children, { wrapper: ({ children }) => withFleet(children) });
}

// DeviceTile/BusyWarning read per-device live status through useDevice —
// stub it directly rather than standing up a real fleet store.
vi.mock("../fleet/useDevice.js", () => ({
  useDevice: (id) => ({ device: fleetDevices.find((d) => d.id === id) ?? null, entry: fleetEntries[id] ?? null }),
}));

let castTargetState = { targetIds: [], mode: 'transfer' };
vi.mock("./useCastTarget.js", () => ({
  useCastTarget: () => castTargetState,
}));

vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({
  DaylightAPI: vi.fn(),
}));

import { DaylightAPI } from "../../../../../frontend/src/lib/api.mjs";
import mediaLog from "../logging/mediaLog.js";
import { DispatchTargetPicker } from "./DispatchTargetPicker.jsx";
import { habitsStore } from "../habits/mediaHabits.js";
import { CastTargetContext } from "./CastTargetProvider.jsx";

// Wrap with a LocalSessionContext whose controller reports active local
// playback — this is what makes useLocalPlaybackActive (and therefore the
// transfer/fork toggle) go true, independent of whether `source` has any
// content of its own.
function withLocalPlaybackActive(children) {
  // useSyncExternalStore requires getSnapshot to return a STABLE reference
  // when nothing changed — a fresh object literal per call reads as "always
  // changed" and spins into a render loop. Define the snapshot once.
  const snapshot = { currentItem: { id: 1 }, state: 'playing' };
  const controller = {
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  };
  return (
    <LocalSessionContext.Provider value={{ controller }}>
      {children}
    </LocalSessionContext.Provider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fleetEntries = {};
  dispatchToTarget.mockResolvedValue(['dispatch-1']);
  fleetDevices = [
    { id: 'livingroom-tv', name: 'Living Room TV' },
    { id: 'office-tv', name: 'Office TV' },
  ];
  castTargetState = { targetIds: [], mode: 'transfer' };
  fleetIdentity = null;
});


const film = { contentId: 'plex:775444', title: 'Film A', type: 'movie', format: 'video' };
const song = { contentId: 'plex:565457', title: 'Song A', type: 'track', format: 'audio' };
const src = (item) => ({ play: item.contentId, title: item.title, itemAction: { kind: 'playNow', item } });

describe('DispatchTargetPicker — Speakers and headphones', () => {
  beforeEach(() => {
    fleetDevices = [
      { id: 'livingroom-tv', name: 'Living Room TV', type: 'shield-tv', content_control: { type: 'fully' } },
      { id: 'office-tv', name: 'Office Screen', type: 'linux-pc', content_control: { type: 'websocket' } },
      { id: 'speaker-grey', name: 'Bedroom Bulb Speaker', type: 'speaker', fleet: true },
      { id: 'speaker-red', name: 'Red Headset', type: 'speaker', fleet: true },
    ];
  });

  it('audio item: speakers sit in their own collapsed section, not among the screens', () => {
    render(<DispatchTargetPicker source={src(song)} />);
    const toggle = screen.getByTestId('picker-speakers-toggle');
    expect(toggle).toHaveTextContent('Speakers and headphones (2)');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('picker-device-speaker-grey')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const row = screen.getByTestId('picker-device-speaker-grey');
    expect(screen.getByTestId('picker-speakers').contains(row)).toBe(true);
    expect(screen.getByRole('group', { name: 'Screens' }).contains(row)).toBe(false);
    expect(mediaLog.pickerSpeakersToggled).toHaveBeenCalledWith(expect.objectContaining({ open: true, kind: 'audio' }));
  });

  it('audio item: a tap on a speaker row sends', async () => {
    render(<DispatchTargetPicker source={src(song)} />);
    fireEvent.click(screen.getByTestId('picker-speakers-toggle'));
    fireEvent.click(screen.getByTestId('picker-device-speaker-grey'));
    await waitFor(() => expect(dispatchToTarget).toHaveBeenCalled());
    expect(dispatchToTarget.mock.calls[0][0]).toEqual(expect.objectContaining({ targetIds: ['speaker-grey'] }));
  });

  it('audio item: opens by itself when a speaker is aimed', () => {
    castTargetState = { targetIds: ['speaker-red'], mode: 'transfer' };
    render(<DispatchTargetPicker source={src(song)} />);
    expect(screen.getByTestId('picker-speakers-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('picker-device-speaker-red')).toBeInTheDocument();
  });

  it('video item: the section is collapsed, its rows disabled with the reason, and a tap sends nothing', () => {
    render(<DispatchTargetPicker source={src(film)} />);
    const toggle = screen.getByTestId('picker-speakers-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('picker-device-speaker-grey')).toBeNull();
    fireEvent.click(toggle);
    const row = screen.getByTestId('picker-device-speaker-grey');
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('picker-device-status-speaker-grey')).toHaveTextContent('Sound only: plays music, not films');
    fireEvent.click(row);
    expect(dispatchToTarget).not.toHaveBeenCalled();
  });

  it('video item: the screens keep their list', () => {
    render(<DispatchTargetPicker source={src(film)} />);
    const group = screen.getByRole('group', { name: 'Screens' });
    expect(group.querySelector('[data-testid="picker-device-livingroom-tv"]')).not.toBeNull();
    expect(group.querySelector('[data-testid="picker-device-speaker-grey"]')).toBeNull();
  });

  it('has no section when the house has no speakers', () => {
    fleetDevices = fleetDevices.filter((d) => d.type !== 'speaker');
    render(<DispatchTargetPicker source={src(song)} />);
    expect(screen.queryByTestId('picker-speakers-toggle')).toBeNull();
  });

  it('film with a speaker aimed: the speaker is not selected and Confirm never sends to it', () => {
    castTargetState = { targetIds: ['speaker-red', 'office-tv'], mode: 'fork' };
    render(<DispatchTargetPicker source={src(film)} />); // two aimed: multi-select starts on
    fireEvent.click(screen.getByTestId('picker-speakers-toggle'));
    expect(screen.getByTestId('picker-device-speaker-red')).not.toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('picker-submit'));
    expect(dispatchToTarget).toHaveBeenCalled();
    for (const call of dispatchToTarget.mock.calls) expect(call[0].targetIds).not.toContain('speaker-red');
  });

  it('film with only a speaker aimed: Confirm is not offered as a send', () => {
    castTargetState = { targetIds: ['speaker-red'], mode: 'fork' };
    render(<DispatchTargetPicker source={src(film)} />);
    fireEvent.click(screen.getByTestId('picker-multi-toggle'));
    expect(screen.getByTestId('picker-submit')).toBeDisabled();
    expect(dispatchToTarget).not.toHaveBeenCalled();
  });

  it('music: a speaker and a screen can be chosen together', async () => {
    render(<DispatchTargetPicker source={src(song)} />);
    fireEvent.click(screen.getByTestId('picker-multi-toggle'));
    fireEvent.click(screen.getByTestId('picker-device-office-tv'));
    fireEvent.click(screen.getByTestId('picker-speakers-toggle'));
    fireEvent.click(screen.getByTestId('picker-device-speaker-grey'));
    fireEvent.click(screen.getByTestId('picker-submit'));
    await waitFor(() => expect(dispatchToTarget).toHaveBeenCalled());
    expect([...dispatchToTarget.mock.calls[0][0].targetIds].sort()).toEqual(['office-tv', 'speaker-grey']);
  });

  it('music: the section stays open while it holds a selection, even if the person tries to close it', () => {
    render(<DispatchTargetPicker source={src(song)} />);
    fireEvent.click(screen.getByTestId('picker-multi-toggle'));
    fireEvent.click(screen.getByTestId('picker-speakers-toggle'));
    fireEvent.click(screen.getByTestId('picker-device-speaker-grey'));
    fireEvent.click(screen.getByTestId('picker-speakers-toggle'));
    expect(screen.getByTestId('picker-speakers-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('picker-speakers-toggle')).toHaveTextContent('(2)');
  });
});
