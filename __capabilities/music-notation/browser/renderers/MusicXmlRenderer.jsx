import { useRef, useEffect, useLayoutEffect, useState } from 'react';
import getLogger from "../../../../frontend/src/lib/logging/Logger.js";
import { osmdEngrave, osmdRepaint, extractLayoutSliced, scheduleYield } from "./osmdRender.js";
import StaffSkeleton from "./StaffSkeleton.jsx";
import "./MusicXmlRenderer.scss";

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'musicxml-renderer' });
  return _logger;
}

/**
 * MusicXmlRenderer — engraves a MusicXML score as SVG via OpenSheetMusicDisplay.
 *
 * Renders the engraved notation (beams, ties, stems, key signatures — real
 * sheet music) and reports the on-screen position of every melody note through
 * `onLayout({ width, height, events, notes, steps, tempoEntries })`, so an overlay
 * (cursor / play-along / per-notehead light-up) can position itself without
 * touching the renderer internals. `steps` carries every onset's noteheads across
 * all staves with geometry; `events` is the top-staff melody cursor track.
 *
 * @param {string} [musicXml] - raw MusicXML document
 * @param {number} [width] - render width (defaults to the parent's width)
 * @param {'wrapped'|'horizontal'} [flow]
 * @param {number} [scale]
 * @param {number} [transpose] - integer semitone key offset (default 0); re-engraves
 *   the score in the new key so both the notation AND the extracted pitches move.
 *   `0` restores the written key.
 * @param {boolean} [manuscript] - engrave as a WRITING surface rather than a
 *   reading one: every bar drawn separately (no multi-measure-rest collapse) and
 *   systems stretched to the full width, so empty bars read as ruled paper. Off
 *   by default — only the Composer opts in. See osmdRender's applyManuscriptRules.
 * @param {boolean} [newSystemFromXML] - honor MusicXML `new-system` print hints.
 * @param {boolean} [stretchLastSystem] - justify the last system to the page width,
 *   as the others are. Off by default: a score's short last line stops where it ends.
 *   Off by default; focused score passages opt in after inserting a balanced break.
 * @param {number} [systemHeadroom] - CSS px of clear paper the engraving keeps above
 *   every system's ink (and above the first system), for marks a host draws there,
 *   such as the Learn passage numbers. 0 (default) keeps OSMD's own spacing. A change
 *   takes the cheap repaint path. See osmdRender's applySystemHeadroom.
 * @param {(res:{width,height,events,notes,steps,tempoEntries,flow,scale,transpose,engravingWidth}) => void} [onLayout]
 *   — `flow`, `scale`, `transpose` and the input `engravingWidth` identify the
 *   engraving the geometry belongs to. Output `width` is the painted SVG width.
 * @param {(p:number) => void} [onProgress] - extraction progress fraction 0..1
 * @param {() => void} [onReady] - fired once geometry extraction completes and
 *   the play-along overlay can be armed (the sheet is already painted before this)
 * @param {(reason:{error?:string,scale:number,engravingWidth:number}) => void} [onFailed] - this document could not be
 *   engraved, and no `onLayout` is coming. Fired exactly where the placeholder
 *   ("Could not read this score.") is raised, so a consumer that is WAITING on
 *   geometry has a terminal answer instead of an indefinite wait. Optional and
 *   additive: a viewer whose only job is to show the placeholder needs nothing,
 *   but a surface that gates something on the engraving does. Held in a ref and
 *   deliberately kept OUT of the render effect's deps — it is an error channel,
 *   not an input, and an unstable identity must never be able to re-trigger an
 *   engrave.
 * @param {boolean} [holdExtraction] - when true, the sheet still PAINTS on a
 *   re-engrave/repaint but the expensive geometry-extraction cursor walk is
 *   DEFERRED (the transport is playing; we won't stall the main thread). The owed
 *   extraction runs once `holdExtraction` flips back to false.
 * @param {React.ReactNode} [children] - overlay content positioned over the SVG
 */
export function MusicXmlRenderer({ musicXml, width, flow = 'wrapped', scale = 1, transpose = 0, manuscript = false, newSystemFromXML = false, stretchLastSystem = false, presentationViewBox = null, fillContainer = false, systemHeadroom = 0, onLayout, onProgress, onReady, onFailed, holdExtraction = false, children }) {
  const hostRef = useRef(null);
  const onFailedRef = useRef(onFailed); onFailedRef.current = onFailed;
  const holdRef = useRef(holdExtraction); holdRef.current = holdExtraction;
  const pendingExtractRef = useRef(false); // an extraction was deferred while held
  const [dims, setDims] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [resizeKey, setResizeKey] = useState(0);
  const renderSeq = useRef(0);
  const osmdRef = useRef(null);    // loaded OSMD instance (reused for zoom/resize)
  const osmdKeyRef = useRef(null); // `${flow}::${musicXml}` the instance was loaded for
  useEffect(() => () => { osmdRef.current = null; }, []);

  // Presentation fitting is deliberately separate from engraving. Changing the
  // visible system must not reload MusicXML, move note geometry, or restart an
  // assessment; it only changes the SVG camera over the already engraved page.
  useLayoutEffect(() => {
    const svg = hostRef.current?.querySelector('svg');
    if (!svg || !presentationViewBox) return;
    const { x, y, width: boxWidth, height: boxHeight } = presentationViewBox;
    if (![x, y, boxWidth, boxHeight].every(Number.isFinite) || boxWidth <= 0 || boxHeight <= 0) return;
    svg.setAttribute('viewBox', `${x} ${y} ${boxWidth} ${boxHeight}`);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.style.width = '100%';
    svg.style.height = '100%';
  }, [presentationViewBox, dims]);

  // Resize watchdog: re-fit when the container width changes (wrapped mode reflows
  // its systems to the new width). Debounced; ignores sub-pixel jitter.
  useEffect(() => {
    const parent = hostRef.current?.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return undefined;
    let lastW = parent.clientWidth;
    let t;
    const ro = new ResizeObserver(() => {
      const w = parent.clientWidth;
      if (Math.abs(w - lastW) < 2) return;
      lastW = w;
      clearTimeout(t);
      t = setTimeout(() => setResizeKey((k) => k + 1), 120);
    });
    ro.observe(parent);
    return () => { clearTimeout(t); ro.disconnect(); };
  }, []);

  // A new document deserves a fresh attempt.
  useEffect(() => { setFailed(false); }, [musicXml]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !musicXml) return undefined;
    const seq = ++renderSeq.current;
    const stale = () => renderSeq.current !== seq;
    const w = width || host.parentElement?.clientWidth || 1000;
    // Transpose is part of the cache key: a key change misses the reuse check and
    // takes the full engrave path (clean re-parse in the new key), never a stale
    // same-key cache hit. Zoom/flow/resize at a fixed key still hit the repaint path.
    const cacheKey = `${flow}::${transpose}::${newSystemFromXML}::${stretchLastSystem}::${musicXml}`;

    // Progress + result plumbing shared by both paths. Every setState is
    // stale-guarded so a superseded render can never clobber the live one.
    const reportProgress = (p) => { if (!stale()) { setProgress(p); onProgress?.(p); } };
    const publish = (res, engWidth, engHeight, engFlow) => {
      // `scale` and `transpose` (closed over from this effect run) let the consumer
      // detect a stale pre-zoom / pre-key-change layout: after a zoom or a transpose
      // the sheet repaints immediately but a held extraction hasn't republished
      // geometry yet, so overlays must wait. `transpose` matters as much as the
      // other two — it is part of the cache key above and forces a full re-engrave,
      // and without it the consumer resumed on the OLD key (audit H2).
      onLayout?.({ ...res, width: engWidth, height: engHeight, flow: engFlow, scale, transpose, engravingWidth: w });
      onReady?.(); // exactly once per successful extraction
    };

    (async () => {
      setExtracting(true);
      setProgress(0);
      try {
        // Cheap path: same document + flow (zoom / resize). Re-render the loaded
        // instance in place (skips the MusicXML re-parse, audit F1) to PAINT, then
        // run the expensive geometry extraction sliced so the tablet still breathes.
        if (osmdRef.current && osmdKeyRef.current === cacheKey) {
          try {
            const rr = osmdRepaint(osmdRef.current, host, { width: w, flow, scale, transpose, systemHeadroom });
            if (stale()) return;
            setFailed(false);
            setDims({ width: rr.width, height: rr.height }); // PAINT (sheet visible)
            if (holdRef.current) {
              pendingExtractRef.current = true; // painted; geometry extraction deferred until released
              logger().debug('musicxml.extract-deferred', { path: 'repaint', scale, flow });
            } else {
              const res = await extractLayoutSliced(osmdRef.current, {
                yieldFn: scheduleYield, onProgress: reportProgress, shouldAbort: stale,
              });
              if (stale() || !res) return;
              publish(res, rr.width, rr.height, flow);
            }
            return;
          } catch (err) {
            if (stale()) return;
            logger().warn('musicxml.rerender-failed', { error: err?.message });
            osmdRef.current = null; // fall through to a full engrave below
          }
        }

        // Full path: PAINT the engraved sheet first (Manual mode usable at once),
        // THEN extract geometry in yielded slices with progress.
        setRendering(true);
        const eng = await osmdEngrave(host, musicXml, { width: w, flow, scale, transpose, manuscript, newSystemFromXML, stretchLastSystem, systemHeadroom, shouldAbort: stale });
        if (!eng || stale()) return;
        osmdRef.current = eng.osmd;
        osmdKeyRef.current = cacheKey;
        setDims({ width: eng.width, height: eng.height }); // PAINT
        setFailed(false);
        setRendering(false); // sheet is visible; hide the "Engraving…" veil
        if (holdRef.current) {
          pendingExtractRef.current = true; // painted; geometry extraction deferred until released
          logger().debug('musicxml.extract-deferred', { path: 'engrave', scale, flow });
        } else {
          const res = await extractLayoutSliced(eng.osmd, {
            yieldFn: scheduleYield, onProgress: reportProgress, shouldAbort: stale,
          });
          if (stale() || !res) return;
          publish(res, eng.width, eng.height, eng.flow);
        }
      } catch (err) {
        if (stale()) return;
        setFailed(true);
        logger().warn('musicxml.render-failed', { error: err?.message });
        // The placeholder is a terminal state: no `onLayout` will follow. Say so,
        // or a consumer waiting on geometry waits forever.
        onFailedRef.current?.({ error: err?.message, scale, engravingWidth: w });
      } finally {
        // Only the live render resets its flags; a stale run leaves them to the
        // newer owner (or to unmount), so nothing gets stuck true.
        if (!stale()) { setRendering(false); setExtracting(false); }
      }
    })();
    // renderSeq.current must be read live here — it's the stale-request guard
    // itself, compared against the `seq` this run captured. Snapshotting it
    // would defeat the check.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { if (renderSeq.current === seq) renderSeq.current++; };
  }, [musicXml, width, flow, scale, transpose, manuscript, newSystemFromXML, stretchLastSystem, systemHeadroom, onLayout, onProgress, onReady, resizeKey]);

  // Release: once holding ends and an extraction is owed, re-run the render effect
  // (cheap repaint + the deferred geometry walk) so overlays catch up. NOTE:
  // holdExtraction is deliberately NOT in the main effect's deps — a play/pause
  // flip must never re-engrave unless an extraction was actually deferred.
  useEffect(() => {
    if (!holdExtraction && pendingExtractRef.current) {
      pendingExtractRef.current = false;
      logger().debug('musicxml.extract-released', {});
      setResizeKey((k) => k + 1); // re-run render effect: cheap repaint + owed extraction
    }
  }, [holdExtraction]);

  const showPlaceholder = !musicXml || failed;
  return (
    <div
      className={`musicxml-renderer${showPlaceholder ? ' musicxml-renderer--placeholder' : ''}`}
      data-fill-container={fillContainer || undefined}
      style={{ position: 'relative', width: fillContainer || showPlaceholder || !dims.width ? '100%' : dims.width, ...(fillContainer ? { height: '100%' } : {}) }}
    >
      {showPlaceholder && <p>{musicXml ? 'Could not read this score.' : 'No score provided.'}</p>}
      {/* Host stays mounted even on failure so a new document can render into it. */}
      <div ref={hostRef} className="musicxml-renderer__svg" style={showPlaceholder ? { display: 'none' } : undefined} />
      {/* Engrave phase — nothing painted yet. Show a staff skeleton (not a bare
          label) so the wait reads as sheet music loading (audit H0). No dims gate:
          it must show BEFORE first paint. */}
      {!showPlaceholder && rendering && <div className="musicxml-renderer__busy"><StaffSkeleton /></div>}
      {/* Determinate extraction progress; the painted sheet stays visible beneath it. Styling is Task 11. */}
      {!showPlaceholder && extracting && (
        <div className="musicxml-renderer__progress" style={{ '--p': progress }} aria-hidden="true" />
      )}
      {!showPlaceholder && !rendering && children}
    </div>
  );
}

export default MusicXmlRenderer;
