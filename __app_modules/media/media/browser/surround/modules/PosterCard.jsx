// The rail's identity panel for a concert that has its own poster: the key
// art as large as the rail allows, one rotating fact, and the ensemble's own
// mark at the foot (`composer.logo`, resolved against the payload's asset
// tree like a composer portrait). Title, year and performers are NOT set here:
// the poster prints them and the placard names them. It reads nothing from the
// clock except the fact interval, because a concert's identity is the same at
// 0:00 and at 80:00 — so it is memoized on its payload and does not re-render
// on the frame's 10 Hz tick.
//
// It sits beside a playing video on the living-room Shield, whose GPU has
// little to spare (see "Performance on the Shield" in
// __docs/reference/player/surround/design.md): the poster is asked for at the
// size the rail draws it (`posterImage.js`), decoded async, with a solid frame
// and no blurred shadow.
import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { smartQuotes, trimmed } from "../../../../../../__capabilities/playback/browser/surround-typography.mjs";
import { surroundLogger, assetUrl } from "../../../../../../__capabilities/playback/browser/surround-module-kit.mjs";
import { posterRequestSize, posterSrc, rememberRailPosterSize, POSTER_FALLBACK_SIZE } from './posterImage.js';
import "./PosterCard.scss";

export const POSTER_FACT_INTERVAL_MS = 20000;

const sameSize = (a, b) => a === b || (a && b && a.w === b.w && a.h === b.h);

function PosterCard({ data = null, logger = null }) {
  const log = useMemo(() => surroundLogger(logger, 'poster-card'), [logger]);
  const contentId = data?.contentId ?? null;
  const facts = useMemo(
    () => (Array.isArray(data?.facts) ? data.facts.filter((t) => typeof t === 'string' && t.trim()) : []),
    [data],
  );
  const [factIndex, setFactIndex] = useState(0);
  const [brokenFor, setBrokenFor] = useState(null);
  const [logoBroken, setLogoBroken] = useState(null);
  // The size to ask for: null until the rail is measured, so the original is
  // never fetched first. Set before paint (layout effect), so no frame lacks it.
  const [size, setSize] = useState(null);
  const artRef = useRef(null);

  useEffect(() => {
    setFactIndex(0);
    if (facts.length < 2) return undefined;
    const id = setInterval(() => setFactIndex((i) => (i + 1) % facts.length), POSTER_FACT_INTERVAL_MS);
    return () => clearInterval(id);
  }, [facts]);

  const hasData = !!data;
  useLayoutEffect(() => {
    const el = artRef.current;
    if (!el) return undefined;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const next = posterRequestSize(rect.width, rect.height, globalThis.devicePixelRatio || 1) || POSTER_FALLBACK_SIZE;
      setSize((prev) => (sameSize(prev, next) ? prev : next));
      rememberRailPosterSize(next);
    };
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    // The ladder keeps a resize from asking again unless the step changes.
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasData]);

  if (!data) return null;
  const logo = assetUrl(data.assetBase, data.composer?.logo);
  const logoAlt = trimmed(data.composer?.name) || '';
  const src = size && contentId && brokenFor !== contentId ? posterSrc(contentId, size) : null;
  const fact = facts.length ? smartQuotes(facts[factIndex % facts.length]) : null;

  return (
    <section className="poster-card">
      <div className="poster-card__art" ref={artRef}>
        {src && (
          <img
            className="poster-card__poster"
            src={src}
            alt=""
            decoding="async"
            onError={() => { log.warn?.('surround.poster.missing', { contentId, size }); setBrokenFor(contentId); }}
          />
        )}
      </div>
      {/* A fixed slot: rotating facts of different lengths never move the poster. */}
      <div className="poster-card__fact-slot">
        {fact && <p key={factIndex} className="poster-card__fact">{fact}</p>}
      </div>
      {logo && logoBroken !== logo && (
        <img
          className="poster-card__logo"
          src={logo}
          alt={logoAlt}
          decoding="async"
          onError={() => { log.warn?.('surround.poster.logo-missing', { contentId, logo }); setLogoBroken(logo); }}
        />
      )}
    </section>
  );
}

PosterCard.propTypes = {
  data: PropTypes.object,
  logger: PropTypes.object,
};

// The frame hands every module the clock (position, playing, seeking) ten
// times a second; the poster reads none of it.
export default memo(PosterCard, (prev, next) => prev.data === next.data && prev.logger === next.logger);
