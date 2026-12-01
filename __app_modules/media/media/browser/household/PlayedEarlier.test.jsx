// FIND.11a — Played earlier: newest first, picture, title, time played, full verbs.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

const apiMock = vi.fn();
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({ DaylightAPI: (...args) => apiMock(...args) }));
const dispatch = vi.fn(); const dispatchLeafVerb = vi.fn();
vi.mock("../search/useContentDispatch.js", () => ({
  useContentDispatch: () => ({ dispatch, dispatchLeafVerb, playContainerAsQueue: vi.fn(), addContainerToQueue: vi.fn() }),
}));
vi.mock("../shell/NavProvider.jsx", () => ({ useNav: () => ({ push: vi.fn() }) }));
vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

import { PlayedEarlier } from "./PlayedEarlier.jsx";
import { invalidateApiResources, resetApiResourceCache } from "../../../../../frontend/src/lib/hooks/useApiResource.js";

const rows = [
  { contentId: 'plex:2', startedAt: new Date(Date.now() - 60_000).toISOString(), title: 'Song B', thumbnail: '/b.jpg', type: 'track', grandparentTitle: 'Artist' },
  { contentId: 'plex:1', startedAt: new Date(Date.now() - 3_600_000).toISOString(), title: 'Song A', thumbnail: null, type: 'track' },
];

beforeEach(() => {
  vi.clearAllMocks();
  resetApiResourceCache();
  apiMock.mockImplementation((path, body, method) => {
    if (method && method !== 'GET') return Promise.resolve({ ok: true });
    if (path.startsWith('api/v1/media/screens/livingroom-tv/played-earlier')) return Promise.resolve({ deviceId: 'fleet:livingroom-tv', items: rows });
    if (path === 'api/v1/media/household/favourites') return Promise.resolve({ items: [] });
    return Promise.reject(new Error(path));
  });
});

describe('PlayedEarlier', () => {
  it('lists the screen plays newest first with picture, title and time played', async () => {
    render(<MantineProvider><PlayedEarlier screenId="livingroom-tv" /></MantineProvider>);
    const first = await screen.findByTestId('played-earlier-0');
    expect(apiMock.mock.calls.map(c => c[0])).toContain('api/v1/media/screens/livingroom-tv/played-earlier?limit=10');
    expect(first).toHaveTextContent('Song B');
    expect(within(first).getByTestId('played-earlier-0-when')).toHaveTextContent(/Artist · Today/);
    expect(first.querySelector('img')).toHaveAttribute('src', '/b.jpg');
    expect(screen.getByTestId('played-earlier-1')).toHaveTextContent('Song A');
  });

  it('a row opens the item (a look, never a play) and offers favourites in its menu', async () => {
    render(<MantineProvider><PlayedEarlier screenId="livingroom-tv" /></MantineProvider>);
    fireEvent.click(await screen.findByTestId('played-earlier-0-play'));
    expect(dispatch).toHaveBeenCalledWith('plex:2', expect.objectContaining({ id: 'plex:2' }), { via: 'played-earlier' });
    expect(dispatchLeafVerb).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('played-earlier-0-more'));
    fireEvent.click(await screen.findByTestId('played-earlier-0-verb-more-more'));
    fireEvent.click(await screen.findByTestId('played-earlier-0-verb-favourite'));
    expect(apiMock).toHaveBeenCalledWith('api/v1/media/household/favourites', expect.objectContaining({ id: 'plex:2', kind: 'item' }), 'POST');
  });

  it('a play from its menu says it came from Played earlier, and which row', async () => {
    render(<MantineProvider><PlayedEarlier screenId="livingroom-tv" /></MantineProvider>);
    fireEvent.click(await screen.findByTestId('played-earlier-1-more'));
    fireEvent.click(await screen.findByTestId('played-earlier-1-verb-playNow'));
    expect(dispatchLeafVerb).toHaveBeenCalledWith('playNow', 'plex:1', expect.objectContaining({ id: 'plex:1' }),
      { entry: { point: 'history', position: 1 } });
  });

  it('keeps cached history visible and offers Retry after a refresh failure', async () => {
    let failReads = false;
    apiMock.mockImplementation((path, body, method) => {
      if (method && method !== 'GET') return Promise.resolve({ ok: true });
      if (path.startsWith('api/v1/media/screens/livingroom-tv/played-earlier')) {
        return failReads ? Promise.reject(new Error('History unavailable'))
          : Promise.resolve({ deviceId: 'fleet:livingroom-tv', items: rows });
      }
      if (path === 'api/v1/media/household/favourites') return Promise.resolve({ items: [] });
      return Promise.reject(new Error(path));
    });
    render(<MantineProvider><PlayedEarlier screenId="livingroom-tv" /></MantineProvider>);
    const first = await screen.findByTestId('played-earlier-0');

    failReads = true;
    act(() => invalidateApiResources(path => path.includes('/played-earlier')));

    await screen.findByRole('button', { name: 'Retry', exact: true });
    expect(first).toBeInTheDocument();
    expect(screen.queryByTestId('played-earlier-empty')).not.toBeInTheDocument();

    failReads = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry', exact: true }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry', exact: true })).not.toBeInTheDocument());
    expect(screen.getByTestId('played-earlier-0')).toHaveTextContent('Song B');
  });

  it('offers Retry for a successful response without an items list instead of showing empty', async () => {
    let historyReads = 0;
    let resolveRetry;
    apiMock.mockImplementation((path, body, method) => {
      if (method && method !== 'GET') return Promise.resolve({ ok: true });
      if (path.startsWith('api/v1/media/screens/livingroom-tv/played-earlier')) {
        historyReads += 1;
        if (historyReads === 1) return Promise.resolve({ deviceId: 'fleet:livingroom-tv' });
        return new Promise(resolve => { resolveRetry = resolve; });
      }
      if (path === 'api/v1/media/household/favourites') return Promise.resolve({ items: [] });
      return Promise.reject(new Error(path));
    });
    render(<MantineProvider><PlayedEarlier screenId="livingroom-tv" /></MantineProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Retry', exact: true }));

    await waitFor(() => expect(historyReads).toBe(2));
    expect(screen.queryByRole('button', { name: 'Retry', exact: true })).not.toBeInTheDocument();
    expect(screen.queryByTestId('played-earlier-empty')).not.toBeInTheDocument();
    expect(screen.getByTestId('played-earlier-loading')).toBeInTheDocument();
    await act(async () => resolveRetry({ deviceId: 'fleet:livingroom-tv', items: [] }));
    await screen.findByTestId('played-earlier-empty');
    expect(screen.queryByRole('button', { name: 'Retry', exact: true })).not.toBeInTheDocument();
    expect(apiMock.mock.calls.filter(call => String(call[0]).includes('/played-earlier'))).toHaveLength(2);
  });
});

describe('PlayedEarlier refresh (review)', () => {
  it('does not refetch on every track change; at most once a minute', async () => {
    const calls = () => apiMock.mock.calls.filter(c => String(c[0]).includes('/played-earlier')).length;
    const base = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base);
    try {
      const { rerender } = render(<MantineProvider><PlayedEarlier screenId="livingroom-tv" currentContentId="plex:a" /></MantineProvider>);
      await screen.findByTestId('played-earlier-0');
      expect(calls()).toBe(1);
      for (const id of ['plex:b', 'plex:c', 'plex:d']) {
        rerender(<MantineProvider><PlayedEarlier screenId="livingroom-tv" currentContentId={id} /></MantineProvider>);
      }
      await new Promise(r => setTimeout(r, 50));
      expect(calls()).toBe(1);
      nowSpy.mockReturnValue(base + 61_000);
      rerender(<MantineProvider><PlayedEarlier screenId="livingroom-tv" currentContentId="plex:e" /></MantineProvider>);
      await waitFor(() => expect(calls()).toBe(2));
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('a change inside the throttle window is refreshed once the window ends, not dropped', async () => {
    const calls = () => apiMock.mock.calls.filter(c => String(c[0]).includes('/played-earlier')).length;
    const base = Date.now();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(base);
    try {
      const { rerender } = render(<MantineProvider><PlayedEarlier screenId="livingroom-tv" currentContentId="plex:a" /></MantineProvider>);
      await screen.findByTestId('played-earlier-0');
      expect(calls()).toBe(1);
      nowSpy.mockReturnValue(base + 30_000);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      rerender(<MantineProvider><PlayedEarlier screenId="livingroom-tv" currentContentId="plex:b" /></MantineProvider>);
      expect(calls()).toBe(1);
      await act(async () => { vi.advanceTimersByTime(29_000); });
      expect(calls()).toBe(1);
      nowSpy.mockReturnValue(base + 60_000);
      await act(async () => { vi.advanceTimersByTime(1_500); });
      await waitFor(() => expect(calls()).toBe(2));
    } finally {
      vi.useRealTimers();
      nowSpy.mockRestore();
    }
  });
  it('never shows an id as a title: a row titled with its own id reads as its show or a kind, else Untitled (peek UX 2026-11-27)', async () => {
    const at = new Date(Date.now() - 60_000).toISOString();
    apiMock.mockImplementation((path, body, method) => {
      if (method && method !== 'GET') return Promise.resolve({ ok: true });
      if (path.startsWith('api/v1/media/screens/livingroom-tv/played-earlier')) return Promise.resolve({ deviceId: 'fleet:livingroom-tv', items: [
        { contentId: 'plex:349220#11', startedAt: at, title: '349220#11', type: null },
        { contentId: 'plex:6944#21', startedAt: at, title: 'plex:6944#21', type: null, parentTitle: 'Brahms: Symphony No. 4' },
        { contentId: 'plex:77', startedAt: at, title: null, type: 'episode' },
        { contentId: 'plex:78', startedAt: at, title: '  ', type: 'track' },
      ] });
      if (path === 'api/v1/media/household/favourites') return Promise.resolve({ items: [] });
      return Promise.reject(new Error(path));
    });
    render(<MantineProvider><PlayedEarlier screenId="livingroom-tv" /></MantineProvider>);
    const name = async (i) => (await screen.findByTestId(`played-earlier-${i}`)).querySelector('.played-earlier-name').textContent;
    expect(await name(0)).toBe('Untitled');
    expect(await name(1)).toBe('Brahms: Symphony No. 4');
    expect(await name(2)).toBe('Untitled episode');
    expect(await name(3)).toBe('Untitled track');
    for (const i of [0, 1, 2, 3]) expect(screen.getByTestId(`played-earlier-${i}`)).not.toHaveTextContent(/\d+#\d+/);
  });
});
