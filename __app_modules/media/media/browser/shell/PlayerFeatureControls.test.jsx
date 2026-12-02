import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { DismissStackProvider } from '@/lib/ui/dismiss/DismissStackProvider.jsx';

// Player features in the one set of controls: subtitles/audio (STEER.12a),
// music behind a slideshow (PLAY.9a), Shown briefly (PLAY.8a).
const session = { snapshot: null, controller: null };
vi.mock("../controller/useSessionController.js", () => ({
  useSessionController: () => ({ snapshot: session.snapshot, controller: session.controller }),
}));
vi.mock("../../../../../__capabilities/content-catalog/browser/picker.mjs", () => ({
  ContentCombobox: ({ onChange, searchParams }) => (
    <button type="button" data-testid="fake-combobox" data-scope={searchParams}
      onClick={() => onChange('plex:584614', { title: 'Faith' })}>pick</button>
  ),
}));

import { PlayerFeatureControls, TrackButtons, useSlideshowStopGuard } from "./PlayerFeatureControls.jsx";
import { getLocalPlayerFeatures, __resetLocalPlayerFeatures } from "../session/localPlayerFeatures.js";

const REMOTE = { deviceId: 'livingroom-tv' };
const wrap = (ui) => render(<MantineProvider>{ui}</MantineProvider>);
const tracks = {
  contentId: 'plex:665638', source: 'plex',
  audio: [{ id: '1278356', language: 'eng', label: 'English (EAC3 5.1)' }],
  subtitles: [{ id: '1278358', language: 'eng', label: 'English' }, { id: '1278377', language: 'ell', label: 'Ελληνικά' }],
  selected: { audio: '1278356', subtitle: null },
};
const remoteControls = () => ({
  setTracks: vi.fn(async () => ({ ok: true })),
  musicBehind: vi.fn(async () => ({ ok: true })),
  closeBrief: vi.fn(async () => ({ ok: true })),
});

beforeEach(() => {
  __resetLocalPlayerFeatures();
  session.snapshot = null;
  session.controller = { sessionControls: remoteControls() };
});

describe('subtitles and audio language (STEER.12a)', () => {
  it('offers only the item\'s subtitles, and a screen\'s choice goes through its Remote (AC1, AC2)', async () => {
    session.snapshot = { state: 'playing', currentItem: { contentId: 'plex:665638', format: 'dash_video' }, controls: { tracks } };
    wrap(<PlayerFeatureControls target={REMOTE} />);
    expect(screen.getByTestId('pf-subtitles')).toHaveTextContent('Subtitles: Off');
    // One audio track: nothing to choose, so no audio control.
    expect(screen.queryByTestId('pf-audio')).toBeNull();
    fireEvent.click(screen.getByTestId('pf-subtitles'));
    const menu = await screen.findByTestId('pf-subtitles-menu');
    expect(menu).toHaveTextContent('English');
    expect(menu).toHaveTextContent('Ελληνικά');
    expect(menu.querySelectorAll('[data-testid^="pf-subtitle-"]')).toHaveLength(3); // Off + the two the item has
    expect(screen.getByTestId('pf-subtitle-off')).toHaveAttribute('data-selected', 'true');
    fireEvent.click(screen.getByTestId('pf-subtitle-1278358'));
    await waitFor(() => expect(session.controller.sessionControls.setTracks).toHaveBeenCalledWith({ subtitle: '1278358' }));
  });

  it('shows audio choices when the item has more than one, and works for this device', async () => {
    const local = getLocalPlayerFeatures();
    const setTracks = vi.fn(() => ({ ok: true }));
    local.bindPlayer({ setTracks });
    session.snapshot = { state: 'playing', currentItem: { contentId: 'plex:1', format: 'dash_video' } };
    wrap(<PlayerFeatureControls target="local" />);
    act(() => local.setTrackState({ ...tracks, contentId: 'plex:1',
      audio: [...tracks.audio, { id: '9', language: 'fra', label: 'Français' }], selected: { audio: '1278356', subtitle: '1278358' } }));
    expect(screen.getByTestId('pf-subtitles')).toHaveTextContent('Subtitles: English');
    fireEvent.click(screen.getByTestId('pf-audio'));
    fireEvent.click(await screen.findByTestId('pf-audio-9'));
    await waitFor(() => expect(setTracks).toHaveBeenCalledWith({ audio: '9' }));
  });

  it("the bar's chips on this device send one microtask after the press, as before (no intent here)", async () => {
    const local = getLocalPlayerFeatures();
    const setTracks = vi.fn(() => ({ ok: true }));
    local.bindPlayer({ setTracks });
    session.snapshot = { state: 'playing', currentItem: { contentId: 'plex:1', format: 'dash_video' } };
    wrap(<TrackButtons target="local" />);
    act(() => local.setTrackState({ ...tracks, contentId: 'plex:1' }));
    fireEvent.click(screen.getByTestId('pf-subtitles'));
    const option = await screen.findByTestId('pf-subtitle-1278358');
    fireEvent.click(option);
    expect(setTracks).not.toHaveBeenCalled();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(setTracks).toHaveBeenCalledWith({ subtitle: '1278358' });
  });

  it('ignores track state that belongs to a previous item', () => {
    session.snapshot = { state: 'playing', currentItem: { contentId: 'plex:2', format: 'dash_video' }, controls: { tracks } };
    wrap(<PlayerFeatureControls target={REMOTE} />);
    expect(screen.queryByTestId('pf-subtitles')).toBeNull();
  });

  it('says so when the screen refuses', async () => {
    session.controller.sessionControls.setTracks.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'UNKNOWN_TRACK' }));
    session.snapshot = { state: 'playing', currentItem: { contentId: 'plex:665638', format: 'dash_video' }, controls: { tracks } };
    wrap(<PlayerFeatureControls target={REMOTE} />);
    fireEvent.click(screen.getByTestId('pf-subtitles'));
    fireEvent.click(await screen.findByTestId('pf-subtitle-1278377'));
    expect(await screen.findByTestId('pf-feedback')).toHaveTextContent('That track is not available');
  });
});

describe('music behind a slideshow (PLAY.9a)', () => {
  const slideshow = (controls = {}) => ({ state: 'playing', currentItem: { contentId: 'immich:a1', format: 'image' }, controls });

  it('is offered only while a slideshow plays, and lets me choose music (AC1)', async () => {
    session.snapshot = { state: 'playing', currentItem: { contentId: 'plex:1', format: 'video' }, controls: {} };
    const { unmount } = wrap(<PlayerFeatureControls target={REMOTE} />);
    expect(screen.queryByTestId('pf-music-add')).toBeNull();
    unmount();
    session.snapshot = slideshow();
    wrap(<PlayerFeatureControls target={REMOTE} />);
    fireEvent.click(screen.getByTestId('pf-music-add'));
    expect(await screen.findByTestId('fake-combobox')).toHaveAttribute('data-scope', 'mediaType=audio');
    fireEvent.click(screen.getByTestId('fake-combobox'));
    await waitFor(() => expect(session.controller.sessionControls.musicBehind)
      .toHaveBeenCalledWith('start', { contentId: 'plex:584614', title: 'Faith' }));
  });

  it('steers the music separately from the photos (AC2)', async () => {
    session.snapshot = slideshow({ musicBehind: { contentId: 'plex:584614', title: 'Faith', state: 'playing', trackTitle: 'Faith' } });
    wrap(<PlayerFeatureControls target={REMOTE} />);
    expect(screen.getByTestId('pf-music-title')).toHaveTextContent('Faith');
    fireEvent.click(screen.getByTestId('pf-music-next'));
    fireEvent.click(screen.getByTestId('pf-music-toggle'));
    await waitFor(() => expect(session.controller.sessionControls.musicBehind.mock.calls.map((c) => c[0])).toEqual(['next', 'pause']));
  });
});

function StopHarness({ target, onStop, renderPrompt = true }) {
  const [guardStop, dialog] = useSlideshowStopGuard(target, null, { available: renderPrompt });
  return <><button type="button" data-testid="stop" onClick={event => guardStop(onStop, event.currentTarget)}>stop</button>{renderPrompt && dialog}</>;
}

describe('stopping the slideshow asks whether to keep the music (PLAY.9a/AC3)', () => {
  const withMusic = { state: 'playing', currentItem: { contentId: 'immich:a1', format: 'image' },
    controls: { musicBehind: { contentId: 'plex:584614', title: 'Faith', state: 'playing' } } };

  it('Keep music stops only the photos', async () => {
    session.snapshot = withMusic;
    const onStop = vi.fn();
    wrap(<StopHarness target={REMOTE} onStop={onStop} />);
    fireEvent.click(screen.getByTestId('stop'));
    expect(onStop).not.toHaveBeenCalled();
    expect(await screen.findByTestId('pf-stop-guard')).toHaveTextContent('Keep the music playing?');
    fireEvent.click(screen.getByTestId('pf-stop-keep-music'));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith({ keepMusic: true });
    expect(session.controller.sessionControls.musicBehind).not.toHaveBeenCalled();
  });

  it('Stop music too stops both', async () => {
    session.snapshot = withMusic;
    const onStop = vi.fn();
    wrap(<StopHarness target={REMOTE} onStop={onStop} />);
    fireEvent.click(screen.getByTestId('stop'));
    fireEvent.click(await screen.findByTestId('pf-stop-both'));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith({ keepMusic: false });
    expect(session.controller.sessionControls.musicBehind).toHaveBeenCalledWith('stop');
  });

  it('cancels on Escape without a dismiss stack or a stop command', async () => {
    session.snapshot = withMusic;
    const onStop = vi.fn();
    wrap(<StopHarness target={REMOTE} onStop={onStop} />);
    fireEvent.click(screen.getByTestId('stop'));
    expect(await screen.findByTestId('pf-stop-guard')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId('pf-stop-cancel'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('pf-stop-guard')).toBeNull());
    expect(onStop).not.toHaveBeenCalled();
    expect(session.controller.sessionControls.musicBehind).not.toHaveBeenCalled();
  });

  it('releases Escape when an external stop removes the prompt from its transport', async () => {
    session.snapshot = withMusic;
    const onStop = vi.fn();
    const onBaseDismiss = vi.fn();
    const view = renderPrompt => (
      <MantineProvider><DismissStackProvider onBaseDismiss={onBaseDismiss}>
        <StopHarness target={REMOTE} onStop={onStop} renderPrompt={renderPrompt} />
      </DismissStackProvider></MantineProvider>
    );
    const { rerender } = render(view(true));
    fireEvent.click(screen.getByTestId('stop'));
    expect(await screen.findByTestId('pf-stop-guard')).toBeInTheDocument();

    session.snapshot = { state: 'idle', currentItem: null };
    rerender(view(false));
    expect(screen.queryByTestId('pf-stop-guard')).toBeNull();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(onBaseDismiss).toHaveBeenCalledTimes(1));
    expect(onStop).not.toHaveBeenCalled();

    session.snapshot = withMusic;
    rerender(view(true));
    expect(screen.queryByTestId('pf-stop-guard')).toBeNull();
  });

  it('dismisses a prompt when music ends and restores the still-visible Stop button', async () => {
    session.snapshot = withMusic;
    const onStop = vi.fn();
    const view = <MantineProvider><StopHarness target={REMOTE} onStop={onStop} /></MantineProvider>;
    const { rerender } = render(view);
    const opener = screen.getByTestId('stop');
    fireEvent.click(opener);
    const cancel = await screen.findByTestId('pf-stop-cancel');
    cancel.focus();

    session.snapshot = { ...withMusic, controls: {} };
    rerender(<MantineProvider><StopHarness target={REMOTE} onStop={onStop} /></MantineProvider>);
    await waitFor(() => expect(screen.queryByTestId('pf-stop-guard')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(onStop).not.toHaveBeenCalled();
  });

  it('no music: Stop just stops', () => {
    session.snapshot = { ...withMusic, controls: {} };
    const onStop = vi.fn();
    wrap(<StopHarness target={REMOTE} onStop={onStop} />);
    fireEvent.click(screen.getByTestId('stop'));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith({ keepMusic: false });
    expect(screen.queryByTestId('pf-stop-guard')).toBeNull();
  });
});

describe('Shown briefly on a screen (PLAY.8a)', () => {
  it('says what is shown and closes it remotely', async () => {
    session.snapshot = { state: 'paused', currentItem: { contentId: 'plex:1', format: 'video' },
      controls: { brief: { kind: 'camera', label: 'Doorbell · from Doorbell', remainingSeconds: 25 } } };
    wrap(<PlayerFeatureControls target={REMOTE} />);
    expect(screen.getByTestId('pf-brief')).toHaveTextContent('Showing Doorbell · from Doorbell · 25s');
    fireEvent.click(screen.getByTestId('pf-brief-close'));
    await waitFor(() => expect(session.controller.sessionControls.closeBrief).toHaveBeenCalled());
  });
});

describe('long subtitle lists (smart long lists, 2026-11-26)', () => {
  const many = {
    contentId: 'plex:9', source: 'plex',
    audio: [{ id: 'a1', language: 'eng', label: 'English' }],
    subtitles: ['eng', 'fra', 'deu', 'spa', 'ita', 'jpn', 'kor', 'por'].map((language, i) => ({ id: `s${i}`, language, label: language.toUpperCase() })),
    selected: { audio: 'a1', subtitle: 's6' },
  };
  const shownSubs = () => [...screen.getByTestId('pf-subtitles-menu').querySelectorAll('[data-testid^="pf-subtitle-"]')].map((el) => el.dataset.testid);

  beforeEach(() => { localStorage.clear(); });

  it('Off, the current track and three more, ranked by the languages used last; the rest under More', async () => {
    localStorage.setItem('media-app.track-languages', JSON.stringify({ subtitle: ['spa', 'jpn'], audio: [] }));
    session.snapshot = { state: 'playing', currentItem: { contentId: 'plex:9', format: 'dash_video' }, controls: { tracks: many } };
    wrap(<PlayerFeatureControls target={REMOTE} />);
    fireEvent.click(screen.getByTestId('pf-subtitles'));
    await screen.findByTestId('pf-subtitles-menu');
    expect(shownSubs()).toEqual(['pf-subtitle-off', 'pf-subtitle-s3', 'pf-subtitle-s5', 'pf-subtitle-s0', 'pf-subtitle-s6']);
    expect(screen.getByTestId('pf-subtitles-more')).toHaveTextContent('More (4)');
    fireEvent.click(screen.getByTestId('pf-subtitles-more'));
    expect(shownSubs()).toHaveLength(9);
  });

  it('choosing a track remembers its language', async () => {
    session.snapshot = { state: 'playing', currentItem: { contentId: 'plex:9', format: 'dash_video' }, controls: { tracks: many } };
    wrap(<PlayerFeatureControls target={REMOTE} />);
    fireEvent.click(screen.getByTestId('pf-subtitles'));
    fireEvent.click(await screen.findByTestId('pf-subtitle-s1'));
    expect(JSON.parse(localStorage.getItem('media-app.track-languages')).subtitle).toEqual(['fra']);
  });
});
