// History (job 6): plays in sittings, grouped by day; a sitting opens to its
// items with the full verbs; an app's sitting has no ▶ on its row.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

const apiMock = vi.fn();
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({
  DaylightAPI: (...args) => apiMock(...args),
  DaylightMediaPath: (path) => path,
}));
const dispatch = vi.fn(); const dispatchLeafVerb = vi.fn();
const playContainerAsQueue = vi.fn();
vi.mock("../search/useContentDispatch.js", () => ({
  useContentDispatch: () => ({ dispatch, dispatchLeafVerb, playContainerAsQueue, addContainerToQueue: vi.fn() }),
}));
vi.mock("../shell/NavProvider.jsx", () => ({ useNav: () => ({ push: vi.fn() }) }));
vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});

import { HistoryView } from "./HistoryView.jsx";
import mediaLog from "../logging/mediaLog.js";
import { resetApiResourceCache } from "../../../../../frontend/src/lib/hooks/useApiResource.js";
import { groupByDay, sittingTimeLine, spanLabel, countLabel, sittingPlayTarget } from "./historyModel.js";

const HISTORY = 'api/v1/media/household/history?days=14&limit=60';

function localAt(daysAgo, hour, minute) {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, minute).toISOString();
}

const carSongs = Array.from({ length: 20 }, (_, i) => ({
  contentId: `plex:song${i}`, title: `Song ${i}`, thumbnail: i < 3 ? `/thumb/${i}.jpg` : null, type: 'track',
  startedAt: localAt(0, 8, 28 + i * 2),
}));
const carSitting = {
  id: `fleet:test-phone|${carSongs[0].startedAt}`, deviceId: 'fleet:test-phone', screenId: 'test-phone', kind: 'ambient',
  surface: 'car', launchedFrom: null, origin: null, startedAt: carSongs[0].startedAt, lastStartedAt: carSongs[19].startedAt,
  count: 20, label: 'In the car', audience: [], items: carSongs,
};
const pianoSitting = {
  id: 'browser:test-piano|x', deviceId: 'browser:test-piano', screenId: null, kind: 'app', surface: 'piano',
  launchedFrom: { kind: 'course', id: 'plex:course', name: 'Course A' }, origin: null,
  startedAt: localAt(1, 16, 10), lastStartedAt: localAt(1, 16, 40), count: 2, label: 'Piano lesson · Person A',
  audience: [{ id: 'user-a', name: 'Person A' }],
  items: [
    { contentId: 'plex:lesson1', title: 'Lesson 1', thumbnail: null, type: 'episode', startedAt: localAt(1, 16, 10) },
    { contentId: 'plex:lesson2', title: 'Lesson 2', thumbnail: null, type: 'episode', startedAt: localAt(1, 16, 40) },
  ],
};
const filmSitting = {
  id: 'fleet:test-tv|y', deviceId: 'fleet:test-tv', screenId: 'test-tv', kind: 'media', surface: 'media',
  launchedFrom: null, origin: null, startedAt: localAt(9, 19, 5), lastStartedAt: localAt(9, 19, 5), count: 1, label: 'Film A',
  audience: [], items: [{ contentId: 'plex:film', title: 'Film A', thumbnail: '/thumb/film.jpg', type: 'movie', startedAt: localAt(9, 19, 5) }],
};

let historyAnswer;
beforeEach(() => {
  vi.clearAllMocks();
  resetApiResourceCache();
  historyAnswer = () => Promise.resolve({ sittings: [carSitting, pianoSitting, filmSitting], degraded: false });
  apiMock.mockImplementation((path, body, method) => {
    if (method && method !== 'GET') return Promise.resolve({ ok: true });
    if (path === HISTORY) return historyAnswer();
    if (path === 'api/v1/media/household/favourites') return Promise.resolve({ items: [] });
    return Promise.reject(new Error(path));
  });
});

const renderView = () => render(<MantineProvider><HistoryView /></MantineProvider>);

describe('HistoryView', () => {
  it('groups sittings by day: Today, Yesterday, then dates', async () => {
    renderView();
    await screen.findByTestId('history-sitting-0');
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings[0]).toBe('Today');
    expect(headings[1]).toBe('Yesterday');
    expect(headings[2]).not.toMatch(/Today|Yesterday/);
    expect(headings).toHaveLength(3);
    expect(mediaLog.historyShown).toHaveBeenCalledWith(expect.objectContaining({ sittings: 3, days: 3, degraded: false }));
  });

  it('twenty car songs are one row that opens to its songs', async () => {
    renderView();
    const row = await screen.findByTestId('history-sitting-0');
    expect(within(row).getByTestId('history-sitting-0-label')).toHaveTextContent('In the car');
    expect(within(row).getByTestId('history-sitting-0-line')).toHaveTextContent(/^Test Phone · 8:28 to 9:06 AM · 20 songs$/);
    expect(row.querySelectorAll('.history-picture')).toHaveLength(3);
    expect(screen.queryByTestId('history-sitting-0-items')).not.toBeInTheDocument();

    fireEvent.click(within(row).getByTestId('history-sitting-0-toggle'));
    const items = await screen.findByTestId('history-sitting-0-items');
    expect(within(items).getAllByRole('listitem')).toHaveLength(20);
    expect(within(items).getByTestId('history-sitting-0-item-19')).toHaveTextContent('Song 19');
    expect(mediaLog.historySittingOpened).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ambient', count: 20, position: 0 }));

    fireEvent.click(within(row).getByTestId('history-sitting-0-toggle'));
    expect(screen.queryByTestId('history-sitting-0-items')).not.toBeInTheDocument();
  });

  it('an item in an opened sitting has the full verbs, its play saying it came from History', async () => {
    renderView();
    fireEvent.click(await screen.findByTestId('history-sitting-0-toggle'));
    fireEvent.click(await screen.findByTestId('history-sitting-0-item-1-more'));
    fireEvent.click(await screen.findByTestId('history-sitting-0-item-1-verb-playNow'));
    expect(dispatchLeafVerb).toHaveBeenCalledWith('playNow', 'plex:song1', expect.objectContaining({ id: 'plex:song1' }),
      { entry: { point: 'history', position: 1 } });
  });

  it('an app sitting has no ▶ on its row; a media sitting does, and its people show as photos', async () => {
    renderView();
    const piano = await screen.findByTestId('history-sitting-1');
    expect(within(piano).getByTestId('history-sitting-1-label')).toHaveTextContent('Piano lesson · Person A');
    expect(within(piano).queryByTestId('history-sitting-1-play')).not.toBeInTheDocument();
    const face = within(piano).getByTestId('history-faces').querySelector('img');
    expect(face).toHaveAttribute('src', '/static/img/users/user-a');
    expect(face).toHaveAttribute('alt', 'Person A');

    const film = screen.getByTestId('history-sitting-2');
    expect(within(film).getByTestId('history-sitting-2-line')).toHaveTextContent(/^Test TV · 7:05 PM$/);
    fireEvent.click(within(film).getByTestId('history-sitting-2-play'));
    expect(dispatchLeafVerb).toHaveBeenCalledWith('playNow', 'plex:film', expect.objectContaining({ id: 'plex:film' }),
      { entry: { point: 'history', position: 2 } });
  });

  it('says what will show up here when nothing has played', async () => {
    historyAnswer = () => Promise.resolve({ sittings: [], degraded: false });
    renderView();
    expect(await screen.findByTestId('history-empty')).toHaveTextContent('Things played on any screen will show up here.');
  });

  it('a failed read is one line with Try again, and Try again reads again', async () => {
    historyAnswer = () => Promise.reject(new Error('HTTP 500: boom'));
    renderView();
    const error = await screen.findByTestId('history-error');
    expect(error).toHaveTextContent("Couldn't load history.");
    expect(error).not.toHaveTextContent('boom');
    historyAnswer = () => Promise.resolve({ sittings: [filmSitting], degraded: false });
    fireEvent.click(within(error).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('history-sitting-0')).toHaveTextContent('Film A');
  });

  it('shows skeleton rows while the first read is in flight', async () => {
    let resolve;
    historyAnswer = () => new Promise((r) => { resolve = r; });
    renderView();
    expect(screen.getByTestId('history-loading')).toBeInTheDocument();
    resolve({ sittings: [], degraded: false });
    await screen.findByTestId('history-empty');
  });

  it('rows from before play contexts (null kind, no title, no label) read as words', async () => {
    const old = {
      id: 'fleet:test-tv|z', deviceId: 'fleet:test-tv', kind: null, surface: null, launchedFrom: null, origin: 'test-tv',
      startedAt: localAt(2, 10, 0), lastStartedAt: localAt(2, 10, 30), count: 2, label: null, audience: undefined,
      items: [
        { contentId: 'plex:1', title: null, thumbnail: null, type: null, startedAt: localAt(2, 10, 0) },
        { contentId: 'plex:2', title: 'plex:2', thumbnail: null, type: null, startedAt: localAt(2, 10, 30) },
      ],
    };
    historyAnswer = () => Promise.resolve({ sittings: [old, { bogus: true }], degraded: true });
    renderView();
    const row = await screen.findByTestId('history-sitting-0');
    fireEvent.click(within(row).getByTestId('history-sitting-0-toggle'));
    await screen.findByTestId('history-sitting-0-items');
    expect(row).toHaveTextContent('Something played');
    expect(row).toHaveTextContent('2 things');
    expect(screen.getByTestId('history-view').textContent).not.toMatch(/undefined|null|NaN/);
    expect(within(row).queryByTestId('history-sitting-0-play')).not.toBeInTheDocument();
  });
});

describe('historyModel', () => {
  it('spans read as one clock when they share a half of the day, two when they cross it', () => {
    const at = (h, m) => new Date(2026, 11, 1, h, m).toISOString();
    expect(spanLabel(at(8, 28), at(9, 8))).toBe('8:28 to 9:08 AM');
    expect(spanLabel(at(11, 40), at(12, 10))).toBe('11:40 AM to 12:10 PM');
    expect(spanLabel(at(8, 28), at(8, 28))).toBe('8:28 AM');
    expect(spanLabel(null, null)).toBe(null);
  });
  it('counts by the kind of item, else "things"', () => {
    expect(countLabel({ count: 1, items: [{ type: 'track' }] })).toBe('1 song');
    expect(countLabel({ count: 3, items: [{ type: 'episode' }] })).toBe('3 episodes');
    expect(countLabel({ count: 2, items: [{ type: 'track' }, { type: 'movie' }] })).toBe('2 things');
  });
  it('a sitting with no start reads under "Earlier"; no screen name leaves the screen out', () => {
    expect(groupByDay([{ startedAt: 'nope', items: [] }])[0].label).toBe('Earlier');
    expect(sittingTimeLine({ count: 1, label: 'Film A', startedAt: null, items: [{ contentId: 'x', title: 'Film A' }] }, () => null)).toBe('');
  });
  it('▶ plays the list a sitting came from when it has one, else its first item', () => {
    const occasion = { kind: 'occasion', count: 3, label: 'Family Home Evening', launchedFrom: { kind: 'list', id: 'menu:fhe', name: 'Family Home Evening' },
      items: [{ contentId: 'plex:1', title: 'Clip' }] };
    expect(sittingPlayTarget(occasion)).toMatchObject({ id: 'menu:fhe', itemType: 'container', title: 'Family Home Evening' });
    expect(sittingPlayTarget({ ...occasion, launchedFrom: null })).toMatchObject({ id: 'plex:1', itemType: 'leaf' });
    expect(sittingPlayTarget({ ...occasion, kind: 'scheduled' })).toBe(null);
  });
});
