import { SubmitButton } from '#frontend/lib/ui/SubmitButton.jsx';
import { ErrorState, StateMessage } from '#frontend/lib/ui/states.jsx';
import { useSchoolCatalog } from './runtime/useSchoolCatalog.js';
import { useLanguageApi } from './runtime/useSchoolFeatureApi.js';
import { SchoolActivityFrame } from './portal/SchoolActivityFrame.jsx';
import { SchoolButton } from './portal/SchoolButton.jsx';
import { useSchoolActivityState } from './activities/useSchoolActivityState.js';
import { SchoolSurfaceProvider, useSchoolSurface } from './portal/SchoolSurface.jsx';
import { useSchoolApi } from './runtime/useSchoolApi.js';
import SchoolActivityHost, { UnavailableActivity } from './activities/SchoolActivityHost.jsx';
import { activityFor, programRequestForSection, validateActivityTarget } from './activities/activityManifest.js';
import {SupervisedActivity,useActivityScope} from '../../../household/supervision/browser/index.js';
import {useActivityStop} from '../../../household/supervision/browser/index.js';
import {suspendScanCeremonySound} from './selfService/scanCeremonySound.js';
import {stopAudio as stopCardLadderAudio} from './Programs/Flashcards/CardLadder/cardLadderAudio.js';
/**
 * School app root (registered as 'school' in appRegistry; AppContainer passes
 * {clear}). Owns two navigation levels: the home section grid (spec §8), and
 * — inside the banks section — the picker-flow: launching tracked work while
 * unclaimed opens the ProfilePicker with the launch pending (spec §6 — claim
 * prompt on tracked work; browsing never prompts).
 */
import { LocalMountCommit, useLocalMountConfirmation } from './selfService/LocalMountCommit.jsx';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SchoolProfilePicker from "./identity/SchoolProfilePicker.jsx";
import ProfileAvatar from "../../../../frontend/src/lib/identity/ProfileAvatar.jsx";
import { SchoolProfileProvider, useSchoolProfile } from "./identity/SchoolProfileContext.jsx";
import useArmedAction from "../../../../frontend/src/lib/identity/useArmedAction.js";
import BankBrowser from "./browse/BankBrowser.jsx";

import Icon from "./home/icons/Icon.jsx";
import { configure as configureLogger } from "../../../../frontend/src/lib/logging/Logger.js";
import { SchoolBreadcrumbProvider } from "./SchoolBreadcrumbContext.jsx";
import { useSchoolBreadcrumbBar } from "./useSchoolBreadcrumb.js";
import { groupBySubject, subjectLabel } from "./home/subjects.js";

import FlashcardDeckBrowser from "./Programs/Flashcards/FlashcardDeckBrowser.jsx";

import { isCardLadderPolicy } from "./Programs/Flashcards/CardLadder/cardLadderMode.js";

import {readGratitudeLaunch,saveGratitudeLaunch} from './Programs/Gratitude/gratitudeLaunchStorage.js';

import BookScanEntry from "./books/BookScanEntry.jsx";
import BookPile from "./books/BookPile.jsx";
import BookShelfDoor from "./books/BookShelfDoor.jsx";

import { schoolLog } from "./schoolLog.js";
import { useSchoolLaunch } from "./useSchoolLaunch.js";
import { browserModuleAvailable } from "./catalog/certification.js";
import Keypad from "./selfService/Keypad.jsx";
import AgendaStatusBoard from "./status/AgendaStatusBoard.jsx";
import BoardHeader from "./status/BoardHeader.jsx";

import { useBankDoor, BankDoorSheet } from "./bank/BankDoor.jsx";
import { TABS as BANK_TABS } from "./bank/BankScreen.jsx";
import LaunchCard from "./selfService/LaunchCard.jsx";
import LaunchCardPreview from "./selfService/LaunchCardPreview.jsx";
import ScanCeremony from "./selfService/ScanCeremony.jsx";
import { useSelfService, DEFAULT_IDLE_TIMEOUT_SECONDS } from "./selfService/useSelfService.js";
import { useScanCeremony } from "./selfService/useScanCeremony.js";

import { ShutdownBlackout, useShutdownLock } from "../../../../frontend/src/hooks/useShutdownLock.js";
import HangulTypingProvider from "./ime/HangulTypingProvider.jsx";
import RewardsModal from './rewards/RewardsModal.jsx';
import useRewardsCache from './rewards/useRewardsCache.js';
import { pressDown } from './shared/pressDown.js';
import "./School.scss";

/**
 * Lock mode (self-service access codes design, D6): PER-SCREEN, never
 * household-wide. `data/household/screens/<id>.yml` carries
 * `school: { mode: locked }`, so the school-room panel shows a keypad while a
 * parent's `/school` in a browser stays fully browsable — which is exactly why
 * no master code or parent bypass has to exist.
 *
 * The SCREEN YAML is the live path and the one Task 9 flips. An explicit `mode`
 * prop still wins when given, but note where it can come from: the live
 * renderer is `PanelRenderer.jsx` (`<Component {...(node.props || {})} />`), so
 * a layout child must nest it under `props:` — `{ widget: school, props: {
 * mode: locked } }`. It does NOT spread the node's own keys. (`WidgetWrapper.jsx`
 * does spread the whole config, but nothing imports it; do not design against
 * it.) A standalone app mount ('browser') never asks at all.
 *
 * Fails OPEN — an unreachable/absent screen config leaves the panel browsable.
 * "Config absent" and "fetch failed" are indistinguishable from here, and
 * "both switches off is today, exactly" is the rollout contract; locking on a
 * failed read would lock panels nobody configured.
 *
 * `resolved` gates the first render so a locked panel never flashes the
 * browsable home before the config lands.
 */
/**
 * THE STANDALONE MOUNT IS LOCKED TOO (2026-08-20).
 *
 * It was not, and the reasoning was that a parent's `/school` in a browser is
 * the bypass, so no master code has to exist. That is a coherent design and it
 * is not the one asked for: a locked school room where one URL walks straight
 * past the keypad is not locked. `/app/school` and `/school` now open on the
 * keypad like the panel does.
 *
 * THE ESCAPE IS EXPLICIT AND WRITTEN DOWN rather than removed: `?school=open`
 * on either URL restores the browsable app for whoever needs to look something
 * up. It is a query param and not a code because it is not a secret — it is a
 * different door, and a child who finds it has found the browsable catalogue,
 * which is the state this shipped in for months.
 */
function browserModeFromUrl() {
  try {
    const v = new URLSearchParams(window.location.search).get('school');
    return v === 'open' || v === 'unlocked' ? 'open' : v === 'locked' ? 'locked' : null;
  } catch { return null; }
}

// Number(null) and Number('') are both zero. Props default to null and absent
// YAML keys may arrive as null, so a bare Number.isFinite(Number(value)) makes
// "not configured" override the real screen config with a disabled timeout.
const configuredSeconds = (value) => (
  value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
    ? Number(value)
    : null
);

export function useSchoolLockMode({ screenId, mode, idleTimeoutSeconds, screenOffTimeoutSeconds }) {
  const schoolApi = useSchoolApi();
  const explicit = mode === 'locked' || mode === 'open' || mode === 'unlocked';
  // A standalone mount resolves synchronously — there is no screen config to
  // fetch — and it defaults to LOCKED so the keypad is what opens.
  const browserLocked = () => (browserModeFromUrl() ?? 'locked') === 'locked';
  const [state, setState] = useState(() => (
    explicit
      ? { resolved: true, locked: mode === 'locked', idleTimeoutSeconds: null, screenOffTimeoutSeconds: null, coinCeremony: null }
      : !isPanelSurface(screenId)
        ? { resolved: true, locked: browserLocked(), idleTimeoutSeconds: null, screenOffTimeoutSeconds: null, coinCeremony: null }
        : { resolved: false, locked: false, idleTimeoutSeconds: null, screenOffTimeoutSeconds: null, coinCeremony: null }
  ));

  useEffect(() => {
    if (explicit) {
      setState({ resolved: true, locked: mode === 'locked', idleTimeoutSeconds: null, screenOffTimeoutSeconds: null, coinCeremony: null });
      return undefined;
    }
    if (!isPanelSurface(screenId)) {
      setState({ resolved: true, locked: browserLocked(), idleTimeoutSeconds: null, screenOffTimeoutSeconds: null, coinCeremony: null });
      return undefined;
    }
    let alive = true;
    schoolApi.screenSchoolConfig(screenId).then(({ ok, data }) => {
      if (!alive) return;
      const cfg = (ok && data && typeof data.school === 'object') ? data.school : null;
      setState({
        resolved: true,
        locked: cfg?.mode === 'locked',
        idleTimeoutSeconds: configuredSeconds(cfg?.idleTimeoutSeconds),
        screenOffTimeoutSeconds: configuredSeconds(cfg?.screenOffTimeoutSeconds),
        coinCeremony: cfg && cfg.coinCeremony && typeof cfg.coinCeremony === 'object' ? cfg.coinCeremony : null,
      });
    });
    return () => { alive = false; };
  }, [explicit, mode, screenId]);

  return {
    resolved: state.resolved,
    locked: state.locked,
    // Prop (widget config) → screen config → the design's default.
    idleTimeoutSeconds: configuredSeconds(idleTimeoutSeconds) !== null
      ? configuredSeconds(idleTimeoutSeconds)
      : (state.idleTimeoutSeconds ?? DEFAULT_IDLE_TIMEOUT_SECONDS),
    // Automatic display sleep is opt-in. The manual, two-tap control remains
    // available on the keypad even when this is zero.
    screenOffTimeoutSeconds: configuredSeconds(screenOffTimeoutSeconds) !== null
      ? configuredSeconds(screenOffTimeoutSeconds)
      : (state.screenOffTimeoutSeconds ?? 0),
    // The screen YAML's school.coinCeremony block (sound, volume, duration); null = the board's defaults.
    coinCeremony: state.coinCeremony ?? null,
  };
}

/**
 * Deep-link URL model. Active for the standalone app mount (/school,
 * /app/school) AND the Portal screen mount (/screen(s)/<id>) — the base is
 * whatever prefix schoolUrlBase() resolves. The URL matches the breadcrumb all
 * the way down; the materials chain past a subject/library section is the raw
 * id trail, so a leaf deep-links straight to a playing track:
 *   <base>                                        -> home
 *   <base>/subject/<id>                           -> subject shelf
 *   <base>/subject/<id>/<collectionId>            -> a collection's works
 *   <base>/subject/<id>/<collectionId>/<workId>   -> a work's chapters
 *   <base>/subject/<id>/<collectionId>/<workId>/<trackId>  -> playing a track
 *   <base>/subject/<id>/<showId>/<episodeId>      -> playing a video episode
 *   <base>/library[/…chain]                       -> Library (same chain rules)
 *   <base>/catalog | /progress | /practice | /print | /typing | /lang/<courseId>
 */
function schoolUrlBase() {
  const path = window.location.pathname;
  // Standalone app mount: /school or /app/school.
  const app = path.match(/^(.*?\/(?:app\/)?school)(?:\/|$)/);
  if (app) return app[1];
  // Screen-framework mount (the Portal): the base is /screen(s)/<screenId> and
  // School's deep segments follow it. This runs only inside a mounted School,
  // and School is only ever a screen's widget on the Portal — so matching any
  // /screen(s)/<id> here is safe (a non-School screen never mounts School).
  const screen = path.match(/^(\/screens?\/[^/]+)(?:\/|$)/);
  if (screen) return screen[1];
  return null;
}
import { screenIdFromUrlBase, parseSchoolPath, schoolPathFor, isPanelSurface, deviceIdFor } from "./schoolPathModel.js";

/**
 * Turning the diagnostics up, from outside the code.
 *
 * Everything School logs per sentence, per rung and per keystroke sits at
 * `debug`, and `debug` is dropped before the transport — so none of it reaches
 * the log store on an ordinary morning, which is the point: the store is a
 * 7-day disk cap shared with fitness telemetry at 5s resolution.
 *
 * There has to be a way to turn it up for a launch week or an investigation,
 * and until now there was not one on this surface. `Logger.js` reads its level
 * ONLY from `configure()` — it never looks at `window.DAYLIGHT_LOG_LEVEL` — so
 * the instruction everybody writes down ("set the window flag in the console")
 * did nothing here, silently, and the events were unreachable in production.
 * The Feed surface had already solved this; School had not.
 *
 * `?debug=1` on the URL is the switch that actually works, because it is read
 * at mount. The window flag is honoured too, for anyone who sets it and then
 * reloads.
 */
function debugRequested() {
  try {
    if (new URLSearchParams(window.location.search).get('debug') === '1') return true;
  } catch { /* a surface with no parseable query is simply not asking for it */ }
  return typeof window !== 'undefined' && window.DAYLIGHT_LOG_LEVEL === 'debug';
}

// Sections that are only ever a runner's page: they draw nothing without an
// active activity, so leaving the runner must leave the section too.
const RUNNER_ONLY_SECTIONS = new Set(['flashcards']);

function SchoolShell({ clear, mode = null, idleTimeoutSeconds = null, screenOffTimeoutSeconds = null }) {
  const { status, retryRoster, roster, currentUser, isGuest, pickerOpen, openPicker, closePicker, claim: claimProfile, continueAsGuest: guestProfile } = useSchoolProfile();
  const identityScope = useRef({learnerId:currentUser?.id ?? null,guest:isGuest});
  const observedIdentity = useRef({learnerId:currentUser?.id ?? null,guest:isGuest});
  const launchRequest = useRef(0);
  const launchAlive = useRef(true);
  const learnerId = currentUser?.id ?? null;
  if (observedIdentity.current.learnerId !== learnerId || observedIdentity.current.guest !== isGuest) {
    observedIdentity.current = {learnerId,guest:isGuest};
    if (identityScope.current.learnerId !== learnerId || identityScope.current.guest !== isGuest) {
      identityScope.current = {learnerId,guest:isGuest};
    }
  }
  const claim = useCallback(id => {
    if (identityScope.current.learnerId !== id || identityScope.current.guest) identityScope.current = {learnerId:id,guest:false};
    claimProfile(id);
  }, [claimProfile]);
  const continueAsGuest = useCallback(() => {
    identityScope.current = {learnerId:null,guest:true};
    guestProfile();
  }, [guestProfile]);
  useEffect(() => {
    launchAlive.current=true;
    return () => { launchAlive.current=false; launchRequest.current++; };
  }, []);
  const beginLaunch = useCallback(() => ({identity:identityScope.current,request:++launchRequest.current}), []);
  const launchIsCurrent = useCallback(token => launchAlive.current && token.identity === identityScope.current && token.request === launchRequest.current, []);
  const { crumbs: extraCrumbs } = useSchoolBreadcrumbBar();
  const urlBase = useMemo(schoolUrlBase, []);
  const host = useSchoolSurface();
  const screenId = host.provided ? host.surfaceId : screenIdFromUrlBase(urlBase);
  const schoolApi = useSchoolApi();
  const languageApi = useLanguageApi();
  const initialLink = useMemo(() => parseSchoolPath(urlBase), [urlBase]);
  const [section, setSection] = useState(initialLink.section); // a sections id, or null = home grid
  const [catalogReturn, setCatalogReturn] = useState(null);
  const clearCatalogReturn = useCallback(() => setCatalogReturn(null), []);
  useEffect(() => { if (section !== 'catalog') clearCatalogReturn(); }, [section, clearCatalogReturn]);
  // Whether the open reading shelf is ASKING for a barcode right now (see
  // BookShelf `onScanReadyChange`); only then is a scan claimed for its child.
  const [shelfScanReady, setShelfScanReady] = useState(false);
  // What the open shelf's scan chip says (book-scan experience task 3): the
  // scan it is about to take (`BookScanEntry`) and the pile cards scanned
  // since it opened (`BookPile`). Both report null once no shelf is open.
  const [shelfScanAck, setShelfScanAck] = useState(null);
  const [shelfWaiting, setShelfWaiting] = useState(null);
  const shelfScanStatus = useMemo(() => ({ acknowledging: shelfScanAck, cards: shelfWaiting ?? [] }), [shelfScanAck, shelfWaiting]);
  const [queryPreviewLink, setQueryPreviewLink] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('preview'); } catch { return null; }
  });
  // The materials chain below the section (collection → work → track ids). It
  // is both the DEEP-LINK input MaterialsSection restores from on entry and the
  // live nav state it reports back so the URL stays in lock-step with the
  // breadcrumb all the way down to a playing track.
  const [materialPath, setMaterialPath] = useState(initialLink.materialPath);
  const { active, setActive, studyLaunch, setStudyLaunch, reelLaunch, setReelLaunch,
    cubeLaunch, setCubeLaunch, debriefLaunch, setDebriefLaunch, gratitudeLaunch, setGratitudeLaunch,
    bookLaunch, setBookLaunch, bankLaunch, setBankLaunch, clearActivity,
  } = useSchoolActivityState({initialGratitude:()=>readGratitudeLaunch(urlBase)});
  const flashcardStudyApi = useMemo(() => ({ open: schoolApi.flashcardOpen, review: schoolApi.flashcardReview, heartbeat: schoolApi.flashcardHeartbeat, summary: schoolApi.flashcardSummary, preview: schoolApi.flashcardPreview }), [schoolApi]);
  const [runNonce, setRunNonce] = useState(0); // Try-again remount counter   // bounded runner or shared remediation session
  // Whether the NEXT runner mount should open its session fresh (Task 17):
  // Try again on a finished quiz restarts from q1 (wipes the sitting), while
  // Start again after a server timeout resumes it. Latched by the restart
  // handler because the remount-by-key reopens the session with only props —
  // without this flag the restarted run would silently resume itself.
  const [runFresh, setRunFresh] = useState(false);
  useEffect(() => { setRunFresh(false); }, [active]); // a NEW launch is never a restart
  // Raised for this surface, and put back on the way out: a panel left at debug
  // by a diagnostic session would go on evicting other people's telemetry.
  useEffect(() => {
    if (!debugRequested()) return undefined;
    configureLogger({ level: 'debug' });
    return () => configureLogger({ level: 'info' });
  }, []);
  const [pending, setPending] = useState(null); // bank/module launch awaiting a claim
  const [notice, setNotice] = useState(null);
  const {materials,courses,banks,catalogLoaded,error:catalogError,retry:retryCatalog} = useSchoolCatalog({enabled:status==='ready',api:schoolApi,languageApi});

  useEffect(()=>saveGratitudeLaunch(urlBase,gratitudeLaunch),[urlBase,gratitudeLaunch]);

  // The coin bank screen (economy slice 1, C3): `{ learnerId }`
  // from the panel's bank door. Memory only: no path names it, so a reload
  // or a back button never reopens a kid's bank.

  // The catalog fetch is Plex-backed and can be SLOW on a cold cache (first open
  // after a redeploy fans out to every source). Track whether it has resolved so
  // a subject shelf can show a skeleton during the load rather than the empty
  // state, which otherwise reads as "stuck/broken" while it's legitimately loading.

  // This mount's certified surface (spec §4.2). Resolved once on ready and
  // held for the session — a screen doesn't change identity mid-visit. A
  // failed/unresolved profile (404 fail-closed, or any other non-ok) leaves
  // this null, which is exactly the state moduleLaunchAllowed's null-map
  // fail-closed handles: catalog learning launches simply never clear.
  const [surfaceId, setSurfaceId] = useState(null);

  useEffect(() => {
    if (status !== 'ready') return undefined;
    let alive = true;
    schoolApi.surfaceProfile(screenId).then(({ ok, data }) => {
      if (!alive) return;
      if (ok && data?.surfaceId) {
        setSurfaceId(data.surfaceId);
      } else {
        schoolLog.surface('profile-unresolved', { screenId });
        setSurfaceId(null);
      }
    });
    return () => { alive = false; };
  }, [status, screenId]);

  // The nine shelves + the Library, from the three catalogues.
  const grouped = useMemo(
    // Sentence Ladder is assigned work, not a browsable app catalogue. Keep
    // course metadata for launch validation/labels but omit it from shelves.
    () => groupBySubject({ materials, banks, courses: [] }),
    [materials, banks],
  );
  const bankTitles = useMemo(() => new Map(banks.map((b) => [b.id, b.title])), [banks]);
  // Set alongside the notice, in the same synchronous pass as the
  // continueAsGuest() that produces it (see onDismiss) -- so the
  // identity-change effect below, which runs on that very transition, knows
  // to leave the freshly-set notice alone this one time rather than
  // immediately wiping out the notice its own transition just created.
  const justSetNoticeRef = useRef(false);

  const { begin: beginLocalMount, confirm: confirmLocalMount, cancel: cancelLocalMount } = useLocalMountConfirmation();
  const start = useCallback(async (bankSummary, mode, asGuest, mountRequest = null) => {
    if (asGuest && bankSummary.audience !== 'generic') {
      justSetNoticeRef.current = true;
      setNotice('Sign in to take this one — guests get the practice sets.');
      return;
    }
    const token=beginLaunch();
    const { ok, data } = await schoolApi.bank(bankSummary.id);
    if (!launchIsCurrent(token)) return false;
    // setRunFresh(false): a new launch is never a restart — cleared here (not
    // only in the active-change effect) so correctness never rides on
    // parent/child effect ordering.
    if (mountRequest && !mountRequest.isCurrent()) return false;
    if (ok) { setNotice(null); setRunFresh(false); setActive({ bank: data, mode, mountRequestId: mountRequest?.id, learnerId: identityScope.current.learnerId }); }
    // Reports whether a runner actually mounted. The keypad path needs this:
    // it must keep its card up and say something when the mount misses,
    // rather than closing to a bare keypad. Callers that ignore it (the
    // picker flow, progress follow-ups) are unaffected.
    return ok;
  }, [schoolApi,beginLaunch,launchIsCurrent]);

  // Returns the in-flight promise (rather than firing-and-forgetting) so a
  // caller — BankBrowser's double-tap guard — can await completion before
  // re-arming, the same async-guard convention as FlashcardRunner's grade().
  const onLaunch = useCallback(async (bankSummary, mode) => {
    if (!currentUser && !isGuest) {
      setPending({ kind: 'bank', bankSummary, mode });
      openPicker();
      return;
    }
    await start(bankSummary, mode, isGuest);
  }, [currentUser, isGuest, openPicker, start]);

  const startFlashcardDeck = useCallback(async (deckSummary, learnerId = currentUser?.id ?? null) => {
    const token=beginLaunch();
    const { ok, data } = await schoolApi.flashcardDeck(deckSummary.id);
    if (!launchIsCurrent(token)) return false;
    if (ok && data?.deck) {
      setNotice(null);
      setActive({ mode: 'flashcard_program', descriptor: {
        deck: data.deck, bank: null, policy: {}, userId: learnerId,
      }, learning: null });
    }
    return ok;
  }, [currentUser?.id,schoolApi,beginLaunch,launchIsCurrent]);

  const onFlashcardDeckLaunch = useCallback(async (deckSummary) => {
    if (!currentUser && !isGuest) { setPending({ kind: 'flashcard-deck', deckSummary }); openPicker(); return false; }
    return startFlashcardDeck(deckSummary);
  }, [currentUser, isGuest, openPicker, startFlashcardDeck]);

  // Certification gate (spec §4.2): consulted ONLY here, on catalog module
  // launches — startLearning's one caller chain is onLearningLaunch/onPick/
  // onDismiss, all originating from LearningCatalogBrowser's onLaunch, so
  // gating here never touches banks/geo/typing/programs. `launch.certification`
  // is the verdict Map LearningCatalogBrowser built for the opened lesson (or
  // null if this surface's profile never resolved); moduleLaunchAllowed fails
  // closed on either a null map or an unknown moduleId. A refusal reuses the
  // learning_unsupported panel — its "capability not installed" copy already
  // fits a screen the module isn't certified for.
  const startLearning = useCallback((launch) => {
    const { module, learning, certification } = launch;
    const { catalogId, subjectId, courseId, unitId, lessonId } = learning;
    setCatalogReturn({ catalogId, subjectId, courseId, unitId, lessonId });
    setRunFresh(false); // a new launch is never a restart (see `start` above)
    if (!browserModuleAvailable(module, certification)) {
      const reasons = certification?.get?.(module.moduleId)?.reasons ?? [];
      schoolLog.surface('launch-refused', { moduleId: module.moduleId, surfaceId, reasons });
      setActive({ mode: 'learning_unsupported', module, learning });
      return;
    }
    if (module.type === 'learning_probe') setActive({ mode: 'learning_probe', module, learning });
    else if (module.type === 'lecture_notes' || module.type === 'examples') setActive({ mode: 'learning_reader', module, learning });
    else if (module.type === 'flashcards') {
      // A catalog-resolved rich deck is rendered by the reusable program; old
      // bank-only modules keep their established runner and session contract.
      if (module.deck && module.deck.schema === 'school.flashcard-deck/v1') {
        setActive({ mode: 'flashcard_program', descriptor: { deck: module.deck, bank: module.bank ?? null, policy: module.policy ?? {}, userId: currentUser?.id ?? null, learning }, learning });
      } else setActive({ mode: 'flashcard', bank: module.bank, learning });
    }
    else if (module.type === 'quiz') setActive({ mode: 'quiz', bank: module.bank, learning });
    else if (module.type === 'problems') setActive({ mode: 'problems', bank: module.bank, learning });
    else setActive({ mode: 'learning_unsupported', module, learning });
  }, [surfaceId, currentUser?.id]);

  const onLearningLaunch = useCallback((launch) => {
    const tracked = ['problems', 'flashcards', 'quiz', 'learning_probe', 'activity'].includes(launch.module.type);
    if (tracked && !currentUser && !isGuest) {
      setPending({ kind: 'learning', launch });
      openPicker();
      return;
    }
    startLearning(launch);
  }, [currentUser, isGuest, openPicker, startLearning]);

  const onPick = useCallback((id) => {
    claim(id);
    if (pending?.kind === 'bank') start(pending.bankSummary, pending.mode, false);
    if (pending?.kind === 'learning') startLearning(pending.launch);
    if (pending?.kind === 'flashcard-deck') startFlashcardDeck(pending.deckSummary, id);
    setPending(null);
  }, [claim, pending, start, startLearning, startFlashcardDeck]);

  // Explicit "continue as guest" (the picker's guest row) — the ONLY path
  // that demotes an unclaimed learner to Guest and resolves whatever launch
  // is pending. `start`'s own asGuest/audience gate still applies here, so a
  // guest tapping through on an assigned bank gets the "sign in" refusal
  // notice rather than the runner (unchanged from the old dismiss behavior —
  // only WHICH affordance triggers it has moved).
  const onGuest = useCallback(() => {
    continueAsGuest();
    if (pending?.kind === 'bank') start(pending.bankSummary, pending.mode, true);
    if (pending?.kind === 'learning') startLearning(pending.launch);
    if (pending?.kind === 'flashcard-deck') startFlashcardDeck(pending.deckSummary, null);
    setPending(null);
  }, [continueAsGuest, pending, start, startLearning, startFlashcardDeck]);

  // ✕ / backdrop / auto-timeout — a CANCEL, not a guest demotion. Closes the
  // sheet and drops whatever launch was pending; identity (claimed, guest, or
  // unclaimed) is left exactly as it was. Guest is a choice made via the
  // guest row (onGuest above), never a side effect of walking away.
  const onDismiss = useCallback(() => {
    closePicker();
    setPending(null);
  }, [closePicker]);

  const syncUrl = useCallback((sec, chain = []) => {
    if (!urlBase) return;
    const path = schoolPathFor(urlBase, sec, chain);
    if (window.location.pathname !== path) window.history.pushState({}, '', path);
  }, [urlBase]);

  const openSection = useCallback((id, mountRequest = null) => {
    if (!mountRequest) cancelLocalMount();
    const request = programRequestForSection(id);
    if (request) {
      if (!currentUser?.id) { openPicker(); return; }
      const chain = [currentUser.id, request.programId, ...(request.instanceId ? [request.instanceId] : [])];
      setSection('direct-launch'); setMaterialPath(chain); syncUrl('direct-launch', chain);
      return;
    }
    setSection(id);
    setMaterialPath([]);
    syncUrl(id, []);
    schoolLog.nav('section', { section: id });
  }, [syncUrl, currentUser?.id, openPicker, cancelLocalMount]);

  useEffect(() => {
    if (status === 'ready' && programRequestForSection(section)) openSection(section);
  }, [status, section, currentUser?.id, openSection]);

  // Portal-launch subscription (design §4.3): a scan resolves to on-screen
  // work and the backend hands it to whichever screen has School mounted.
  // useSchoolLaunch claims the learner; routing into the named runner is
  // this callback's job. A Sentence Ladder target must explicitly name its
  // corpus and carry learner-scoped launch authority. A bank target resolves the
  // bare `bankId` against the loaded summaries (the same `start()` the quiz
  // Start button calls) rather than the generic `onLaunch` above, because
  // the learner is already claimed here — routing back through `onLaunch`
  // would re-trigger its unclaimed-picker branch on stale identity state.
  // Either miss (no course loaded, unknown bankId) logs and stays inert
  // rather than crashing on a screen nobody is watching yet.
  //
  // RETURNS whether it mounted. The WS caller ignores it — a broadcast miss on
  // a screen nobody is watching should stay inert. The KEYPAD caller does not:
  // a child who just pressed a button and got nothing needs words, so
  // `useSelfService` keeps the card up unless this answers `true`.
  const preparePortalLaunch = useCallback(async (target, launchedLearnerId = null, mountRequest) => {
    const token=beginLaunch();
    const checked = validateActivityTarget(target, launchedLearnerId ?? target?.learnerId ?? null);
    if (!checked.ok) {
      if (target?.program === 'book-log') schoolLog.bookShelf('launch-refused', { reason: checked.reason === 'missing-bookGrant' ? 'no-grant' : 'no-learner' });
      else if (target?.program === 'economy-bank') schoolLog.bank('economy-bank-refused', { reason: checked.reason === 'learner-mismatch' ? 'learner-mismatch' : 'no-learner' });
      else if (target?.kind === 'program') schoolLog.bank('program-unavailable', { program: target.program });
      else schoolLog.bank('launch-refused', { reason: checked.reason, kind: target?.kind ?? null });
      return false;
    }
    if (target?.kind === 'companion' && target.presentation === 'readalong') {
      setActive({ mountRequestId: mountRequest.id, mode: 'lesson_companion', descriptor: target });
      return true;
    }
    if (target?.kind === 'program' && ['sentence-ladder', 'language'].includes(target.program)) {
      const courseId = target.corpusId ?? null;
      const learnerId = launchedLearnerId ?? target.learnerId ?? null;
      if (!courseId || !target.studyGrant || !learnerId || !courses.some((course) => course.id === courseId)) {
        schoolLog.bank('program-unavailable', { program: target.program });
        return false;
      }
      setStudyLaunch({ mountRequestId: mountRequest.id, learnerId, corpusId: courseId, studyGrant: target.studyGrant });
      openSection(`sentence-ladder:${courseId}`, mountRequest);
      return true;
    }
    if (target?.kind === 'program' && target.program === 'language-reels') {
      const learnerId = launchedLearnerId ?? target.learnerId ?? null;
      if (!target.reelId || !target.reelGrant || !target.unitId || !learnerId) {
        schoolLog.bank('program-unavailable', { program: target.program });
        return false;
      }
      setReelLaunch({ mountRequestId: mountRequest.id, learnerId, reelId: target.reelId, reelGrant: target.reelGrant });
      setStudyLaunch(null);
      openSection('language-reels', mountRequest);
      return true;
    }
    if (target?.kind === 'program' && target.program === 'rubiks-cube') {
      const learnerId = launchedLearnerId ?? target.learnerId ?? null;
      if (!target.courseId || !target.cubeGrant || !learnerId) return false;
      setCubeLaunch({ mountRequestId: mountRequest.id, learnerId, courseId: target.courseId, cubeGrant: target.cubeGrant });
      openSection('rubiks-cube', mountRequest);
      return true;
    }
    if (target?.kind === 'program' && target.program === 'gratitude') {
      const learnerId = launchedLearnerId ?? target.learnerId ?? null;
      if (!target.gratitudeGrant || !learnerId) return false;
      setGratitudeLaunch({ mountRequestId: mountRequest.id,learnerId,gratitudeGrant:target.gratitudeGrant,today:target.today});
      openSection('gratitude', mountRequest); return true;
    }
    if (target?.kind === 'program' && target.program === 'school-debrief') {
      const learnerId = launchedLearnerId ?? target.learnerId ?? null;
      if (!target.debriefGrant || !learnerId) { schoolLog.bank('program-unavailable', { program: target.program }); return false; }
      setDebriefLaunch({ mountRequestId: mountRequest.id, learnerId, debriefGrant: target.debriefGrant, lateDay: target.lateDay ?? null, today: target.today ?? null });
      openSection('school-debrief', mountRequest);
      return true;
    }
    // The reading shelf (book-shelf UI design §2): the grant is the shelf's
    // only identity — every shelf request carries it and the router acts for
    // the learner it names — so a target without one has nothing to mount.
    if (target?.kind === 'program' && target.program === 'book-log') {
      const learnerId = launchedLearnerId ?? target.learnerId ?? null;
      if (!target.bookGrant || !learnerId) {
        schoolLog.bookShelf('launch-refused', { reason: !target.bookGrant ? 'no-grant' : 'no-learner' });
        return false;
      }
      setBookLaunch({ mountRequestId: mountRequest.id, learnerId, bookGrant: target.bookGrant, bookEntry: target.bookEntry ?? null, openAdd: target.openAdd === true });
      schoolLog.bookShelf('launch', { learnerId });
      openSection('book-shelf', mountRequest);
      return true;
    }
    // The coin bank screen. NOT `kind: 'bank'`, which is a question bank (the
    // quiz branch below). No grant: the door is the roster check plus the face
    // tap, and the bank read is unauthenticated in slice 1. What this checks is
    // that the target names one learner, the same one that was launched for;
    // the render below shows it only while that learner is the current one.
    // `openSection('bank')` pushes no path (`sectionPathFor` has no entry for
    // it), so the bank stays memory-only.
    if (target?.kind === 'program' && target.program === 'economy-bank') {
      const learnerId = launchedLearnerId ?? target.learnerId ?? null;
      const mismatch = Boolean(launchedLearnerId && target.learnerId && launchedLearnerId !== target.learnerId);
      if (!learnerId || mismatch) {
        schoolLog.bank('economy-bank-refused', { reason: mismatch ? 'learner-mismatch' : 'no-learner' });
        return false;
      }
      setBankLaunch({ mountRequestId: mountRequest.id, learnerId, tab: target.tab ?? null });
      openSection('bank', mountRequest);
      return true;
    }
    // A card-ladder enrollment is still program `flashcards`; its mode rides
    // the launch target's policy. The ladder loads its own day from the
    // server, so there is no deck or assessment to fetch here.
    if (target?.kind === 'program' && target.program === 'flashcards' && isCardLadderPolicy(target.policy)) {
      const learnerId = launchedLearnerId ?? target.learnerId ?? null;
      if (!target.deckId || !learnerId) return false;
      setActive({ mountRequestId: mountRequest.id, mode: 'card_ladder', descriptor: { deckId: target.deckId, userId: learnerId, test: target.test === true, scenario: target.test === true ? target.scenario ?? null : null, entry: target.entry ?? null, unitId: target.unitId ?? null } });
      openSection('flashcards', mountRequest);
      return true;
    }
    if (target?.kind === 'program' && target.program === 'flashcards') {
      const learnerId = launchedLearnerId ?? target.learnerId ?? null;
      if (!target.deckId || !learnerId) return false;
      const { ok, data } = await schoolApi.flashcardDeck(target.deckId);
      if (!mountRequest.isCurrent() || !launchIsCurrent(token) || !ok || !data?.deck) return false;
      const assessment = await schoolApi.flashcardAssessment(target.deckId, { userId: learnerId });
      if (!mountRequest.isCurrent() || !launchIsCurrent(token)) return false;
      const bank = assessment.ok ? assessment.data?.bank ?? null : null;
      setActive({ mountRequestId: mountRequest.id, mode: 'flashcard_program', descriptor: { deck: data.deck, bank, policy: target.policy ?? {}, userId: learnerId }, learning: null });
      openSection('flashcards', mountRequest);
      return true;
    }
    if (target?.kind === 'bank') {
      const bankSummary = banks.find((b) => b.id === target.bankId);
      if (!bankSummary) { schoolLog.bank('not-found', { bankId: target.bankId }); return false; }
      return (await start(bankSummary, 'quiz', false, mountRequest)) === true;
    }
    schoolLog.bank('launch-unroutable', { kind: target?.kind ?? null });
    return false;
  }, [courses, banks, openSection, start,schoolApi,beginLaunch,launchIsCurrent]);

  const onPortalLaunch = useCallback(async (target, launchedLearnerId = null) => {
    const request = beginLocalMount();
    if (!request.isCurrent()) return request.promise;
    // Preparation may be waiting on a transport that never answers. The
    // coordinator's cancellation/deadline must resolve independently of it.
    void preparePortalLaunch(target, launchedLearnerId, request)
      .then(accepted => { if (accepted !== true) request.refuse(); }, () => request.refuse());
    return request.promise;
  }, [beginLocalMount, preparePortalLaunch]);

  /**
   * The code-free door: `/school/go/<learner>/<program>[/<instance>][/test]`.
   *
   * For testing and admin from a grown-up's browser. The Portal is a kiosk with
   * no address bar, so a child at the panel cannot reach it; a code is still
   * the only way in from there.
   *
   * NO AUTHORITY TRAVELS IN THE URL. The path names a learner and a program and
   * nothing else; the backend mints the same launch target a six-digit code
   * would have produced, and it lands in the SAME `onPortalLaunch` a keypad or
   * a broadcast lands in — so the mounted runner, its session and its grant are
   * indistinguishable from the ordinary path.
   */
  // `/test` is a reserved final segment (card-ladder spec §8): a flag for a
  // read-only test sitting, never part of the instance.
  const directTail = section === 'direct-launch' ? materialPath.slice(2) : [];
  const directTest = directTail.at(-1) === 'test';
  const directLearnerId = section === 'direct-launch' ? (materialPath[0] ?? null) : null;
  // `/school/go/<learner>/word-ladder…` is the pre-rename door (2026-09-23): same engine.
  const directProgramRaw = section === 'direct-launch' ? (materialPath[1] ?? null) : null;
  const directProgramId = directProgramRaw === 'word-ladder' ? 'card-ladder' : directProgramRaw;
  const directProgramName = activityFor(directProgramId)?.label ?? 'School activity';
  const directLearnerName = roster.find(learner => learner.id === directLearnerId)?.name;
  const directInstance = section === 'direct-launch' ? ((directTest ? directTail.slice(0, -1) : directTail).join('/') || null) : null;
  const [directError, setDirectError] = useState(null);
  const [directAttempt, setDirectAttempt] = useState(0);
  const directRetryPending = useRef(false);
  const directRetrying = directError?.retryable && directError.attempt !== directAttempt;
  // `/go/<learner>/rewards`: the learner whose rewards modal should open once
  // the board is up and their snapshot has loaded (see the effect after goHome).
  const [directRewards, setDirectRewards] = useState(null);
  // Fires once per URL. `onPortalLaunch` replaces `section`, so without this the
  // effect would re-enter on the way out and mint a second grant.
  const directAttempted = useRef(null);

  useEffect(() => {
    if (!directLearnerId || !directProgramId) {
      directAttempted.current = null;
      directRetryPending.current = false;
      setDirectError(null);
      return;
    }
    const key = `${directLearnerId}/${directProgramId}/${directInstance ?? ''}/${directTest ? 'test' : ''}`;
    if (directAttempted.current === key) return;
    // The courses catalogue gates a sentence-ladder mount inside
    // `onPortalLaunch`; launching before it lands would be refused as unknown.
    if (status !== 'ready' || !catalogLoaded) return;
    directAttempted.current = key;
    if (!directRetryPending.current) setDirectError(null);
    const fail = (message, retryable = false) => {
      directRetryPending.current = false;
      setDirectError({ message, retryable, attempt: directAttempt });
    };
    // Only the card ladder has a test mode; a `/test` URL for anything else is
    // refused from the URL alone, before a grant is asked for.
    if (directTest && directProgramId !== 'card-ladder') {
      schoolLog.bank('direct-launch-refused', { program: directProgramId, reason: 'no-test-mode' });
      fail(`Test mode isn't available for ${directProgramName}.`);
      return;
    }
    // A learner the roster does not know can NEVER render. Every runner below
    // gates on `currentUser`, which is `roster.find(...)` — so claiming an
    // unknown id stores a claim nobody matches, the launch reports success, the
    // section changes, and the panel paints nothing at all. That is what the
    // disposable sentence-ladder rig for an adult (not on the School roster)
    // did on 2026-09-10: a black screen with no error and no way back. A door
    // that cannot open has to say so.
    if (!roster.some((u) => u.id === directLearnerId)) {
      schoolLog.bank('direct-launch-refused', { program: directProgramId, reason: 'not-on-roster' });
      fail('The learner in this link is not on the School roster.');
      return;
    }
    // The coin bank's own views, for testing and screenshots. Neither needs a
    // grant (the bank read is unauthenticated, slice 1), so neither goes
    // through `directLaunch`:
    //   /go/<learner>/bank[/history|earn|spend] — through the panel's real
    //     bank door (`POST /school/bank/open`, the same roster check a tap on
    //     Bank log gets), then the same `onPortalLaunch` the door lands in.
    //   /go/<learner>/rewards — the board with that learner's rewards modal up.
    if (directProgramId === 'bank' || directProgramId === 'economy-bank') {
      const tab = directInstance;
      if (tab && !BANK_TABS.some((t) => t.id === tab)) {
        schoolLog.bank('direct-launch-refused', { program: 'economy-bank', reason: 'unknown-tab', tab });
        fail(`The bank has no "${tab}" tab. Use ${BANK_TABS.map((t) => t.id).join(', ')}.`);
        return;
      }
      (async () => {
        claim(directLearnerId);
        const token = beginLaunch();
        let result;
        try { result = await schoolApi.bankOpen({ screenId, learnerId: directLearnerId }); } catch { result = { ok: false, status: 0, data: null }; }
        if (directAttempted.current !== key || !launchIsCurrent(token)) return;
        const target = result?.ok ? result.data?.launchTarget : null;
        if (target?.program !== 'economy-bank' || target.learnerId !== directLearnerId) {
          schoolLog.bank('direct-launch-refused', { program: 'economy-bank', status: result?.status ?? null });
          fail(`The bank could not open for ${directLearnerName}.`);
          return;
        }
        schoolLog.nav('direct-bank', { learnerId: directLearnerId, tab: tab ?? 'history' });
        const mounted = await onPortalLaunch({ ...target, tab }, directLearnerId);
        if (!mounted && directAttempted.current === key) fail(`The bank could not open for ${directLearnerName}.`);
      })();
      return;
    }
    if (directProgramId === 'rewards') {
      if (directInstance) {
        schoolLog.bank('direct-launch-refused', { program: 'rewards', reason: 'unexpected-instance' });
        fail('Open School to view the learner’s rewards.');
        return;
      }
      setDirectRewards(directLearnerId);
      return;
    }
    (async () => {
      claim(directLearnerId);
      const token = beginLaunch();
      let result;
      try {
        result = await schoolApi.directLaunch(directLearnerId, directProgramId, directInstance);
      } catch {
        result = { ok: false, status: 0, data: null };
      }
      if (directAttempted.current !== key || !launchIsCurrent(token)) return;
      const { ok, status: httpStatus, data } = result;
      if (!ok || !data?.target) {
        schoolLog.bank('direct-launch-refused', { program: directProgramId, status: httpStatus });
        const retryable = httpStatus === 0 || httpStatus >= 500;
        fail(retryable
          ? 'School could not connect. You can try again.'
          : `${directProgramName} isn’t available for ${directLearnerName} through this link.`, retryable);
        return;
      }
      // A test door mounts ONLY a card ladder. Anything else the backend hands
      // back would be a LIVE runner — refuse rather than fall through to it.
      if (directTest && !isCardLadderPolicy(data.target?.policy)) {
        schoolLog.bank('direct-launch-refused', { program: directProgramId, reason: 'no-test-mode', kind: data.target?.kind ?? null });
        fail(`Test mode isn't available for ${directProgramName}.`);
        return;
      }
      const target = directTest
        ? { ...data.target, test: true, scenario: new URLSearchParams(window.location.search).get('scenario') }
        : data.target;
      const mounted = await onPortalLaunch(target, directLearnerId);
      if (!mounted && directAttempted.current === key) fail(`${directProgramName} could not open for ${directLearnerName}.`);
    })();
  }, [directLearnerId, directLearnerName, directProgramId, directProgramName, directInstance, directTest, directAttempt, status, catalogLoaded, roster, claim, onPortalLaunch,schoolApi,beginLaunch,launchIsCurrent,screenId]);

  // Lock mode is a NARROWING of a surface that is already terminal (the Portal
  // mounts School with no `clear`), not a new cage.
  const lock = useSchoolLockMode({ screenId, mode, idleTimeoutSeconds, screenOffTimeoutSeconds });
  const rewardSnapshots = useRewardsCache(roster, lock.locked && status === 'ready');
  const rewardSnapshotsRef = useRef(rewardSnapshots);
  rewardSnapshotsRef.current = rewardSnapshots;
  // Rewards live behind identical child-specific chest icons. The existing
  // bank door is available from the individual modal's details button.

  // The `school.launch` subscription stays live in lock mode, deliberately.
  // `portal.yml` is the ONLY screen in the house that mounts School, so
  // `PortalSurface.dispatch`'s broadcast has exactly one recipient — this
  // panel. A locked panel that ignored it would break today's QR "answer on
  // the screen" path outright: the printed slip promises "Starting on the
  // school screen" and there is no other screen to catch it.
  useSchoolLaunch({ claim, onLaunch: onPortalLaunch });

  // The keypad routes on-screen work through `onPortalLaunch` — the SAME
  // callback the broadcast lands on, and therefore the same `start()` →
  // `schoolApi.openSession` → SchoolService path. That is what registers the
  // sitting `PortalSurface.occupancy()` reads; a runner mounted any other way
  // would be invisible to DoNow's clobber protection.
  const selfService = useSelfService({
    idleTimeoutSeconds: lock.idleTimeoutSeconds,
    claim,
    onLaunch: onPortalLaunch,
    onCancelLaunch: cancelLocalMount,
    // The browser surface is the dev/preview identity, not a panel — sending it would
    // put every developer's tab in one shared throttle bucket.
    deviceId: deviceIdFor(screenId),
  });

  // The panel's bank door: the personal rewards modal's details button opens
  // that kid's bank through `POST /school/bank/open`. Like the shelf
  // door, it claims the kid and lands in `onPortalLaunch`.
  const launchFromBankDoor = useCallback((target, learnerId) => {
    claim(learnerId);
    return onPortalLaunch(target, learnerId);
  }, [claim, onPortalLaunch]);
  const bankDoor = useBankDoor({ screenId, onLaunch: launchFromBankDoor });
  const { choose: chooseBank, close: closeBankDoor } = bankDoor;
  // The rewards modal already knows the child, so the bank needs no face picker.
  const openBankFor = useCallback((learnerId) => { chooseBank(learnerId, 'rewards'); }, [chooseBank]);
  // The door belongs to the locked panel's resting view (keypad + board).
  // Anything that leaves it (a code's card, a runner, a section) closes it.
  const bankDoorView = lock.locked && !active && !section && !queryPreviewLink && selfService.view === 'keypad';
  useEffect(() => { if (!bankDoorView) closeBankDoor(); }, [bankDoorView, closeBankDoor]);
  // The resting board never exposes reward amounts or sibling gem standings.
  // Looking at rewards is read-only; opening bank details uses the checked door.
  const [rewardsFor, setRewardsFor] = useState(null);
  const openRewardsFor = useCallback(learnerId => {
    const snapshot = rewardSnapshotsRef.current[learnerId];
    if (snapshot) setRewardsFor({ learnerId, snapshot });
  }, []);
  const closeRewards = useCallback(() => setRewardsFor(null), []);
  const rewardsLearner = rewardsFor ? roster.find(kid => kid.id === rewardsFor.learnerId) : null;
  const openRewardsBank = useCallback(learnerId => {
    setRewardsFor(null);
    openBankFor(learnerId);
  }, [openBankFor]);
  useEffect(() => { if (!bankDoorView) setRewardsFor(null); }, [bankDoorView]);

  const [lockSide, setLockSide] = useState('keypad-left');
  // What the Keypad reports about the child in front of it. Refs, not state:
  // the flip reads them on a tick and must never re-render the panel just
  // because a finger landed on a key.
  const keypadEngagedRef = useRef(false);
  const [keypadEngaged, setKeypadEngaged] = useState(false);
  // Bumped to wipe a half-typed code the panel is taking back — see
  // `openDeferredScan`. The pad owns its digits; this is the only way in.
  const [keypadClearToken, setKeypadClearToken] = useState(0);
  const keypadTouchedAtRef = useRef(0);
  const onKeypadActivity = useCallback(() => { keypadTouchedAtRef.current = Date.now(); }, []);

  /**
   * THE BOARD'S DISC DOOR, in a browser only. A tapped disc mints that
   * subject's six-digit code — the same record the printed agenda carries —
   * and TYPES IT into the keypad path, so what follows is exactly what
   * follows a child's code: the same card, the same session, the same grant.
   *
   * `null` on a panel, by construction: the Portal mounts with a screen id
   * and `isPanelSurface` says so. The board there never gets a handler and
   * its discs stay the inert marks the kiosk spec requires.
   */
  const openSegmentFromBoard = useMemo(() => {
    if (isPanelSurface(screenId)) return null;
    return async (learnerId, segment) => {
      const subject = segment?.subject ?? null;
      if (!subject) return;
      schoolLog.selfService('board.disc-door', { learnerId, subject, program: segment.programId ?? null });
      const res = await schoolApi.subjectCode(learnerId, subject, segment.programId ?? null);
      if (!res?.ok || !res.data?.code) {
        schoolLog.selfServiceError('board.disc-door-failed', { learnerId, subject, status: res?.status ?? null });
        return;
      }
      claim(learnerId);
      await selfService.submit(res.data.code);
    };
  }, [screenId, claim, selfService]);
  const onKeypadEngagedChange = useCallback((engaged) => { keypadEngagedRef.current = engaged; setKeypadEngaged(engaged); }, []);

  /**
   * The burn-in flip. The two static panes trade sides only while the
   * anonymous keypad is up, so a bright fixed image never sits on the same
   * half of the Portal all day.
   *
   * IT MAY NEVER PREEMPT AN INTERACTION IN PROGRESS. `direction: rtl` throws
   * the whole pad to the other half of a 1280x800 screen; the typed digits
   * survive that, but the KEYS do not stay under a finger already in motion,
   * and a child mid-code taps where a key no longer is. Burn-in is a
   * maintenance concern and it yields to the person using the panel.
   *
   * "In progress" is BOTH facts, because either alone is wrong: a code half
   * typed while the child reads the next digit off a slip has no recent touch,
   * and a finger that has just left the pad on an empty entry is still a hand
   * over the keys. `LOCK_FLIP_QUIET_MS` covers the second; the Keypad's
   * `engaged` covers the first, plus the ~2s of a refusal animation.
   *
   * A DEFERRED FLIP IS NOT RESCHEDULED — `dueAt` is left in the past, so the
   * flip lands on the first quiet tick rather than waiting out another full
   * interval. A code finished at second 89 delays the flip by seconds, not by
   * another 90.
   *
   * AND IT CANNOT BE STARVED. There is no override that flips anyway (that
   * would just reintroduce the rug pull); instead the busy predicate is
   * short-lived by construction. A code auto-submits on its sixth digit, a
   * refusal is bounded at ~2s, an abandoned entry clears itself
   * (`ABANDONED_ENTRY_MS`), and quiet is 8s — so someone tapping every minute
   * leaves ~50s of quiet in each one, and the worst case for a panel walked
   * away from mid-code is a deferral of about 70s past due.
   */
  const LOCK_FLIP_INTERVAL_MS = 90_000;
  const LOCK_FLIP_QUIET_MS = 8_000;
  const LOCK_FLIP_TICK_MS = 1_000;
  useEffect(() => {
    if (!lock.locked || selfService.view !== 'keypad' || active || section || rewardsFor) return undefined;
    let dueAt = Date.now() + LOCK_FLIP_INTERVAL_MS;
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now < dueAt) return;
      if (keypadEngagedRef.current) return;
      if (now - keypadTouchedAtRef.current < LOCK_FLIP_QUIET_MS) return;
      setLockSide((s) => (s === 'keypad-left' ? 'keypad-right' : 'keypad-left'));
      dueAt = now + LOCK_FLIP_INTERVAL_MS;
    }, LOCK_FLIP_TICK_MS);
    return () => window.clearInterval(timer);
  }, [active, lock.locked, section, selfService.view, rewardsFor]);

  // The scan ceremony (Slice D, omr-grading-integrity design): a scan must
  // always be acknowledged on screen. Subscribed here — not inside the lock
  // branch below — because a scan can land while the panel is either locked
  // or open (KC: "a scan must always be acknowledged on screen").
  // The children this panel's board shows: a banner about anyone else (or
  // about another day) stays off this screen. No roster yet, no filter.
  const ceremonyRoster = useMemo(
    () => (Array.isArray(roster) && roster.length ? new Set(roster.map((kid) => kid?.id).filter(Boolean)) : null),
    [roster],
  );
  const ceremony = useScanCeremony({ rosterIds: ceremonyRoster });
  const [keypadScanTarget, setKeypadScanTarget] = useState(null);

  // Local date: toISOString flips to tomorrow at 5pm PDT.

  // Going home also clears any guest-refusal notice: the notice belongs to
  // the section visit that produced it and must not greet the next visit.
  const goHome = useCallback(() => {
    cancelLocalMount();
    launchRequest.current++;
    clearActivity();
    setSection(null);
    setStudyLaunch(null);
    setBookLaunch(null); // the grant leaves with the shelf; nothing keeps a credential past its workspace
    setBankLaunch(null);
    setRewardsFor(null);
    closeBankDoor(); // a "Whose bank?" sheet (or its refusal) never waits for the next child
    setActive(null);
    setNotice(null);
    setMaterialPath([]);
    syncUrl(null, []);
    schoolLog.nav('home', {});
  }, [syncUrl, closeBankDoor, cancelLocalMount]);

  // Leaving a runner. A runner launched INTO a section that has a view of its
  // own (the catalog, the library, a subject shelf) goes back to that view.
  // A runner that is the whole page — a deck opened as `flashcards`, and the
  // quiz a deck's test hands over to — has nothing under it: clearing only the
  // activity left the child on a blank page with the corner Done alone
  // (2026-11-30, a finished card-ladder deck). Those go home, exactly as that
  // Done does.
  const exitActivity = useCallback(() => {
    const toHome = RUNNER_ONLY_SECTIONS.has(section);
    schoolLog.nav('activity-exit', { mode: active?.mode ?? null, section: section ?? null, to: toHome ? 'home' : 'section' });
    if (toHome) { goHome(); return; }
    setActive(null);
  }, [section, active?.mode, goHome]);

  // `/go/<learner>/rewards` (testing door): leave the door's section for the
  // board, then open that learner's rewards modal as a tap on their chest
  // would, once their snapshot is in. A snapshot that never arrives gives up
  // after 15 s with a warn rather than waiting forever.
  useEffect(() => {
    if (!directRewards) return undefined;
    if (section) { goHome(); return undefined; }
    if (bankDoorView && rewardSnapshots[directRewards]) {
      schoolLog.nav('direct-rewards', { learnerId: directRewards });
      openRewardsFor(directRewards);
      setDirectRewards(null);
      return undefined;
    }
    const learnerId = directRewards;
    const timer = setTimeout(() => {
      schoolLog.bank('direct-launch-refused', { program: 'rewards', reason: 'no-snapshot', learnerId, locked: lock.locked });
      setDirectRewards(null);
    }, 15000);
    return () => clearTimeout(timer);
  }, [directRewards, section, goHome, bankDoorView, rewardSnapshots, openRewardsFor, lock.locked]);

  // MaterialsSection reports its live nav chain (collection → work → track ids)
  // here so the URL tracks the breadcrumb all the way down to a playing track.
  const onMaterialNav = useCallback((chain) => {
    const next = Array.isArray(chain) ? chain.filter(Boolean) : [];
    setMaterialPath(next);
    // syncUrl reads `section` from closure; it's stable while a MaterialsSection
    // is mounted (you can't change section without unmounting it).
    setSection((sec) => { syncUrl(sec, next); return sec; });
  }, [syncUrl]);

  const companionId = active?.mode === 'lesson_companion' ? active.descriptor.companionId : null;
  const onCompanionProgress = useCallback(async payload => {
    if (!companionId) return null;
    const { ok, data } = await schoolApi.companionProgress(companionId, payload);
    return ok ? data : null;
  }, [schoolApi, companionId]);

  const onProgressFollowUp = useCallback(async (action) => {
    if (action?.target?.type === 'bank') {
      const bank = banks.find((entry) => entry.id === action.target.id);
      if (!bank) {
        setNotice('That review is not available in the current Catalog.');
        return;
      }
      await start(bank, 'quiz', false);
      return;
    }
    if (action?.target?.type === 'section') {
      openSection(action.target.id);
      return;
    }
    if (action?.target?.type === 'remediation_session' && currentUser) {
      setNotice(null);
      setActive({ mode: 'remediation', sessionId: action.target.id });
      return;
    }
    setNotice('That follow-up action is not available on this screen yet.');
  }, [banks, currentUser, start, openSection]);

  // The lesson fallback remains useful when a module did not author adaptive
  // remediation. Tutor-capable failures enter the exact server-resolved
  // lesson/concept session through onOpenTutor below.
  const onReviewLesson = useCallback(() => {
    setActive(null);
    openSection('catalog');
  }, [openSection]);
  const onOpenTutor = useCallback((sessionId) => {
    setNotice(null);
    setActive({ mode: 'remediation', sessionId });
  }, []);

  // Browser back/forward re-parse the URL — the address bar and the shell
  // never disagree, at any depth.
  useEffect(() => {
    if (!urlBase) return undefined;
    const onPop = () => {
      const link = parseSchoolPath(urlBase);
      setSection(link.section);
      setMaterialPath(link.materialPath);
      try { setQueryPreviewLink(new URLSearchParams(window.location.search).get('preview')); } catch { setQueryPreviewLink(null); }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [urlBase]);

  // A guest-refusal notice is only ever relevant to the identity that
  // triggered it. If the child then signs in (or otherwise changes identity,
  // e.g. via the header chip alone, with no pending launch involved) a stale
  // "sign in to take this one" notice must not linger and misrepresent the
  // current identity. The one exception is the transition that just CREATED
  // the notice (continueAsGuest() + the refusal inside start(), batched into
  // the same render) -- justSetNoticeRef lets that single pass through.
  useEffect(() => {
    // Identity is unknown until the roster lands and the persisted claim is
    // read back. A Gratitude launch restored from sessionStorage on a reload is
    // already in state by then; judging it against that blank identity would
    // end it and drop the child on the code pad. A failed roster lookup also
    // ends an unverified saved launch, before the learner can retry.
    if (status !== 'ready' && status !== 'error') return;
    if (justSetNoticeRef.current) justSetNoticeRef.current = false;
    else setNotice(null);
    const activityLearner = active?.descriptor?.userId ?? active?.learnerId
      ?? studyLaunch?.learnerId ?? reelLaunch?.learnerId ?? cubeLaunch?.learnerId
      ?? debriefLaunch?.learnerId ?? gratitudeLaunch?.learnerId
      ?? bookLaunch?.learnerId ?? bankLaunch?.learnerId ?? null;
    // Identity changes end the whole scoped workspace, including its section.
    // Watching launches would also close a legitimate claim+launch transition.
    if ((activityLearner && activityLearner !== currentUser?.id) || active?.mode === 'remediation') goHome();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- identity changes own this reset
  }, [status, currentUser?.id, isGuest]);

  const subjectId = section?.startsWith('subject:') ? section.slice(8) : null;
  const browsingSharedCatalog = !section || Boolean(subjectId)
    || (section === 'library' && catalogError?.resource === 'materials')
    || (section === 'banks' && catalogError?.resource === 'banks');
  const courseId = section?.startsWith('sentence-ladder:') ? section.slice(16) : null;
  const previewCourseId = section?.startsWith('sentence-ladder-preview:') ? section.slice(24) : null;
  const languageCourseId = courseId ?? previewCourseId;
  // The opaque payload from a `/launch-preview/<payload>` link. Never decoded
  // here — the backend owns the codec, and a client that also decoded it would
  // be a second opinion about what a link means.
  const launchPreviewLink = queryPreviewLink
    ?? (section?.startsWith('launch-preview:') ? section.slice(15) : null);
  const leaveLaunchPreview = useCallback(() => {
    if (queryPreviewLink && window.opener && !window.opener.closed) {
      window.close();
      return;
    }
    setQueryPreviewLink(null);
    goHome();
    if (queryPreviewLink) {
      const query = new URLSearchParams(window.location.search);
      query.delete('preview');
      window.history.replaceState({}, '', `${window.location.pathname}${query.size ? `?${query}` : ''}`);
    }
  }, [queryPreviewLink, goHome]);
  const sectionLabel = !section ? null : section === 'direct-launch' ? directProgramName : subjectId ? subjectLabel(subjectId)
    : programRequestForSection(section) ? activityFor(programRequestForSection(section).programId)?.label
    : launchPreviewLink ? activityFor('launch-preview').label
    : languageCourseId ? (courses.find(course=>course.id===languageCourseId)?.label ?? activityFor('sentence-ladder').label)
    : activityFor(section)?.label ?? section;

  // The apple is the one fixed control in the header, so it carries the one
  // thing the Portal otherwise has no affordance for. From any depth it goes
  // home; AT home it reloads the page — the panel is a kiosk with no address
  // bar and no browser chrome, so this is the only way to pick up a deploy or
  // shake off a wedged view from inside the app. Mounted as an app (with
  // `clear`) it still exits instead: there is something behind it to exit to.
  // Mid-run leave confirm (advocacy M7): a graded run in flight holds a
  // child's un-resumable answers — one stray tap on the apple must not
  // discard them silently. Two-tap arm/confirm, the kiosk house pattern.
  const gradedRunInFlight = ['quiz', 'problems', 'probe'].includes(active?.mode);
  const { armed: leaveArmed, trigger: confirmLeave } = useArmedAction(goHome, { armMs: 4000 });
  const onApple = useCallback(() => {
    if (gradedRunInFlight) { confirmLeave(); return; }
    if (section || active) { goHome(); return; }
    if (clear) { clear(); return; }
    schoolLog.nav('reload', {});
    window.location.reload();
  }, [gradedRunInFlight, confirmLeave, section, active, clear, goHome]);

  /**
   * Clear the panel back to its resting keypad so a deferred book scan can be
   * opened. It claims nothing and picks nobody: once this lands, `safe` is
   * true and `BookScanEntry` draws the same "who's reading this?" dialog an
   * idle scan gets, so there is exactly one place that question is asked.
   *
   * `goHome` alone is not enough — it leaves the self-service view on whatever
   * card or half-typed code was up, and `safe` reads that too.
   */
  const openDeferredScan = useCallback(() => {
    schoolLog.bookShelf('scan.deferred-opened', { hadRun: Boolean(active || section) });
    goHome();
    selfService.exit();
    // `exit` returns the CARD to rest; the pad's own digits are its own state,
    // and a half-typed code holds `keypadEngaged` — the very flag that
    // deferred this scan. Wipe it too, or the offer can never be taken up.
    setKeypadClearToken((n) => n + 1);
  }, [active, section, goHome, selfService]);

  // The header trail past the apple home anchor. Deep material routes publish
  // their own full sub-trail (section crumb → material → unit, each with its
  // own handler) via the breadcrumb bus; when none is published, the trail is
  // just the current section as a non-navigable current crumb.
  const breadcrumbTrail = extraCrumbs && extraCrumbs.length
    ? extraCrumbs
    : (section ? [{ label: sectionLabel }] : []);

  // A scan may land at any moment; these say whether the panel is free to show
  // it, and whether an open shelf already owns it. The pile and the scoped
  // claim read the same two answers.
  const scanSafe = lock.locked && !pending && !pickerOpen && !selfService.busy && !active && !section && !launchPreviewLink && !ceremony.current && selfService.view === 'keypad' && !keypadEngaged;
  // Whose shelf is OPEN (ready for a barcode or not), and whose shelf is
  // asking for one right now. A scan is claimed only under `scanScope`; but
  // the shelf being open is what decides which scans were already waiting and
  // keeps the pile from filing a book this child is in the middle of scanning.
  const shelfOwner = section === 'book-shelf' && !active && bookLaunch?.learnerId && bookLaunch.learnerId === currentUser?.id ? bookLaunch.learnerId : null;
  const scanScope = shelfOwner && shelfScanReady ? shelfOwner : null;
  // `!lock.resolved` is part of this gate on purpose: a locked panel must never
  // flash the browsable home for the beat it takes the screen config to land.
  if (status !== 'ready' || !lock.resolved) {
    const retryingRoster = status === 'retrying';
    const showRecovery = status === 'error' || retryingRoster;
    return <div className="school-app">
      <SchoolActivityFrame layout="focus" className="school-startup" title="School">
        <StateMessage state={showRecovery && !retryingRoster ? 'error' : 'loading'}>
          {showRecovery ? (
            <>
              {retryingRoster
                ? <p role="status">Loading the learner list…</p>
                : <p role="alert">Could not load the learner list.</p>}
              <SubmitButton as={SchoolButton} type="button" pending={retryingRoster} onClick={retryRoster}>
                {retryingRoster ? 'Connecting…' : 'Try again'}
              </SubmitButton>
            </>
          ) : <p role="status">Opening School…</p>}
        </StateMessage>
      </SchoolActivityFrame>
    </div>;
  }
  return (
    <div className={`school-app${lock.locked ? ' school-app--locked' : ''}`}>
      {!lock.locked && (
      <header className="school-app__header">
        {/* Breadcrumb model (Piano-style): a fixed home anchor on the left,
            then the trail. The apple always returns to the subject wall from
            any depth; intermediate crumbs (section, material, unit) are the
            in-between navigation and are published by the deep routes
            themselves rather than each inventing its own back header. */}
        <nav className="school-app__crumbs" aria-label="Breadcrumb">
          <SchoolButton variant="plain"
            type="button"
            className="school-app__home"
            {...pressDown(onApple)}
            aria-label={section || active ? 'Home' : (clear ? 'School' : 'Refresh')}
          >
            <Icon name="apple" />
          </SchoolButton>
          {breadcrumbTrail.map((c, i) => {
            const isLast = i === breadcrumbTrail.length - 1;
            return (
              <Fragment key={`${c.label}-${i}`}>
                <span className="school-app__crumb-sep" aria-hidden>›</span>
                {!isLast && c.onClick ? (
                  <SchoolButton variant="plain" type="button" className="school-app__crumb" {...pressDown(c.onClick)}>{c.label}</SchoolButton>
                ) : (
                  <span className={`school-app__crumb${isLast ? ' school-app__crumb--current' : ''}`}>{c.label}</span>
                )}
              </Fragment>
            );
          })}
        </nav>
        {/* No sign-in chip for the unclaimed: the student panel's face row is
            the claim affordance, so an extra header CTA was noise. The chip
            only appears once there IS an identity to show (or a guest to
            un-guest). */}
        {(currentUser || isGuest) && (
          <SchoolButton variant="plain" type="button" className="school-app__chip" {...pressDown(openPicker)}>
            {currentUser
              ? (<><ProfileAvatar id={currentUser.id} name={currentUser.name} /><span>{currentUser.name}</span></>)
              : <span>Guest</span>}
          </SchoolButton>
        )}
        {leaveArmed && (
          <div className="school-app__leave-confirm" data-testid="leave-confirm" role="alert">
            Leave the quiz? Your answers so far won&rsquo;t be saved — tap the apple again to leave.
          </div>
        )}
      </header>
      )}
      <main className="school-app__body">
        {!lock.locked && !active && browsingSharedCatalog && catalogError && (
          <ErrorState label={{ materials: 'Learning materials', courses: 'Language courses', banks: 'Quizzes' }[catalogError.resource]}
            error={{ message: 'Some items are unavailable right now.' }} onRetry={retryCatalog} />
        )}
        {/* Scan ceremony (Slice D): a sibling of the lock branch below, NOT
            inside it — a scan can land whether the panel is locked or open,
            and this must render either way. */}
        {isPanelSurface(screenId) && <BookScanEntry screenId={screenId} roster={roster}
          safe={scanSafe}
          onOpen={lock.locked ? openDeferredScan : null}
          confirmExit={gradedRunInFlight}
          // A child's reading shelf is open and says "scan the barcode": the
          // scan is theirs, claimed for them without a detour home (2026-09-30).
          scopeLearnerId={scanScope}
          shelfLearnerId={shelfOwner}
          onShelfScan={setShelfScanAck}
          // Unscoped scans belong to the pile below, not the one-book dialog.
          pile
          onLaunch={(target, learnerId) => { claim(learnerId); return onPortalLaunch(target, learnerId); }} />}
        {isPanelSurface(screenId) && <BookPile screenId={screenId} roster={roster} safe={scanSafe}
          onOpen={lock.locked ? openDeferredScan : null} confirmExit={gradedRunInFlight} scopeLearnerId={shelfOwner}
          onShelfCards={setShelfWaiting} />}
        {ceremony.current && <ScanCeremony {...ceremony.current} target={keypadScanTarget} onDismiss={ceremony.clear} />}
        {/* Launch-card preview (teacher-only deep link). A sibling of the lock
            branch below, not inside it: the Portal is the screen most worth
            checking a card on and it is always locked, while a parent's browser
            never is — the same link has to open on both. It renders instead of
            the keypad because `section` is set, and it can mint nothing, so a
            locked panel is not weakened by being able to draw it. */}
        {launchPreviewLink && !active && (
          <LaunchCardPreview link={launchPreviewLink} onExit={leaveLaunchPreview} />
        )}
        {/* The code-free door, mid-flight. It replaces itself with the real
            runner the moment the target lands, so this is only ever briefly on
            screen — or permanently, with words, when it could not open. */}
        {section === 'direct-launch' && (
          <SchoolActivityFrame layout="focus" className="school-direct-launch">
            <div className="school-direct-launch__message">
              <h1>{directError && !directRetrying ? 'Could not open this activity' : directProgramName}</h1>
              {directRetrying || !directError ? (
                <p role="status">Opening for {directLearnerName ?? 'the selected learner'}…</p>
              ) : <p role="alert">{directError.message}</p>}
              <div className="school-direct-launch__actions">
                {directError?.retryable && (
                  <SchoolButton density="compact" type="button" aria-disabled={directRetrying} aria-busy={directRetrying} onClick={() => {
                    if (directRetryPending.current) return;
                    directRetryPending.current = true;
                    directAttempted.current = null;
                    setDirectAttempt(attempt => attempt + 1);
                  }}>{directRetrying ? 'Opening…' : 'Try again'}</SchoolButton>
                )}
                <SchoolButton variant="secondary" density="compact" type="button" {...pressDown(goHome)}>Back to School</SchoolButton>
              </div>
            </div>
          </SchoolActivityFrame>
        )}
        {/* LOCKED PANEL (design §3). The keypad IS the resting state; a
            resolved code puts the launch card over it. Runners are rendered
            below, OUTSIDE this branch, so on-screen work mounted from a code —
            or from a `school.launch` broadcast — looks the same either way. */}
        {/* C4: `section` matters here as much as `active`. A `program` action
            routes through `openSection('lang:<id>')`, which sets SECTION —
            and SentenceLadderProgram renders outside the `!lock.locked` wrapper
            below. Gating on `!active` alone mounted the program with the
            keypad still underneath it. */}
        {lock.locked && !active && !section && !launchPreviewLink && (
          selfService.view === 'keypad' ? (
            <div className="school-lock-split" data-side={lockSide}>
              <Keypad
                onSubmit={selfService.submit}
                screenId={screenId}
                busy={selfService.busy}
                message={selfService.message}
                degraded={selfService.degraded}
                onRetry={selfService.retry}
                onReload={selfService.reload}
                screenOffTimeoutSeconds={lock.screenOffTimeoutSeconds}
                screenOffSuppressed={!!ceremony.current || !!rewardsFor}
                scanNoticeRef={ceremony.current ? setKeypadScanTarget : null}
                onActivity={onKeypadActivity}
                onEngagedChange={onKeypadEngagedChange}
                onEntryStart={selfService.startEntry}
                clearToken={keypadClearToken}
              />
              <SchoolActivityFrame layout="board" className="school-lock-split__board" header={
                <BoardHeader>
                  <div className="school-board-header__doors">
                    <BookShelfDoor screenId={screenId} roster={roster}
                      onLaunch={(target, learnerId) => { claim(learnerId); return onPortalLaunch(target, learnerId); }} />
                  </div>
                </BoardHeader>
              }>
                <AgendaStatusBoard kids={roster} onOpenSegment={openSegmentFromBoard} onOpenRewards={openRewardsFor} rewardsReady={rewardSnapshots} />
              </SchoolActivityFrame>
              {/* Over the whole panel, keypad included, only while a child holds
                  it open: a tap anywhere outside, × or 45 s idle closes it. */}
              {bankDoorView && rewardsLearner && (
                <RewardsModal key={rewardsLearner.id} learner={rewardsLearner} snapshot={rewardsFor.snapshot} onClose={closeRewards} onOpenBank={openRewardsBank} />
              )}
              {/* A bank refusal ("Whose bank?") is drawn by the panel, not inside
                  the board pane, so it is never clipped by or stacked under
                  the board. */}
              <BankDoorSheet door={bankDoor} roster={roster} idleTimeoutSeconds={lock.idleTimeoutSeconds} />
            </div>
          ) : (
            <LaunchCard
              card={selfService.card}
              view={selfService.view}
              sentence={selfService.sentence}
              printResults={selfService.printResults}
              busy={selfService.busy}
              confirmRemainingMs={selfService.confirmRemainingMs}
              confirmTotalMs={selfService.confirmTotalMs}
              onAction={selfService.runAction}
              onConfirm={selfService.confirmPrint}
              onConfirmIdentity={selfService.confirmIdentity}
              onDenyIdentity={selfService.denyIdentity}
              onExit={selfService.exit}
            />
          )
        )}
        {!lock.locked && (<>
        {/* One home for claimed and unclaimed alike: the subject shelves are
            the same wall either way, and the student panel itself carries the
            claim affordance when nobody has tapped in. An explicit guest still
            browses — the pre-existing rule that browsing never prompts. */}
        {!section && (
          <SchoolActivityHost activityId="home" renderProps={{
  grouped: grouped,
  onOpen: openSection,
  bankTitles: bankTitles
}} />
        )}
        {/* Only an EXPLICIT guest (continueAsGuest()) is restricted to the
            generic catalogue. An unclaimed child has not declined identity --
            they simply have not picked yet -- so they see everything and get
            prompted only when they try to launch tracked work (onLaunch
            above). Bank reads are ungated by design; real enforcement is
            server-side at session open (403 for guest vs an assigned bank). */}
        {/* Opens on the signed-in learner when there is one, otherwise the
            whole household. Both scopes are the same endpoint, filtered. */}
        {section === 'progress' && !active && (
          <SchoolActivityHost activityId="progress" renderProps={{
  userId: currentUser?.id || null,
  onFollowUp: currentUser ? onProgressFollowUp : null,
  kidMode: !!currentUser && (() => {
    const u = roster.find(r => r.id === currentUser.id);
    return !u?.birthyear || new Date().getFullYear() - u.birthyear < 18;
  })()
}} />
        )}
        {section === 'catalog' && !active && <SchoolActivityHost activityId="catalog" renderProps={{
  onLaunch: onLearningLaunch,
  surfaceId,
  resumeLesson: catalogReturn,
  onResume: clearCatalogReturn,
}} />}
        {section === 'print' && <SchoolActivityHost activityId="print" renderProps={{}} />}
        {section === 'typing' && <SchoolActivityHost activityId="typing" renderProps={{ learnerId: currentUser?.id ?? null, onExit: goHome }} />}
        {section === 'geography' && !active && <SchoolActivityHost activityId="geography" renderProps={{
  onLaunch: onLaunch
}} />}
        {section === 'chess' && !active && <SchoolActivityHost activityId="chess" renderProps={{}} />}
        {section === 'banks' && !active && (
          <SchoolActivityFrame>
            <div className="school-practice-shelves">
              <FlashcardDeckBrowser onLaunch={onFlashcardDeckLaunch} />
              <section aria-label="Quizzes">
                <h2 className="school-browse__heading">Quizzes</h2>
                <BankBrowser guestOnly={isGuest} onLaunch={onLaunch} notice={notice} />
              </section>
            </div>
          </SchoolActivityFrame>
        )}
        {subjectId && !active && (
          <SchoolActivityHost activityId="subject" renderProps={{
  subjectId: subjectId,
  shelf: grouped.bySubject[subjectId],
  guestOnly: isGuest,
  onLaunch: onLaunch,
  notice: notice,
  onOpen: openSection,
  initialMaterialPath: materialPath,
  onMaterialNav: onMaterialNav,
  catalogLoading: !catalogLoaded
}} />
        )}
        {section === 'library' && !active && (
          <SchoolActivityHost activityId="library" renderProps={{
  library: grouped.library,
  guestOnly: isGuest,
  onLaunch: onLaunch,
  notice: notice,
  initialMaterialPath: materialPath,
  onMaterialNav: onMaterialNav
}} />
        )}
        </>)}
        {section === 'rubiks-cube' && !active && (
          <LocalMountCommit requestId={cubeLaunch?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="rubiks-cube" renderProps={{
  userId: cubeLaunch && cubeLaunch.learnerId === currentUser?.id ? cubeLaunch.learnerId : null,
  courseId: cubeLaunch?.courseId ?? 'beginner-v1',
  cubeGrant: cubeLaunch?.cubeGrant ?? null,
  onExit: goHome
}} />
          </LocalMountCommit>
        )}
        {/* Runners sit outside the lock branch: the locked panel mounts the
            SAME QuizRunner/FlashcardRunner the SPA does, via the same
            `start()`, which is what opens the SchoolService sitting that
            `PortalSurface.occupancy()` reads. Exiting one lands back on the
            keypad. */}
        {active?.mode === 'quiz' && (
          <LocalMountCommit requestId={active?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="quiz" key={`quiz:${active.bank.id}:${runNonce}`} renderProps={{
  bank: active.bank,
  learning: active.learning,
  purpose: active.purpose ?? null,
  deckId: active.deckId ?? null,
  testPlan: active.testPlan ?? null,
  fresh: runFresh,
  onExit: exitActivity,
  onRestart: ({
    fresh = true
  } = {}) => {
    setRunFresh(fresh);
    setRunNonce(n => n + 1);
  },
  onReview: onReviewLesson,
  onTutor: onOpenTutor
}} />
          </LocalMountCommit>
        )}
        {active?.mode === 'flashcard' && <SchoolActivityHost activityId="flashcard" renderProps={{
  bank: active.bank,
  learning: active.learning,
  onExit: exitActivity
}} />}
        {active?.mode === 'flashcard_program' && (
          <LocalMountCommit requestId={active?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="flashcards" renderProps={{
  descriptor: active.descriptor,
  onEvent: async event => {
    schoolLog.session('flashcard-program-event', {
      ...event,
      learning: active.learning
    });
    if (event.type === 'start_test' && active.descriptor.bank && active.learning) {
      const plan = event.testPlan ?? null;
      const eligible = plan ? active.descriptor.bank.items.filter(item => plan.types.includes(item.type)).slice(0, plan.count) : active.descriptor.bank.items;
      setRunFresh(false);
      setActive({
        mode: 'quiz',
        bank: {
          ...active.descriptor.bank,
          items: eligible
        },
        learning: active.learning,
        purpose: 'flashcard_test',
        testPlan: plan
      });
    } else if (event.type === 'start_test' && active.descriptor.userId) {
      const plan = event.testPlan ?? null;
      const {
        ok,
        data
      } = await schoolApi.flashcardAssessment(active.descriptor.deck.id, {
        userId: active.descriptor.userId,
        testPlan: plan
      });
      if (!ok || !data?.bank) return {
        ok: false
      };
      setRunFresh(false);
      setActive({
        mode: 'quiz',
        bank: data.bank,
        learning: null,
        purpose: 'flashcard_assessment',
        deckId: active.descriptor.deck.id,
        testPlan: plan
      });
    }
    return {
      ok: true
    };
  },
  studyApi: flashcardStudyApi,
  resolveAssetUrl: schoolApi.flashcardAssetUrl ?? (assetId => assetId),
  onExit: exitActivity
}} />
          </LocalMountCommit>
        )}
        {active?.mode === 'card_ladder' && (
          <LocalMountCommit requestId={active?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="card-ladder" renderProps={{
  descriptor: active.descriptor,
  resolveAssetUrl: schoolApi.flashcardAssetUrl ?? (assetId => assetId),
  onExit: exitActivity
}} />
          </LocalMountCommit>
        )}
        {/* Same remount-by-key restart as the quiz mount above (2026-10-21:
            on-screen quizzes retake until passed) — without onRestart a failed
            drill had no way to go again. */}
        {active?.mode === 'problems' && (
          <SchoolActivityHost activityId="quiz" key={`drill:${active.bank.id}:${runNonce}`} renderProps={{
  bank: active.bank,
  mode: "drill",
  learning: active.learning,
  fresh: runFresh,
  onExit: exitActivity,
  onRestart: ({
    fresh = true
  } = {}) => {
    setRunFresh(fresh);
    setRunNonce(n => n + 1);
  }
}} />
        )}
        {active?.mode === 'learning_probe' && (
          <SchoolActivityHost activityId="learning-probe" renderProps={{
  module: active.module,
  learning: active.learning,
  onExit: exitActivity
}} />
        )}
        {active?.mode === 'learning_reader' && (
          <SchoolActivityHost activityId="learning-reader" renderProps={{
  module: active.module,
  onExit: exitActivity
}} />
        )}
        {active?.mode === 'learning_unsupported' && (
          <UnavailableActivity title={active.module.title} returnLabel="Return to lesson" onReturn={exitActivity} />
        )}
        {active?.mode === 'drill' && <SchoolActivityHost activityId="geography-drill" renderProps={{
  bank: active.bank,
  onExit: exitActivity
}} />}
        {active?.mode === 'remediation' && currentUser && (
          <SchoolActivityHost activityId="remediation" renderProps={{
  sessionId: active.sessionId,
  learnerId: currentUser.id,
  onExit: exitActivity
}} />
        )}
        {active?.mode === 'lesson_companion' && active.descriptor.presentation === 'readalong' && (
          <LocalMountCommit requestId={active?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="lesson-companion" renderProps={{
  title: active.descriptor.title,
  parts: active.descriptor.parts,
  progress: active.descriptor.state,
  participation: active.descriptor.participation,
  onProgress: onCompanionProgress,
  onExit: exitActivity
}} />
          </LocalMountCommit>
        )}
        {/* A program mounted from the keypad has no header behind it (lock
            mode omits the whole header, apple included), so without this there
            is NO way back to the keypad — the never-dead-end rule, broken by
            the one action that opens a section rather than a runner. Runners
            carry their own onExit; a section does not.

            NOT ON A PREVIEW. `launch-preview:<payload>` is a section like any
            other as far as the router is concerned, so a locked Portal drew
            this over the preview card — a live, full-strength "Done" sitting on
            a screen whose own banner says nothing here is live, and the THIRD
            way off one screen after "Leave preview" and the card's "Go back".
            The preview already carries its exit in the band above the card,
            deliberately outside it, so the never-dead-end rule is satisfied
            without this: the honest fix is not to draw it.

            NOR ON THE SHELF. It is a workspace, not a section (design §2),
            and carries its own always-visible Done; a second one, drawn
            bottom-right over its `history ›` link, would be a duplicate.

            NOR ON THE DEBRIEF (2026-11-20). Its rail carries "Stop for now" on
            every unfinished screen and its summary carries Done; this one was
            a second Done in the corner of the summary. */}
        {lock.locked && section && !launchPreviewLink && !active && !courseId && section !== 'book-shelf' && section !== 'bank' && section !== 'school-debrief' && (
          <SchoolButton variant="secondary"
            className="school-app__locked-exit"
            data-testid="selfservice-section-exit"
            {...pressDown(goHome)}
          >
            Done
          </SchoolButton>
        )}
        {/* Language study needs a claimed identity: every rung produces a
            record, and a guest's work is discarded. The program itself shows
            the sign-in prompt rather than drilling into a void. */}
        {courseId && studyLaunch
          && studyLaunch.corpusId === courseId
          && studyLaunch.learnerId === currentUser?.id && (
          <LocalMountCommit requestId={studyLaunch?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="sentence-ladder" renderProps={{
  userId: studyLaunch.learnerId,
  corpusId: courseId,
  languages: courses.find(course => course.id === courseId)?.languages ?? null,
  studyGrant: studyLaunch.studyGrant,
  onSignIn: lock.locked ? goHome : openPicker,
  onExit: lock.locked ? goHome : null,
  locked: lock.locked
}} />
          </LocalMountCommit>
        )}
        {previewCourseId && courses.some((course) => course.id === previewCourseId) && (
          <SchoolActivityHost activityId="sentence-ladder" renderProps={{
  corpusId: previewCourseId,
  languages: courses.find(course => course.id === previewCourseId)?.languages ?? null,
  preview: true,
  onExit: goHome
}} />
        )}
        {section === 'language-reels' && reelLaunch && reelLaunch.learnerId === currentUser?.id && (
          <LocalMountCommit requestId={reelLaunch?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="language-reels" renderProps={{
  userId: reelLaunch.learnerId,
  reelId: reelLaunch.reelId,
  reelGrant: reelLaunch.reelGrant,
  onExit: goHome
}} />
          </LocalMountCommit>
        )}
        {/* The debrief sits out here with the reels: the Portal mounts it from
            the agenda code, LOCKED, so the `!lock.locked` wrapper never paints.
            With no launch (a grown-up opening it from /school) it shows its
            own no-grant state; a launch claimed by another learner never paints. */}
        {section === 'gratitude' && (!gratitudeLaunch || gratitudeLaunch.learnerId === currentUser?.id) && (
          <LocalMountCommit requestId={gratitudeLaunch?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="gratitude" renderProps={{
  learnerId: gratitudeLaunch?.learnerId ?? null,
  learnerName: currentUser?.name ?? null,
  gratitudeGrant: gratitudeLaunch?.gratitudeGrant ?? null,
  today: gratitudeLaunch?.today ?? null,
  onExit: () => {
    setGratitudeLaunch(null);
    goHome();
  }
}} />
          </LocalMountCommit>
        )}
        {section === 'school-debrief' && (!debriefLaunch || debriefLaunch.learnerId === currentUser?.id) && (
          <LocalMountCommit requestId={debriefLaunch?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="school-debrief" renderProps={{
  learnerId: debriefLaunch?.learnerId ?? null,
  learnerName: currentUser?.name ?? null,
  debriefGrant: debriefLaunch?.debriefGrant ?? null,
  lateDay: debriefLaunch?.lateDay ?? null,
  today: debriefLaunch?.today ?? null,
  onExit: () => {
    setDebriefLaunch(null);
    goHome();
  }
}} />
          </LocalMountCommit>
        )}
        {/* The reading shelf sits out here with the ladder and the reels, not
            beside the cube: the wall panel mounts it LOCKED, from the reading
            code, and the `!lock.locked` wrapper above never paints in that
            mode. The idle knob is the panel's own lock config — the same
            source the keypad's card timer reads — never a constant here. */}
        {section === 'book-shelf' && !active && bookLaunch && bookLaunch.learnerId === currentUser?.id && (
          <LocalMountCommit requestId={bookLaunch?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="book-log" key={bookLaunch.learnerId} renderProps={{
  learnerId: bookLaunch.learnerId,
  grant: bookLaunch.bookGrant,
  initialBookEntry: bookLaunch.bookEntry,
  openAdd: bookLaunch.openAdd,
  idleTimeoutSeconds: lock.idleTimeoutSeconds,
  onScanReadyChange: setShelfScanReady,
  scanStatus: shelfScanStatus,
  onExit: goHome
}} />
          </LocalMountCommit>
        )}
        {/* The coin bank: out here with the shelf for the same reason (the
            panel mounts it LOCKED), with its own Back and no Done overlay. */}
        {section === 'bank' && !active && bankLaunch && bankLaunch.learnerId === currentUser?.id && (
          <LocalMountCommit requestId={bankLaunch?.mountRequestId} confirm={confirmLocalMount}>
            <SchoolActivityHost activityId="economy-bank" renderProps={{
  learner: currentUser,
  idleTimeoutSeconds: lock.idleTimeoutSeconds,
  initialTab: bankLaunch.tab ?? null,
  onExit: goHome
}} />
          </LocalMountCommit>
        )}
      </main>
      {/* No picker on a locked panel: the code already named the learner, and
          a face row is the one thing that WOULD put names on the lock screen.
          Nothing in lock mode calls openPicker() — the keypad and card never
          route through onLaunch's unclaimed branch. */}
      {!lock.locked && pickerOpen && (
        <SchoolProfilePicker users={roster} activeId={currentUser?.id}
          onPick={onPick} onDismiss={onDismiss} onGuest={onGuest} />
      )}
    </div>
  );
}

/**
 * Mounts two ways:
 *  - as a registered app via AppContainer, which passes `clear` to exit;
 *  - as the `school` screen widget, where it IS the screen (the Portal) and no
 *    `clear` exists because there is nothing behind it.
 *
 * `mode` / `idleTimeoutSeconds` / `screenOffTimeoutSeconds` normally come from
 * the screen's own `school:`
 * block, which `useSchoolLockMode` fetches — that is the live path. As props
 * they must be nested under a layout child's `props:` key, which is all
 * `PanelRenderer` spreads. Both absent is today, exactly: a browsable School.
 */
function SchoolShutdownGate(props) {
  useActivityStop(()=>{stopCardLadderAudio();return suspendScanCeremonySound();});
  const urlBase = useMemo(schoolUrlBase, []);
  const screenId = props.surfaceId ?? screenIdFromUrlBase(urlBase);
  const shutdown = useShutdownLock(`school:${screenId}`);
  if (shutdown.locked) return <ShutdownBlackout />;
  return <SchoolAppInner {...props} />;
}

function SchoolSupervisionProfile({children}) {
  const {currentUser,claim}=useSchoolProfile(),scope=useActivityScope();
  return <SupervisedActivity activityId="school:workspace" learnerId={currentUser?.id??null} fallback={<SchoolButton variant="plain" type="button" onClick={()=>claim(scope?.learnerId)}>Continue as selected learner</SchoolButton>}>{children}</SupervisedActivity>;
}
function SchoolAppInner({
  clear,
  surfaceId: configuredSurfaceId = null,
  deviceId: configuredDeviceId = undefined,
  mode = null,
  idleTimeoutSeconds = null,
  screenOffTimeoutSeconds = null,
}) {
  const urlBase = useMemo(schoolUrlBase, []);
  const inherited = useSchoolSurface();
  const screenId = configuredSurfaceId ?? (inherited.provided ? inherited.surfaceId : screenIdFromUrlBase(urlBase));
  const deviceId = configuredDeviceId !== undefined ? configuredDeviceId : inherited.provided ? inherited.deviceId : deviceIdFor(screenId);
  return (
    <SchoolSurfaceProvider surfaceId={screenId} deviceId={deviceId}>
    <SchoolProfileProvider><SchoolSupervisionProfile>
      {/* Korean typing is a property of the whole school panel, not of one
          rung: the sentence ladder needs it, and so do the free-text quiz
          items. It wraps the shell so every field School owns is covered, and
          it stays inert until a field asks for Korean or someone presses F6. */}
      <HangulTypingProvider>
        <SchoolBreadcrumbProvider>
          <SchoolShell
            clear={clear}
            mode={mode}
            idleTimeoutSeconds={idleTimeoutSeconds}
            screenOffTimeoutSeconds={screenOffTimeoutSeconds}
          />
        </SchoolBreadcrumbProvider>
      </HangulTypingProvider>
    </SchoolSupervisionProfile></SchoolProfileProvider>
    </SchoolSurfaceProvider>
  );
}

// Page heartbeat is owned by main.jsx SupervisedRoutes, above both supervision and shutdown gates.
export default function SchoolApp(props) { return <SchoolShutdownGate {...props} />; }
