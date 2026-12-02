import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Anchor, Button, Group, Stack, Text } from '@mantine/core';
import { useVisibleRefresh } from '../../../lib/hooks/useVisibleRefresh.js';
import { useApiResource } from '../../../lib/hooks/useApiResource.js';
import { DaylightAPI } from '../../../lib/api.mjs';
import { previewStore, useFilterPreview } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';
import { LoadingState, ErrorState, SectionCard, createAppLogger } from '../../../lib/ui/index.js';
import { ReviewList, clock } from './ReviewList.jsx';
import { RunLock } from './RunLock.jsx';
import { subtitlesError } from './railStages.js';
import { ReviewTimeline } from './ReviewTimeline.jsx';
import { ReviewKeyBar } from './ReviewKeyBar.jsx';
import { useReviewKeys } from './useReviewKeys.js';
import { RUN_BUSY_TEXT, useReviewStation } from './useReviewStation.js';
import { useEffectHolds } from './effectHolds.js';
import { isOpen, plays } from './reviewScope.js';
import { ReviewHeader } from './ReviewHeader.jsx';
import { ReviewPlayer } from './ReviewPlayer.jsx';
import { ReviewTransport } from './ReviewTransport.jsx';
import { RowEditor, LOOP_LEAD_SEC, LOOP_TAIL_SEC, plainError } from './RowEditor.jsx';
import { PartMenu } from './PartMenu.jsx';
import { ApprovePanel, PANEL_ID, ReviewRail, tabId } from './ReviewRail.jsx';
import { useFilmApproval, useFilmReviewOwner } from './useFilmApproval.js';
import { PartDraft } from './PartDraft.jsx';
import { MIN_PART_SEC, channelOf, draftAt, draftSpan, overlapsOf, withHandEdits } from './handPart.js';
import { markMode } from './markMode.js';
import { markStore, usePendingMark } from './markStore.js';
import './ContentFilterAdmin.scss';

/**
 * Admin -> Content filter -> one film, as a queue of its filtered parts with one part in hand
 * (owner, 2026-11-21; design ops "cf-journey"): one header line, the stage rail (Refine › Review ›
 * Approve, and Plays; its tabs set what the page shows), then the film, the timeline and the part's
 * card in a column that never scrolls, the list beside it.
 */
const logger = createAppLogger('admin').child('content-filter');
const API = 'api/v1/content-filter';
const POLL_MS = 3000;
// Why a film lists no parts yet (its status card says what to do about it).
const EMPTY = {
  refine: 'No parts to review until the film is refined.',
  checking: 'The list appears when the check finishes.',
  running: 'The list appears when the run finishes.',
  'check-failed': 'The check failed, so there is no list yet.',
  none: 'This film has no filters yet.',
  // A film started here (hand-added parts, 2026-11-30): add its parts by hand.
  'add-parts': 'No parts yet. Press / at a moment to add one.',
};
// A film started from its subtitles whose read flagged nothing (ops:docs/superpowers/specs/2026-12-01-content-filter-subtitle-to-cue-pipeline-design.md).
const SUBTITLES_EMPTY = 'Its subtitles had nothing to flag. Press / at a moment to add a part.';
/** A subtitles film whose listed words were not read (another language): its empty line never says "nothing to flag". */
const situationsOnly = (why) => `Its subtitles were read for situations only (${why || 'words not read'}). Press / at a moment to add a part.`;
/** The listed words a subtitles film's read skipped, as one line; null when they were read. */
export function wordsLine(subtitles) {
  return subtitles?.words?.read === false ? `Listed words not checked: ${subtitles.words.why || 'unknown reason'}` : null;
}
/** The stretches of a subtitles film Jev did not read, as one line; null when every stretch was read. */
export function unreadLine(subtitles) {
  const spans = (subtitles?.unread || []).filter((u) => Number.isFinite(u?.in) && Number.isFinite(u?.out));
  return spans.length ? `Its subtitles were not read between ${spans.map((u) => `${clock(u.in)}–${clock(u.out)}`).join(', ')}` : null;
}
const DRAFT_OPEN = 'Save the new part (S) or cancel it (Esc) first.';
// I / O away from the part in hand (markMode.js, Task 10): the station's words for a new part being marked.
const MARK_OPEN = 'Finish the new part (O) or cancel it (Esc) first.';
const MARK_I_FIRST = 'Press I first to start a new part.';
const MARK_SAME = 'The out point is where the in point is: play on, then press O.';
const MARK_SWAPPED = 'In and out were swapped.';
// The keys that act on the part in hand wait while a new part is being marked.
const MARK_WAITS = ['next', 'prev', 'verdict', 'effect', 'refine', 'refineAll', 'rework', 'undo', 'playWithout', 'fix', 'nudge', 'bleepLevel'];
const r3 = (t) => Math.round(t * 1000) / 1000;

export function ReviewPage() {
  const { ratingKey, rowId } = useParams();
  const owner = useFilmReviewOwner();
  // No remount of its own on a new owner: AdminSessionBoundary already remounts Admin when the session
  // changes (3326c48e65), and a second remount here read the review twice for one credential change.
  return <FilmReview key={ratingKey} ratingKey={ratingKey} rowId={rowId} owner={owner} />;
}

function FilmReview({ ratingKey, rowId, owner }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const url = `${API}/${encodeURIComponent(ratingKey)}/review`;
  // A new signed-in visit needs its own HTTP read even at the same film URL.
  const { data: served, loading, error, reload: reloadResource, refresh, poll } = useApiResource(url, { label: 'review', logger, dedupe: false });
  // Every reload this page issues is counted, so a hold believes only an answer to a reload made after its save.
  const reloadGen = useRef(0);
  const reload = useCallback((...args) => { reloadGen.current += 1; return reloadResource(...args); }, [reloadResource]);
  const readGen = useCallback(() => reloadGen.current, []);
  // An effect just chosen shows at once, until the re-audit settles it (effectHolds.js).
  const effectHolds = useEffectHolds(served, { rk: String(ratingKey), logger, gen: readGen });
  // Hand parts saved or removed here show at once, until the re-audit lists (or drops) them.
  const [heldParts, setHeldParts] = useState([]);
  const [goneParts, setGoneParts] = useState([]);
  const data = useMemo(() => withHandEdits(effectHolds.data, heldParts, goneParts), [effectHolds.data, heldParts, goneParts]);
  useEffect(() => {
    const listed = new Set((effectHolds.data?.rows || []).map((r) => r.id));
    setHeldParts((h) => (h.some((r) => listed.has(r.id)) ? h.filter((r) => !listed.has(r.id)) : h));
    setGoneParts((g) => (g.some((id) => !listed.has(id)) ? g.filter((id) => listed.has(id)) : g));
  }, [effectHolds.data]);
  // A part being added by hand (PartDraft): the card's place while it is open; never saved on its own.
  const [draft, setDraft] = useState(null);
  const [draftNote, setDraftNote] = useState(null);
  const [selected, setSelected] = useState(null);
  const [notice, setNotice] = useState(null);
  // Original is what the player reports (its peek set), never a guessed timer (review 2026-11-22).
  const original = useFilterPreview().peeking != null;
  // The part card's E (fix row) and S (save timing), held while the card is mounted.
  const cardPorts = useRef({});
  const activeView = useRef(true);
  const approval = useFilmApproval({ ratingKey, owner, data, error, reload, activeView });
  const running = data?.job && (data.job.status === 'queued' || data.job.status === 'running');
  const waiting = !!data && (running || (data.audit && !data.audit.fresh) || data.status?.next === 'checking');

  // Selecting a row keeps the URL (the filter's permalink) in step; the page state is the source of truth.
  const opened = useRef(null);
  const select = (r) => {
    setSelected(r);
    if (r?.id) opened.current = r.id;
    if (r?.id && r.id !== rowId) navigate({ pathname: `/admin/content/filter/${encodeURIComponent(ratingKey)}/${encodeURIComponent(r.id)}`, search: location.search }, { replace: true });
  };
  useEffect(() => {
    activeView.current = true;
    return () => {
      activeView.current = false;
      opened.current = null;
      previewStore.clearPending();
      // A new part being marked belongs to this film: leaving it (or the page) drops the mark.
      const at = markStore.get();
      if (at != null) { markStore.set(null); logger.info('content_filter.review.mark.cancelled', { rk: ratingKey, at, via: 'leave' }); }
    };
  }, []);
  // Opening a permalink: select the row and seek to it once (the store holds the jump until the player binds).
  useEffect(() => {
    if (!rowId || !data?.rows || opened.current === rowId) return;
    opened.current = rowId;
    const found = data.rows.find((r) => r.id === rowId);
    logger.info('content_filter.review.permalink.opened', { rk: ratingKey, rowId, found: !!found });
    if (!found) { setNotice("That filter isn't in this film any more"); return; }
    setSelected(found);
    previewStore.jumpToCue({ in: found.in });
  }, [rowId, data, ratingKey]);
  useEffect(() => { logger.info('review.mounted', { ratingKey }); }, [ratingKey]);
  // The keyboard station: the cursor is `selected`; scope, verdicts and stepping live in the hook.
  // Not matched to Plex: a key that still holds household work shows its review; runs are refused.
  const notMatched = data?.match === 'unmatched';
  const station = useReviewStation({ ratingKey, data, effectHolds, reload, refreshReview: refresh, selected, select, activeView, runBusy: running || notMatched, openRowId: rowId, openStage: params.get('stage') });
  // The stage rides in the URL (replace, so Back is unchanged): a reload opens the stage the reviewer was on.
  useEffect(() => {
    if (!data?.rows || params.get('stage') === station.scope.stage) return;
    navigate({ pathname: location.pathname, search: `?stage=${station.scope.stage}` }, { replace: true });
  }, [data?.rows, station.scope.stage]); // eslint-disable-line react-hooks/exhaustive-deps
  const stage = station.scope.stage;
  // On Approve the part card is not on screen, so the keys that act on a part are off; Space still
  // plays and pauses the film, and ? still lists the keys.
  const row0 = data?.rows?.find((r) => r.id === selected?.id) || null;
  // Original (W): the filter is lifted where the film is; the pill and the player say so while
  // the player has it off (Fable design 2026-11-22: a way to watch the original). Back to Filtered
  // always works, even when the part in hand has left the list.
  const toggleOriginal = () => {
    if (!row0) {
      if (!original) return;
      previewStore.unpeek();
      logger.info('content_filter.review.peek_off', { rk: ratingKey, rowId: null, via: 'no-part' });
      return;
    }
    station.handlers.playWithout();
    // The event keeps its first name so saved log queries still find it.
    logger.info('content_filter.review.unfiltered', { rk: ratingKey, rowId: row0.id });
  };
  // A new part's in point marked away from the part in hand (markStore), waiting for O. Read here so
  // the page re-renders with it; the handlers read the store itself, at the key.
  usePendingMark();
  const cancelMark = (via) => {
    const at = markStore.get();
    if (at == null) return false;
    markStore.set(null);
    logger.info('content_filter.review.mark.cancelled', { rk: ratingKey, at, via });
    return true;
  };
  // What I / O mean now: the part in hand's edges near it, a new part away from it (markMode.js).
  const markNow = () => {
    const t = previewStore.currentTime();
    const span = cardPorts.current.span?.() ?? (row0 ? [row0.in, row0.out] : null);
    const part = row0 && span ? { in: span[0], out: span[1] } : null;
    return { t: t == null ? null : r3(t), mode: markMode({ t, part, adjustable: Boolean(cardPorts.current.adjustable?.()), pending: markStore.get() }) };
  };
  const markIn = () => {
    const { t, mode } = markNow();
    if (mode === 'edges') { cardPorts.current.markIn?.(); return; }
    if ((mode !== 'new' && mode !== 'pending') || t == null) return;
    const was = markStore.get();
    markStore.set(t);
    logger.info('content_filter.review.mark.pending', { rk: ratingKey, at: t, moved: was != null });
  };
  const markOut = () => {
    const { t, mode } = markNow();
    if (mode === 'edges') { cardPorts.current.markOut?.(); return; }
    if (mode === 'new') { station.handlers.say(MARK_I_FIRST); return; }
    if (mode !== 'pending' || t == null) return;
    const mark = markStore.get();
    // O on the mark, or closer to it than the shortest part: no part to open.
    if (Math.abs(t - mark) < MIN_PART_SEC - 1e-9) {
      station.handlers.say(MARK_SAME);
      logger.info('content_filter.review.mark_refused', { rk: ratingKey, rowId: null, edge: 'out', at: t, mark });
      return;
    }
    const next = draftSpan(mark, t);
    const swapped = t < mark;
    markStore.set(null);
    setDraft(next); setDraftNote(swapped ? MARK_SWAPPED : null);
    previewStore.playSpan(next.span[0] - LOOP_LEAD_SEC, next.span[1] + LOOP_TAIL_SEC);
    logger.info('content_filter.review.mark.created', { rk: ratingKey, in: next.span[0], out: next.span[1], swapped,
      overlaps: overlapsOf(next.span, (data?.rows || []).filter((r) => !plays(r)), channelOf(next)).map((r) => r.id) });
  };
  const addPart = () => {
    if (draft) return;
    // / with a new part being marked: that mark goes, and the usual part opens at the playhead.
    cancelMark('slash');
    if (stage === 'approve') station.setStage('review', 'add-part', { keepCursor: true });
    const t = previewStore.currentTime() ?? 0;
    previewStore.pause();
    const next = draftAt(t, 'word');
    setDraft(next); setDraftNote(null);
    logger.info('content_filter.review.part_draft', { rk: ratingKey, at: t, in: next.span[0], out: next.span[1] });
  };
  const cancelDraft = (via) => {
    if (!draft) return;
    logger.info('content_filter.review.part_cancelled', { rk: ratingKey, via, kind: draft.kind, in: draft.span[0], out: draft.span[1] });
    setDraft(null); setDraftNote(null);
  };
  const draftSaved = (savedRow) => {
    setDraft(null); setDraftNote(null);
    if (savedRow) { setHeldParts((h) => [...h.filter((r) => r.id !== savedRow.id), savedRow]); select(savedRow); }
    previewStore.refresh().catch(() => false);
    reload();
  };
  // A hand part removed from its card: hidden at once, the next part in hand.
  const partRemoved = (r) => {
    // Gone from the held rows too: a re-read that lands before the re-audit must not bring it back.
    setHeldParts((h) => h.filter((x) => x.id !== r.id));
    setGoneParts((g) => [...g, r.id]);
    const next = station.scoped.find((x) => x.id !== r.id && x.in >= r.in) || station.scoped.find((x) => x.id !== r.id) || null;
    setSelected(next);
    previewStore.refresh().catch(() => false);
  };
  const baseHandlers = { ...station.handlers, playWithout: toggleOriginal,
    // Esc: the help sheet first, then a new part being marked, then the station's own (a timing
    // draft), then the fix row.
    escape: () => {
      if (station.helpOpen) return station.handlers.escape();
      if (cancelMark('key')) return true;
      return station.handlers.escape() || cardPorts.current.closeFix?.() || false;
    },
    openEffect: () => cardPorts.current.openEffect?.(),
    // E: fix it. The card's fix port when it has one, else the effect menu. Stays live while a draft is open.
    fix: () => (cardPorts.current.fix ?? cardPorts.current.openEffect)?.(),
    nudge: (by) => cardPorts.current.nudge?.(by),
    moved: (was, now, verb) => station.handlers.say(`${was} is now ${now} (${verb}).`),
    markIn, markOut,
    // ← → seek the film; the part in hand stays (owner, 2026-11-30).
    seekBy: (by) => {
      const t = previewStore.currentTime();
      if (t == null) return;
      previewStore.seekTo(Math.round((t + by) * 10) / 10);
      logger.debug('content_filter.review.seek', { rk: ratingKey, by, to: Math.max(0, t + by) });
    },
    addPart, partRemoved };
  // While a new part is being marked, the keys that act on the part in hand wait (they say why).
  for (const name of MARK_WAITS) {
    const fn = baseHandlers[name];
    baseHandlers[name] = (...args) => (markStore.get() != null ? station.handlers.say(MARK_OPEN) : fn?.(...args));
  }
  // Redo and the part menu's effect item are not keys, so they wait on a pending mark here.
  const markWait = (fn) => (markStore.get() != null ? station.handlers.say(MARK_OPEN) : fn());
  // While a part is being added, the keys that act on the part in hand wait: S saves, Esc cancels,
  // Enter plays the new part filtered, I / O / E reach its card (a draft keeps I / O for its own edges).
  const inert = () => setDraftNote(DRAFT_OPEN);
  const keyHandlers = draft ? { ...baseHandlers, next: inert, prev: inert, verdict: inert, effect: inert, refine: inert, refineAll: inert, rework: inert, undo: inert,
    playWithout: inert, bleepLevel: inert, addPart: () => {},
    markIn: () => cardPorts.current.markIn?.(), markOut: () => cardPorts.current.markOut?.(),
    save: () => cardPorts.current.save?.(),
    replay: () => previewStore.playSpan(draft.span[0] - LOOP_LEAD_SEC, draft.span[1] + LOOP_TAIL_SEC),
    escape: () => (station.helpOpen ? station.handlers.escape() : (cancelDraft('key'), true)),
  } : baseHandlers;
  const { redoOpen, openRedo, closeRedo } = useReviewKeys(keyHandlers, {
    enabled: Boolean(data?.rows), partKeys: stage !== 'approve', redoOwner: `${ratingKey}\u001f${selected?.id ?? ''}`,
  });
  useVisibleRefresh({ active: Boolean(waiting), intervalMs: POLL_MS, reload, poll });

  // The part menu (PartMenu.jsx): a right-click on a part anywhere takes it in hand and opens there.
  // An item runs once the cursor is that part, through the same handlers as the keys.
  const [partMenu, setPartMenu] = useState(null);
  const pendingAction = useRef(null);
  const [actionTick, setActionTick] = useState(0);
  // The open menu's row id, read by a second open in the same gesture (the ContextMenu key raises
  // keydown and then contextmenu): one menu, one log.
  const openMenuId = useRef(null);
  const runPartAction = ({ row: r, action, value }) => {
    if (action === 'play') keyHandlers.replay?.();
    else if (action === 'original') keyHandlers.playWithout();
    else if (action === 'jump') previewStore.jumpToCue({ in: r.in }, { play: false });
    else if (action === 'effect') markWait(() => station.handlers.effect?.(value, r));
    else if (action === 'settings') station.handlers.settings?.(r);
    // Redo asks for its reason like the Redo button and D.
    else if (action === 'verdict') { if (value === 'redo') markWait(openRedo); else keyHandlers.verdict?.(value); }
    else if (action === 'refine') keyHandlers.refine?.();
    // The menu's "Set in / out point here" is this part's edge wherever the playhead is.
    else if (action === 'in') cardPorts.current.markIn?.();
    else if (action === 'out') cardPorts.current.markOut?.();
    else if (action === 'bleep-level') cardPorts.current.openBleepLevel?.();
    else if (action === 'details') cardPorts.current.openDetails?.();
    else if (action === 'remove-part') cardPorts.current.removePart?.();
  };
  // An action runs on the render it was queued for, and only on its own part: a cursor that moved
  // meanwhile (a verdict's save stepped on) drops it, so it never fires on a later visit (review 2026-11-22).
  useEffect(() => {
    const p = pendingAction.current;
    if (!p || actionTick < p.tick) return;
    pendingAction.current = null;
    if (selected?.id !== p.row.id) {
      logger.info('content_filter.review.part_menu.dropped', { rk: ratingKey, rowId: p.row.id, action: p.action, cursor: selected?.id ?? null });
      return;
    }
    runPartAction(p);
  });

  const refining = station.refining;
  // Arriving without a permalink: the first filtered part still to review is in hand at once.
  useEffect(() => {
    if (rowId || selected || opened.current || !data?.rows?.length) return;
    const first = station.scoped.find((r) => isOpen(r, station.scope)) || station.scoped[0];
    if (!first) return;
    opened.current = first.id;
    logger.info('content_filter.review.arrived', { rk: ratingKey, rowId: first.id, rows: data.rows.length });
    setSelected(first);
    // The film waits at the part in hand, paused: it used to play from 0:00 under part 1's card.
    previewStore.jumpToCue({ in: first.in }, { play: false });
  }, [rowId, selected, data, ratingKey, station.scoped, station.scope]);

  if (loading && !data) return <LoadingState label="review" rows={6} />;
  if (error && (!data || !approval.blocked)) return <ErrorState error={error} onRetry={reload} label="Review" />;
  if (notMatched && !Array.isArray(data.rows)) return <UnmatchedFilm ratingKey={ratingKey} data={data} />;
  if (data.pending === 'subtitles') return <PendingSubtitles ratingKey={ratingKey} data={data} reload={reload} />;
  const row = data.rows.find((r) => r.id === selected?.id) || null;
  const busyText = running ? RUN_BUSY_TEXT : null;
  // A household film whose list came from its subtitles: its empty line says the read found nothing.
  const addPartsText = !data.subtitles ? EMPTY['add-parts']
    : data.subtitles.words?.read === false ? situationsOnly(data.subtitles.words.why) : SUBTITLES_EMPTY;
  const unread = unreadLine(data.subtitles);
  const wordsNotRead = wordsLine(data.subtitles);
  const roughFiltered = station.roughRefineCount;
  const index = row ? station.scoped.findIndex((r) => r.id === row.id) : -1;
  // Picking a part from the list or the timeline while on Approve goes back to the parts.
  const pickPart = (r, opts) => { if (stage === 'approve') station.setStage(plays(r) ? 'plays' : 'review', 'part', { keepCursor: true }); return station.pick(r, opts); };
  const openPartMenu = (r, at, from) => {
    if (!r || !at) return;
    // The menu acts on the part in hand: when the pick is refused (unsaved timing) it stays shut.
    if (openMenuId.current === r.id) return;
    if ((r.id !== row?.id || stage === 'approve') && pickPart(r) === false) return;
    pendingAction.current = null;
    openMenuId.current = r.id;
    setPartMenu({ id: r.id, row: r, at });
    logger.info('content_filter.review.part_menu', { rk: ratingKey, rowId: r.id, from });
  };
  const partMenuRow = partMenu ? data.rows.find((r) => r.id === partMenu.id) || partMenu.row : null;
  const onPartAction = (action, value) => {
    if (!partMenuRow) return;
    logger.info('content_filter.review.part_menu.action', { rk: ratingKey, rowId: partMenuRow.id, action, value: value ?? null });
    pendingAction.current = { row: partMenuRow, action, value, tick: actionTick + 1 };
    setActionTick(actionTick + 1);
  };
  // The list's keyboard path says so (the context-menu key or Shift+F10).
  const fromList = (r, at, via) => openPartMenu(r, at, via === 'key' ? 'key' : 'list');
  // The redo prompt, the last message and the preview retry sit inside the card, above its verdicts.
  const onRedo = (reason) => { closeRedo(); if (reason !== null) station.handlers.verdict('redo', reason); };
  const keyBar = <ReviewKeyBar redoOpen={redoOpen} helpOpen={station.helpOpen} onCloseHelp={station.handlers.escape}
    message={station.message} previewRecovery={station.previewRecovery} onRedo={onRedo} />;
  // The Redo button asks for a reason like D does.
  const cardHandlers = { ...keyHandlers, redo: () => markWait(openRedo) };
  return (
    // A pointer never moves focus on this page (Space then pauses the film and outlines nothing);
    // text fields and menus keep theirs.
    <div className="cf-review-page" onMouseDown={(e) => {
      const t = e.target;
      if (t.closest?.('input, textarea, select, [role="menu"], [role="dialog"]')) return;
      if (t.closest?.('button, [role="slider"], [role="tab"], [data-mark], .cf-timeline__track, .cf-strip__track, .cf-review__player')) e.preventDefault();
    }}>
      <ReviewHeader ratingKey={ratingKey} data={data} stage={stage} roughFiltered={roughFiltered} handlers={{ ...station.handlers, rework: station.rework }} bleep={station.bleep} blocked={notMatched}
        onChanged={reload} flagged={station.flagged} refineAllCount={station.refineAllCount} />
      <ReviewRail stages={station.stages} plays={data.rows.filter(plays).length} value={stage} onChange={station.setStage} />
      {notMatched ? <Text size="sm" c="orange">{`Not matched to Plex: ${data.unmatched?.text || 'no Plex film'}. The review and override here are kept; runs are blocked.`}</Text> : null}
      {notice ? <Text size="sm" role="status">{notice}</Text> : null}
      {unread ? <Text size="sm" className="cf-review__unread">{unread}</Text> : null}
      {wordsNotRead ? <Text size="sm" className="cf-review__unread">{wordsNotRead}</Text> : null}
      <div className="cf-review" id={PANEL_ID} role="tabpanel" aria-labelledby={tabId(stage)}>
        <div className="cf-review__side">
          <ReviewPlayer ratingKey={ratingKey} original={original} />
          <ReviewTransport original={original} onToggle={keyHandlers.playWithout} onPlayPause={keyHandlers.togglePlay} onPlayPart={keyHandlers.replay}
            onAddPart={addPart} addDisabled={Boolean(draft) || notMatched} modeDisabled={!row && !original} />
          {!data.rows.length && !draft && data.status?.next === 'add-parts' ? <Text size="xs" c="dimmed" className="cf-review__empty">{addPartsText}</Text> : null}
          {data.rows.length ? <ReviewTimeline rows={station.scoped} selectedId={row?.id ?? null} onSelect={pickPart}
            onPartMenu={(r, at) => openPartMenu(r, at, 'timeline')} /> : null}
          {stage === 'approve' ? (
            <div className="cf-review__approve">
              <ApprovePanel data={data} approval={approval} tally={station.tally} running={running} onReview={() => station.setStage('review', 'approve-panel')} />
              {keyBar}
            </div>
          ) : draft ? (
            <PartDraft ratingKey={ratingKey} draft={draft} onChange={setDraft} onSaved={draftSaved} onCancel={() => cancelDraft('button')}
              ports={cardPorts} neighbours={data.rows} status={<>{keyBar}{draftNote ? <Text size="sm" role="status">{draftNote}</Text> : null}</>} />
          ) : row ? (
            <RowEditor key={row.id} ratingKey={ratingKey} row={row} onChanged={reload} busyText={busyText} run={running ? data.job : null}
              maxHideSec={data.maxHideSec ?? null} wordRulings={data.wordRulings || {}} handlers={cardHandlers} canUndo={station.canUndo} stage={stage}
              position={index >= 0 ? { index, total: station.scoped.length } : null}
              refineState={refining[row.id] ? { state: refining[row.id] } : null}
              status={keyBar} neighbours={data.rows} ports={cardPorts} original={original}
              onPartMenu={(r, at) => openPartMenu(r, at, 'strip')} onPickPart={(r) => pickPart(r, { seek: false })} filmLevel={station.bleep?.effective ?? null} />
          ) : keyBar}
        </div>
        <ReviewList rows={data.rows} reviewed={data.reviewed} total={data.total} audit={data.audit}
          selectedId={row?.id ?? null} onSelect={pickPart} scope={station.scope} onScope={station.setScope} refining={refining}
          onEffect={stage === 'approve' ? null : (r, letter) => station.handlers.effect?.(letter, r)}
          emptyText={data.status?.next === 'add-parts' ? addPartsText : EMPTY[data.status?.next] || null} onPartMenu={fromList} maxHideSec={data.maxHideSec ?? null} />
      </div>
      <PartMenu row={partMenuRow} at={partMenu?.at ?? null} onClose={() => { openMenuId.current = null; setPartMenu(null); }} onAction={onPartAction} />
    </div>
  );
}

/**
 * A film started from its subtitles, before it has a list (GET review -> { pending: 'subtitles', job }):
 * the run lock while they are read; a read that failed or stopped says why and offers Start empty
 * instead or Try again. The page polls while the read is open (`running`); once the list is saved the
 * next GET answers with the film's review (a pending payload never carries a done run), so it lands.
 */
function PendingSubtitles({ ratingKey, data, reload }) {
  const navigate = useNavigate();
  const job = data.job || null;
  const open = job?.status === 'queued' || job?.status === 'running';
  const [busy, setBusy] = useState(null);
  const [refused, setRefused] = useState(null);
  useEffect(() => { logger.info('content_filter.review.subtitles_pending', { rk: ratingKey, status: job?.status ?? null, runId: job?.id ?? null }); }, [ratingKey, job?.id, job?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = data.title || `Film ${ratingKey}`;
  const start = async (how) => {
    setBusy(how); setRefused(null);
    const body = how === 'subtitles' ? { from: 'subtitles' } : {};
    try {
      await DaylightAPI(`${API}/${encodeURIComponent(ratingKey)}/start`, body, 'POST');
      logger.info(how === 'subtitles' ? 'content_filter.review.subtitles_retried' : 'content_filter.review.subtitles_started_empty', { rk: ratingKey });
      reload();
    } catch (err) {
      logger.warn('content_filter.review.subtitles_start_refused', { rk: ratingKey, how, error: err.message });
      setRefused(plainError(err));
    } finally { setBusy(null); }
  };
  // Stopping the read leaves the film with nothing: back to the films.
  const stopped = () => { logger.info('content_filter.review.subtitles_stopped', { rk: ratingKey }); navigate('/admin/content/filter'); };
  return (
    <SectionCard title={data.year ? `${name} (${data.year})` : name}
      actions={<Anchor component={Link} to="/admin/content/filter" size="sm">All films</Anchor>}>
      <Stack gap="sm" className="cf-review-pending">
        {open ? <RunLock ratingKey={ratingKey} job={job} onChanged={stopped} /> : (
          <>
            <Text size="sm" fw={600}>Its subtitles were not read</Text>
            <Text size="sm">{subtitlesError(job)}</Text>
            <Group gap="xs">
              <Button size="compact-sm" variant="light" loading={busy === 'subtitles'} disabled={Boolean(busy)} onClick={() => start('subtitles')}>Try again</Button>
              <Button size="compact-sm" variant="default" loading={busy === 'empty'} disabled={Boolean(busy)} onClick={() => start('empty')}>Start empty instead</Button>
            </Group>
            {refused ? <Text size="sm" role="status" c="orange">{refused}</Text> : null}
          </>
        )}
      </Stack>
    </SectionCard>
  );
}

/** A film the library could not match to Plex: say why; there is no file to review against. */
function UnmatchedFilm({ ratingKey, data }) {
  useEffect(() => { logger.info('review.unmatched', { ratingKey, reason: data.unmatched?.reason ?? null }); }, [ratingKey, data.unmatched?.reason]);
  const name = data.title || `Film ${ratingKey}`;
  return (
    <SectionCard title={data.year ? `${name} (${data.year})` : name}
      actions={<Anchor component={Link} to="/admin/content/filter" size="sm">All films</Anchor>}>
      <Stack gap="xs">
        <Text size="sm">{`Not matched to Plex: ${data.unmatched?.text || 'no Plex film'}.`}</Text>
        <Text size="sm" c="dimmed">This film can&apos;t be reviewed against a file, and it can&apos;t be run, until Plex has this film
          under the same title and year. Then run <code>contentfilter map</code> to match it.</Text>
      </Stack>
    </SectionCard>
  );
}

export default ReviewPage;
