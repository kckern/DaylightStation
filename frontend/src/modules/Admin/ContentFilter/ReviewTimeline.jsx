import { useEffect, useRef, useState } from 'react';
import { Text } from '@mantine/core';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';
import { plays, rowAction } from './reviewScope.js';
import { timecode } from './ReviewList.jsx';
import { Button } from '../../../lib/ui/Button.jsx';
import { Playhead } from './Playhead.jsx';
import { useStripView } from './stripView.js';

/**
 * Two lanes for the rows in the current scope: the whole film, and a window around the cursor.
 * Everything on a lane goes somewhere when clicked (owner, 2026-11-22: "anything on a timeline, you
 * click it, it should go there"): a mark, or a click within 6 px of one, takes that part (and the
 * film seeks to it); a click on empty track seeks the film there and keeps the part in hand.
 * Colour = action, a ring = the cursor, faded = a verdict is in, an orange edge = redo; the amber
 * line is the film's playhead. A right-click on a mark opens that part's menu (PartMenu.jsx).
 */
export const WINDOW_SEC = 90;
const NEAR_PX = 6;
// The Film lane packs a whole film's parts: only a direct hit takes a part there, so a click between
// marks seeks (owner, 2026-11-30: "better seeking, even to empty areas").
const FILM_REACH_PX = 0;
const SCRUB_MS = 80;
const FOLLOW_MS = 250;
const LENGTH_MS = 1000;
const pct = (v) => `${Math.max(0, Math.min(100, v * 100))}%`;

function Lane({ name, label, title, rows, from, span, selectedId, onSelect, onPartMenu, reach = NEAR_PX, views = [] }) {
  const track = useRef(null);
  const scrub = useRef(null);
  const [hover, setHover] = useState(null);
  const timeAt = (clientX) => {
    const box = track.current?.getBoundingClientRect();
    if (!box?.width) return null;
    const x = Math.min(Math.max(clientX - box.left, 0), box.width);
    return { x, width: box.width, t: from + (x / box.width) * span };
  };
  const seek = (t) => previewStore.seekTo(Math.round(t * 10) / 10);
  // A press on the track: the nearest mark within reach takes it; otherwise the film goes there, and
  // holding the button scrubs.
  const press = (e) => {
    if (e.button != null && e.button !== 0) return;
    if (e.target.closest?.('[data-mark]')) return;
    const at = timeAt(e.clientX);
    if (!at) return;
    let best = null;
    for (const r of rows) {
      const a = ((r.in - from) / span) * at.width;
      const b = (((Number.isFinite(r.out) ? r.out : r.in) - from) / span) * at.width;
      const d = at.x < a ? a - at.x : at.x > b ? at.x - b : 0;
      if (d <= reach && (!best || d < best.d)) best = { r, d };
    }
    if (best) { onSelect(best.r); return; }
    seek(at.t);
    scrub.current = { at: Date.now() };
    track.current?.setPointerCapture?.(e.pointerId);
  };
  const move = (e) => {
    const at = timeAt(e.clientX);
    setHover(at ? { left: pct(at.x / at.width), t: at.t } : null);
    if (!scrub.current || !at) return;
    if (Date.now() - scrub.current.at < SCRUB_MS) return;
    scrub.current.at = Date.now();
    seek(at.t);
  };
  const release = (e) => {
    if (!scrub.current) return;
    scrub.current = null;
    const at = timeAt(e.clientX);
    if (at) seek(at.t);
    track.current?.releasePointerCapture?.(e.pointerId);
  };
  return (
    <div className="cf-timeline__lane" data-lane={name}>
      <span className="cf-timeline__label" title={title}>{label}</span>
      <div className="cf-timeline__track" ref={track} onPointerDown={press} onPointerMove={move} onPointerUp={release}
        onPointerCancel={release} onPointerLeave={() => setHover(null)} onMouseDown={(e) => e.preventDefault()} title={title}>
        {views.filter((v) => v && v.to > from && v.from < from + span).map((v) => (
          <span key={v.kind} className={`cf-timeline__view is-${v.kind}`} data-view={v.kind} aria-hidden="true"
            style={{ left: pct((v.from - from) / span), right: `${100 - parseFloat(pct((v.to - from) / span))}%` }} />
        ))}
        {rows.map((r) => {
          const out = Number.isFinite(r.out) ? r.out : r.in;
          const cls = ['cf-timeline__mark', plays(r) ? 'is-plays' : `is-${rowAction(r) || 'other'}`,
            r.id === selectedId ? 'is-cursor' : '', r.verdict?.verdict === 'redo' ? 'is-redo' : '',
            r.verdict || r.reviewed ? 'has-verdict' : ''].filter(Boolean).join(' ');
          return (
            <Button bare key={r.id} tabIndex={-1} data-mark={r.id} className={cls}
              aria-label={`${r.label}, ${timecode(r.in)}`} title={`${r.label} ${timecode(r.in)}–${timecode(out)}`}
              style={{ left: pct((r.in - from) / span), width: `max(4px, ${pct((out - r.in) / span)})` }}
              onMouseDown={(e) => e.preventDefault()} onClick={() => onSelect(r)}
              onContextMenu={onPartMenu ? (e) => { e.preventDefault(); onPartMenu(r, { x: e.clientX, y: e.clientY }); } : undefined} />
          );
        })}
        <Playhead from={from} span={span} className="cf-timeline__playhead" />
        {hover ? <span className="cf-timeline__hover" style={{ left: hover.left }} aria-hidden="true"><span className="cf-timeline__hovertime">{timecode(hover.t)}</span></span> : null}
      </div>
    </div>
  );
}

export function ReviewTimeline({ rows = [], selectedId = null, onSelect = () => {}, onPartMenu = null }) {
  // The playhead draws itself every frame (Playhead.jsx); only the film's length is polled.
  const [length, setLength] = useState(() => previewStore.duration());
  useEffect(() => {
    const timer = setInterval(() => setLength(previewStore.duration()), LENGTH_MS);
    return () => clearInterval(timer);
  }, []);
  const strip = useStripView();
  // Near sits around the part in hand; when the film goes outside it (a seek, or playing on), Near
  // follows the playhead until another part is taken (owner, 2026-11-30).
  const [follow, setFollow] = useState(null);
  useEffect(() => { setFollow(null); }, [selectedId]);
  const nearRef = useRef({ from: 0, end: 1 });
  useEffect(() => {
    const timer = setInterval(() => {
      const t = previewStore.currentTime();
      const { from: f, end: e } = nearRef.current;
      if (t == null || (t >= f && t <= f + WINDOW_SEC)) return;
      setFollow(Math.max(0, Math.min(t - WINDOW_SEC / 2, Math.max(0, e - WINDOW_SEC))));
    }, FOLLOW_MS);
    return () => clearInterval(timer);
  }, []);
  if (!rows.length) return <Text size="sm" c="dimmed">Nothing in this view. Change the filters.</Text>;
  // The Film lane is the whole film, to its real end once the player knows it (it used to stop at the last part).
  const end = Math.max(1, length || 0, ...rows.map((r) => (Number.isFinite(r.out) ? r.out : r.in)));
  const cursor = rows.find((r) => r.id === selectedId) || null;
  const centre = cursor ? cursor.in : Math.min(...rows.map((r) => r.in));
  const from = follow ?? Math.max(0, Math.min(centre - WINDOW_SEC / 2, Math.max(0, end - WINDOW_SEC)));
  nearRef.current = { from, end };
  const stripView = strip ? { kind: 'strip', from: strip[0], to: strip[1] } : null;
  const near = rows.filter((r) => r.in >= from && r.in <= from + WINDOW_SEC);
  return (
    <div className="cf-timeline" aria-label="Timeline">
      <Lane name="film" label="Film" title={`The whole film, 0:00–${timecode(end)}`} rows={rows} from={0} span={end} selectedId={selectedId} onSelect={onSelect} onPartMenu={onPartMenu}
        reach={FILM_REACH_PX} views={[{ kind: 'near', from, to: from + WINDOW_SEC }, stripView]} />
      <Lane name="window" label="Near" title={`${timecode(from)}–${timecode(from + WINDOW_SEC)}`} rows={near} from={from} span={WINDOW_SEC} selectedId={selectedId} onSelect={onSelect} onPartMenu={onPartMenu}
        views={[stripView]} />
    </div>
  );
}

export default ReviewTimeline;
