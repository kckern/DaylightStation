import { useSchoolApi } from '../runtime/useSchoolApi.js';
import MaterialLoadRecovery from './MaterialLoadRecovery.jsx';
import { SchoolButton } from '../portal/SchoolButton.jsx';
/**
 * A material's unit browser (spec §2b/§5/§6), laid out like the household's
 * other show browsers (FitnessShow, Piano Videos): poster + context on the
 * left third, a thumbnail unit grid on the right two-thirds. Fetches units
 * for `userId` on mount (and whenever the material or user changes); no
 * caching — a remount always refetches, which is fine (progress/lock state
 * is per-render-cheap and must reflect the latest write).
 *
 * Purely presentational re: identity: locked units are inert (no-op tap),
 * unlocked/current units call `onPlay(unit)` unconditionally — any
 * claim/guest-notice gating happens one level up (MaterialsSection), which
 * also owns the `notice` string this component only displays (same
 * dumb-child/notice-prop pattern as BankBrowser).
 *
 * Quiz requests: when the current unit is `needsQuiz` (a gated course unit
 * with no bank authored yet), the info panel carries the request affordance —
 * a signed-in child taps once to put the unit on the authoring backlog
 * (POST /quiz-requests); the button then reads as requested. Guests see the
 * explanation but no button (nothing to attribute a request to).
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { schoolLog } from "../schoolLog.js";
import { sizedPlexImage, ART_BOX } from "../plexImage.js";

function formatMinutes(durationMs) {
  if (durationMs == null) return null;
  return `${Math.max(1, Math.round(durationMs / 60000))} min`;
}

// Groups units by `group` (season/parent title) preserving unit order, when
// ANY unit carries a group; otherwise a single ungrouped bucket so the
// render path is uniform (flat list = one group with a null header).
function groupUnits(units) {
  const hasGroups = units.some((u) => u.group);
  if (!hasGroups) return [{ group: null, units }];
  const groups = [];
  const byKey = new Map();
  for (const u of units) {
    const key = u.group ?? '';
    let g = byKey.get(key);
    if (!g) {
      g = { group: u.group ?? null, units: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    g.units.push(u);
  }
  return groups;
}

const LockGlyph = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
    <path d="M7 10V8a5 5 0 0 1 10 0v2h1a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h1zm2 0h6V8a3 3 0 0 0-6 0v2z" fill="currentColor" />
  </svg>
);

const CheckGlyph = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
    <path d="M4.5 12.5 10 18 19.5 7" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

// Loading skeleton mirroring the eventual layout (poster left, unit grid or
// chapter list right) so the load reads as "content is coming", not "empty".
// Static blocks (no keyframe animation — the kiosk WebView drops frames).
export function DetailSkeleton({ audio = false }) {
  return (
    <div className="school-material-detail__layout school-skel" aria-hidden="true">
      <aside className="school-material-detail__info">
        <div className={`school-skel__poster${audio ? ' school-skel__poster--square' : ''}`} />
        <div className="school-skel__line school-skel__line--sm" />
      </aside>
      <div className="school-material-detail__units-panel">
        {audio ? (
          <ul className="school-material-detail__chapters">
            {Array.from({ length: 6 }).map((_, i) => <li key={i}><span className="school-skel__chapter" /></li>)}
          </ul>
        ) : (
          <ul className="school-material-detail__units">
            {Array.from({ length: 16 }).map((_, i) => <li key={i}><span className="school-skel__tile" /></li>)}
          </ul>
        )}
      </div>
    </div>
  );
}

export default function MaterialDetail({ material, userId, onBack: _onBack, onPlay, notice, sectionLabel: _sectionLabel, initialUnitId = null }) {
  const schoolApi = useSchoolApi();
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [requestedUnitIds, setRequestedUnitIds] = useState(() => new Set());
  const [requesting, setRequesting] = useState(false);
  const headingRef = useRef(null);
  const retryFocus = useRef(null);
  const currentLoad = result?.materialId === material.id && result.userId === userId ? result : null;
  const units = currentLoad?.units ?? null;
  const loadError = currentLoad !== null && units === null;
  const retrying = loadError && currentLoad.attempt !== attempt;

  useEffect(() => {
    let alive = true;
    let settled = false;
    const finish = (nextUnits) => {
      if (!alive || settled) return;
      settled = true;
      clearTimeout(deadline);
      setResult({ materialId: material.id, userId, attempt, units: nextUnits });
    };
    // Plex can stall on larger shows. Keep the recovery action available
    // after 15 seconds without allowing a late response to replace a retry.
    const deadline = setTimeout(() => finish(null), 15000);
    schoolApi.materialUnits(material.id, userId).then(
      ({ ok, data }) => finish(ok ? (Array.isArray(data?.units) ? data.units : []) : null),
      () => finish(null),
    );
    schoolApi.quizRequests(material.id).then(({ ok, data }) => {
      if (!alive || !ok || !Array.isArray(data)) return;
      setRequestedUnitIds(new Set(data.map((r) => r.unitId)));
    });
    return () => { alive = false; clearTimeout(deadline); };
  }, [material.id, userId, attempt, schoolApi]);

  useEffect(() => {
    const focus = retryFocus.current;
    if (!units || focus?.materialId !== material.id || focus.userId !== userId) return;
    retryFocus.current = null;
    const heading = headingRef.current;
    if (heading && heading.ownerDocument.activeElement === heading.ownerDocument.body) heading.focus();
  }, [material.id, userId, units]);

  const groups = units ? groupUnits(units) : [];
  const current = units?.find((u) => u.current) ?? null;
  const doneCount = units?.filter((u) => u.completed).length ?? 0;
  const isAudio = material.medium === 'audio';

  // Balanced dot rows that shrink to fit — never scroll. CSS wrap fills each
  // row to the brim and strands the remainder (13 dots → 10 + 3); instead pick
  // the LARGEST dot+gap whose balanced rows all fit inside the max-height, then
  // divide the total evenly across the rows needed (ceil(total/rows) per row)
  // and clamp the container to that width. One row that fits stays a single
  // centered row; many dots shrink rather than overflow.
  const dotsRef = useRef(null);
  const [dotsLayout, setDotsLayout] = useState(null);
  useEffect(() => {
    const ul = dotsRef.current;
    if (!ul || !units || units.length === 0) { setDotsLayout(null); return undefined; }
    const parent = ul.parentElement;
    const N = units.length;
    const compute = () => {
      if (!parent) return;
      const avail = parent.clientWidth;
      const maxH = parseFloat(getComputedStyle(ul).maxHeight) || 72;
      if (!avail) return;
      const MAX_DOT = 9;
      const MIN_DOT = 3;
      const gapFor = (d) => Math.max(2, Math.round(d * 0.45));
      let pick = null;
      for (let d = MAX_DOT; d >= MIN_DOT; d -= 1) {
        const g = gapFor(d);
        const perRow = Math.max(1, Math.floor((avail + g) / (d + g)));
        const rows = Math.ceil(N / perRow);
        const height = rows * d + (rows - 1) * g;
        if (height <= maxH || d === MIN_DOT) { pick = { d, g, rows }; break; }
      }
      const { d, g, rows } = pick;
      const perRow = Math.ceil(N / rows); // balance: even count per row
      setDotsLayout({ width: perRow * (d + g) - g, dot: d, gap: g, border: d >= 7 ? 1.5 : 1 });
    };
    compute();
    if (typeof ResizeObserver === 'undefined' || !parent) return undefined;
    const ro = new ResizeObserver(compute);
    ro.observe(parent);
    return () => ro.disconnect();
  }, [units]);

  // Deep-link restore: once units resolve, auto-play the unit the URL named,
  // but only if it's unlocked (never auto-launch a locked chapter). One-shot.
  const consumedUnitRef = useRef(null);
  useEffect(() => {
    if (!initialUnitId || !units || consumedUnitRef.current === initialUnitId) return;
    const u = units.find((x) => x.id === initialUnitId);
    if (u && !u.locked) { consumedUnitRef.current = initialUnitId; onPlay(u); }
    else if (u) { consumedUnitRef.current = initialUnitId; } // locked — don't loop, just don't play
  }, [initialUnitId, units, onPlay]);

  const requestQuiz = useCallback(async (unit) => {
    if (!userId || requesting) return;
    setRequesting(true);
    const { ok } = await schoolApi.requestQuiz({
      userId,
      unitId: unit.id,
      materialId: material.id,
      unitTitle: unit.title,
      materialTitle: material.title,
    });
    setRequesting(false);
    if (ok) {
      setRequestedUnitIds((prev) => new Set(prev).add(unit.id));
      schoolLog.materials('quiz-requested', { materialId: material.id, unitId: unit.id, userId });
    }
  }, [userId, requesting, material.id, material.title, schoolApi]);

  // Only offer the quiz request AFTER the current unit has actually been
  // played — requesting a quiz for something you haven't watched/listened to
  // yet is premature. Before that, the unit just plays; the request affordance
  // (and the "waiting for its quiz" lock) appear once it's complete.
  const showRequestPanel = Boolean(current?.needsQuiz && current?.played);
  const currentRequested = current ? requestedUnitIds.has(current.id) : false;

  // Chapter-quiz roll-up (Blocker 2): a unit gated by SEVERAL chapter banks
  // says where the child is in the sequence — "Quiz 2 of 5". quiz.bankId is
  // always the next unpassed chapter, so the ordinal is banksPassed + 1
  // (clamped once every chapter has been passed).
  const quizMeta = current?.quiz;
  const showQuizSequence = Boolean(quizMeta && quizMeta.banksTotal > 1);
  const quizOrdinal = showQuizSequence
    ? Math.min((quizMeta.banksPassed ?? 0) + 1, quizMeta.banksTotal)
    : null;

  return (
    <div className="school-material-detail">
      <h2 ref={headingRef} tabIndex={-1} className="school-material-detail__title">{material.title}</h2>
      {notice && <div className="school-material-detail__notice">{notice}</div>}
      {loadError && (
        <MaterialLoadRecovery target={isAudio ? 'chapters' : 'episodes'} retrying={retrying} onRetry={() => {
          retryFocus.current = { materialId: material.id, userId };
          setAttempt((value) => value + 1);
        }} />
      )}
      {units === null && !loadError && (
        <>
          <p className="school-loading-status" role="status">Loading {isAudio ? 'chapters' : 'episodes'}…</p>
          <DetailSkeleton audio={isAudio} />
        </>
      )}
      {units !== null && (
      <div className="school-material-detail__layout">
        <aside className="school-material-detail__info">
          {material.poster && (
            <img className={`school-material-detail__poster${isAudio ? ' school-material-detail__poster--square' : ''}`} src={sizedPlexImage(material.poster, ...ART_BOX.detailPoster)} alt="" />
          )}
          {units.length > 0 && (
            <div className="school-material-detail__progress">
              <div className="school-material-detail__progress-top">
                <div className="school-material-detail__progress-bar">
                  <span
                    className="school-material-detail__progress-fill"
                    style={{ width: `${Math.round((doneCount / units.length) * 100)}%` }}
                  />
                </div>
                <span className="school-material-detail__progress-pct">
                  {Math.round((doneCount / units.length) * 100)}%
                </span>
              </div>
              <ul
                ref={dotsRef}
                className="school-material-detail__dots"
                style={dotsLayout ? {
                  width: `${dotsLayout.width}px`,
                  gap: `${dotsLayout.gap}px`,
                  '--dot-size': `${dotsLayout.dot}px`,
                  '--dot-border': `${dotsLayout.border}px`,
                } : undefined}
                aria-hidden="true"
              >
                {units.map((u) => (
                  <li
                    key={u.id}
                    className={`school-material-detail__dot${
                      u.completed ? ' is-done' : (u.percent ?? 0) > 0 ? ' is-partial' : ''
                    }`}
                  />
                ))}
              </ul>
            </div>
          )}
          {material.summary && (
            <p className="school-material-detail__summary">{material.summary}</p>
          )}
          {showQuizSequence && (
            <p className="school-material-detail__quiz-sequence">
              Quiz {quizOrdinal} of {quizMeta.banksTotal}
            </p>
          )}
          {showRequestPanel && (
            <div className="school-material-detail__quiz-request">
              <p className="school-material-detail__quiz-request-text">
                “{current.title}” doesn&apos;t have a quiz yet — one is needed to move on.
              </p>
              {userId ? (
                <SchoolButton variant="plain"
                  type="button"
                  className="school-material-detail__quiz-request-button"
                  onClick={() => requestQuiz(current)}
                  disabled={currentRequested || requesting}
                >
                  {currentRequested ? 'Quiz requested ✓' : 'Request a quiz'}
                </SchoolButton>
              ) : (
                <p className="school-material-detail__quiz-request-hint">Sign in to request one.</p>
              )}
            </div>
          )}
        </aside>
        <div className="school-material-detail__units-panel">
          {units.length === 0 && (
            <div className="school-material-detail__empty">No {isAudio ? 'chapters' : 'episodes'} yet.</div>
          )}
          {/* Audio chapters have no thumbnails, so a video-style poster grid
              would be a wall of index tiles. They render as a two-column list
              that fills the vertical space (few chapters stretch to fill).
              Locked chapters are inert and wear their lock reason. */}
          {units !== null && units.length > 0 && isAudio && (
            <ul className="school-material-detail__chapters">
              {units.map((u) => {
                const minutes = formatMinutes(u.durationMs);
                const cls = [
                  'school-material-detail__chapter',
                  u.current ? 'is-current' : '',
                  u.locked ? 'is-locked' : '',
                  u.completed ? 'is-done' : '',
                ].filter(Boolean).join(' ');
                return (
                  <li key={u.id}>
                    <SchoolButton variant="plain" type="button" className={cls} disabled={u.locked} onClick={() => { if (!u.locked) onPlay(u); }}>
                      <span className="school-material-detail__chapter-index">{u.index}</span>
                      <span className="school-material-detail__chapter-body">
                        <span className="school-material-detail__chapter-title">{u.title}</span>
                        {u.locked && (
                          <span className="school-material-detail__chapter-lockreason">
                            {u.lockReason ?? 'Finish the one before it first.'}
                          </span>
                        )}
                      </span>
                      <span className="school-material-detail__chapter-status">
                        {u.locked ? <LockGlyph /> : u.completed ? <CheckGlyph /> : (minutes || null)}
                      </span>
                    </SchoolButton>
                  </li>
                );
              })}
            </ul>
          )}
          {units !== null && units.length > 0 && !isAudio && groups.map((g, gi) => (
            <div key={g.group ?? `_flat_${gi}`} className="school-material-detail__group">
              {/* No season/group heading — it duplicates what the header
                  breadcrumb already conveys and just adds noise. */}
              <ul className="school-material-detail__units">
                {g.units.map((u) => {
                  const minutes = formatMinutes(u.durationMs);
                  const unitStatus = u.locked ? 'Locked' : u.completed ? 'Completed' : u.current ? 'Up next' : null;
                  const classes = [
                    'school-material-detail__unit',
                    u.current ? 'school-material-detail__unit--current' : '',
                    !u.thumb ? 'school-material-detail__unit--text' : '',
                    u.locked ? 'school-material-detail__unit--locked' : '',
                    u.completed ? 'school-material-detail__unit--done' : '',
                  ].filter(Boolean).join(' ');
                  return (
                    <li key={u.id}>
                      <SchoolButton variant="plain"
                        type="button"
                        className={classes}
                        disabled={u.locked}
                        onClick={() => { if (!u.locked) onPlay(u); }}
                      >
                        {u.thumb && <span className="school-material-detail__thumb">
                          <img src={sizedPlexImage(u.thumb, ...ART_BOX.unitThumb)} alt="" loading="lazy" decoding="async" />
                          {u.locked && (
                            <span className="school-material-detail__thumb-lock"><LockGlyph /></span>
                          )}
                          {u.completed && (
                            <span className="school-material-detail__thumb-done"><CheckGlyph /></span>
                          )}
                          {minutes && !u.locked && (
                            <span className="school-material-detail__thumb-duration">{minutes}</span>
                          )}
                          {u.percent != null && u.percent > 0 && !u.completed && (
                            <span className="school-material-detail__thumb-progress">
                              <span style={{ width: `${Math.min(100, u.percent)}%` }} />
                            </span>
                          )}
                        </span>}
                        <span className="school-material-detail__unit-title">
                          <span className="school-material-detail__unit-index">{u.index}</span>
                          {u.title}
                        </span>
                        {!u.thumb && (unitStatus || minutes) && (
                          <span className="school-material-detail__unit-meta">
                            {unitStatus && <span>{unitStatus}</span>}
                            {unitStatus && minutes && ' · '}
                            {minutes && <span>{minutes}</span>}
                          </span>
                        )}
                      </SchoolButton>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      </div>
      )}
    </div>
  );
}
