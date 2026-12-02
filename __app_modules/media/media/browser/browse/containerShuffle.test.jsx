// The Shuffle switch beside the Play control on a container page: remembered
// per container in this browser, off by default; when on, PLAY and its ▾ play
// shuffled and say so; a row ▶ inside the page is unaffected.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

const playContainerAsQueue = vi.fn();
const dispatchLeafVerb = vi.fn();
vi.mock("../search/useContentDispatch.js", () => ({
  useContentDispatch: () => ({ playContainerAsQueue, dispatchLeafVerb, addContainerToQueue: vi.fn() }),
}));
vi.mock("../household/useItemVerbs.jsx", () => ({ useItemVerbs: () => ({ run: vi.fn(), overlays: null }) }));
vi.mock("../household/collectionContinue.js", () => ({ useCollectionContinue: () => ({ continueFor: () => null }) }));
vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({ DaylightAPI: vi.fn(async () => ({ items: [] })) }));

import mediaLog from "../logging/mediaLog.js";
import { CastTargetProvider } from "../cast/CastTargetProvider.jsx";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { ItemActionRow } from "./ItemActionRow.jsx";
import { CONTAINER_SHUFFLE_KEY, readContainerShuffle } from "./containerShuffle.js";

const office = { id: 'office-tv', name: 'Office Screen', type: 'linux-pc', content_control: { provider: 'ws' } };
const fleet = { devices: [office], identity: { deviceId: 'browser:me' }, store: { getEntry: () => null, subscribeDevice: () => () => {}, subscribeAll: () => () => {} } };
const playlist = (id) => ({ id, title: `Playlist ${id}`, type: 'playlist', itemType: 'container' });

function renderRow(id) {
  return render(
    <MantineProvider>
      <FleetContext.Provider value={fleet}>
        <CastTargetProvider>
          <ItemActionRow item={playlist(id)} contentId={id} collection surface="browse" />
        </CastTargetProvider>
      </FleetContext.Provider>
    </MantineProvider>,
  );
}
const toggle = () => screen.getByTestId('detail-shuffle-switch');

beforeEach(() => { localStorage.clear(); vi.clearAllMocks(); });

describe('container Shuffle switch', () => {
  it('is off by default; on, PLAY says Shuffle and the play is a shuffle', () => {
    renderRow('plex:461309');
    expect(toggle()).not.toBeChecked();
    expect(screen.getByTestId('detail-play-now')).toHaveTextContent('Play here');
    act(() => { fireEvent.click(toggle()); });
    expect(toggle()).toBeChecked();
    expect(screen.getByTestId('detail-play-now')).toHaveTextContent('Shuffle here');
    expect(mediaLog.browseShuffleToggled).toHaveBeenCalledWith({ contentId: 'plex:461309', on: true });
    act(() => { fireEvent.click(screen.getByTestId('detail-play-now')); });
    expect(playContainerAsQueue).toHaveBeenCalledWith('plex:461309', expect.objectContaining({ id: 'plex:461309' }), expect.objectContaining({ shuffle: true }));
  });

  it('the ▾ plays shuffled too', () => {
    localStorage.setItem('media-app.cast-target', JSON.stringify({ targetIds: ['office-tv'] }));
    renderRow('plex:461309');
    act(() => { fireEvent.click(toggle()); });
    expect(screen.getByTestId('detail-play-now')).toHaveTextContent('Shuffle on Office Screen');
    act(() => { fireEvent.click(screen.getByTestId('detail-play-choose')); });
    act(() => { fireEvent.click(screen.getByTestId('detail-play-choose-list-row-local')); });
    expect(playContainerAsQueue).toHaveBeenCalledWith('plex:461309', expect.anything(), expect.objectContaining({ targetIds: [], shuffle: true }));
  });

  it('is remembered per container, and is off for another', () => {
    const first = renderRow('plex:461309');
    act(() => { fireEvent.click(toggle()); });
    expect(JSON.parse(localStorage.getItem(CONTAINER_SHUFFLE_KEY))).toEqual({ 'plex:461309': true });
    first.unmount();
    renderRow('plex:461309');
    expect(toggle()).toBeChecked();
    expect(readContainerShuffle('plex:999')).toBe(false);
  });

  it('another container\'s page starts off', () => {
    localStorage.setItem(CONTAINER_SHUFFLE_KEY, JSON.stringify({ 'plex:461309': true }));
    renderRow('plex:999');
    expect(toggle()).not.toBeChecked();
    expect(screen.getByTestId('detail-play-now')).toHaveTextContent('Play here');
  });
});
