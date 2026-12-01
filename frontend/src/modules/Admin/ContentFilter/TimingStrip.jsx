import { useEffect, useRef, useState } from 'react';
import { Playhead } from './Playhead.jsx';
import { Waveform } from './Waveform.jsx';
import { usePeaks, overlaps } from './reviewPeaks.js';
import { PendingMark } from './PendingMark.jsx';
import { stripView } from './stripView.js';
import { NUDGE_SEC, NUDGE_BIG_SEC } from './useReviewKeys.js';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';

/**
 * A part's timing as a mini timeline (owner, 2026-11-22: "a mini timeline with handlebars i can
 * drag"): a window around the part with a tick every second, the part's span as a band with a
 * handle at each end, and the film's playhead. Drag a handle, or focus it with Tab and use ← →
 * (50 ms; with Shift 250 ms) and Home / End (put it at the playhead). A handle dragged with the
 * pointer does not keep the keyboard: ← → go on stepping through the parts (review 2026-11-22).
 * Each band carries its part's label (the word to listen for); a band too narrow for it shows an
 * ellipsis, and hovering the band names it in full. Bands take pointer events only for that tooltip:
 * presses, clicks and right-clicks still reach the track.
 * `applying`: a save is in flight; the marker under the band jumps to the new span at once, in a
 * pending colour, and returns to grey once the film's timing is refreshed.
 * A click on the strip seeks the film there. It only edits `span`; RowEditor saves it.
 *
 * Gestures (owner, 2026-11-30, the confirmed table): a click (under DRAG_PX of movement) seeks
 * everywhere. On the ruler (the tick rail at the top) a drag pans the window, as a manual pan; a
 * double-click fits the part in hand. On empty track a drag selects a range and the strip zooms to
 * it. A press on a neighbour's band makes that part the part in hand (`onPick`), the playhead stays.
 * Edges and the part in hand's band drag as before. The wheel zooms at the pointer (d3-zoom's rate,
 * applied once a frame); Shift + wheel or a sideways scroll pans.
 */
export const MIN_GAP = 0.05;
const MIN_WINDOW = 12;
const LABEL_STEPS = [5, 10, 15, 30, 60, 120, 300, 600];
// Labels sit right of their tick; past this share of the track there is no room for one.
const LABEL_UNTIL = 0.86;
const round2 = (v) => Math.round(v * 100) / 100;
const round3 = (v) => Math.round(v * 1000) / 1000;

const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : `${m}`);
/** m:ss.ss, or h:mm:ss.ss from an hour on (hundredths: a hand-set edge is finer than the list's tenths). */
export function fineTimecode(t) {
  if (!Number.isFinite(t)) return '';
  const hundredths = Math.round(t * 100);
  const m = Math.floor(hundredths / 6000);
  const s = (hundredths % 6000) / 100;
  return `${hm(m)}:${s < 10 ? '0' : ''}${s.toFixed(2)}`;
}
const clock = (t) => `${hm(Math.floor(t / 60))}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
/** "44:24.30–44:25.10, 0.8 s" */
export const spanText = ([a, b]) => `${fineTimecode(a)}–${fineTimecode(b)}, ${Number((b - a).toFixed(2))} s`;

/** The window a span opens in: the part ± 6 s or ± half its length, at least 12 s wide, from 0. */
export function windowFor([a, b]) {
  const pad = Math.max(6, (b - a) / 2);
  let from = a - pad;
  let to = b + pad;
  if (to - from < MIN_WINDOW) { const more = (MIN_WINDOW - (to - from)) / 2; from -= more; to += more; }
  if (from < 0) { to -= from; from = 0; }
  return [Math.floor(from), Math.ceil(to)];
}

// Wheel zoom (owner, 2026-11-30: the old 1.25 a notch was too sensitive): d3-zoom's rate, the window
// scales by 2 ** (dy * WHEEL_RATE) with dy in pixels, ×10 with Ctrl (a trackpad pinch sends Ctrl).
const WHEEL_RATE = 0.002;
const LINE_PX = 16;
const ZOOM_MIN = 1;
const ZOOM_MAX = 600;
/**
 * The window after zooming by `factor` (> 1 out, < 1 in) around the time `at`: `at` stays under the
 * pointer, the width stays within ZOOM_MIN..ZOOM_MAX seconds, and the window never starts before 0.
 */
export function zoomWindow([from, to], at, factor) {
  const width = to - from;
  const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, width * factor));
  const share = width > 0 ? Math.min(1, Math.max(0, (at - from) / width)) : 0.5;
  let a = at - share * next;
  if (a < 0) a = 0;
  return [round3(a), round3(a + next)];
}
/** A wheel event's vertical delta in pixels: lines × 16, pages × the track width, Ctrl × 10. */
export function wheelPx(e, trackWidth) {
  const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? trackWidth : 1;
  return (e.deltaY || 0) * unit * (e.ctrlKey ? 10 : 1);
}
/** The factor one wheel event scales the window's width by (> 1 out, < 1 in). */
export const wheelFactor = (e, trackWidth) => 2 ** (wheelPx(e, trackWidth) * WHEEL_RATE);
/** A requested range as a window: ordered, 1 s to 10 min wide around its middle, never before 0. */
export function fitWindow([a, b]) {
  let from = Math.min(a, b);
  let to = Math.max(a, b);
  const w = to - from;
  const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, w));
  if (next !== w) { const mid = (from + to) / 2; from = mid - next / 2; to = mid + next / 2; }
  if (from < 0) { to -= from; from = 0; }
  return [round3(from), round3(to)];
}
/** The window moved by `by` seconds, never before 0. */
export function panWindow([from, to], by) {
  const a = Math.max(0, from + by);
  return [round3(a), round3(a + (to - from))];
}

const SCRUB_MS = 100;
// Movement under this is a click (seek); more is a drag.
const DRAG_PX = 4;
// After a double-click fits the part, the seeks of its two clicks do not count as a jump that
// resumes following the playhead.
const FIT_HOLD_MS = 1000;
// jsdom (and a hidden tab) may lack requestAnimationFrame: a 16 ms timer stands in (as Playhead.jsx).
const nextFrame = (cb) => (typeof window.requestAnimationFrame === 'function' ? window.requestAnimationFrame(cb) : setTimeout(cb, 16));
const cancelFrame = (id) => (typeof window.cancelAnimationFrame === 'function' ? window.cancelAnimationFrame(id) : clearTimeout(id));
const FOLLOW_MS = 250;
const FOLLOW_STILL_TICKS = 2;
const FOLLOW_SEEK_SEC = 2;
const FOCUS = '__focus';
// The reach of an edge for a press on the track; a press on a handle's own box always takes it.
const GRAB_PX = 16;

/**
 * `neighbours` (Fable design 2026-11-22, owner: two bleeps close together must both show and be
 * adjustable): other parts that overlap the window, `{ id, span, saved, editable, family, label }`.
 * They draw in their effect family's colour; an editable one has handles and reports through
 * `onNeighbourChange(id, span)`. Every dragged span is a draft until the card saves it.
 * `onPartMenu(row, { x, y })`: a right-click on a band opens that part's menu (PartMenu.jsx); the
 * part in hand's band passes `row`, a neighbour's its own `row`.
 */
export function TimingStrip({ span, saved = span, onChange = () => {}, onNotice = () => {}, disabled = false, lockedText = null, saving = false, minGap = MIN_GAP, onEdgeMove = null, neighbours = [], onNeighbourChange = () => {},
  row = null, onPartMenu = null, onPick = null, applying = false, onDragging = () => {},
  activeEdge = 0, onActiveEdge = () => {}, apiRef = null, channel = null }) {
  const [win, setWin] = useState(() => windowFor(saved));
  const segments = usePeaks(win[0], win[1]);
  const waved = segments.some((x) => overlaps(x, win[0], win[1]));
  const [dragging, setDragging] = useState(null);
  // A pan of the ruler or a range being drawn on empty track ('pan' | 'range'), and that range.
  const [gesture, setGesture] = useState(null);
  const [range, setRange] = useState(null);
  const track = useRef(null);
  const drag = useRef(null);
  const scrubAt = useRef(0);
  const suppressClick = useRef(false);
  // A new saved span re-frames the strip only when it is off screen, so a save keeps the zoom.
  useEffect(() => { setWin((w) => (saved[0] >= w[0] && saved[1] <= w[1] ? w : windowFor(saved))); }, [saved[0], saved[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  // The wheel zooms around the pointer; a sideways scroll (or Shift + wheel) pans. Deltas add up and
  // apply once an animation frame (a trackpad sends dozens a second). Non-passive, so the page does
  // not scroll under the strip.
  useEffect(() => {
    const el = track.current;
    if (!el) return undefined;
    let pending = null;
    let frame = null;
    const flush = () => {
      frame = null;
      const acc = pending;
      pending = null;
      if (!acc) return;
      setWin((w) => {
        let next = w;
        if (acc.panPx) next = panWindow(next, (acc.panPx / acc.boxWidth) * (next[1] - next[0]));
        if (acc.zoomPx) next = zoomWindow(next, next[0] + acc.share * (next[1] - next[0]), 2 ** (acc.zoomPx * WHEEL_RATE));
        return next;
      });
    };
    const onWheel = (e) => {
      const box = el.getBoundingClientRect();
      if (!box.width) return;
      e.preventDefault();
      follow.current.manual = true; // a manual pan or zoom beats following the playhead (2026-11-30)
      pending = pending || { panPx: 0, zoomPx: 0, share: 0.5, boxWidth: box.width };
      pending.boxWidth = box.width;
      // Shift + wheel pans. Chrome turns it into a sideways scroll (deltaX, deltaY 0), others keep
      // deltaY: take whichever moved. A trackpad's own sideways swipe pans too.
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const unit = e.deltaMode === 1 ? LINE_PX : e.deltaMode === 2 ? box.width : 1;
        pending.panPx += (e.shiftKey ? (e.deltaY || e.deltaX) : e.deltaX) * unit;
      } else if (e.deltaY) {
        pending.zoomPx += wheelPx(e, box.width);
        pending.share = Math.min(Math.max(e.clientX - box.left, 0), box.width) / box.width;
      }
      if (frame == null) frame = nextFrame(flush);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => { el.removeEventListener('wheel', onWheel); if (frame != null) cancelFrame(frame); };
  }, []);
  // A range dragged on the timeline lanes zooms the strip to it (stripView.request, 2026-11-30).
  useEffect(() => stripView.onRequest((w) => { follow.current.manual = true; setWin(fitWindow(w)); }), []);
  // The timeline outlines this window (stripView.js).
  useEffect(() => { stripView.set(win); }, [win[0], win[1]]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => stripView.set(null), []);
  // The strip goes where the film goes (owner, 2026-11-30: add or edit off the visible strip): a seek
  // outside the window centres it on the playhead at the same zoom; playing past the end pages on.
  const draggingNow = useRef(false);
  draggingNow.current = Boolean(dragging) || gesture === 'pan';
  // A manual pan or zoom takes precedence over following (owner, 2026-11-30: Shift+wheel while the
  // film played fought the follow). It lasts until playback resumes after a pause (the playhead held
  // still for FOLLOW_STILL_TICKS, then moves) or a seek jumps more than FOLLOW_SEEK_SEC.
  const follow = useRef({ manual: false, lastT: null, still: 0, holdUntil: 0 });
  useEffect(() => {
    const timer = setInterval(() => {
      const t = previewStore.currentTime();
      const f = follow.current;
      if (t != null) {
        if (f.lastT != null) {
          const step = Math.abs(t - f.lastT);
          if (step > FOLLOW_SEEK_SEC) { if (Date.now() >= f.holdUntil) f.manual = false; f.still = 0; }
          else if (step < 0.01) f.still += 1;
          else { if (f.still >= FOLLOW_STILL_TICKS) f.manual = false; f.still = 0; }
        }
        f.lastT = t;
      }
      if (t == null || draggingNow.current || f.manual) return;
      setWin((w) => {
        if (t >= w[0] && t <= w[1]) return w;
        const width = w[1] - w[0];
        const paging = t > w[1] && t - w[1] < width * 0.25;
        return panWindow(w, (paging ? t - width * 0.1 : t - width / 2) - w[0]);
      });
    }, FOLLOW_MS);
    return () => clearInterval(timer);
  }, []);

  // minGap: the narrowest a part's span may be (a padded part cannot be narrower than its pads).
  const parts = [{ id: FOCUS, span, saved, editable: true, focus: true, minGap },
    ...neighbours.filter((n) => n.span[1] >= win[0] && n.span[0] <= win[1])];
  const spanOf = (id) => parts.find((x) => x.id === id)?.span;
  // A part that crosses another (a new part marked across a saved one, Task 10) is hatched, and the
  // parts it crosses do not limit its handles: only the ones wholly before or after it do.
  const crosses = (p, q) => p[0] < q[1] && q[0] < p[1];
  // Only a neighbour on the same channel makes an overlap (a word inside a blur is normal); with no
  // channel known on either side, any crossing counts. The handle limits below ignore every part it crosses.
  const overlap = neighbours.some((n) => crosses(span, n.span) && (!channel || !n.channel || n.channel === channel));
  const limitsFor = (id, cur) => parts.filter((x) => x.id !== id && !crosses(cur, x.span));
  const report = (id, next) => (id === FOCUS ? onChange(next) : onNeighbourChange(id, next));

  const width = win[1] - win[0];
  const pct = (t) => `${((t - win[0]) / width) * 100}%`;
  const timeAt = (clientX) => {
    const box = track.current?.getBoundingClientRect();
    if (!box?.width) return null;
    return win[0] + (Math.min(Math.max(clientX - box.left, 0), box.width) / box.width) * width;
  };
  const move = (id, edge, t, { grow = true } = {}) => {
    const cur = spanOf(id);
    if (!cur) return false;
    // A part never crosses another one in the window (review 2026-11-22: neighbours overlapped).
    const others = limitsFor(id, cur);
    const floor = Math.max(0, ...others.filter((x) => x.span[1] <= cur[0] + 1e-6).map((x) => x.span[1]));
    const ceil = Math.min(Infinity, ...others.filter((x) => x.span[0] >= cur[1] - 1e-6).map((x) => x.span[0]));
    const gap = parts.find((x) => x.id === id)?.minGap ?? MIN_GAP;
    let v = edge === 0 ? Math.min(Math.max(floor, t), cur[1] - gap) : Math.min(Math.max(t, cur[0] + gap), ceil);
    v = round3(v);
    if (grow && v <= win[0]) setWin([Math.max(0, Math.floor(v - 3)), win[1]]);
    else if (grow && v >= win[1]) setWin([win[0], Math.ceil(v + 3)]);
    if (v === cur[edge]) return false;
    report(id, edge === 0 ? [v, cur[1]] : [cur[0], v]);
    return true;
  };
  // The review keys' , and . reach the part in hand's edge through this (limits as for a drag).
  if (apiRef) apiRef.current = { nudge: (edge, bySec) => { if (disabled) return false; const cur = spanOf(FOCUS); return cur ? move(FOCUS, edge, cur[edge] + bySec) === true : false; } };

  // The track decides which handle a press means: the nearest edge bar within GRAB_PX, so two close
  // parts' handles never steal each other (review 2026-11-22). A press farther away is a click (seek).
  const grab = (e) => {
    // Only the main button: a right-click is the part menu, never a nudge.
    if (e.button != null && e.button !== 0) return;
    suppressClick.current = false;
    const box = track.current?.getBoundingClientRect();
    if (!box?.width) return;
    const x = e.clientX - box.left;
    const t0 = timeAt(e.clientX);
    const capture = () => { e.preventDefault?.(); e.currentTarget.setPointerCapture?.(e.pointerId); };
    // The ruler pans: a press that moves drags the window, one that does not is a click (seek).
    if (e.target?.closest?.('.cf-strip__ruler')) {
      capture();
      drag.current = { mode: 'pan', x: e.clientX, win, boxWidth: box.width, moved: false };
      return;
    }
    let best = null;
    // A press on a handle grabs that handle wherever in its box it lands (2026-11-30: the out
    // handle's box reaches 16 px past its edge, the reach was 12 px, so a press there seeked).
    const hit = e.target?.closest?.('[data-edge]');
    if (hit && parts.some((q) => q.editable && q.id === hit.getAttribute('data-part'))) {
      if (disabled) return;
      best = { id: hit.getAttribute('data-part'), edge: Number(hit.getAttribute('data-edge')), d: 0 };
    }
    // A press on a neighbour's band makes it the part in hand, the playhead where it is (owner,
    // 2026-11-30: words in quick succession share the strip and must be focusable there).
    if (!best && onPick && t0 != null && !(t0 >= span[0] && t0 <= span[1])) {
      const other = parts.find((q) => !q.focus && q.row && t0 >= q.span[0] && t0 <= q.span[1]);
      if (other) {
        e.preventDefault?.();
        suppressClick.current = true;
        onPick(other.row);
        return;
      }
    }
    // The nearest edge bar within GRAB_PX, so two close parts' handles never steal each other
    // (review 2026-11-22).
    for (const part of best || disabled ? [] : parts.filter((q) => q.editable)) {
      for (const edge of [0, 1]) {
        const d = Math.abs(((part.span[edge] - win[0]) / width) * box.width - x);
        if (d <= GRAB_PX && (!best || d < best.d)) best = { id: part.id, edge, d };
      }
    }
    // Away from an edge, a press inside an editable band takes the whole part: dragging moves it,
    // length kept (owner, 2026-11-30: "the duration is probably right, but the position needs
    // adjustment"). A press that does not move stays a click (seek).
    if (!best) {
      const inside = t0 == null ? null : parts.find((q) => q.editable && t0 >= q.span[0] && t0 <= q.span[1]);
      if (inside && disabled) return;
      if (inside) best = { id: inside.id, edge: 'both', d: 0 };
    }
    // Empty track: a drag selects a range and the strip zooms to it; a click seeks.
    if (!best) {
      if (t0 == null) return;
      capture();
      drag.current = { mode: 'range', x: e.clientX, t: t0, moved: false };
      return;
    }
    capture();
    if (best.id === FOCUS && best.edge !== 'both') onActiveEdge(best.edge);
    const t = timeAt(e.clientX);
    const from = spanOf(best.id);
    drag.current = { id: best.id, edge: best.edge, offset: t == null ? 0 : t - (best.edge === 'both' ? from[0] : from[best.edge]), x: e.clientX, moved: false };
    setDragging({ id: best.id, edge: best.edge });
    onDragging(true);
  };
  const trackMove = (e) => {
    const d = drag.current;
    if (!d) return;
    if (d.mode === 'pan' || d.mode === 'range') {
      if (!d.moved && Math.abs(e.clientX - d.x) < DRAG_PX) return;
      if (!d.moved) { d.moved = true; setGesture(d.mode); }
      if (d.mode === 'pan') {
        follow.current.manual = true; // a manual pan, as Shift + wheel
        setWin(panWindow(d.win, -((e.clientX - d.x) / d.boxWidth) * (d.win[1] - d.win[0])));
      } else {
        const t = timeAt(e.clientX);
        if (t != null) setRange([Math.min(d.t, t), Math.max(d.t, t)]);
      }
      return;
    }
    onMove(d.id, d.edge)(e);
  };
  const endGesture = (e, d) => {
    drag.current = null;
    setGesture(null);
    setRange(null);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const moved = d.moved || Math.abs(e.clientX - d.x) >= DRAG_PX;
    suppressClick.current = moved;
    // A cancelled press (the browser took the pointer) zooms nowhere.
    if (!moved || d.mode !== 'range' || e.type === 'pointercancel') return;
    const t = timeAt(e.clientX);
    if (t == null) return;
    follow.current.manual = true;
    setWin(fitWindow([round3(d.t), round3(t)]));
  };
  const trackUp = (e) => {
    const d = drag.current;
    if (!d) return;
    if (d.mode) { endGesture(e, d); return; }
    onUp(d.id, d.edge)(e);
    // A whole-part press that never moved is a click: it seeks, as a press on the strip always has.
    suppressClick.current = d.edge !== 'both' || d.moved;
    // A pointer drag never keeps the keyboard: ← → go on stepping through the parts.
    const focused = document.activeElement;
    if (focused?.getAttribute?.('role') === 'slider' && track.current?.contains(focused)) focused.blur();
  };
  // Double-click on the ruler: fit the part in hand (its usual window), held against the follow.
  const fit = () => {
    const f = follow.current;
    f.manual = true;
    f.holdUntil = Date.now() + FIT_HOLD_MS;
    setWin(windowFor(span));
  };
  const onMove = (id, edge) => (e) => {
    const d = drag.current;
    if (!d || d.id !== id || d.edge !== edge || disabled) return;
    const t = timeAt(e.clientX);
    if (t == null) return;
    if (edge === 'both') {
      if (!d.moved && Math.abs(e.clientX - d.x) < 3) return;
      d.moved = true;
      const s = shift(id, round2(t - d.offset));
      const at = Date.now();
      if (s != null && at - scrubAt.current >= SCRUB_MS) { scrubAt.current = at; previewStore.seekTo(s); }
      return;
    }
    const v = Math.min(Math.max(round2(t - d.offset), win[0]), win[1]);
    move(id, edge, v, { grow: false });
    // The part in hand: the card loops the film around the edge being dragged (onEdgeMove,
    // 2026-11-30). Otherwise the paused film follows the handle, so the edge is judged by eye.
    if (onEdgeMove && id === FOCUS) { onEdgeMove(edge, v); return; }
    const at = Date.now();
    if (at - scrubAt.current >= SCRUB_MS) { scrubAt.current = at; previewStore.seekTo(v); }
  };
  const onUp = (id, edge) => (e) => {
    const d = drag.current;
    if (!d || d.id !== id || d.edge !== edge) return;
    drag.current = null;
    setDragging(null);
    onDragging(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    e.currentTarget.blur?.();
    const v = spanOf(id)?.[edge];
    if (v <= win[0] && win[0] > 0) setWin([Math.max(0, win[0] - 3), win[1]]);
    else if (v >= win[1]) setWin([win[0], win[1] + 3]);
  };
  /** Move part `id` to start at `start`, length kept, never before 0 or across a neighbour. Returns the start. */
  const shift = (id, start) => {
    const cur = spanOf(id);
    if (!cur) return null;
    const len = cur[1] - cur[0];
    const others = limitsFor(id, cur);
    const floor = Math.max(0, ...others.filter((x) => x.span[1] <= cur[0] + 1e-6).map((x) => x.span[1]));
    const ceil = Math.min(Infinity, ...others.filter((x) => x.span[0] >= cur[1] - 1e-6).map((x) => x.span[0]));
    const s = round3(Math.min(Math.max(start, floor), ceil - len));
    if (s !== cur[0]) report(id, [s, round3(s + len)]);
    return s;
  };
  const onKey = (id, edge) => (e) => {
    if (disabled || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') { e.currentTarget.blur(); return; }
    const by = e.shiftKey ? NUDGE_BIG_SEC : NUDGE_SEC;
    if (id === FOCUS) onActiveEdge(edge);
    const cur = spanOf(id);
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') move(id, edge, cur[edge] + (e.key === 'ArrowLeft' ? -by : by));
    else if (e.key === 'Home' || e.key === 'End') {
      const t = previewStore.currentTime();
      if (t == null) onNotice('Play the film first.'); else move(id, edge, t);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const seek = (e) => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (e.target.closest?.('[role="slider"]')) return;
    const t = timeAt(e.clientX);
    if (t != null) previewStore.seekTo(round2(t));
  };

  // Right-click: the menu of the part under the pointer (the bands take no pointer events, so the
  // track finds it by time). Empty track keeps the browser's own menu.
  const partMenu = (e) => {
    if (!onPartMenu) return;
    const t = timeAt(e.clientX);
    if (t == null) return;
    const hit = parts.find((x) => x.focus && t >= x.span[0] && t <= x.span[1])
      || parts.find((x) => !x.focus && x.row && t >= x.span[0] && t <= x.span[1]);
    const target = hit?.focus ? row : hit?.row;
    if (!target) return;
    e.preventDefault();
    onPartMenu(target, { x: e.clientX, y: e.clientY });
  };

  // Zoomed in, the ticks go to tenths and the labels to whole seconds.
  const minor = width <= 3 ? 0.1 : width <= 12 ? 0.5 : width <= 60 ? 1 : width <= 300 ? 5 : 30;
  const labelStep = [1, ...LABEL_STEPS].find((st) => width / st <= 8) || 600;
  const ticks = [];
  for (let i = Math.ceil(win[0] / minor); i * minor <= win[1]; i += 1) ticks.push(Math.round(i * minor * 10) / 10);
  const handle = (part, edge) => {
    const name = `${part.focus ? '' : `${part.label}: `}${edge === 0 ? 'Start' : 'End'}`;
    const value = part.span[edge];
    const live = dragging && dragging.id === part.id && dragging.edge === edge;
    return (
      <span key={`${part.id}:${edge}`} data-part={part.id} data-edge={edge} role="slider" tabIndex={disabled ? -1 : 0} aria-label={name} aria-orientation="horizontal" aria-disabled={disabled || undefined}
        aria-valuemin={edge === 0 ? win[0] : round3(part.span[0] + (part.minGap ?? MIN_GAP))} aria-valuemax={edge === 0 ? round3(part.span[1] - (part.minGap ?? MIN_GAP)) : win[1]}
        aria-valuenow={value} aria-valuetext={fineTimecode(value)}
        title={`${name} ${fineTimecode(value)}: drag, or Tab to it and use ← → (50 ms; Shift 250 ms); Home or End sets it at the playhead`}
        className={`cf-strip__handle is-${edge === 0 ? 'start' : 'end'}${part.focus ? '' : ' is-neighbour'}${part.focus && edge === activeEdge ? ' is-active' : ''}${live ? ' is-dragging' : ''}`} style={{ left: pct(value) }}
        onMouseDown={(e) => e.preventDefault()} onFocus={() => { if (part.focus) onActiveEdge(edge); }} onKeyDown={onKey(part.id, edge)}>
        {live ? <span className="cf-strip__bubble">{fineTimecode(value)}</span> : null}
      </span>
    );
  };
  const changed = span[0] !== saved[0] || span[1] !== saved[1];
  const band = (a, b) => ({ left: pct(Math.max(a, win[0])), right: `${100 - parseFloat(pct(Math.min(b, win[1])))}%` });
  return (
    <div className={`cf-strip${disabled ? ' is-disabled' : saving ? ' is-saving' : ''}${disabled && lockedText ? ' is-run-locked' : ''}${dragging ? ' is-dragging' : ''}${gesture === 'pan' ? ' is-panning' : gesture === 'range' ? ' is-selecting' : ''}${onPick ? ' is-pickable' : ''}`} aria-label="Timing" aria-busy={saving || undefined}>
      {disabled && lockedText ? <span className="cf-strip__locked" role="note">{lockedText}</span> : null}
      <div className={`cf-strip__track${waved ? ' has-wave' : ''}`} ref={track} onClick={seek} title="Click to move the film here; drag to zoom to a range"
        onPointerDown={grab} onPointerMove={trackMove} onPointerUp={trackUp} onPointerCancel={trackUp} onContextMenu={partMenu}>
        <div className="cf-strip__ruler" onDoubleClick={fit} title="Click to move the film here; drag to pan; double-click to fit the part">
          {ticks.map((t) => (
            <span key={t} className={`cf-strip__tick${t % labelStep === 0 ? ' is-major' : ''}`} style={{ left: pct(t) }}>
              {t % labelStep === 0 && (t - win[0]) / width <= LABEL_UNTIL ? <span className="cf-strip__label">{clock(t)}</span> : null}
            </span>
          ))}
        </div>
        {range ? <span className="cf-strip__range" aria-hidden="true" style={band(range[0], range[1])} /> : null}
        {applying
          ? <span className="cf-strip__saved is-pending" title="Saving: not applied yet" style={band(span[0], span[1])} />
          : changed ? <span className="cf-strip__saved" style={band(saved[0], saved[1])} /> : null}
        {parts.filter((x) => !x.focus).map((x) => (
          <span key={x.id} className={`cf-strip__band is-neighbour is-${x.family || 'other'}${x.editable ? '' : ' is-locked'}`} style={band(x.span[0], x.span[1])} title={x.label}>
            {x.label ? <span className="cf-strip__bandlabel">{x.label}</span> : null}
          </span>
        ))}
        {/* Off the window (the strip followed the film away from it) the band is not drawn: its padding
            left a 12 px sliver at the edge that read as a part there (Task 10 render). */}
        {span[1] >= win[0] && span[0] <= win[1] ? (
          <span className={`cf-strip__band${overlap ? ' is-overlap' : ''}`} style={band(span[0], span[1])} title={overlap ? `${row?.label ?? 'This part'}: overlaps another part` : row?.label}>
            {row?.label ? <span className="cf-strip__bandlabel">{row.label}</span> : null}
          </span>
        ) : null}
        <Waveform from={win[0]} to={win[1]} segments={segments} />
        <PendingMark from={win[0]} span={win[1] - win[0]} className="cf-strip__pending" />
        <Playhead from={win[0]} span={win[1] - win[0]} className="cf-strip__playhead" testId="playhead" />
        {/* Handles in time order, so Tab walks the strip left to right. */}
        {parts.filter((x) => x.editable).flatMap((x) => [[x, 0], [x, 1]])
          .sort((a, b) => a[0].span[a[1]] - b[0].span[b[1]]).map(([x, edge]) => handle(x, edge))}
      </div>
    </div>
  );
}

export default TimingStrip;
