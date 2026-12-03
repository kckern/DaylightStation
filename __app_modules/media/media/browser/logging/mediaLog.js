// frontend/src/modules/Media/logging/mediaLog.js
import { createAppLogger } from "../../../../../frontend/src/lib/ui/createAppLogger.js";

// `sessionLog` is what makes these events DURABLE. The backend session-file
// transport gates on `context.app && context.sessionLog`
// (0_system/logging/transports/sessionFile.mjs) — without the flag every event
// below is stdout-only and dies with the container. On 2026-08-16 the durable
// record of a real incident held 13 events, all of them from ContentCombobox
// (which sets its own sessionLog); the entire §10.1 taxonomy — playback,
// stalls, dispatch, errors — was missing, and the diagnosis survived only
// because `docker logs` happened not to have rolled.
//
// Re-parented (Phase 6, DS migration) onto lib/ui's createAppLogger — the
// same facade every other DS-migrated app uses. `sessionLog: true` now comes
// from MediaApp.jsx's mount effect calling `configure({ context: { app:
// 'media', sessionLog: true } })` on the shared root logger (Logger.js),
// same pattern as LifeApp/FitnessApp/PianoApp, rather than being set
// per-child here.
const logger = createAppLogger('media');
function base() {
  return logger;
}

const SAMPLED = { maxPerMinute: 20, aggregate: true };
const SAMPLED_STATE = { maxPerMinute: 30, aggregate: true };

function info(event) {
  return (data) => base().info(event, data);
}
function debug(event) {
  return (data) => base().debug(event, data);
}
function warn(event) {
  return (data) => base().warn(event, data);
}
function error(event) {
  return (data) => base().error(event, data);
}
function sampled(event, opts = SAMPLED) {
  return (data) => base().sampled(event, data, opts);
}

// Per __docs/reference/media/media-app-technical.md §10.1
export const mediaLog = {
  mounted:                info('media-app.mounted'),
  // "Keep on Phone" (ops:docs/superpowers/plans/2026-11-26-phone-downloads-hardening.md §H)
  phoneKeepAsked:         info('phone-keep.asked'),
  phoneKeepFailed:        warn('phone-keep.failed'),
  phoneKeepsRead:         debug('phone-keep.read'),
  phoneKeepsReadFailed:   sampled('phone-keep.read-failed'),
  phoneKeepsPageShown:    info('phone-keep.page-shown'),
  unmounted:              info('media-app.unmounted'),
  sessionCreated:         info('session.created'),
  sessionReset:           info('session.reset'),
  sessionResumed:         info('session.resumed'),
  sessionRestoredPaused:  info('session.restored-paused'),
  sessionRestoreReleased: info('session.restore-released'),
  sessionRestoreDiscarded: warn('session.restore-discarded'),
  sessionStartFresh:      info('session.start-fresh'),
  sessionStateChange:     sampled('session.state-change', SAMPLED_STATE),
  sessionPersisted:       sampled('session.persisted'),
  configChanged:          sampled('config.changed'),
  queueMutated:           debug('queue.mutated'),
  playerHostChanged:      info('player.host-changed'),
  playbackStarted:        info('playback.started'),
  playbackStalled:        warn('playback.stalled'),
  playbackStallAutoAdvanced: warn('playback.stall-auto-advanced'),
  playbackError:          error('playback.error'),
  playbackAdvanced:       info('playback.advanced'),
  playbackProblem:        warn('playback.problem'),
  playbackDuplicateSkipped: info('playback.duplicate-skipped'),
  playbackNoticeReplaced: info('playback.notice-replaced'),
  unwatchedCountsFailed:  warn('browse.unwatched-counts-failed'),
  playbackRecovered:      info('playback.recovered'),
  searchIssued:           debug('search.issued'),
  searchResultChunk:      debug('search.result-chunk'),
  searchCompleted:        info('search.completed'),
  searchModeEntered:      info('search.mode_entered'),
  searchModeExited:       info('search.mode_exited'),
  dispatchInitiated:      info('dispatch.initiated'),
  dispatchStep:           sampled('dispatch.step', { maxPerMinute: 30, aggregate: true }),
  dispatchSucceeded:      info('dispatch.succeeded'),
  dispatchFailed:         warn('dispatch.failed'),
  dispatchDeduplicated:   info('dispatch.deduplicated'),
  outcomeRecorded:        info('outcome.recorded'),
  outcomeResolved:        info('outcome.resolved'),
  outcomeCleared:         info('outcome.cleared'),
  // A start on a playback-hub speaker resolved from its fleet snapshot:
  // { attemptId, targetId, outcome: 'confirmed'|'timeout', waitedMs }.
  speakerStartResolved:   info('outcome.speaker-resolved'),
  outcomeRetried:         info('outcome.retried'),
  outcomeSentElsewhere:   info('outcome.sent-elsewhere'),
  outcomeDismissed:       debug('outcome.dismissed'),
  outcomeUndo:            info('outcome.undo'),
  outcomeStopped:         info('outcome.stopped'),
  outcomeSkipped:         info('outcome.skipped'),
  outcomeStopFailed:      warn('outcome.stop-failed'),
  outcomeUndoFailed:      warn('outcome.undo-failed'),
  outcomeUndone:          info('outcome.undone'),
  destinationChanged:     info('dispatch.destination_changed'),
  // The destination list (header "Plays on", a Play control's ▾, a row ▶'s
  // right-click or long press): opened, and every change of destination
  // picked from it, once, as `{from, to, via, oneOff}`. An aimed screen that
  // left the fleet being let go; a restored aim at another app's screen let go.
  searchDestinationStale: info('search.destination-stale'),
  destListOpened:         info('dest.list-opened'),
  destListPicked:         info('dest.list-picked'),
  aimRestored:            info('aim.restored'),
  aimAppScreenReleased:   info('aim.app-screen-released'),
  aimActivity:            sampled('aim.activity', { maxPerMinute: 30, aggregate: true }),
  castSheetOpened:        info('cast.sheet_opened'),
  peekEntered:            info('peek.entered'),
  peekExited:             info('peek.exited'),
  peekSwitched:           info('peek.switched'),
  peekCommand:            debug('peek.command'),
  peekCommandAck:         sampled('peek.command-ack'),
  // Intent versus actual on a screen's Remote (peek/intent.js), each
  // {deviceId, control, target, actual, ms}: a control used, its gap closed
  // (matched, failed, changed elsewhere), contradicted by a settled report,
  // timed out, or replaced by a newer use.
  peekIntentOpened:       debug('peek.intent.opened'),
  peekIntentClosed:       info('peek.intent.closed'),
  peekIntentContradicted: warn('peek.intent.contradicted'),
  peekIntentTimeout:      warn('peek.intent.timeout'),
  peekIntentSuperseded:   debug('peek.intent.superseded'),
  takeoverInitiated:      info('takeover.initiated'),
  takeoverSucceeded:      info('takeover.succeeded'),
  takeoverFailed:         warn('takeover.failed'),
  takeoverDrift:          warn('takeover.drift'),
  handoffInitiated:       info('handoff.initiated'),
  handoffSucceeded:       info('handoff.succeeded'),
  handoffFailed:          warn('handoff.failed'),
  wsConnected:            info('ws.connected'),
  wsDisconnected:         info('ws.disconnected'),
  wsReconnected:          info('ws.reconnected'),
  wsStale:                warn('ws.stale'),
  reconnectingShown:      info('ws.reconnecting-shown'),
  reconnectingCleared:    info('ws.reconnecting-cleared'),
  externalControlReceived: info('external-control.received'),
  externalControlRejected: warn('external-control.rejected'),
  urlCommandProcessed:    info('url-command.processed'),
  urlCommandIgnored:      debug('url-command.ignored'),
  navPushed:              debug('nav.pushed'),
  transportCommand:       sampled('transport.command', { maxPerMinute: 60, aggregate: true }),
  // Batch B — handle and controls (screen session controls, lock screen,
  // several-screen aim, moves between screens).
  naturalEndConsulted:    info('session-controls.natural-end'),
  sessionControlCommand:  info('session-controls.command'),
  sessionControlResult:   info('session-controls.result'),
  sessionControlFailed:   warn('session-controls.failed'),
  // A queued press a newer one replaced before it was sent (Ser).
  sessionControlSuperseded: debug('session-controls.superseded'),
  sleepTimerChanged:      info('session-controls.sleep-timer'),
  countdownChanged:       info('session-controls.countdown'),
  endOfQueueResult:       info('session-controls.end-of-queue'),
  mediaSessionBound:      info('media-session.bound'),
  mediaSessionUnavailable: info('media-session.unavailable'),
  mediaSessionAction:     info('media-session.action'),
  mediaSessionFailed:     warn('media-session.failed'),
  addToQueueOpened:       info('add-to-queue.opened'),
  addToQueueClosed:       info('add-to-queue.closed'),
  lineUpRequested:        info('line-up.requested'),
  lineUpFailed:           warn('line-up.failed'),
  lineUpHeld:             debug('line-up.held'),
  aimDriftWarned:         info('aim.drift-warned'),
  screenMoveInitiated:    info('screen-move.initiated'),
  screenMoveSucceeded:    info('screen-move.succeeded'),
  screenMoveFailed:       warn('screen-move.failed'),
  screenMoveSourceStopping: info('screen-move.source-stopping'),
  // Player features (P2): tracks, Show briefly, music behind.
  playerFeature:          info('player-feature.command'),
  playerFeatureFailed:    warn('player-feature.failed'),
  qualityChanged:         info('quality.changed'),
  qualityChangeFailed:    warn('quality.change-failed'),
  qualityOpened:         debug('quality.opened'),
  playerFeatureState:     debug('player-feature.state'),
  // Household media memory on the start page and item menus (batch A:
  // FIND.7a/9a/10a/11a/12a/13a, PLAY.4a).
  homeShown:              info('home.shown'),
  // A tile's editions opened.
  tileEditionOpened:      info('home.tile-edition-opened'),
  // Start page by job (2026-12-01): a line's See all, the line's fit when it
  // changes, a Find area, Surprise me, the History link, a Playing now control.
  homeSeeAll:             info('home.see-all'),
  homeLineFit:            debug('home.line-fit'),
  homeFindOpened:         info('home.find-opened'),
  homeSurprise:           info('home.surprise'),
  homeHistoryOpened:      info('home.history-opened'),
  homePlayingNowCommand:  info('home.playing-now-command'),
  homePicksFailed:        warn('home.picks-failed'),
  // Occasions (job 3): the section drawn, a Start or a Pick pressed, a list
  // that did not resolve (its tile is left out), the read failing (the
  // section is left out).
  homeOccasionsShown:     info('home.occasions-shown'),
  homeOccasionStarted:    info('home.occasion-started'),
  homeOccasionPicked:     info('home.occasion-picked'),
  homeOccasionUnresolved: warn('home.occasion-unresolved'),
  homeOccasionsFailed:    warn('home.occasions-failed'),
  // The tile's play disc right-clicked or held: the screen picker for this one play.
  tileScreenPickerOpened: info('home.tile-screen-picker-opened'),
  householdLoadFailed:    warn('household.load-failed'),
  // A list/item/search load failed; the detail stays in the log, the screen shows one quiet line.
  loadFailed:             warn('load.failed'),
  favouriteToggled:       info('household.favourite-toggled'),
  householdRemoved:       info('household.removed'),
  householdRestored:      info('household.restored'),
  watchedMarked:          info('household.watched-marked'),
  householdActionFailed:  warn('household.action-failed'),
  spotChoiceShown:        info('play.spot-choice-shown'),
  spotChosen:             info('play.spot-chosen'),
  outcomeStartOver:       info('outcome.start-over'),
  outcomeStartOverFailed: warn('outcome.start-over-failed'),
  moveHereInitiated:      info('move-here.initiated'),
  moveHereSucceeded:      info('move-here.succeeded'),
  moveHereFailed:         warn('move-here.failed'),
  playedEarlierShown:     debug('played-earlier.shown'),
  // History (job 6): the page read, and a sitting opened to its items.
  historyShown:           info('history.shown'),
  historySittingOpened:   info('history.sitting-opened'),
  householdDegradedReload: info('household.degraded-reload'),
  moveHereIgnored:        debug('move-here.ignored'),
  // P0 features (Phase 2a)
  goLive:                 info('transport.go-live'),
  playOnChoiceChanged:    info('play-on.choice-changed'),
  playOnChoiceApplied:    info('play-on.choice-applied'),
  playOnStopHere:         info('play-on.stop-here'),
  playOnHere:             info('play-on.here'),
  playOnReplaceAsked:     debug('play-on.replace-asked'),
  followUpDropped:        info('dispatch.follow-up-dropped'),
  collectionContinued:    info('find.collection-continued'),
  playNextHoldOffered:    info('play-next.hold-offered'),
  playNextFrontChosen:    info('play-next.front-chosen'),
  // Owner ruling 2026-11-26: the info view's More ⋯ (browse/DetailView.jsx).
  detailMoreOpened:       info('detail.more-opened'),
  detailMorePicked:       info('detail.more-picked'),
  // Browse headers and navigation (2026-11-27).
  parentOpened:           info('browse.parent-opened'),
  browseHeaderShown:      info('browse.header-shown'),
  // A container page's Shuffle switch (browse/containerShuffle.js).
  browseShuffleToggled:   info('browse.shuffle-toggled'),
  browseSoleSeason:       info('browse.sole-season'),
  browseSummaryExpanded:  info('browse.summary-expanded'),
  browsePrefetched:       debug('browse.prefetched'),
  browseCrumbOpened:      info('browse.crumb-opened'),
  playFromStart:          info('play.from-start'),
  remoteProblemReported:  warn('remote-problem.reported'),
  screenHandleShown:      info('screen-handle.shown'),
  screenHandleHidden:     debug('screen-handle.hidden'),
  screenHandleCommand:    info('screen-handle.command'),
  screenHandleFailed:     warn('screen-handle.failed'),
  // Addendum item 1/3: the handle following a start on a screen.
  screenHandlePlayState:  info('screen-handle.play-state'),
  screenHandleRetry:      info('screen-handle.retry'),
  screenHandlePlayHere:   info('screen-handle.play-here'),
  // Addendum item 2: the Play on… row's inline volume steps.
  pickerVolumeStep:       info('picker.volume-step'),
  pickerSpeakersToggled:  debug('picker.speakers-toggled'),
  pickerVolumeFailed:     warn('picker.volume-failed'),
  // Addendum item 5: an item already on a screen — Pause / Open / Start over there.
  playingOnCommand:       info('playing-on.command'),
  playingOnFailed:        warn('playing-on.failed'),
  // A fleet card's Pause / Resume / Stop that failed (its words come from the intent).
  fleetCommandFailed:     warn('fleet.command-failed'),
  // Addendum item 8: Space plays / pauses the current session.
  spaceToggle:            info('shortcut.space-toggle'),
  spaceToggleFailed:      warn('shortcut.space-toggle-failed'),
  shownHere:              info('find.shown-here'),
  // Fling: send what plays here to a screen from the handle (shell/FlingButton.jsx)
  flingOpened:            info('fling.opened'),
  flingStartModeChanged:  info('fling.start-mode-changed'),
  flingTargetChosen:      info('fling.target-chosen'),
  flingDispatched:        info('fling.dispatched'),
  flingFailed:            warn('fling.failed'),
  flingLocalStopped:      info('fling.local-stopped'),
  // Add to home screen on the phone app (shell/AddToHomeScreenButton.jsx).
  // Kind and outcome only: never the content id or the label.
  homeScreenPinShown:     debug('home-screen-pin.shown'),
  homeScreenPinRequested: info('home-screen-pin.requested'),
  // Looking vs watching (habits/): what this browser learned, and how a tap
  // or a ▶ was read. `item.opened` is a look (never a play); `play.sent`
  // names where a deliberate ▶ went and whether learning chose it.
  habitPickRecorded:      info('habit.pick-recorded'),
  habitScreenRecorded:    info('habit.screen-recorded'),
  // A long list's "More (k)" / "Show all N" was opened (lib/ui TopMore):
  // { surface, shown, hidden } — how often the top part was not enough.
  listMoreExpanded:       info('list.more-expanded'),
  habitResultsRanked:     debug('habit.results-ranked'),
  itemOpened:             info('item.opened'),
  // Back from an info view the search opened: the search came back
  // (surface 'dock' = the box refocused, 'sheet' = the phone search reopened).
  searchReturned:         info('search.returned'),
  playSent:               info('play.sent'),
  // Info view warm-up (cast/usePrepareStart.js): the server prepared the
  // stream for the destination PLAY names, without touching the screen.
  playPrepared:           info('play.prepared'),
  playPrepareUnavailable: info('play.prepare-unavailable'),
  playPrepareFailed:      debug('play.prepare-failed'),
  // Info view preview (browse/InfoPreview.jsx): muted, on this device, inside
  // the art — never a play. `seconds` is how far it got when stopped.
  previewStarted:         info('preview.started'),
  previewStopped:         info('preview.stopped'),
  previewFailed:          warn('preview.failed'),
  // Now Playing (ruling 2026-11-27, shell/NowPlayingView.jsx): the view came
  // up ({ kind, expanded, hasQueue }); a collapsed part of the queue opened
  // ({ part: 'earlier'|'later', count, target }); the end-of-queue choice
  // changed ({ target, from, to }); Play on… / More ⋯ opened; expand toggled.
  nowPlayingMounted:          info('nowplaying.mounted'),
  nowPlayingQueueExpanded:    info('nowplaying.queue-expanded'),
  nowPlayingEndActionChanged: info('nowplaying.end-action-changed'),
  nowPlayingPlayOnOpened:     info('nowplaying.play-on-opened'),
  nowPlayingMoreOpened:       debug('nowplaying.more-opened'),
  nowPlayingExpanded:         info('nowplaying.expanded'),
  // Stop on the bottom bar clears the item (shell/handleStop.js): { target:
  // 'local' | <screen id>, contentId }; a screen's stop that failed or was refused.
  miniPlayerStopped:          info('miniplayer.stopped'),
  miniPlayerStopFailed:       warn('miniplayer.stop-failed'),
};

export default mediaLog;
