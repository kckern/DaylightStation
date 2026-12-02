// frontend/src/modules/Content/combobox/ResultRow.jsx
// ONE tap grammar for a content result row, shared by the mobile full-screen
// SearchMode list (Media/search/SearchMode.jsx) and the desktop
// ContentCombobox dropdown (ContentCombobox.jsx, same directory) — both
// render the same catalog search results and both used to let tap behavior
// depend on hidden state (aimed cast target, peek view). Task 14 (spec D6)
// fixes that with one rule, enforced here in ONE place:
//
//   Playable leaf   -> tap does whatever the caller's onTap says (Media: it
//                      OPENS the item — looking is not watching). A caller
//                      that names a play (rowLabels.play) gets a labelled ▶;
//                      trailing ⋯ opens the queue verbs (Play Now / Play Next
//                      / Play First / Add to Queue) + Open detail.
//   Container       -> tap ALWAYS browses into it — never an accidental
//                      queue blowaway, regardless of an aimed cast target.
//                      Trailing ▶ is the explicit "send the whole thing"
//                      action (play-as-queue to the current destination).
//
// This file lives under Content/, not Media/, because ContentCombobox
// (Content/combobox/) needs it too and Content/ may never import from
// Media/ (layering rule; see Task 10's fix round, which relocated
// StreamStatusLine here for the identical reason). ResultRow itself knows
// nothing about casting, queues, or navigation — callers own ALL of that via
// the onTap/onPlayAll/onMore callback props. `onMore` is called with a verb
// string ('playNow'|'playNext'|'upNext'|'add'|'detail'); the legacy `upNext`
// slot is presented and dispatched as Task 3's `playFirst` action when the
// additive onAction contract is used. The caller maps legacy onMore values
// that onto its own dispatch/queue/nav plumbing (see
// Media/search/resultRowVerbs.js).
import React from 'react';
import { ActionIcon, Button, Menu } from '@mantine/core';
import { IconPlayerPlay, IconPlayerPause, IconCast, IconDotsVertical } from '@tabler/icons-react';
import { isContainer } from "./comboboxMachine.js";
import { usePressHoldOffer } from "../../../../frontend/src/lib/ui/usePressHoldOffer.js";
import { TopMoreMenu } from "../../../../frontend/src/lib/ui/TopMore.jsx";

function CatalogMoreMenu({ trigger, dropdownProps, children, ...menuProps }) {
  return (
    <Menu {...menuProps}>
      <Menu.Target>{trigger}</Menu.Target>
      <Menu.Dropdown {...dropdownProps}>{children}</Menu.Dropdown>
    </Menu>
  );
}

/**
 * Trailing action control for a result row: a container gets a single ▶
 * (play-as-queue) button; a leaf gets a ⋯ menu with the four queue verbs +
 * Open detail. Renders nothing if the relevant callback isn't provided —
 * this is what lets ContentCombobox's non-media callers (admin content-id
 * pickers) opt OUT simply by not passing onPlayAll/onMore, with zero visual
 * or behavioral change.
 */
export function ResultRowActions({
  item, isContainerItem, onPlayAll, onDetails, detailsTestId, onMore, onAction, testId, extraActions = null,
  playLabel = null, playTitle = null, playElsewhere = false, playIconOnly = false, wrapPlay = null, playOnLabel = null, playNowLabel = null, playHereLabel = null,
  queueWhere = null, playBusy = false, playingOn = null, menuEntries = null, onMenuMore = null,
  MoreMenu = CatalogMoreMenu, moreTriggerRef: suppliedMoreTriggerRef,
  onMoreMenuPointerDown, onMoreMenuChange, onMoreMenuAction, onMoreMenuTriggerFocus, onMoreBoundaryBlur,
}) {
  const container = isContainerItem ?? (item ? isContainer(item) : false);
  const idPart = testId ?? item?.id ?? 'row';
  const localMoreTriggerRef = React.useRef(null);
  const moreTriggerRef = suppliedMoreTriggerRef ?? localMoreTriggerRef;
  // PLAY.5a/AC3: pressing and holding Play Next offers "At the very front".
  const hold = usePressHoldOffer();

  // FIND.8b/AC2: a caller that names the inline play ("Play", "Continue S2E7")
  // gets a labelled button in place of the bare ▶ icon.
  // Media addendum item 5: an item already on a screen reads "On <screen>"
  // and pauses (or resumes) it there instead of offering a fresh ▶.
  const onScreen = playingOn ? (
    <Button
      size="compact-sm"
      variant="default"
      className="result-play-label result-playing-on"
      data-testid={`result-playing-on-${idPart}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); playingOn.onToggle?.(); }}
      leftSection={playingOn.paused ? <IconPlayerPlay size={14} aria-hidden /> : <IconPlayerPause size={14} aria-hidden />}
      title={playingOn.toggleLabel ?? undefined}
      aria-label={playingOn.toggleLabel ?? undefined}
    >
      {playingOn.text}
    </Button>
  ) : null;
  // `playIconOnly`: the ▶ is an icon, named by `playTitle` for screen readers
  // (a caller that states the destination once elsewhere, Media's header).
  // `wrapPlay(button)`: the caller may wrap the ▶ (Media hangs its destination
  // list from it, opened by a right-click or a long press).
  const playMark = playElsewhere ? <IconCast size={14} aria-hidden /> : <IconPlayerPlay size={14} aria-hidden />;
  const playButton = (extra) => (playIconOnly ? (
    <ActionIcon
      size={30}
      variant="default"
      className="result-play-label result-play-icon"
      data-testid={`result-play-all-${idPart}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onPlayAll(); }}
      data-plays-elsewhere={playElsewhere ? 'true' : undefined}
      title={playTitle ?? undefined}
      aria-label={playTitle ?? playLabel ?? undefined}
      loading={playBusy}
      data-busy={playBusy || undefined}
      {...extra}
    >
      {playElsewhere ? <IconCast size={16} aria-hidden /> : <IconPlayerPlay size={16} aria-hidden />}
    </ActionIcon>
  ) : (
    <Button
      size="compact-sm"
      variant="default"
      className="result-play-label"
      data-testid={`result-play-all-${idPart}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onPlayAll(); }}
      // A play that leaves this device shows the cast mark, so even an
      // icon-only ▶ (phones) says "to a screen" vs "here".
      leftSection={playMark}
      data-plays-elsewhere={playElsewhere ? 'true' : undefined}
      title={playTitle ?? undefined}
      aria-label={playTitle ?? undefined}
      // Media addendum item 6: only the pressed ▶ spins while its start is in flight.
      loading={playBusy}
      data-busy={playBusy || undefined}
      {...extra}
    >
      {playLabel}
    </Button>
  ));
  const playAll = (extra = {}) => {
    if (onScreen) return onScreen;
    if (!playLabel) return null;
    const button = playButton(extra);
    return typeof wrapPlay === 'function' ? wrapPlay(button) : button;
  };

  if (container && !onAction) {
    if (!onPlayAll) return null;
    if (playLabel) return playAll();
    return (
      <ActionIcon
        size="sm"
        variant="subtle"
        aria-label="Play as queue"
        data-testid={`result-play-all-${idPart}`}
        // Rows this sits inside (Combobox.Option, or a tap <button>) treat
        // any click as a select/tap. Keep the combobox input focused through
        // pointerdown too: its blur closes the portaled result list before a
        // trailing action's click can run.
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); onPlayAll(); }}
      >
        <IconPlayerPlay size={16} />
      </ActionIcon>
    );
  }

  if (!onDetails && !onMore && !onAction) return null;
  const fire = (action) => (e) => {
    e?.stopPropagation?.();
    // Set before onMore mutates a session and Menu dismisses its portal. The
    // parent uses it to distinguish this intentional action dismissal from an
    // actual move to an external focus target.
    onMoreMenuAction?.(e?.detail === 0 ? 'keyboard' : 'pointer');
    if (onAction) onAction({ kind: ({ upNext: 'playFirst', detail: 'details' })[action] ?? action, item });
    else onMore(action);
  };
  const isMoreBoundary = (element) => element?.closest?.('[data-content-combobox-more-boundary]');
  const retainMenuPointerFocus = (e, isPortaledMenu) => {
    // Mantine's outer dropdown observes native pointerdown before the React
    // mouse phase. The nested Menu portal must mark that event handled there,
    // or the outer click-outside handler closes and commits the combobox.
    e.preventDefault();
    onMoreMenuPointerDown?.(moreTriggerRef.current, isPortaledMenu);
  };
  return (
    <>
    {!container && onDetails && (
      <button
        type="button"
        className="result-action"
        data-testid={detailsTestId ?? `result-detail-${idPart}`}
        onClick={(event) => { event.stopPropagation(); onDetails(); }}
      >
        Details
      </button>
    )}
    {container && onAction && onPlayAll && playLabel && playAll()}
    {/* A playable leaf's own ▶ (callers that name it: Media's "▶ Office
        Screen"). Without a label a leaf keeps only its ⋯ — zero change for
        every other caller. */}
    {!container && onPlayAll && playLabel && playAll()}
    {container && onAction && onPlayAll && !playLabel && <ActionIcon size="sm" variant="subtle" aria-label="Play as queue" data-testid={`result-play-all-${idPart}`}
      onMouseDown={event => event.preventDefault()} onClick={event => { event.preventDefault(); event.stopPropagation(); onPlayAll(); }}><IconPlayerPlay size={16} /></ActionIcon>}
    {(onMore || onAction) && (
    <MoreMenu
      withinPortal
      position="bottom-end"
      shadow="sm"
      onChange={onMoreMenuChange}
      trigger={
        <ActionIcon
          ref={moreTriggerRef}
          size="sm"
          variant="subtle"
          aria-label="More actions"
          data-testid={`result-more-${idPart}`}
          data-content-combobox-more-trigger
          data-content-combobox-more-boundary
          // `click` is too late to protect a combobox: the browser blurs its
          // input on pointerdown, which closes the result portal before this
          // Menu can open. Retaining input focus also lets the menu's portal
          // coexist with the result list until an explicit verb is chosen.
          onPointerDown={(e) => retainMenuPointerFocus(e, false)}
          onMouseDown={(e) => { e.preventDefault(); onMoreMenuPointerDown?.(e.currentTarget); }}
          onFocus={onMoreMenuTriggerFocus}
          onBlur={(e) => {
            if (!isMoreBoundary(e.relatedTarget)) onMoreBoundaryBlur?.(e.relatedTarget);
          }}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >
          <IconDotsVertical size={16} />
        </ActionIcon>
      }
      dropdownProps={{
        // Retain the combobox's focus through pointerdown in the menu portal.
        onPointerDown: (e) => retainMenuPointerFocus(e, true),
        onMouseDown: (e) => e.preventDefault(),
        onBlur: (e) => {
          if (!isMoreBoundary(e.relatedTarget)) onMoreBoundaryBlur?.(e.relatedTarget);
        },
        onClick: (e) => e.stopPropagation(),
        'data-content-combobox-more-boundary': true,
        'data-testid': `result-more-menu-${idPart}`,
      }}
    >
        {Array.isArray(menuEntries) && onAction ? (() => {
          // Media addendum item 7: the caller's one menu table decides the
          // entries and their words. Test ids keep their old names. Entries
          // flagged `more` (smart long lists) wait behind one "More (k)".
          const renderEntry = (entry, index) => {
          if (entry.divider) return <Menu.Divider key={entry.key ?? `divider-${index}`} />;
          const idKind = ({ playFirst: 'upNext', details: 'detail' })[entry.kind] ?? entry.kind;
          if (entry.hold) {
            return (
              <React.Fragment key={entry.kind}>
                <Menu.Item data-testid={`result-action-${idKind}-${idPart}`} closeMenuOnClick={!hold.offered} {...hold.bind} onClick={hold.guardClick(fire(entry.kind))}>{entry.label}</Menu.Item>
                {hold.offered && (
                  <Menu.Item data-testid={`result-action-playNextFront-${idPart}`} onClick={fire(entry.hold)}>At the very front</Menu.Item>
                )}
              </React.Fragment>
            );
          }
          return <Menu.Item key={entry.kind} data-testid={`result-action-${idKind}-${idPart}`} onClick={fire(entry.kind)}>{entry.label}</Menu.Item>;
          };
          const top = menuEntries.filter((entry) => !entry.more);
          const more = menuEntries.filter((entry) => entry.more)
            .map((entry, index) => (entry.divider ? { ...entry, key: `more-divider-${index}` } : entry));
          return (
            <>
              {top.map(renderEntry)}
              {more.length > 0 && (
                <TopMoreMenu
                  items={more}
                  n={0}
                  getId={(entry) => entry.key ?? entry.kind}
                  isSeparator={(entry) => !!entry.divider}
                  testId={`result-action-more-${idPart}`}
                  onExpand={onMenuMore}
                  renderItem={renderEntry}
                />
              )}
            </>
          );
        })() : (
        <>
          <Menu.Item data-testid={`result-action-playNow-${idPart}`} onClick={fire('playNow')}>{playNowLabel ?? 'Play Now'}</Menu.Item>
          {onAction && playHereLabel && <Menu.Item data-testid={`result-action-playHere-${idPart}`} onClick={fire('playHere')}>{playHereLabel}</Menu.Item>}
          {container && onAction && <Menu.Item onClick={fire('shuffle')}>Shuffle</Menu.Item>}
          <Menu.Item data-testid={`result-action-playNext-${idPart}`} closeMenuOnClick={!hold.offered} {...hold.bind} onClick={hold.guardClick(fire('playNext'))}>{queueWhere ? `Play Next on ${queueWhere}` : 'Play Next'}</Menu.Item>
          {hold.offered && (
            <Menu.Item data-testid={`result-action-playNextFront-${idPart}`} onClick={fire('upNext')}>At the very front</Menu.Item>
          )}
          <Menu.Item data-testid={`result-action-upNext-${idPart}`} onClick={fire('upNext')}>{onAction ? (queueWhere ? `Play First on ${queueWhere}` : 'Play First') : 'Up Next'}</Menu.Item>
          <Menu.Item data-testid={`result-action-add-${idPart}`} onClick={fire('add')}>{queueWhere ? `Add to Queue on ${queueWhere}` : 'Add to Queue'}</Menu.Item>
          {onAction && <Menu.Item data-testid={`result-action-playOn-${idPart}`} onClick={fire('playOn')}>{playOnLabel ?? 'Play on…'}</Menu.Item>}
          {onAction && <Menu.Item onClick={fire('addOn')}>Add on…</Menu.Item>}
          <Menu.Divider />
          <Menu.Item data-testid={`result-action-detail-${idPart}`} onClick={fire('detail')}>Open detail</Menu.Item>
          {/* Additive, caller-supplied verbs (Media: favourites, watched marks).
              They reach the caller through the same onAction({ kind, item }). */}
          {onAction && typeof extraActions === 'function' && extraActions(item).map(extra => (
            <Menu.Item key={extra.kind} data-testid={`result-action-${extra.kind}-${idPart}`} onClick={fire(extra.kind)}>
              {extra.label}
            </Menu.Item>
          ))}
        </>
        )}
    </MoreMenu>
    )}
    </>
  );
}

/**
 * Full result row: thumbnail + title/subtitle (tap target) + trailing
 * ResultRowActions. Presentation-only — title/subtitle/thumbnail are
 * pre-computed by the caller (SearchMode uses Media's resultPresentation.js;
 * that formatting logic is Media-specific and must not be imported here).
 *
 * @param {object} props
 * @param {object} props.item - the result row data (used only to derive
 *   isContainer and as the id namespace for testids/aria — never read for
 *   display text, which the caller already computed).
 * @param {string} [props.title]
 * @param {string} [props.subtitle]
 * @param {string} [props.thumbnail]
 * @param {() => void} props.onTap
 * @param {() => void} [props.onPlayAll] - container-only: the ▶ verb
 * @param {() => void} [props.onDetails] - leaf-only: an explicit inline Detail verb
 * @param {(action: string) => void} [props.onMore] - leaf-only: the ⋯ verb
 * @param {string} [props.testId] - testid for the tap button (defaults to `result-row-${item.id}`)
 * @param {React.ComponentType} [props.MoreMenu] - renders the shared trigger and items and owns dismissal and focus
 * @param {React.RefObject} [props.moreTriggerRef] - persistent More button for focus return from a follow-up surface
 * @param {(opened: boolean) => void} [props.onMenuOpenChange] - the default menu's lifecycle notification
 * @param {(item: object) => Array<{kind: string, label: string}>} [props.extraActions] - additive
 *   menu verbs, delivered through onAction({ kind, item }) (onAction contract only)
 */
export function ResultRow({ item, title, subtitle, thumbnail, leading = null, onTap, onPlayAll, onDetails, detailsTestId, onMore, onAction, testId, focusId, extraActions = null, rowLabels = null, MoreMenu, moreTriggerRef, onMenuOpenChange }) {
  const container = item ? isContainer(item) : false;
  const idPart = item?.id ?? 'row';
  const rowTestId = testId ?? `result-row-${idPart}`;
  const displayTitle = title ?? item?.title ?? idPart;

  return (
    <>
      <button
        type="button"
        className="result-row-main"
        data-testid={rowTestId}
        data-browse-focus-id={focusId}
        onClick={onTap}
      >
        {leading ? (
          <span className="media-result-thumb media-result-thumb--icon" aria-hidden="true">{leading}</span>
        ) : thumbnail ? (
          <img className="media-result-thumb" src={thumbnail} alt={`${displayTitle} artwork`} />
        ) : (
          <span className="media-result-thumb media-result-thumb--placeholder" data-testid="result-artwork-placeholder" aria-label={`${displayTitle} artwork unavailable`}>
            {displayTitle.slice(0, 1).toUpperCase() || '?'}
          </span>
        )}
        <span className="media-result-text">
          <span className="media-result-title">{displayTitle}</span>
          {subtitle && <span className="media-result-subtitle">{subtitle}</span>}
        </span>
      </button>
      {/* .media-result-actions: existing MediaShell.scss trailing-strip class
          (flex, gap 4px, flex-shrink 0) — reused here rather than inventing a
          new one, mirroring .browse-row-actions' role in BrowseView.jsx. */}
      <span className="media-result-actions">
        <ResultRowActions
          item={item} isContainerItem={container} onPlayAll={onPlayAll} onDetails={onDetails} detailsTestId={detailsTestId}
          onMore={onMore} onAction={onAction} testId={idPart} extraActions={extraActions}
          playLabel={rowLabels?.play ?? null} playTitle={rowLabels?.playTitle ?? null} playElsewhere={!!rowLabels?.playElsewhere} playOnLabel={rowLabels?.playOn ?? null}
          playIconOnly={!!rowLabels?.playIconOnly} wrapPlay={rowLabels?.wrapPlay ?? null}
          playNowLabel={rowLabels?.playNow ?? null} playHereLabel={rowLabels?.playHere ?? null} queueWhere={rowLabels?.queueWhere ?? null}
          playBusy={!!rowLabels?.playBusy} playingOn={rowLabels?.playingOn ?? null} menuEntries={rowLabels?.menu ?? null} onMenuMore={rowLabels?.onMenuMore ?? null}
          MoreMenu={MoreMenu} moreTriggerRef={moreTriggerRef} onMoreMenuChange={onMenuOpenChange}
        />
      </span>
    </>
  );
}

export default ResultRow;
