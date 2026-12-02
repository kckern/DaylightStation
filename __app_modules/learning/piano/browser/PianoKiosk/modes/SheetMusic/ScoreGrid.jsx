import { useContext, useEffect, useState } from 'react';
import usePianoList from '../../usePianoList.js';
import PianoEmpty from '../../PianoEmpty.jsx';
import { balancedColumns } from '../../tileGridLayout.js';
import { SkeletonPoster } from '../../Skeleton.jsx';
import { prefetchOsmd } from "../../../../../../../__capabilities/music-notation/browser/renderers/osmdRender.js";
import { prettyTitle } from './scoreTitle.js';
import ScorePlate from './ScorePlate.jsx';
import usePlayerPieces from './usePlayerPieces.js';
import PianoUserContext from '../../PianoUserContext.jsx';
import { PieceProgress } from '../../desk/PianoHomeDesk.jsx';
import '../../../components/PianoCourseTabs.scss';

// Last-selected tab (by label), so a walk-up user lands where they left off.
// Same guarded-localStorage discipline as scoreSettings.js.
const TAB_KEY = 'daylight.piano.sm.tab';
const loadTab = () => { try { return window.localStorage.getItem(TAB_KEY); } catch { return null; } };
const saveTab = (label) => { try { window.localStorage.setItem(TAB_KEY, label); } catch { /* storage unavailable */ } };

/**
 * Grid of scores from one or more configured folders (`sheetmusic.collections`
 * tabs — the Courses menu's model). One group renders the tabless grid; two or
 * more add a Courses-style tab strip (same .piano-course-tab language) with one
 * folder per tab. MusicXML scores are engraved (interactive); scanned
 * page-image scores show their cover. Tap a score to open it.
 *
 * @param {Array<{label: string|null, listPath: string}>} groups
 * @param {(item: object) => void} onSelect
 * @param {string|null} [trackRef] The player's own track (`sheetmusic.learners.<id>.collection`):
 *   its tab opens first, over the remembered one, and again when that player is picked.
 *
 * With a player picked, a poster of a piece they have started carries a rail along its bottom: the
 * home strip's passage map (tomatoes, flowers, Bronze and Gold coins, the Polish gem or diamond) and
 * the Bronze/Gold count. A piece not started has no rail.
 */
export default function ScoreGrid({ groups = [], onSelect, trackRef = null }) {
  const trackIdx = trackRef ? groups.findIndex((g) => g.ref === trackRef) : -1;
  // The player's track first; else the remembered tab; a label that no longer exists falls back to 0.
  const [tabIdx, setTabIdx] = useState(() => {
    if (trackIdx >= 0) return trackIdx;
    const i = groups.findIndex((g) => g.label != null && g.label === loadTab());
    return i >= 0 ? i : 0;
  });
  useEffect(() => { if (trackIdx >= 0) setTabIdx(trackIdx); }, [trackIdx]);
  const active = groups[Math.min(tabIdx, groups.length - 1)] ?? null;
  const { data: items, error } = usePianoList(active?.listPath ?? null);
  const all = items ?? [];
  const loading = items === null;
  // Read without the hook's throw: the grid also mounts with no roster (no rails then).
  const currentUser = useContext(PianoUserContext)?.currentUser ?? null;
  const progress = usePlayerPieces(currentUser);

  // Warm the OSMD engine now, while the user is still choosing a score, so the
  // heavy engraving chunk is loaded before they open one (cuts first-open lag).
  useEffect(() => { prefetchOsmd().catch(() => {}); }, []);

  const pickTab = (i) => {
    setTabIdx(i);
    if (groups[i]?.label) saveTab(groups[i].label);
  };

  return (
    <section className="piano-mode piano-mode--sheetmusic">
      {groups.length > 1 && (
        <div className="piano-course-tabs" role="tablist" aria-label="Score collections">
          {groups.map((g, i) => (
            <button
              key={g.label ?? i}
              type="button"
              role="tab"
              aria-selected={i === tabIdx}
              className={`piano-course-tab${i === tabIdx ? ' is-active' : ''}`}
              onClick={() => pickTab(i)}
            >
              {g.label ?? 'Scores'}
            </button>
          ))}
        </div>
      )}
      {loading && <SkeletonPoster count={8} />}
      {!loading && all.length === 0 && (
        <PianoEmpty message={error || (active ? 'No scores found.' : 'No sheet music has been set up yet.')} />
      )}
      {all.length > 0 && (
        <ul
          className="piano-video-grid piano-video-grid--posters"
          style={{ '--poster-cols': balancedColumns(all.length, { max: 5 }) }}
        >
          {all.map((item) => {
            const cover = item.thumbnail || item.image;
            const title = item.type === 'notation' ? prettyTitle(item.title) : (item.title || 'Score');
            const piece = progress.get(item.id) ?? null;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={`piano-video-grid__tile${item.type === 'notation' ? ' piano-score-tile--builtin' : ''}`}
                  onClick={() => onSelect({ ...item, title })}
                  title={title}
                >
                  <span className="piano-cover-box">
                    {/* A scanned cover wins; a notation score without one gets an
                        engraved plate; anything else keeps the plain label. */}
                    {cover
                      ? <img src={cover} alt={title} loading="lazy" decoding="async" />
                      : item.type === 'notation'
                        ? <ScorePlate title={title} />
                        : <span className="piano-score-tile__label">{title}</span>}
                    {piece && <span className="piano-score-rail" data-testid="score-progress-rail">
                      <PieceProgress piece={piece} />
                    </span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
