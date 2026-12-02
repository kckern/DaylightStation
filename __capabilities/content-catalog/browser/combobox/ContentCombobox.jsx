// ContentCombobox.jsx — the unified content combobox presentation component.
// Single implementation replacing BOTH legacy comboboxes:
//   - ContentSearchCombobox.jsx (standalone): Mantine skeleton, freeform row,
//     resolved-title line, pending-sources/source-errors strips, breadcrumb bar,
//     clear button, scroll-edge pagination.
//   - the inline twin in ListsItemRow.jsx: fully-owned keyboard model (machine
//     holds highlight), select-after-colon open behavior, isCurrent bolding,
//     eased scroll-to-highlight with pac-man wrap flash.
// comboboxMachine.js owns state transitions and useContentCombobox.js owns
// requests. This file owns presentation, focus and viewport positioning.
//
// Deliberate omissions (unified design, see 2026-07-09 audit):
//   - parent-subtitle click navigation (§3.1-8 — mouse-only bad affordance)
//   - tier-2 "Search all sources" row (SSE stream covers all sources)
//   - app-param picker and ItemDetailsDrawer (stay in ListsItemRow, Task 13)
//   - result grouping by `group` field (index-owned highlight requires DOM
//     order === items order; no current search transport emits `group`)
import { kindLabel } from "../lib/kindLabel.js";
import { Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDismissLayer } from '@/lib/ui/dismiss/useDismissLayer.js';
import { getReducedMotionQuery } from '@/lib/ui/browserMotion.js';
import { splitTopMore } from '@/lib/ui/splitTopMore.js';
import { DS_TOKENS } from '@/lib/theme/tokens.mjs';
import {
  Combobox, TextInput, ScrollArea, Group, Text, Avatar, Badge, Loader, Button,
  Stack, ActionIcon, Box, UnstyledButton, useCombobox,
} from '@mantine/core';
import {
  IconSearch, IconChevronRight, IconArrowLeft, IconFolder,
  IconMusic, IconVideo, IconPhoto, IconFile, IconList, IconPencil, IconX,
} from '@tabler/icons-react';
import { getChildLogger } from "../../../../frontend/src/lib/logging/singleton.js";
import { shouldRunScrollToHighlighted, shouldPositionLevel } from "./comboboxScroll.js";
import { useContentCombobox } from "./useContentCombobox.js";
import { Modes, isContainer } from "./comboboxMachine.js";
import { StreamStatusLine, SourceFailureNote } from "./StreamStatusLine.jsx";
import { ResultRowActions } from "./ResultRow.jsx";
import { SearchSkeletonRows } from "./SearchSkeletonRows.jsx";
import "./ContentCombobox.scss";

/** Result-subtitle labels that are not just the capitalised raw type. */

const TYPE_ICONS = {
  show: IconVideo,
  movie: IconVideo,
  episode: IconVideo,
  video: IconVideo,
  track: IconMusic,
  album: IconMusic,
  artist: IconMusic,
  audio: IconMusic,
  photo: IconPhoto,
  image: IconPhoto,
  folder: IconFolder,
  channel: IconList,
  series: IconFolder,
  conference: IconFolder,
  playlist: IconList,
  default: IconFile,
};

const OPTION_CLASS = 'content-combobox-option';
// The most background (cross-scope) matches listed when the host sets no collapseAt.
const RENDER_CROSS_MAX = 8;
const SCROLL_DURATION_MS = Number.parseFloat(DS_TOKENS.motion.fast);

function getIcon(item) {
  const type = item.type || item.metadata?.type || item.mediaType;
  const Icon = TYPE_ICONS[type] || TYPE_ICONS.default;
  return <Icon size={16} />;
}

const normalizeValue = (v) => v?.replace(/:\s+/g, ':');

/** Option top relative to the scroll viewport (offsetParent-independent). */
function optionTopIn(viewport, option) {
  return option.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
}

// Compare the same keyed option across the prepend commit so the newest
// scroll position is preserved even if the user moved during the request.
class PickerScrollAnchor extends Component {
  getSnapshotBeforeUpdate(previous) {
    const { owner, offset, viewportRef } = this.props;
    if (!owner || owner !== previous.owner || !(offset < previous.offset)) return null;

    const viewport = viewportRef.current;
    const anchor = viewport?.querySelector(`.${OPTION_CLASS}`);
    if (!anchor) return null;
    return { viewport, anchor, top: optionTopIn(viewport, anchor), scrollTop: viewport.scrollTop };
  }

  componentDidUpdate(_previousProps, _previousState, snapshot) {
    if (!snapshot) return;
    const { viewport, anchor, top, scrollTop } = snapshot;
    if (viewport !== this.props.viewportRef.current || !viewport.contains(anchor)) return;
    viewport.scrollTop = scrollTop + optionTopIn(viewport, anchor) - top;
  }

  render() {
    return this.props.children;
  }
}

/**
 * ContentCombobox — unified searchable/browsable content picker.
 *
 * @param {object} props
 * @param {string} props.value - committed content id ('' when unset)
 * @param {(id: string, item?: object) => void} props.onChange
 * @param {string} [props.placeholder]
 * @param {boolean} [props.selectContainers] - rows select containers; chevron ActionIcon browses
 * @param {string} [props.searchParams] - passthrough to the hook's search endpoints
 * @param {string} [props.fallbackSearchParams] - passthrough (D5): catalog-wide params
 *   the hook widens to once a `searchParams`-scoped search settles empty. Optional; a
 *   no-op unless the caller opts in (see useContentCombobox's fallbackSearchParams).
 * @param {string} [props.scopeKey] - passthrough: current scope, stamped onto the
 *   hook's search logs for observability. Optional.
 * @param {string} [props.scopeLabel] - human label for `scopeKey` (e.g. "Ambient"),
 *   used both in the hook's fallback log and in the D5 "Nothing in ‹label›…" notice
 *   rendered here once the hook reports `fellBackToAll`. Optional.
 * @param {object} [props.idle] - what the EMPTY box offers instead of "Type to
 *   search" (Media, owner ruling 2026-11-27): `{ items, itemsTitle, searches,
 *   onPickItem(item, via), onPickSearch(entry, via), onForgetSearch(entry),
 *   onClearSearches(), onShown({ continue, searches }) }`. `items` are ordinary
 *   result rows (select opens, ▶ plays); `searches` are `{ key, text, tag }`
 *   rows that refill the box. Both are rows of the keyboard model. Gone as
 *   soon as anything is typed; with both empty the quiet placeholder stays.
 * @param {'auto'|'offer'} [props.widenOnEmpty] - passthrough (see the hook). 'offer':
 *   an empty picked scope reads "Nothing for “words” in ‹label›" with one keyboard
 *   row, "Search everything", instead of widening on its own.
 * @param {boolean} [props.crossScopeOnEmpty] - passthrough ('offer' mode): a scope
 *   that finds nothing or very little looks everywhere else in the background;
 *   its matches render under their own heading after Search everything, as rows
 *   of the keyboard model.
 * @param {Function} [props.describeCrossScope] - passthrough: names the scopes of
 *   those matches (`[{key, label, count}]`).
 *   They go through `transformResults` too, with `{ crossScope: true }`.
 * @param {({groups, scopedCount, from}) => string} [props.crossScopeTitle] - the
 *   heading over them; defaults to "Not in ‹scope› — found elsewhere".
 * @param {(text: string) => void} [props.onSearchTextChange] - told the words in
 *   the box whenever they change ('' when emptied). Media uses it to let an
 *   emptied box return its scope to All.
 * @param {boolean} [props.appResults] - passthrough: merge app-registry matches
 * @param {string} [props.logApp] - app name stamped on this combobox's log events
 * @param {string} [props.dropdownClassName] - extra class on the dropdown.
 * @param {boolean} [props.withinPortal] - render the dropdown in a portal (default true).
 *   Modal hosts can keep it within the dialog accessibility boundary.
 * @param {(args: {onStartEdit: () => void, value: string, resolvedTitle: ?string}) => JSX} [props.renderValue]
 *   - when provided, rendered INSTEAD of the TextInput while in DISPLAY mode
 *     (lets callers keep rich display cards; clicking must call onStartEdit)
 * @param {(item: object) => void} [props.onPlayAll] - Task 14 (spec D6): when
 *   provided, a container row additionally renders a ▶ (play-as-queue) action
 *   beside its existing badges/chevron. Omit (the default, every non-media
 *   caller) and nothing changes — no button renders.
 * @param {(action: string, item: object) => (void|'close')} [props.onMore] - Task 14: when
 *   provided, a LEAF row renders a ⋯ menu (Play Now/Play Next/Play First/Add to
 *   Queue/Open detail); action is one of those five verb strings. Omit and
 *   nothing renders.
 * @param {boolean} [props.destinationInteractionActive] - keeps this editing
 *   session open for the desktop media destination picker's explicit lifetime
 */
// Media shows the source in sentence case ("Plex"), never shouting capitals.
function sentenceCase(value) {
  const text = String(value ?? '').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '?';
}

export function ContentCombobox({
  inputRef: suppliedInputRef,
  value,
  onChange,
  placeholder = 'Search content...',
  selectContainers = false,
  searchParams = '',
  quietErrors = false, // Media: one quiet line, never the stream's own message
  fallbackSearchParams,
  scopeKey,
  scopeLabel,
  widenOnEmpty = 'auto',
  crossScopeOnEmpty = false,
  describeCrossScope = null,
  crossScopeTitle = null,
  onSearchTextChange = null,
  idle = null,
  appResults = false,
  renderValue = null,
  allowFreeform = true,
  onClose = null,
  logApp = 'admin',
  dropdownClassName = null,
  withinPortal = true,
  onPlayAll = null,
  onMore = null,
  onAction = null,
  transformResults = null, // Media: collapse editions of one film/book/album in the list
  resultExtraActions = null,
  resultRowLabels = null,
  destinationInteractionActive = false,
  retainQueryOnEscape = false,
  retainPlayableSelection = false,
  retainQueryOnClose = false,
  // Smart long lists (Media): show the first `collapseAt` results, then one
  // "Show all N" row; null shows every result (admin pickers).
  collapseAt = null,
  onShowAll = null,
}) {
  const log = useMemo(() => getChildLogger({ component: 'ContentCombobox', app: logApp, sessionLog: true }), [logApp]);
  const {
    state, dispatch,
    handleInput, activeScope, clearScope,
    openWithSiblings, drill, goUp, goToCrumb, paginate, paginationWindow,
    handleClose, select, commit,
    resolvedTitle, isSearching, pendingSources, sourceErrors, streamError, retrySource, truncatedAt, fellBackToAll, searchState,
    clearSearch, searchSettled, scopeEmpty, widenSearch, crossScope,
  } = useContentCombobox({
    value, onChange, searchParams, fallbackSearchParams, scopeKey, scopeLabel, widenOnEmpty,
    crossScopeOnEmpty, describeCrossScope,
    appResults, selectContainers, allowFreeform, logApp, retainQueryOnEscape, retainPlayableSelection, retainQueryOnClose,
  });

  const mode = state.mode;
  const isBrowse = mode === Modes.BROWSE;
  const onSearchTextChangeRef = useRef(onSearchTextChange);
  onSearchTextChangeRef.current = onSearchTextChange;
  useEffect(() => { onSearchTextChangeRef.current?.(state.search ?? ''); }, [state.search]);
  const isEditing = mode !== Modes.DISPLAY;
  // `transformResults(results, { query, searching })`: callers may reorder or collapse
  // what is shown (Media: collapse editions, then put what this person picked
  // for these words before last time first). The query is the box's text.
  const allItems = isBrowse ? state.browse.items : (transformResults ? transformResults(state.results, { query: state.search ?? '', searching: isSearching }) : state.results);
  // Collapsed search results: the first few (the current value always among
  // them), then "Show all N", which is itself a row of the keyboard model —
  // Arrow onto it and Enter expands in place with the highlight on the first
  // newly shown result. Expanded stays expanded until the list closes.
  const [showAll, setShowAll] = useState(false);
  useEffect(() => { if (!isEditing) setShowAll(false); }, [isEditing]);
  const collapsing = !isBrowse && Number.isFinite(collapseAt) && !showAll && allItems.length > collapseAt + 1;
  const items = collapsing
    ? splitTopMore(allItems, { n: collapseAt, keepIds: allItems.filter((item) => normalizeValue(item?.id) === normalizeValue(value)).map((item) => item.id) }).top
    : allItems;
  const hiddenCount = collapsing ? allItems.length - items.length : 0;
  const showAllIdx = hiddenCount > 0 ? items.length : -1;
  // A picked scope that came up empty ('offer'): one row, "Search everything",
  // in the keyboard model like Show all. Arrow onto it, Enter widens.
  const widenIdx = !isBrowse && scopeEmpty && items.length === 0 ? 0 : -1;
  // What the same words found outside the scope (crossScopeOnEmpty): rows of
  // the keyboard model after everything above, under their own heading.
  // The host's transformResults runs on them too (Media: editions once, what
  // was picked for these words first), told it is the cross-scope list so it
  // leaves its own list's bookkeeping alone.
  const crossItems = !isBrowse && crossScope?.active ? (crossScope.items ?? []) : [];
  const crossShown = (transformResults && crossItems.length
    ? transformResults(crossItems, { query: state.search ?? '', searching: !!crossScope.searching, crossScope: true })
    : crossItems
  ).slice(0, Number.isFinite(collapseAt) ? collapseAt : RENDER_CROSS_MAX);
  const crossStartIdx = items.length + (showAllIdx >= 0 ? 1 : 0) + (widenIdx >= 0 ? 1 : 0);
  const crossPending = crossScope?.active && crossScope.searching ? (crossScope.pending ?? []) : [];
  const crossHeading = crossShown.length > 0
    ? (crossScopeTitle
      ? crossScopeTitle({ groups: crossScope.groups ?? [], scopedCount: items.length, from: scopeLabel || 'this scope' })
      : `Not in ${scopeLabel || 'this scope'} — found elsewhere`)
    : null;
  const expandResults = (via) => {
    const shownIds = new Set(items.map((item) => item.id));
    const firstNew = allItems.findIndex((item) => !shownIds.has(item.id));
    setShowAll(true);
    dispatch({ type: 'HIGHLIGHT', idx: firstNew, userNavigated: true });
    log.info('results.show_all', { shown: items.length, hidden: hiddenCount, via });
    onShowAll?.({ shown: items.length, hidden: hiddenCount, via });
  };
  const search = state.search;
  // The typed words differ from the words the results answer (debounce, a
  // stream not yet started or retired): not settled, so never "No results".
  const awaitingResults = !isBrowse && (search ?? '').trim().length >= 2 && searchSettled === false && !streamError;
  const breadcrumbs = state.browse.breadcrumbs;
  const pagination = state.browse.pagination;
  const browseLoading = state.browse.loading;
  const highlightIdx = state.highlight.idx;
  // The empty box: Continue rows, then recent searches (one keyboard model).
  const idleItems = idle?.items ?? [];
  const idleSearches = idle?.searches ?? [];
  const idleActive = !!idle && !isBrowse && isEditing && !search && (idleItems.length + idleSearches.length) > 0;
  const idleCount = idleActive ? idleItems.length + idleSearches.length : 0;
  const highlightedId = idleActive ? idleItems[highlightIdx]?.id : items[highlightIdx]?.id;
  const idleShownRef = useRef(false);
  useEffect(() => {
    if (!idleActive) { idleShownRef.current = false; return; }
    if (idleShownRef.current) return;
    idleShownRef.current = true;
    idle?.onShown?.({ continue: idleItems.length, searches: idleSearches.length });
  }, [idleActive]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickIdle = (idx, via) => {
    if (idx < 0 || idx >= idleCount) return false;
    if (idx < idleItems.length) {
      const item = idleItems[idx];
      idle?.onPickItem?.(item, via);
      if (isContainer(item) && !selectContainers) drill(item);
      else select(item);
      return true;
    }
    const entry = idleSearches[idx - idleItems.length];
    idle?.onPickSearch?.(entry, via);
    dispatch({ type: 'HIGHLIGHT', idx: -1, userNavigated: false });
    handleInput(entry.text);
    return true;
  };
  const normalizedValue = normalizeValue(value);

  const localInputRef = useRef(null);
  const inputRef = suppliedInputRef || localInputRef;
  // More-actions menus have their own portal. Mark their pointer boundary
  // before focus can leave the input, so the input's blur does not mistake a
  // menu interaction for an outside dismissal.
  const moreMenuOpenRef = useRef(false);
  const moreMenuTriggerRef = useRef(null);
  const moreMenuInternalPointerRef = useRef(false);
  // A menu verb deliberately dismisses Mantine's portal while retaining the
  // combobox work surface. That dismissal emits the same blur shape as an
  // outside focus move, so it needs one synchronous action marker.
  const moreMenuActionRef = useRef(false);
  const moreMenuActionKindRef = useRef(null);
  const viewportRef = useRef(null);
  const previousHighlightRef = useRef(null);
  const [loadingPage, setLoadingPage] = useState(null);
  const activePage = loadingPage?.owner === paginationWindow ? loadingPage : null;
  const loadingDirection = activePage && activePage.pagination === pagination && !activePage.failed
    ? activePage.direction : null;

  // Keep scroll events from re-paging until the accepted rows or dismissed
  // loader have settled. A replaced view cancels this window's frames.
  useLayoutEffect(() => {
    if (!activePage || loadingDirection) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        setLoadingPage(current => current === activePage ? null : current);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [activePage, loadingDirection]);

  const handleMoreMenuPointerDown = useCallback((trigger, isPortaledMenu = false) => {
    moreMenuOpenRef.current = true;
    moreMenuInternalPointerRef.current = isPortaledMenu;
    moreMenuTriggerRef.current = trigger;
  }, []);
  const handleMoreMenuChange = useCallback((opened) => {
    moreMenuOpenRef.current = opened;
    // Menu close completes either kind of action. A cancelled pointerdown can
    // suppress mousedown entirely, leaving its guard unconsumed. Neither that
    // guard nor the click action marker may survive into the next outside click.
    if (!opened) {
      moreMenuInternalPointerRef.current = false;
      moreMenuActionRef.current = false;
      moreMenuActionKindRef.current = null;
    }
  }, []);
  const handleMoreMenuAction = useCallback((kind) => {
    moreMenuActionRef.current = true;
    moreMenuActionKindRef.current = kind;
  }, []);
  const handleMoreMenuTriggerFocus = useCallback(() => {
    // Keyboard Menu restoration returns focus here after an action. That
    // restoration completes the internal action boundary; a later Tab/outside
    // move must be a genuine close, not consume an old action marker.
    moreMenuActionRef.current = false;
    moreMenuActionKindRef.current = null;
  }, []);
  const handleMoreMenuEscapeCapture = useCallback((e) => {
    if (e.key !== 'Escape' || !moreMenuOpenRef.current
      || !e.target.closest?.('[data-content-combobox-more-boundary]')) return;
    // Nested Mantine portals share this React tree. Intercept before the outer
    // Combobox sees Escape, then close only the inner Menu and restore its
    // trigger focus.
    e.preventDefault();
    e.stopPropagation();
    const trigger = moreMenuTriggerRef.current;
    trigger?.click();
    requestAnimationFrame(() => trigger?.focus());
  }, []);

  // Machine mode, readable from Mantine callbacks without a stale closure.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // Search-session owners (MediaContentSearch) reset session-local scope only
  // after a real close gesture. Keep the callback beside every close commit so
  // Escape, Tab and genuine outside dismissal have identical lifecycle.
  // A close reads a pick from the list as shown (results may be reordered or
  // collapsed for display), the same list Enter reads; browse levels keep theirs.
  const visibleItemsRef = useRef(null);
  visibleItemsRef.current = isBrowse ? null : items;
  const commitClose = useCallback((reason) => {
    const visible = visibleItemsRef.current;
    if (visible) commit(reason, visible);
    else commit(reason);
    onClose?.(reason);
  }, [commit, onClose]);

  // A portaled row action can leave focus outside while the picker is still
  // editing. Restore focus before closing so onFocus cannot reopen it.
  const dismissPicker = useCallback(() => {
    inputRef.current?.focus({ preventScroll: true });
    commitClose('escape');
  }, [inputRef, commitClose]);
  useDismissLayer(isEditing, dismissPicker);

  // ── Mantine store: dropdown visibility follows the machine mode ──
  const combobox = useCombobox({
    opened: isEditing,
    onDropdownClose: () => {
      combobox.resetSelectedOption();
      // A nested More menu is portaled outside this dropdown. Mantine's outer
      // click-outside observer therefore reports its dismissal as a dropdown
      // close even though the user chose an in-surface action. Keep editing
      // alive and restore the outer list; only a genuine external focus exit
      // may take the commit('outside') branch below.
      if (moreMenuInternalPointerRef.current || moreMenuActionRef.current || destinationInteractionActive) {
        moreMenuInternalPointerRef.current = false;
        moreMenuActionRef.current = false;
        moreMenuActionKindRef.current = null;
        return;
      }
      // Mantine-initiated close (outside pointerdown). When WE initiated the
      // close (Escape/Tab/select/freeform), the machine is already back in
      // DISPLAY and commit semantics were handled — do nothing.
      if (modeRef.current !== Modes.DISPLAY) {
        commitClose('outside');
      }
    },
  });
  const handleMoreBoundaryBlur = useCallback((nextTarget) => {
    if (moreMenuActionRef.current) {
      moreMenuActionRef.current = false;
      return;
    }
    if (nextTarget?.closest?.('[data-content-combobox-more-boundary]')) return;
    moreMenuOpenRef.current = false;
    combobox.closeDropdown();
  }, [combobox]);

  // ── Open behavior (twin): seed input from value + select-after-colon ──
  const startEditing = useCallback(() => {
    if (modeRef.current !== Modes.DISPLAY) return;
    log.info('editing.start', { value });
    // A kept search reopens on the row it closed on, found in the list as shown.
    openWithSiblings(retainQueryOnClose ? items : undefined);
    // A kept query (retainQueryOnClose) comes back selected: typing replaces
    // it, arrows and Enter use the results it already found.
    const q = state.search || value || '';
    // Select the part after the colon so typing replaces just the local id
    // (e.g. "147" in "hymn: 147") while keeping the source prefix.
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      if (renderValue) el.focus();
      const colonIdx = q.indexOf(':');
      if (colonIdx >= 0) {
        const selStart = q[colonIdx + 1] === ' ' ? colonIdx + 2 : colonIdx + 1;
        el.setSelectionRange(selStart, q.length);
      } else if (q) {
        el.select();
      }
    });
  }, [value, state.search, openWithSiblings, renderValue, log, retainQueryOnClose, items]);

  // ── Explicit raw commit (freeform-row path only) ──
  // The user explicitly chose the "Use … as raw value" row, so we save the RAW
  // string unconditionally — NO resolution, no warn toast. This deliberately
  // bypasses commit('enter')/decideCommit. We call onChange directly and close
  // via the hook with reason 'select' — closeDecision('select') is a no-op
  // commit, so there is no double-fire.
  const commitExplicitRaw = useCallback(() => {
    const text = search;
    if (!text) return;
    log.info('freeform.commit_via_option', { freeformValue: text, prevValue: value });
    onChange(text);
    handleClose('select');
  }, [search, value, onChange, handleClose, log]);

  // ── Stream status retry (Task 10) ──
  const handleStreamRetry = useCallback((source) => {
    log.info('stream_status.retry', { source, text: search });
    retrySource(source);
  }, [retrySource, search, log]);

  // ── Option submit (mouse path; keyboard is fully component-owned) ──
  const handleOptionSubmit = (val) => {
    if (val === '__freeform__') {
      commitExplicitRaw();
      return;
    }
    if (val === '__show_all__') {
      expandResults('pointer');
      return;
    }
    if (idleActive && typeof val === 'string' && val.startsWith('__recent__:')) {
      pickIdle(idleItems.length + Number(val.slice('__recent__:'.length)), 'pointer');
      return;
    }
    if (idleActive) {
      const idx = idleItems.findIndex((r) => r.id === val);
      if (idx >= 0) { pickIdle(idx, 'pointer'); return; }
    }
    if (val === '__widen__') {
      widenSearch('pointer');
      return;
    }
    const item = items.find((r) => r.id === val) ?? crossShown.find((r) => r.id === val);
    if (!item) return;
    if (isContainer(item) && !selectContainers) drill(item);
    else select(item);
  };

  // ── Keyboard model (twin): the machine owns highlight; Mantine nav disabled ──
  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      dispatch({ type: 'ARROW', dir: e.key === 'ArrowDown' ? 1 : -1, itemCount: idleActive ? idleCount : crossStartIdx + crossShown.length });
      return;
    }
    if (e.key === 'ArrowRight') {
      const item = items[highlightIdx];
      if (item && isContainer(item)) {
        e.preventDefault();
        log.debug('key.arrow_right.drill', { contentId: item.id });
        drill(item);
      }
      // not a container — let the cursor move
      return;
    }
    if (e.key === 'ArrowLeft') {
      if (e.target.selectionStart === 0 || isBrowse) {
        e.preventDefault();
        goUp();
      }
      // otherwise let the cursor move
      return;
    }
    if (e.key === 'Enter' && idleActive) {
      e.preventDefault();
      pickIdle(highlightIdx, 'keyboard');
      return;
    }
    // With nothing else in the list, Enter on the empty scope searches
    // everywhere whether or not the row is highlighted yet.
    if (e.key === 'Enter' && widenIdx >= 0 && (highlightIdx === widenIdx || highlightIdx < 0)) {
      e.preventDefault();
      widenSearch('keyboard');
      return;
    }
    if (e.key === 'Enter' && showAllIdx >= 0 && highlightIdx === showAllIdx) {
      e.preventDefault();
      expandResults('keyboard');
      return;
    }
    if (e.key === 'Enter' && crossShown.length > 0 && highlightIdx >= crossStartIdx) {
      e.preventDefault();
      const item = crossShown[highlightIdx - crossStartIdx];
      if (item) select(item);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      // Search results may be reordered/collapsed for display: Enter picks from
      // the list as shown. Browse levels keep their own path (unchanged).
      commit('enter', isBrowse ? null : items);   // decideCommit owns pick/render/literal/open; may keep the dropdown open
      return;
    }
    if (e.key === 'Escape' && isEditing) {
      e.preventDefault();
      commitClose('escape');
      return;
    }
    if (e.key === 'Tab') {
      commitClose('tab'); // no preventDefault — focus moves naturally
    }
  };

  // ── Scroll-edge pagination (hook owns in-flight/owner guards) ──
  const runPaginate = async (direction) => {
    const request = paginate(direction);
    if (!request) return;
    const viewport = viewportRef.current;
    const page = { owner: paginationWindow, pagination, direction };
    setLoadingPage(page);

    let accepted = false;
    try {
      accepted = await request;
    } finally {
      if (!accepted && viewport === viewportRef.current) {
        setLoadingPage(current => current === page ? { ...page, failed: true } : current);
      }
    }
  };

  const handleScrollPosition = ({ y }) => {
    if (!paginationWindow || activePage) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const { scrollHeight, clientHeight } = viewport;
    if (pagination.hasAfter && scrollHeight - y - clientHeight < 50) runPaginate('after');
    if (pagination.hasBefore && y < 50) runPaginate('before');
  };

  // ── Initial browse positioning: the FIRST render where a browse level
  // presents its reference row (highlight idx >= 0) with items rendered,
  // place that row ~1.5 rows from the top. Positions ONCE per level
  // (positionedLevelRef) so pagination load-more and user arrow-nav never
  // yank the viewport back. Retries across a few frames because on the
  // dropdown-open sequence the ScrollArea viewport / target option node may
  // not be laid out on the first frame (that timing gap could leave the list
  // pinned at scrollTop 0, hiding the selected item).
  const levelKey = isBrowse ? `b:${breadcrumbs.map((b) => b.id).join('>')}` : null;
  const positionedLevelRef = useRef(null);
  useLayoutEffect(() => {
    if (levelKey == null) { positionedLevelRef.current = null; return undefined; }

    const decision = shouldPositionLevel({
      levelKey,
      positionedLevel: positionedLevelRef.current,
      highlightIdx,
      itemsLength: items.length,
    });
    if (!decision.run) return undefined;

    // Reset the navigation writer's prev-index so it hits its 'initial-render'
    // guard and defers to us for this level's first placement (prevents a
    // cross-level drill misreading as a pac-man wrap: bogus wrap-flash + jump).
    previousHighlightRef.current = null;

    let rafId;
    let tries = 0;
    const attempt = () => {
      const viewport = viewportRef.current;
      const option = viewport?.querySelectorAll(`.${OPTION_CLASS}`)[highlightIdx];
      if (viewport && option && option.offsetHeight > 0) {
        viewport.scrollTop = Math.max(0, optionTopIn(viewport, option) - option.offsetHeight * 1.5);
        positionedLevelRef.current = levelKey;
        return;
      }
      if (tries++ < 6) rafId = requestAnimationFrame(attempt);
    };
    rafId = requestAnimationFrame(attempt);
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }, [levelKey, highlightIdx, items.length]);

  // Keep the keyboard highlight in view without overriding page anchoring.
  useLayoutEffect(() => {
    const previous = previousHighlightRef.current;
    const prevIdx = previous?.index ?? -1;
    const decision = shouldRunScrollToHighlighted({
      highlightedIdx: highlightIdx,
      prevIdx,
      hasSameHighlight: highlightedId != null && highlightedId === previous?.id,
    });
    previousHighlightRef.current = { index: highlightIdx, id: highlightedId };
    if (!decision.run) return;

    const viewport = viewportRef.current;
    const option = viewport?.querySelectorAll(`.${OPTION_CLASS}`)[highlightIdx];
    if (!option) return;

    const motion = getReducedMotionQuery(viewport.ownerDocument.defaultView);
    const itemCount = items.length;
    const isWrap = (prevIdx === itemCount - 1 && highlightIdx === 0)
      || (prevIdx === 0 && highlightIdx === itemCount - 1);

    if (isWrap) {
      viewport.scrollTop = highlightIdx === 0 ? 0 : viewport.scrollHeight - viewport.clientHeight;
      if (motion?.matches) return;
      const clearFlash = event => {
        if (event && event.target !== option) return;
        option.classList.remove('wrap-flash');
        option.removeEventListener('animationend', clearFlash);
        option.removeEventListener('animationcancel', clearFlash);
      };
      option.addEventListener('animationend', clearFlash);
      option.addEventListener('animationcancel', clearFlash);
      option.classList.add('wrap-flash');
      return clearFlash;
    }

    // Leave room below the dropdown header when revealing a row above it.
    const headerPad = option.offsetHeight * 2.5;
    const optTop = optionTopIn(viewport, option);
    const optBot = optTop + option.offsetHeight;
    const start = viewport.scrollTop;
    const viewBottom = start + viewport.clientHeight;
    let target;
    if (optTop < start + headerPad) target = Math.max(0, optTop - headerPad);
    else if (optBot > viewBottom) target = optBot - viewport.clientHeight;
    if (target === undefined || target === start) return;

    if (motion?.matches) {
      viewport.scrollTop = target;
      return;
    }

    const delta = target - start;
    const started = performance.now();
    let frame;
    const step = now => {
      const progress = motion?.matches ? 1 : Math.min((now - started) / SCROLL_DURATION_MS, 1);
      const ease = 1 - (1 - progress) * (1 - progress);
      viewport.scrollTop = start + delta * ease;
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [highlightIdx, highlightedId, items.length, paginationWindow]);

  // ── Option row (standalone renderer + twin highlight/current classes) ──
  const renderOption = (item, idx) => {
    const container = isContainer(item);
    const source = item.source || item.id?.split(':')[0];
    const type = item.type || item.metadata?.type || item.mediaType;
    const parentTitle = item.parent || item.parentTitle || item.metadata?.parentTitle;
    const localId = item.localId || (source ? item.id?.replace(`${source}:`, '') : item.id);
    const childCount = item.childCount ?? item.metadata?.childCount ?? item.itemCount ?? null;
    const itemIndex = item.itemIndex ?? item.metadata?.itemIndex;
    const TypeIcon = TYPE_ICONS[type] || TYPE_ICONS.default;
    const isCurrent = normalizeValue(item.id) === normalizedValue;
    const isHighlighted = idx === highlightIdx;

    // Subtitle: type label with optional index, then parent.
    // NOTE: parent-subtitle click navigation deliberately dropped (§3.1-8).
    // Plex's raw `show`/`series` reads as "Show" capitalised; say "TV Show",
    // matching Media's phone search (resultPresentation TYPE_LABELS).
    // By library kind (2026-11-27): an audiobook reads "Audiobook", not "Track".
    const typeLabel = kindLabel(item);
    const indexedLabel = typeLabel && itemIndex != null ? `${typeLabel} ${itemIndex}` : typeLabel;
    const parts = [indexedLabel, parentTitle].filter(Boolean);
    const subtitleText = parts.length > 0 ? parts.join(' • ') : localId;

    const classNames = [OPTION_CLASS];
    if (isHighlighted) classNames.push('highlighted');
    if (isCurrent) classNames.push('current');

    return (
      <Combobox.Option
        key={item.id}
        value={item.id}
        data-testid={`combobox-option-${item.id}`}
        data-value={item.id}
        data-highlighted={isHighlighted ? 'true' : 'false'}
        data-current={isCurrent ? 'true' : 'false'}
        data-container={container ? 'true' : 'false'}
        className={classNames.join(' ')}
      >
        <Group gap="sm" wrap="nowrap" justify="space-between">
          <Group gap="sm" wrap="nowrap" style={{ flex: 1, minWidth: 0 }}>
            <Avatar size="sm" src={item.thumbnail || item.imageUrl} radius="sm">
              {getIcon(item)}
            </Avatar>
            <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
              <Group gap={4} wrap="nowrap">
                <Text size="sm" truncate fw={isCurrent ? 600 : 500}>{item.title}</Text>
                {childCount != null && childCount > 0 && (
                  <Badge size="xs" variant="filled" color="gray" style={{ flexShrink: 0 }}>{childCount}</Badge>
                )}
              </Group>
              <Group gap={4} wrap="nowrap">
                <TypeIcon size={12} style={{ flexShrink: 0, opacity: 0.5 }} />
                <Text size="xs" c="dimmed" truncate data-testid={`combobox-subtitle-${item.id}`}>{resultRowLabels?.(item)?.subtitle ?? subtitleText}</Text>
              </Group>
            </Stack>
          </Group>
          <Group gap="xs" wrap="nowrap">
            {isCurrent && (
              <Badge
                size="xs"
                variant="light"
                color="teal"
                data-testid="combobox-current-badge"
                title="This is your current selection"
                style={{ flexShrink: 0 }}
              >
                Current
              </Badge>
            )}
            <Badge size="xs" variant="light" color="gray" data-testid="combobox-source-badge">{onAction ? sentenceCase(source) : (source ?? '?').toUpperCase()}</Badge>
            {item.matchReason === 'id-lookup' && (
              <Badge
                size="xs"
                variant="light"
                color="gray"
                data-testid="match-reason-id"
                title="Matched by content ID, not text"
              >
                ID
              </Badge>
            )}
            {container && !selectContainers && (
              <IconChevronRight size={16} color="var(--mantine-color-dimmed)" />
            )}
            {container && selectContainers && !onAction && (
              <ActionIcon
                size="sm"
                variant="subtle"
                aria-label={`Browse into ${item.title}`}
                data-testid={`browse-into-${item.id}`}
                onClick={(e) => { e.preventDefault(); e.stopPropagation(); drill(item); }}
              >
                <IconChevronRight size={16} />
              </ActionIcon>
            )}
            {/* Task 14 (spec D6): additive trailing verb — a container gets ▶
                (play-as-queue) when the caller passes onPlayAll, a leaf gets
                the ⋯ four-verb menu when the caller passes onMore. Neither
                prop is set by any non-media caller of this shared component
                (admin content-id pickers), so ResultRowActions renders
                nothing there — zero behavior change. */}
            <ResultRowActions
              item={item}
              isContainerItem={container}
              onPlayAll={onPlayAll ? () => onPlayAll(item) : null}
              onMore={onMore ? (action) => {
                // A caller whose verb navigates away (Media's Details) returns
                // 'close': the picker closes the way Escape does (a caller that
                // retains its query keeps it), once the menu has finished.
                if (onMore(action, item) === 'close') queueMicrotask(() => commitClose('escape'));
              } : null}
              // The same for a caller that takes the row's verbs as actions
              // (Media passes onAction, so its ⋯ Details arrives here, not
              // through onMore).
              onAction={onAction ? (action) => {
                if (onAction(action) === 'close') queueMicrotask(() => commitClose('escape'));
              } : null}
              extraActions={resultExtraActions}
              playLabel={resultRowLabels?.(item)?.play ?? null}
              playTitle={resultRowLabels?.(item)?.playTitle ?? null}
              playElsewhere={!!resultRowLabels?.(item)?.playElsewhere}
              playIconOnly={!!resultRowLabels?.(item)?.playIconOnly}
              wrapPlay={resultRowLabels?.(item)?.wrapPlay ?? null}
              playOnLabel={resultRowLabels?.(item)?.playOn ?? null}
              playNowLabel={resultRowLabels?.(item)?.playNow ?? null}
              playHereLabel={resultRowLabels?.(item)?.playHere ?? null}
              queueWhere={resultRowLabels?.(item)?.queueWhere ?? null}
              playBusy={!!resultRowLabels?.(item)?.playBusy}
              playingOn={resultRowLabels?.(item)?.playingOn ?? null}
              menuEntries={resultRowLabels?.(item)?.menu ?? null}
              onMenuMore={resultRowLabels?.(item)?.onMenuMore ?? null}
              onMoreMenuPointerDown={handleMoreMenuPointerDown}
              onMoreMenuChange={handleMoreMenuChange}
              onMoreMenuAction={handleMoreMenuAction}
              onMoreMenuTriggerFocus={handleMoreMenuTriggerFocus}
              onMoreBoundaryBlur={handleMoreBoundaryBlur}
            />
          </Group>
        </Group>
      </Combobox.Option>
    );
  };

  // renderValue replaces the closed-state input display entirely: the caller's
  // rich card is the whole UI while DISPLAY; editing modes mount the TextInput.
  if (renderValue && mode === Modes.DISPLAY) {
    return renderValue({ onStartEdit: startEditing, value, resolvedTitle });
  }

  const displayValue = search !== null ? search : (value || '');
  // A named source error means this query has not completed successfully,
  // even when its transport emitted `complete` and no global error remains.
  // Do not turn that recoverable state into an empty-success/freeform claim.
  const hasUnresolvedSourceFailures = sourceErrors.length > 0;
  const showFreeform = allowFreeform && !!search && search !== value && !isBrowse && !streamError && !hasUnresolvedSourceFailures && search.length >= 2;

  // The loader / clear control at the input's right end.
  const rightControl = (isSearching || browseLoading) ? <Loader size="xs" /> : (retainQueryOnClose && search ? (
    <ActionIcon
      size="sm"
      variant="subtle"
      aria-label="Clear search"
      data-testid="combobox-clear-search"
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.stopPropagation(); log.info('search.cleared', {}); clearSearch(); inputRef.current?.focus(); }}
    >
      <IconX size={14} />
    </ActionIcon>
  ) : value ? (
    <ActionIcon
      size="sm"
      variant="subtle"
      aria-label="Clear selection"
      data-testid="combobox-clear"
      // preventDefault: a mousedown here must not blur the input while
      // editing — that closes the dropdown and commit-on-close fires
      // BEFORE this button's click, double-committing in-progress text.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        log.info('clear.click', { prevValue: value });
        onChange(''); // hook logs value.cleared on the prop transition
      }}
    >
      <IconX size={14} />
    </ActionIcon>
  ) : null);

  return (
    <div onKeyDownCapture={handleMoreMenuEscapeCapture}>
    <Combobox
      store={combobox}
      onOptionSubmit={handleOptionSubmit}
      withinPortal={withinPortal}
      floatingStrategy={withinPortal ? 'fixed' : 'absolute'}
      middlewares={{ size: { padding: 5 } }}
    >
      <Combobox.Target withKeyboardNavigation={false}>
        <TextInput
          ref={inputRef}
          value={displayValue}
          onChange={(e) => {
            handleInput(e.target.value);
            combobox.openDropdown();
          }}
          onClick={() => {
            if (modeRef.current === Modes.DISPLAY) startEditing();
            else combobox.openDropdown();
          }}
          onFocus={() => startEditing()}
          onBlur={(e) => {
            // A More-actions menu is portaled outside this Combobox. Its
            // managed focus legitimately blurs the input, but is not an
            // outside dismissal and must not revert the typed search.
            const enteringMoreTrigger = e.relatedTarget?.closest?.('[data-content-combobox-more-trigger]');
            if (moreMenuActionRef.current) {
              moreMenuActionRef.current = false;
              return;
            }
            if (moreMenuOpenRef.current || enteringMoreTrigger) {
              moreMenuOpenRef.current = true;
              if (enteringMoreTrigger) moreMenuTriggerRef.current = enteringMoreTrigger;
              return;
            }
            if (destinationInteractionActive) return;
            // Closing the dropdown routes through onDropdownClose → commit('outside')
            // (revert of typed-but-unpicked text). Escape/Tab are handled before
            // blur; this also covers programmatic focus loss.
            combobox.closeDropdown();
          }}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          aria-label={placeholder}
          autoFocus={!!renderValue}
          leftSection={<IconSearch size={16} />}
          rightSection={rightControl}
        />
      </Combobox.Target>
      {search === null && !renderValue && resolvedTitle && (
        <Text size="xs" c="dimmed" mt={2} truncate data-testid="combobox-resolved-title">{resolvedTitle}</Text>
      )}

      {/* className flows to the PORTALED dropdown element. Mantine v7 <Text>
          inherits color, and the portal renders at document.body — outside the
          admin `.admin` color scope — so uncolored header/crumb Text would
          inherit the body default (dark) and read dark-on-dark. Pin a bright
          base color here; dimmed/white-on-highlight states still override. */}
      <Combobox.Dropdown className={dropdownClassName ? `content-combobox-dropdown ${dropdownClassName}` : 'content-combobox-dropdown'}>
        {/* Orientation header (BROWSE mode): the committed value isn't among the
            rendered siblings, so nothing is highlighted — surface it here. */}
        {isBrowse && value && !items.some((it) => normalizeValue(it.id) === normalizedValue) && (
          <Box p="xs" data-testid="combobox-current-anchor" style={{ borderBottom: '1px solid var(--mantine-color-dark-4)' }}>
            <Group gap="xs" wrap="nowrap">
              <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>Current:</Text>
              <Text size="xs" fw={600} truncate>{resolvedTitle || value}</Text>
              <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>— not in this list</Text>
            </Group>
          </Box>
        )}

        {/* Breadcrumb navigation (BROWSE mode) */}
        {isBrowse && breadcrumbs.length > 0 && (
          <Box p="xs" style={{ borderBottom: '1px solid var(--mantine-color-dark-4)' }}>
            <Group gap="xs">
              <ActionIcon
                size="sm"
                variant="subtle"
                aria-label="Back"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => { e.stopPropagation(); goUp(); }}
              >
                <IconArrowLeft size={14} />
              </ActionIcon>
              {/* Clickable trail: every non-last crumb jumps to that level via
                  goToCrumb; the last crumb is the current level (emphasized, not
                  a button). Same blur-guard as the back/clear buttons — a
                  mousedown must not blur the input and close the dropdown before
                  the click fires. */}
              <Group gap={2} wrap="nowrap" style={{ minWidth: 0, overflow: 'hidden' }}>
                {breadcrumbs.map((b, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <Group key={b.id ?? idx} gap={2} wrap="nowrap" style={{ minWidth: 0 }}>
                      {idx > 0 && (
                        <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>›</Text>
                      )}
                      {isLast ? (
                        <Text size="xs" fw={600} truncate data-testid={`combobox-crumb-${idx}`}>
                          {b.title}
                        </Text>
                      ) : (
                        <Text
                          component="button"
                          type="button"
                          size="xs"
                          c="dimmed"
                          truncate
                          data-testid={`combobox-crumb-${idx}`}
                          aria-label={`Go to ${b.title}`}
                          className="combobox-crumb-button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => { e.stopPropagation(); goToCrumb(idx); }}
                        >
                          {b.title}
                        </Text>
                      )}
                    </Group>
                  );
                })}
              </Group>
            </Group>
          </Box>
        )}

        {/* Source-scope chip (SEARCH mode): a `source:term` query filters the
            search to one source — surface it, and let the user undo it (F14). */}
        {activeScope && !isBrowse && (
          <Box p="xs" data-testid="combobox-scope-chip" style={{ borderBottom: '1px solid var(--mantine-color-dark-4)' }}>
            <Badge
              size="sm" variant="light"
              rightSection={
                <ActionIcon size="xs" variant="transparent" aria-label="Clear source scope"
                  data-testid="combobox-scope-clear"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => { e.stopPropagation(); clearScope(); }}>
                  <IconX size={12} />
                </ActionIcon>
              }>
              Searching within {activeScope}
            </Badge>
          </Box>
        )}

        {/* Stream status (Task 10, spec D3): one fixed-height line replacing
            the old per-source badge cloud (a Badge per adapter — up to ~16 of
            them — used to fill the whole above-the-fold area on a 360px
            phone). Renders nothing once settled with no errors. */}
        {!isBrowse && (
          <StreamStatusLine
            state={searchState}
            widening={fellBackToAll && !isSearching && !streamError
              ? { active: true, from: scopeLabel || 'this scope', resultCount: items.length, testId: 'combobox-fallback-notice' }
              : null}
            onRetry={handleStreamRetry}
            scopeParams={searchParams}
          />
        )}

        {!isBrowse && streamError && (quietErrors ? (
          <div className="media-load-error" role="alert" data-testid="stream-global-error">
            <span className="media-load-error__text">Couldn&apos;t load search results.</span>
            <Button variant="default" size="md" className="media-load-error__retry" data-testid="stream-global-retry"
              // Keep the input's editing session alive until the retry runs.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => retrySource()}>
              Try again
            </Button>
          </div>
        ) : (
          <Group gap="xs" p="xs" data-testid="stream-global-error" aria-live="polite">
            <Text size="xs" c="red">{streamError.message}</Text>
            <button type="button" className="stream-status-retry-btn" data-testid="stream-global-retry"
              // Keep the input's editing session alive until Retry runs.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => retrySource()}>
              Retry
            </button>
          </Group>
        ))}

        {/* D5 widening notice (Task 11 fix round): a search scoped to a narrow
            library (activeScope's parent — e.g. Music›Ambient) that settled
            empty was silently re-run catalog-wide by the hook. Say so, above
            the results — NOT inside the items.length===0 empty-state branch,
            because after the widening fires results usually AREN'T empty
            anymore, so a message gated on the empty branch would never be
            seen. Hidden while the widened search is still in flight
            (isSearching) so it doesn't flash "0 results" before they arrive. */}
        <Combobox.Options className="content-combobox-options">
          <PickerScrollAnchor owner={paginationWindow} offset={pagination?.offset} viewportRef={viewportRef}>
            <ScrollArea.Autosize
              className="content-combobox-scroll"
              // The empty box holds two short sections (Continue, recent
              // searches): room for both without scrolling.
              mah={idleActive ? 520 : 300}
              style={{ overflow: 'hidden' }}
              viewportRef={viewportRef}
              viewportProps={{ style: { overflowAnchor: 'none' } }}
              onScrollPositionChange={handleScrollPosition}
            >
              {idleActive ? (
                <div data-testid="combobox-idle">
                  {idleItems.length > 0 && (
                    <Text size="xs" fw={600} c="dimmed" className="content-combobox-idle-head" data-testid="combobox-idle-continue">
                      {idle.itemsTitle ?? 'Continue'}
                    </Text>
                  )}
                  {idleItems.map((item, i) => renderOption(item, i))}
                  {idleSearches.length > 0 && (
                    <Group justify="space-between" wrap="nowrap" className="content-combobox-idle-head" data-testid="combobox-idle-searches">
                      <Text size="xs" fw={600} c="dimmed">Recent searches</Text>
                      {idle.onClearSearches && (
                        <UnstyledButton
                          className="content-combobox-idle-clear"
                          data-testid="combobox-recent-clear"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => { e.stopPropagation(); idle.onClearSearches(); }}
                        >
                          Clear
                        </UnstyledButton>
                      )}
                    </Group>
                  )}
                  {idleSearches.map((entry, j) => {
                    const idx = idleItems.length + j;
                    const hl = highlightIdx === idx;
                    return (
                      <Combobox.Option
                        key={`__recent__:${entry.key}`}
                        value={`__recent__:${j}`}
                        data-testid={`combobox-recent-${j}`}
                        data-highlighted={hl ? 'true' : 'false'}
                        className={`${OPTION_CLASS} content-combobox-recent${hl ? ' highlighted' : ''}`}
                        aria-label={entry.tag ? `Search ${entry.text} in ${entry.tag}` : `Search ${entry.text}`}
                      >
                        <Group gap="xs" wrap="nowrap" justify="space-between">
                          <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
                            <IconSearch size={14} />
                            <Text size="sm" truncate>{entry.text}</Text>
                            {entry.tag && <Text size="xs" c="dimmed" truncate>· {entry.tag}</Text>}
                          </Group>
                          {idle.onForgetSearch && (
                            <ActionIcon
                              size="sm"
                              variant="subtle"
                              aria-label={`Forget ${entry.text}`}
                              data-testid={`combobox-recent-forget-${j}`}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={(e) => { e.stopPropagation(); idle.onForgetSearch(entry); }}
                            >
                              <IconX size={12} />
                            </ActionIcon>
                          )}
                        </Group>
                      </Combobox.Option>
                    );
                  })}
                </div>
              ) : browseLoading && items.length === 0 ? (
                <Combobox.Empty>
                  <Group justify="center" p="md" data-testid="combobox-loading">
                    <Loader size="sm" />
                    <Text size="sm" c="dimmed">Loading...</Text>
                  </Group>
                </Combobox.Empty>
              ) : (isSearching || awaitingResults) && items.length === 0 ? (
                // Media addendum item 4: while the words typed are not the
                // words searched yet, the list holds its shape — skeleton
                // rows, never "No results" for words nobody searched.
                <Combobox.Empty>
                  <SearchSkeletonRows testId="combobox-loading" />
                </Combobox.Empty>
              ) : widenIdx >= 0 && !streamError ? (
                <>
                  <Combobox.Empty data-testid="combobox-scope-empty">
                    Nothing for “{search}” in {scopeLabel || 'this scope'}
                  </Combobox.Empty>
                  <Combobox.Option
                    value="__widen__"
                    key="__widen__"
                    data-testid="combobox-widen"
                    data-highlighted={highlightIdx === widenIdx ? 'true' : 'false'}
                    className={`${OPTION_CLASS} content-combobox-show-all${highlightIdx === widenIdx ? ' highlighted' : ''}`}
                    aria-label={`Search everything for ${search}`}
                  >
                    <Text size="sm" fw={500}>Search everything</Text>
                  </Combobox.Option>
                </>
              ) : items.length === 0 && !streamError && !hasUnresolvedSourceFailures ? (
                <Combobox.Empty>
                  {isBrowse
                    ? 'No items in this container'
                    : (!search || search.length < 2)
                      ? 'Type to search...'
                      // fellBackToAll: the notice above already named the scope and
                      // said the wider search came up empty too — don't repeat it.
                      : fellBackToAll
                        ? 'No results'
                        : (allowFreeform
                            ? 'No results — select “Use as raw value” or press Enter'
                            : 'No results')}
                </Combobox.Empty>
              ) : items.length > 0 ? (
                items.map(renderOption)
              ) : null}
              {showAllIdx >= 0 && (
                <Combobox.Option
                  value="__show_all__"
                  key="__show_all__"
                  data-testid="combobox-show-all"
                  data-highlighted={highlightIdx === showAllIdx ? 'true' : 'false'}
                  className={`${OPTION_CLASS} content-combobox-show-all${highlightIdx === showAllIdx ? ' highlighted' : ''}`}
                  aria-label={`Show all ${allItems.length} results`}
                >
                  <Text size="sm" fw={500}>Show all {allItems.length}</Text>
                </Combobox.Option>
              )}
              {crossShown.length > 0 && (
                <div className="content-combobox-cross-scope" data-testid="combobox-cross-scope">
                  <Text size="xs" fw={600} c="dimmed" className="content-combobox-idle-head" data-testid="combobox-cross-scope-heading">
                    {crossHeading}
                  </Text>
                  {crossShown.map((item, j) => renderOption(item, crossStartIdx + j))}
                </div>
              )}
              {crossPending.length > 0 && (
                <Text size="xs" c="dimmed" className="content-combobox-cross-scope-pending" data-testid="combobox-cross-scope-pending" aria-live="polite">
                  Still looking in {crossPending.length} source{crossPending.length === 1 ? '' : 's'}…
                </Text>
              )}
              {showFreeform && (
                <Combobox.Option value="__freeform__" key="__freeform__" data-testid="freeform-commit-option">
                  <Group gap="xs"><IconPencil size={14} /><Text size="sm">Use “{search}” as raw value</Text></Group>
                </Combobox.Option>
              )}
              {!isBrowse && !isSearching && truncatedAt && items.length >= truncatedAt && (
                <Group justify="center" py={6} data-testid="results-truncated">
                  <Text size="xs" c="dimmed">Showing first {truncatedAt} — refine your search</Text>
                </Group>
              )}
            </ScrollArea.Autosize>
          </PickerScrollAnchor>
          {/* Everything-search failures: one quiet line under the results,
              never a row per source above them (failurePlacement). */}
          {!isBrowse && !isSearching && searchState?.failedSources?.length > 0 && (
            <SourceFailureNote
              failedSources={searchState.failedSources}
              scopeParams={searchParams}
              onRetry={handleStreamRetry}
            />
          )}
          {loadingDirection && (
            <Box className="content-combobox-page-loader" data-direction={loadingDirection}>
              <Loader size="xs" role="status" aria-label="Loading more items" />
            </Box>
          )}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
    </div>
  );
}

export default ContentCombobox;
