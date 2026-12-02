// The specs for audio / subtitle tracks, playback quality and a note's Put it
// back (peek/intentControls.js; M25, M28, M30). Fixtures use the shapes real
// screens publish: controls.tracks (playerFeatures plexTracksFromMetadata,
// subtitles off is `selected.subtitle: null`), the quality fields
// playerSessionBridge's normalizePlayableItem spreads onto currentItem, and
// controls.notes (screenSessionControls: a note stays after Put it back, its
// `putBack` goes null).
import { describe, it, expect } from 'vitest';
import {
  CONTROL_SPECS, tracksAsked, shownTracks, qualityOf, putBackSpec, controlSpec,
} from "./intentControls.js";

const say = (fn, args) => (typeof fn === 'function' ? fn(args) : fn);

const tracksSnap = (selected) => ({
  currentItem: { contentId: 'plex:1', format: 'video' },
  controls: { tracks: { source: 'plex', audio: [{ id: 'a1' }, { id: 'a2' }], subtitles: [{ id: 's1' }, { id: 's2' }], selected } },
});

describe('CONTROL_SPECS.tracks', () => {
  const spec = CONTROL_SPECS.tracks;

  it('reads controls.tracks.selected; nothing to compare without controls', () => {
    expect(spec.read(tracksSnap({ audio: 'a1', subtitle: null }))).toEqual({ audio: 'a1', subtitle: null });
    expect(spec.read({ currentItem: { contentId: 'plex:1' }, controls: { tracks: null } })).toBeNull();
    expect(spec.read({})).toBeUndefined();
    // Tracks published for another item are not this item's.
    const stale = tracksSnap({ audio: 'a1', subtitle: 's1' });
    stale.controls.tracks.contentId = 'plex:9';
    expect(spec.read(stale)).toBeUndefined();
  });

  it('matches equal on the ids the target names; Off is no subtitle', () => {
    expect(spec.matches({ audio: 'a1', subtitle: 's2' }, { subtitle: 's2' })).toBe(true);
    expect(spec.matches({ audio: 'a1', subtitle: 's1' }, { subtitle: 's2' })).toBe(false);
    expect(spec.matches({ audio: 'a1', subtitle: null }, { subtitle: null })).toBe(true);
    expect(spec.matches({ audio: 'a2', subtitle: null }, { audio: 'a2', subtitle: 's1' })).toBe(false);
    expect(spec.matches(null, { audio: 'a2' })).toBe(false);
  });

  it('tracksAsked merges a press into the open ask, Off as null', () => {
    expect(tracksAsked(null, { subtitle: 'off' })).toEqual({ subtitle: null });
    expect(tracksAsked({ subtitle: 's1' }, { audio: 'a2' })).toEqual({ subtitle: 's1', audio: 'a2' });
    expect(tracksAsked({ subtitle: 's1' }, { subtitle: 's2' })).toEqual({ subtitle: 's2' });
  });

  it('shownTracks draws the asked ids over the published selection while open', () => {
    const tracks = tracksSnap({ audio: 'a1', subtitle: null }).controls.tracks;
    expect(shownTracks(tracks, { showIntent: true, value: { subtitle: 's2' } }).selected).toEqual({ audio: 'a1', subtitle: 's2' });
    expect(shownTracks(tracks, { showIntent: false, value: { audio: 'a1', subtitle: null } })).toBe(tracks);
    expect(shownTracks(null, { showIntent: true, value: { subtitle: 's2' } })).toBeNull();
  });

  it('words name the screen; a refused track says why', () => {
    expect(say(spec.words.pending, { value: { subtitle: 's2' }, screen: 'Office' })).toBe("Changing Office's subtitles…");
    expect(say(spec.words.pending, { value: { audio: 'a2' }, screen: 'Office' })).toBe("Changing Office's audio…");
    expect(say(spec.words.pending, { value: { subtitle: 's2', audio: 'a2' }, screen: 'Office' })).toBe("Changing Office's audio and subtitles…");
    expect(say(spec.words.pending, { value: { subtitle: null }, screen: 'Office' })).toBe("Changing Office's subtitles…");
    expect(say(spec.words.contradicted, { screen: 'Office', code: 'UNKNOWN_TRACK' })).toBe("That track isn't available on Office");
    expect(say(spec.words.contradicted, { screen: 'Office' })).toBe("Office didn't take that change");
  });
});

describe('CONTROL_SPECS.quality', () => {
  const spec = CONTROL_SPECS.quality;

  it("reads the current item's quality (its overrides when it has them)", () => {
    expect(spec.read({ currentItem: { contentId: 'plex:1', maxResolution: '1080' } })).toEqual({ maxResolution: '1080' });
    expect(spec.read({ currentItem: { contentId: 'plex:1', maxResolution: '1080', qualityOverrides: {} } })).toEqual({});
    expect(spec.read({ currentItem: null })).toBeNull();
    expect(spec.read(null)).toBeUndefined();
    expect(qualityOf({ currentItem: { contentId: 'plex:1', maxResolution: 'huge' } })).toBeUndefined();
  });

  it('matches the asked quality equal', () => {
    expect(spec.matches({ maxResolution: '720', adaptive: false }, { adaptive: false, maxResolution: '720' })).toBe(true);
    expect(spec.matches({ maxResolution: '720' }, { maxResolution: '720', adaptive: false })).toBe(false);
    expect(spec.matches({}, {})).toBe(true);
    expect(spec.matches(null, {})).toBe(false);
  });

  it('words name the screen', () => {
    expect(say(spec.words.pending, { screen: 'Office' })).toBe("Changing Office's playback quality…");
    expect(say(spec.words.contradicted, { screen: 'Office' })).toBe("Office's playback quality didn't change");
  });
});

describe('putBack:<noteId>', () => {
  const notesSnap = (notes) => ({ controls: { notes } });
  const offer = { availableUntil: '2026-12-02T12:05:00.000Z' };

  it('reads whether that note still offers Put it back (the screen keeps the note; its putBack goes null)', () => {
    const spec = putBackSpec('n1');
    expect(spec.read(notesSnap([{ id: 'n1', putBack: offer }]))).toBe(true);
    expect(spec.read(notesSnap([{ id: 'n1', putBack: null }]))).toBe(false);
    expect(spec.read(notesSnap([{ id: 'n2', putBack: offer }]))).toBe(false);
    expect(spec.read({})).toBeUndefined();
    expect(spec.matches(false, false)).toBe(true);
    expect(spec.matches(true, false)).toBe(false);
  });

  it('controlSpec finds it by the control name; words name the screen', () => {
    const spec = controlSpec('putBack:n1');
    expect(spec.read(notesSnap([{ id: 'n1', putBack: offer }]))).toBe(true);
    expect(controlSpec('volume')).toBe(CONTROL_SPECS.volume);
    expect(say(spec.words.pending, { screen: 'Office' })).toBe('Putting it back on Office…');
    expect(say(spec.words.contradicted, { screen: 'Office' })).toBe("Office didn't put it back");
    expect(say(spec.words.contradicted, { screen: 'Office', code: 'PUT_BACK_UNAVAILABLE' }))
      .toBe("Can't put it back on Office: something newer is playing there, or it was too long ago");
  });
});
