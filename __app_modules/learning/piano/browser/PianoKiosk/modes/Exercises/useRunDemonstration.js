import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildNoteTimeline, buildStepTimeline, buildTempoMap } from '../../../../../../../__capabilities/music-notation/browser/scoreTimeline.js';
import { useScoreTransport } from '../../score/useScoreTransport.js';
import { usePianoMidi } from '../../PianoMidiContext.jsx';
import { noteSent } from '../../midiEchoLedger.js';

/** Silence before the first note, so the cursor is on it before it sounds. */
export const DEMO_LEAD_MS = 400;
const NO_NOTES = new Map();
const nowMs = () => globalThis.performance?.now?.() ?? Date.now();

/**
 * The demonstration timeline of a run's own expectation: one `step` per event (the cursor) and the
 * notes as note_on/note_off, shifted so the first onset lands after `DEMO_LEAD_MS`. The expectation's
 * tempo map is already the take's (ScorePassage scales it), so the demonstration plays at the tempo
 * the child is about to play. Pure.
 */
export function demonstrationTimeline(expectation) {
  const events = expectation?.events ?? [];
  if (!events.length) return { timeline: [], totalMs: 0 };
  const map = buildTempoMap(expectation.tempoMap);
  const notes = events.flatMap((event) => (event.notes ?? []).map((note) => ({ ...note,
    onsetQuarter: event.onsetQuarter, durationQuarters: note.durationQuarters ?? event.durationQuarters ?? 1 })));
  const steps = buildStepTimeline(events, map).map((step) => ({ ...step, type: 'step' }));
  const all = [...steps, ...buildNoteTimeline(notes, map)];
  const first = Math.min(...steps.map((step) => step.t));
  const timeline = all.map((event) => ({ ...event, t: event.t - first + DEMO_LEAD_MS }))
    .sort((a, b) => a.t - b.t || (a.type === 'step' ? -1 : b.type === 'step' ? 1 : 0));
  return { timeline, totalMs: timeline.at(-1).t };
}

/**
 * Listen, inside the drill: the passage played to the child on the piano, with the cursor on the
 * event that is sounding and its keys lit, and how far through it is. `active` starts it from the top;
 * `playing` false pauses it where it is; inactive stops it and silences the piano. `onDone` fires once
 * when it reaches the end. It never touches the take: the run ignores the keys while it is active.
 */
export default function useRunDemonstration({ expectation, active, playing = true, onDone }) {
  const { sendNoteAt, sendNoteOffAt, sendPanic } = usePianoMidi();
  const { timeline, totalMs } = useMemo(() => demonstrationTimeline(expectation), [expectation]);
  const [index, setIndex] = useState(-1);
  const [sounding, setSounding] = useState(NO_NOTES);
  const [progress, setProgress] = useState(0);
  const sent = useRef(false);
  // The demonstration's own notes handed to the piano and not yet released: pitch -> the due times of its note-ons
  // (performance.now() domain, one per sounding instance). A key that ends the coach's Listen releases only these
  // (`releaseForKey`); those on a pitch the child is holding wait in `pendingRelease` (pitch -> latest note-on due
  // time) until the child's key comes up (`releaseKept`), or the hook unmounts.
  const outstanding = useRef(new Map());
  const pendingRelease = useRef(new Map());
  const keyReleased = useRef(false);
  const onDoneRef = useRef(onDone); onDoneRef.current = onDone;
  const transport = useScoreTransport({ timeline,
    onSchedule: (event, at) => {
      sent.current = true;
      if (event.type === 'note_on') {
        outstanding.current.set(event.note, [...(outstanding.current.get(event.note) ?? []), at]);
        // The piano echoes what it is sent back to MIDI in: the run must know this note-on is ours (midiEchoLedger.js),
        // stamped when it is due to sound (`at`, performance.now()) on the epoch clock the MIDI store stamps keys with.
        if (sendNoteAt?.(event.note, event.velocity ?? 80, at)) noteSent(event.note, Date.now() + (at - nowMs()));
      } else {
        const left = (outstanding.current.get(event.note) ?? []).slice(1);
        if (left.length) outstanding.current.set(event.note, left); else outstanding.current.delete(event.note);
        sendNoteOffAt?.(event.note, at);
      }
    },
    onEvent: (event) => {
      if (event.type === 'step') setIndex(event.index);
      else if (event.type === 'note_on') setSounding((held) => new Map(held).set(event.note, { velocity: 1 }));
      else if (event.type === 'note_off') setSounding((held) => { const next = new Map(held); next.delete(event.note); return next; });
    },
    onDone: () => { setProgress(1); setSounding(NO_NOTES); onDoneRef.current?.(); },
  });
  const silence = useCallback(() => {
    outstanding.current.clear();
    if (!sent.current) return;
    sendPanic?.();
    // MIDI's timestamp queue cannot be recalled; flush it after the lookahead.
    globalThis.setTimeout(() => sendPanic?.(), transport.lookaheadMs + 60);
  }, [sendPanic, transport.lookaheadMs]);
  const { play, pause, stop, seek, getPosition } = transport;
  /**
   * A KEY ended the coach's Listen (LISTEN FIRST, 2026-12-02): the piano plays its own sound, so an all-notes-off would
   * cut the note the child just struck. Stop scheduling, and release only the demonstration's own notes still held or
   * still due, each after its own note-on. A pitch the child is holding (`keep`) is released when their key comes up
   * (`releaseKept`), never under it. No panic on this path: the deactivation that follows skips it once. Note-ons
   * already handed to the piano inside the lookahead cannot be recalled without a panic: they still sound, briefly.
   */
  const releaseForKey = useCallback((keep = []) => {
    stop();
    keyReleased.current = true;
    const now = nowMs();
    for (const [note, ons] of outstanding.current) {
      const lastOn = Math.max(...ons.filter(Number.isFinite), -Infinity);
      if (keep.includes(note)) { pendingRelease.current.set(note, Math.max(pendingRelease.current.get(note) ?? -Infinity, lastOn)); continue; }
      for (const onAt of ons) sendNoteOffAt?.(note, Math.max(now, Number.isFinite(onAt) ? onAt + 1 : now));
    }
    outstanding.current.clear();
  }, [stop, sendNoteOffAt]);
  /** The child's keys came up: release the demonstration's notes held back on those pitches (after their note-ons). */
  const releaseKept = useCallback((pitches = []) => {
    if (!pendingRelease.current.size) return;
    const now = nowMs();
    for (const note of pitches) {
      if (!pendingRelease.current.has(note)) continue;
      const onAt = pendingRelease.current.get(note);
      pendingRelease.current.delete(note);
      sendNoteOffAt?.(note, Math.max(now, Number.isFinite(onAt) ? onAt + 1 : now));
    }
  }, [sendNoteOffAt]);
  const sendNoteOffAtRef = useRef(sendNoteOffAt); sendNoteOffAtRef.current = sendNoteOffAt;
  // Leaving with notes still held back: a note-off for each (never a panic over the child's keys).
  useEffect(() => () => {
    const now = nowMs();
    for (const [note, onAt] of pendingRelease.current) sendNoteOffAtRef.current?.(note, Math.max(now, Number.isFinite(onAt) ? onAt + 1 : now));
    pendingRelease.current.clear();
  }, []);
  const live = active && timeline.length > 0;
  useEffect(() => {
    if (!live) return undefined;
    seek(0); setIndex(-1); setSounding(NO_NOTES); setProgress(0);
    return () => {
      stop(); setIndex(-1); setSounding(NO_NOTES); setProgress(0);
      if (keyReleased.current) { keyReleased.current = false; outstanding.current.clear(); } else silence();
    };
  }, [live, seek, stop, silence]);
  useEffect(() => {
    if (!live) return;
    if (playing) play();
    else { pause(); setSounding(NO_NOTES); silence(); }
  }, [live, playing, play, pause, silence]);
  useEffect(() => {
    if (!live || !playing) return undefined;
    const timer = globalThis.setInterval(() => setProgress(Math.min(1, getPosition() / Math.max(1, totalMs))), 100);
    return () => globalThis.clearInterval(timer);
  }, [live, playing, getPosition, totalMs]);
  return { active: live, index, sounding, progress, totalMs, releaseForKey, releaseKept };
}
