import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

const transport = { seekAbs: vi.fn(), play: vi.fn() };
// The live position the seek bar uses; `live.controller = null` leaves only the heartbeat.
function liveClock() {
  let current = { seconds: 0, ts: 0 };
  const subs = new Set();
  return {
    get: () => current,
    subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); },
    set: (seconds) => { current = { seconds, ts: Date.now() }; subs.forEach((fn) => fn(current)); },
  };
}
const live = { controller: null, clock: null };
vi.mock('../../controller/useSessionController.js', () => ({
  useSessionController: () => ({ transport, controller: live.controller }),
}));

import { RehearsalPanel } from './RehearsalPanel.jsx';
import { createFleetStore } from '../../fleet/fleetStore.js';
import { createAckRouter } from '../../peek/ackRouter.js';
import { createRemoteSessionController } from '../../peek/RemoteSessionController.js';

const ROWS = [
  { id: 'r2', in: 30, out: 34, effect: 'skip', label: 'Scene', kind: 'scene' },
  { id: 'r3', in: 10, out: 12, effect: 'mute', label: 'Plays', acts: false },
  { id: 'r1', in: 2, out: 6, effect: 'mute', label: 'Word', kind: 'cue' },
];

let review;
let calls;
function respond(status, body) {
  return Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
}
function installFetch({ put = () => respond(200, { mark: { verdict: 'redo', source: 'rehearsal' } }), del = () => respond(200, { ok: true }) } = {}) {
  calls = [];
  globalThis.fetch = vi.fn((url, init = {}) => {
    const method = init.method || 'GET';
    calls.push({ url: String(url), method, body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    if (method === 'GET') return respond(200, review);
    if (method === 'PUT') return put();
    if (method === 'DELETE') return del();
    return respond(404, {});
  });
}
const gets = () => calls.filter((c) => c.method === 'GET' && c.url.includes('/api/v1/content-filter/arrival/review'));

function token(payload) {
  return `h.${btoa(JSON.stringify(payload))}.s`;
}

function snapshotAt(position = 100, filter = {}) {
  return {
    state: 'playing',
    position,
    currentItem: { contentId: 'plex:arrival', title: 'Arrival' },
    filter: { contentId: 'plex:arrival', on: true, profile: 'Family', level: 'refined', part: 'a', ...filter },
  };
}

const onCommand = vi.fn((action, invoke) => invoke());
function Panel({ snapshot }) {
  return <MantineProvider><RehearsalPanel deviceId="tv-1" snapshot={snapshot} onCommand={onCommand} /></MantineProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  transport.seekAbs.mockResolvedValue({ ok: true });
  transport.play.mockResolvedValue({ ok: true });
  review = { rows: ROWS.map((r) => ({ ...r })), audit: { fresh: true }, job: null, copyPart: 'a', tvFlags: 0 };
  live.clock = liveClock();
  live.controller = null;
  installFetch();
});
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

async function renderReady(snapshot = snapshotAt()) {
  const view = render(<Panel snapshot={snapshot} />);
  await screen.findByTestId('cf-rehearsal-row-r1');
  return view;
}

describe('RehearsalPanel', () => {
  it('lists only the parts the filter acts on, in time order', async () => {
    await renderReady();
    const rows = screen.getAllByTestId(/^cf-rehearsal-row-/);
    expect(rows.map((r) => r.dataset.testid)).toEqual(['cf-rehearsal-row-r1', 'cf-rehearsal-row-r2']);
    expect(screen.getByTestId('cf-rehearsal-row-r1')).toHaveTextContent('0:00:02');
    expect(screen.getByTestId('cf-rehearsal-row-r1')).toHaveTextContent('Word');
    expect(screen.getByTestId('cf-rehearsal-header')).toHaveTextContent('Filter rehearsal · Family · 0 of 2 checked');
  });

  it('is hidden when the screen is not filtering', () => {
    render(<Panel snapshot={snapshotAt(0, { on: false })} />);
    expect(screen.queryByTestId('cf-rehearsal')).toBeNull();
    expect(gets()).toHaveLength(0);
  });

  it('is hidden when the filter belongs to another film than the one playing', () => {
    render(<Panel snapshot={snapshotAt(0, { contentId: 'plex:other' })} />);
    expect(screen.queryByTestId('cf-rehearsal')).toBeNull();
  });

  it('tapping a part jumps the TV 4 s before it and plays; Next walks to the following part', async () => {
    await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    await waitFor(() => expect(transport.play).toHaveBeenCalledTimes(1));
    expect(transport.seekAbs).toHaveBeenCalledWith(0);
    expect(onCommand).toHaveBeenCalledWith('seekAbs', expect.any(Function), 0);
    expect(transport.seekAbs.mock.invocationCallOrder[0]).toBeLessThan(transport.play.mock.invocationCallOrder[0]);
    fireEvent.click(screen.getByTestId('cf-rehearsal-next'));
    await waitFor(() => expect(transport.seekAbs).toHaveBeenLastCalledWith(26));
  });

  it('N, R and F work only while focus is inside the panel', async () => {
    await renderReady();
    fireEvent.keyDown(document.body, { key: 'n' });
    expect(transport.seekAbs).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId('cf-rehearsal'), { key: 'n' });
    await waitFor(() => expect(transport.seekAbs).toHaveBeenLastCalledWith(0));
    fireEvent.keyDown(screen.getByTestId('cf-rehearsal'), { key: 'r' });
    await waitFor(() => expect(transport.seekAbs).toHaveBeenCalledTimes(2));
    expect(transport.seekAbs).toHaveBeenLastCalledWith(0);
  });

  it('Next goes on from the last jump when the part in hand vanished after a reload', async () => {
    await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    await waitFor(() => expect(transport.play).toHaveBeenCalled());
    review = { ...review, rows: [{ id: 'r1b', in: 3, out: 6, effect: 'mute', label: 'Word' }, ROWS[0]] };
    fireEvent.click(screen.getByTestId('cf-rehearsal-reload'));
    await screen.findByTestId('cf-rehearsal-row-r1b');
    fireEvent.click(screen.getByTestId('cf-rehearsal-next'));
    await waitFor(() => expect(transport.seekAbs).toHaveBeenLastCalledWith(0));
    // r1b (in 3) is after the last jump's part (in 2): it is next, then r2.
    fireEvent.click(screen.getByTestId('cf-rehearsal-next'));
    await waitFor(() => expect(transport.seekAbs).toHaveBeenLastCalledWith(26));
  });

  it('signed out: Flag reads "Sign in to flag" and sends nothing', async () => {
    await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    const flag = screen.getByTestId('cf-rehearsal-flag');
    expect(flag).toHaveTextContent('Sign in to flag');
    fireEvent.click(flag);
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
  });

  it('a screen-only or child token does not count as signed in', async () => {
    localStorage.setItem('ds_token', token({ sub: 'kid', roles: ['child'] }));
    await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    expect(screen.getByTestId('cf-rehearsal-flag')).toHaveTextContent('Sign in to flag');
  });

  it('signed in: Flag sends the timing flag and Undo takes it back', async () => {
    localStorage.setItem('ds_token', token({ sub: 'grownup', roles: ['parent'] }));
    await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    const flag = screen.getByTestId('cf-rehearsal-flag');
    expect(flag).toHaveTextContent('Flag timing');
    expect(flag).not.toBeDisabled();
    fireEvent.click(flag);
    await waitFor(() => expect(screen.getByTestId('cf-rehearsal-row-r1')).toHaveTextContent('Flagged on TV'));
    expect(screen.getByTestId('cf-rehearsal-row-r1')).toHaveClass('has-note');
    expect(screen.getByTestId('cf-rehearsal-row-r2')).not.toHaveClass('has-note');
    const put = calls.find((c) => c.method === 'PUT');
    expect(put.url).toContain('/api/v1/content-filter/arrival/review/r1');
    expect(put.body).toEqual({ span: [2, 6], verdict: 'redo', reason: 'timing', source: 'rehearsal', deviceId: 'tv-1' });
    expect(put.headers.Authorization).toMatch(/^Bearer /);
    fireEvent.click(screen.getByTestId('cf-rehearsal-undo-r1'));
    await waitFor(() => expect(screen.getByTestId('cf-rehearsal-row-r1')).not.toHaveTextContent('Flagged on TV'));
    const del = calls.find((c) => c.method === 'DELETE');
    expect(del.url).toContain('/api/v1/content-filter/arrival/review/r1?source=rehearsal');
  });

  it('a 409 shows the server sentence and offers to reload the list', async () => {
    localStorage.setItem('ds_token', token({ sub: 'grownup', roles: ['parent'] }));
    installFetch({ put: () => respond(409, { error: 'This part moved. Reload the list.' }) });
    await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    fireEvent.click(screen.getByTestId('cf-rehearsal-flag'));
    expect(await screen.findByTestId('cf-rehearsal-error')).toHaveTextContent('This part changed since the list was read — reload the list.');
    fireEvent.click(screen.getByTestId('cf-rehearsal-error-reload'));
    await waitFor(() => expect(gets()).toHaveLength(2));
  });

  it('a list being rebuilt disables Flag with that reason', async () => {
    localStorage.setItem('ds_token', token({ sub: 'grownup', roles: ['parent'] }));
    review.audit = { fresh: false };
    await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    expect(screen.getByTestId('cf-rehearsal-flag')).toBeDisabled();
    expect(screen.getByTestId('cf-rehearsal-flag-reason')).toHaveTextContent('The list is being rebuilt');
  });

  it('a different copy on the screen is noted in the header', async () => {
    await renderReady(snapshotAt(100, { part: 'b' }));
    expect(screen.getByTestId('cf-rehearsal-copy')).toHaveTextContent('This screen is playing a different copy; times may not line up');
  });

  it('a refused seek does not start the film playing', async () => {
    transport.seekAbs.mockResolvedValue({ ok: false, error: 'not seekable' });
    await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    await waitFor(() => expect(transport.seekAbs).toHaveBeenCalledWith(0));
    await act(async () => {});
    expect(transport.play).not.toHaveBeenCalled();
    transport.seekAbs.mockRejectedValue(new Error('gone'));
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r2'));
    await waitFor(() => expect(transport.seekAbs).toHaveBeenCalledWith(26));
    await act(async () => {});
    expect(transport.play).not.toHaveBeenCalled();
  });

  it('panel keys are ignored while the sign-in dialog is open', async () => {
    await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    await waitFor(() => expect(transport.seekAbs).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('cf-rehearsal-flag'));
    await screen.findByText('Sign in to flag', { selector: '.mantine-Modal-title' });
    fireEvent.keyDown(screen.getByTestId('cf-rehearsal'), { key: 'n' });
    fireEvent.keyDown(screen.getByTestId('cf-rehearsal'), { key: 'r' });
    await act(async () => {});
    expect(transport.seekAbs).toHaveBeenCalledTimes(1);
  });

  it('another film drops the last one\'s list and part in hand', async () => {
    const view = await renderReady();
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r2'));
    await waitFor(() => expect(transport.seekAbs).toHaveBeenCalledWith(26));
    let release;
    const next = { rows: [{ id: 'n1', in: 5, out: 8, effect: 'mute', label: 'Word' }, { id: 'n2', in: 60, out: 62, effect: 'mute', label: 'Word' }], audit: { fresh: true }, job: null, copyPart: null };
    globalThis.fetch = vi.fn(() => new Promise((resolve) => { release = () => resolve({ ok: true, status: 200, json: () => Promise.resolve(next) }); }));
    const other = { ...snapshotAt(100), currentItem: { contentId: 'plex:other', title: 'Other' }, filter: { ...snapshotAt(100).filter, contentId: 'plex:other' } };
    view.rerender(<Panel snapshot={other} />);
    expect(screen.queryByTestId('cf-rehearsal-row-r1')).toBeNull();
    expect(screen.queryByTestId('cf-rehearsal-row-r2')).toBeNull();
    expect(String(globalThis.fetch.mock.calls[0][0])).toContain('/api/v1/content-filter/other/review');
    await act(async () => { release(); });
    await screen.findByTestId('cf-rehearsal-row-n1');
    fireEvent.click(screen.getByTestId('cf-rehearsal-next'));
    await waitFor(() => expect(transport.seekAbs).toHaveBeenLastCalledWith(1));
  });

  it('a short part is checked from the live position, between heartbeats', async () => {
    live.controller = { position: live.clock };
    review.rows = [{ id: 's1', in: 50, out: 50.4, effect: 'mute', label: 'Word' }];
    render(<Panel snapshot={snapshotAt(100)} />);
    await screen.findByTestId('cf-rehearsal-row-s1');
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-s1'));
    await waitFor(() => expect(transport.play).toHaveBeenCalled());
    // The heartbeat never reports a spot inside the part; the 1 Hz live clock does.
    for (const t of [46, 47, 48, 49, 50, 51]) act(() => live.clock.set(t));
    await waitFor(() => expect(screen.getByTestId('cf-rehearsal-header')).toHaveTextContent('1 of 1 checked'));
  });

  it('the part in hand is checked once the TV plays past its end, and remembered', async () => {
    const view = await renderReady(snapshotAt(100));
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    await waitFor(() => expect(transport.play).toHaveBeenCalled());
    view.rerender(<Panel snapshot={snapshotAt(1)} />);
    view.rerender(<Panel snapshot={snapshotAt(7)} />);
    await waitFor(() => expect(screen.getByTestId('cf-rehearsal-header')).toHaveTextContent('1 of 2 checked'));
    expect(JSON.parse(localStorage.getItem('media.cf-rehearsal.arrival'))).toEqual(['r1']);
    fireEvent.click(screen.getByTestId('cf-rehearsal-start-over'));
    expect(screen.getByTestId('cf-rehearsal-header')).toHaveTextContent('0 of 2 checked');
  });

  // Review 2026-12-02: a screen's seek bar draws the held target of a seek
  // intent; the rehearsal must arm on where the TV actually is. On a real
  // remote controller, a jump the screen refuses must check nothing.
  it('a jump the screen refuses checks no part (it reads the actual, not the held target)', async () => {
    const fleetStore = createFleetStore();
    const ackRouter = createAckRouter();
    let n = 0;
    const ctl = createRemoteSessionController({
      deviceId: 'tv-1', fleetStore, ackRouter, http: vi.fn(async () => ({ ok: true })), randomUuid: () => `cmd-${++n}`,
    });
    fleetStore.receive({ deviceId: 'tv-1', snapshot: { ...snapshotAt(100), currentItem: { contentId: 'plex:arrival', duration: 7000 } } });
    live.controller = ctl;
    const realTransport = { seekAbs: vi.spyOn(ctl.transport, 'seekAbs'), play: vi.fn() };
    transport.seekAbs.mockImplementation((at) => realTransport.seekAbs(at));
    try {
      await renderReady(snapshotAt(100));
      fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
      await waitFor(() => expect(ctl.position.get().intent?.showIntent).toBe(true));
      await act(async () => { ackRouter.resolve({ commandId: 'cmd-1', ok: false, error: 'SEEK_REFUSED' }); });
      await waitFor(() => expect(ctl.position.get().intent?.state).toBe('contradicted'));
      // The TV is still where it was (past the part): a later report there.
      act(() => { fleetStore.receive({ deviceId: 'tv-1', snapshot: { ...snapshotAt(101), currentItem: { contentId: 'plex:arrival', duration: 7000 } } }); });
      await act(async () => {});
      expect(screen.getByTestId('cf-rehearsal-header')).toHaveTextContent('0 of 2 checked');
    } finally {
      ctl.destroy();
    }
  });

  it('a position already past the part before the seek lands does not check it', async () => {
    const view = await renderReady(snapshotAt(100));
    fireEvent.click(screen.getByTestId('cf-rehearsal-jump-r1'));
    await waitFor(() => expect(transport.play).toHaveBeenCalled());
    view.rerender(<Panel snapshot={snapshotAt(101)} />);
    expect(screen.getByTestId('cf-rehearsal-header')).toHaveTextContent('0 of 2 checked');
  });

  it('reads the list once across snapshot updates', async () => {
    const view = await renderReady(snapshotAt(100));
    for (let i = 1; i <= 5; i++) {
      await act(async () => { view.rerender(<Panel snapshot={snapshotAt(100 + i)} />); });
    }
    expect(gets()).toHaveLength(1);
  });
});
