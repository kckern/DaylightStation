import Icon from '../home/icons/Icon.jsx';
import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolSurfaceProvider } from '../portal/SchoolSurface.jsx';
/**
 * ReadingSessionScreen — the `school-reading` widget on the living-room TV.
 *
 * Authority on behaviour: `__docs/reference/school/reading-sessions.md`.
 * The state lives in `useReadingSession`; this file is what a four-year-old
 * who cannot read sees, plus the one piece of plumbing the hook must not own —
 * mounting the Player.
 *
 * IT RENDERS NOTHING UNLESS A CHILD IS STANDING THERE. `idle` returns null, so
 * the living-room screen's own menu and screensaver are untouched by this
 * widget existing. And `playing` returns null too: once the story is up, the
 * Player owns the screen and the widget's job is to be out of the way.
 *
 * A READING SESSION NEVER SEIZES THE TV (invariant 6). Nothing here mounts a
 * player on its own initiative — only a pick that the child made and then did
 * not change their mind about for the length of the countdown. Content that was
 * already playing is refused by the backend before it ever reaches this screen.
 *
 * THE PLAYER IS MOUNTED HERE, NOT IN THE HOOK, because it needs the screen
 * framework's overlay slot — the same one `ScreenActionHandler` uses for a book
 * tapped with no session open. Three things come back off it:
 *   `onMediaRef` → the media element, whose `playing` and `timeupdate` events
 *                  witness playback starting and sampled progress;
 *   `onPlaybackCompleted` → Player's semantic natural-end notification, the
 *                  only honest witness to playback finishing;
 *   `clear`      → the Player is done for ANY reason, which is not the same as
 *                  the story having finished, and must never be read as one.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import PropTypes from 'prop-types';
import { Player as Player } from "../../../../media/media/browser/playback.mjs";
import SurroundFrame from "../../../../../__capabilities/playback/browser/surround-frame.mjs";
import ProfileAvatar from "../../../../../frontend/src/lib/identity/ProfileAvatar.jsx";
import { useScreenOverlay } from "../../../../../__capabilities/screen-host/browser/overlays.mjs";
import { useSessionSourceContext, usePlayerSessionBinding, useDeviceAudience } from "../../../../../__capabilities/playback/browser/sessions.mjs";
import { readingAudience } from "./readingAudience.js";
import { DaylightAPI } from "../../../../../frontend/src/lib/api.mjs";
import { resolveAdoptablePlayback } from "./adoptForeignPlayback.js";
import { playScanCeremonyTone } from "../selfService/scanCeremonySound.js";
import { useReadingSession, DEFAULT_CONFIRM_MS } from "./useReadingSession.js";
import { readingLog } from "./readingLog.js";
import { bookCover, bookInfo } from "./bookCovers.js";
import ReadingPips, { MAX_PIPS } from "./ReadingPips.jsx";
import StreakWall from "./StreakWall.jsx";
import { useMediaClockState } from "../../../../../__capabilities/playback/browser/player-support/useMediaClock.js";
// SIDE-EFFECT IMPORT, AND IT IS LOAD-BEARING. `SurroundHost` is what imports
// `Surround/builtins.js`; `SurroundFrame` imports no registrations at all, so a
// direct mount must bring its own or every region resolves null and warns
// `surround.module.missing`. `Surround/builtins.js` is deliberately NOT imported
// — the definition below names only the reading module, and pulling the
// concert-hall chrome into a school bundle for nothing is the dependency this
// feature keeps out.
import "./surround/registerReadingSurround.js";
// The frame is neutral; this screen wears the concert-hall look its modules are
// drawn against (mahogany band, programme ink), so it names the `classical`
// theme and loads its stylesheet. That is a stylesheet, not the classical
// modules — `Surround/builtins.js` stays out of the school bundle.
import { CLASSICAL_SURROUND_THEME } from "../../../../media/media/browser/surround-classical.mjs";
import getLogger from "../../../../../frontend/src/lib/logging/Logger.js";
import "./ReadingSessionScreen.scss";

/**
 * The audible half of each acknowledgement, on the same synthesized oscillator
 * the scan ceremony uses (no asset to fail to fetch, routed through the screen
 * framework's software volume master). It NEVER throws and it is never the only
 * acknowledgement — everything it says is also on the screen.
 *
 * UNVERIFIED ON THIS DEVICE. Book taps already start audible playback on this TV
 * with no user gesture, so there is no autoplay gate for the CONTENT — but
 * whether a short programmatic tone behaves like the Player's media element on
 * this WebView is a separate claim, and it has not been checked on the hardware.
 * `playScanCeremonyTone` logs its own failure, so the log store will answer it.
 */
function cueTone(tone) {
  playScanCeremonyTone(tone);
}

/**
 * The reading session's surround definition, INLINE. There is no content
 * sidecar to resolve it from: a reading session's chrome comes from its
 * SESSION — who scanned in, what they owe today — which is why this is a direct
 * `SurroundFrame` mount and not a `SurroundHost` one. See
 * `surround/registerReadingSurround.js` for the full argument.
 *
 * A LEFT RAIL, always up. `side` and `width` are read off the first `right`
 * entry and belong to the rail as a whole (`SurroundFrame.jsx`). Left because
 * this is attribution — the thing you check first, and the side a reader's eye
 * starts on. Always up because the rail's whole job is to keep saying, for the
 * length of the story, that this one counts; a banner that fades is a banner
 * that was decoration.
 */
const READING_SURROUND_DEFINITION = Object.freeze({
  theme: CLASSICAL_SURROUND_THEME,
  regions: { right: { module: 'reading-credit', side: 'left', width: '18%' } },
});

/**
 * The smallest thing that can carry live state across the overlay boundary.
 *
 * `showOverlay` captures props ONCE and never hands them back, so the rail
 * cannot learn a new progress count through props — and re-calling
 * `showOverlay` to deliver one would remount the Player and restart the story.
 * Deliberately not a context either: the overlay renders outside this
 * component's tree.
 *
 * `set` always notifies — the widget only calls it with a freshly derived
 * snapshot, and an equality check here would duplicate the `useMemo` that
 * produced it. Copied in shape from `MediaLessonScreen`'s `createLessonStore`,
 * which solved this exact problem first.
 */
function createReadingStore(initial) {
  let snapshot = initial;
  const subscribers = new Set();
  return {
    get: () => snapshot,
    set: (next) => { snapshot = next; subscribers.forEach((fn) => fn()); },
    subscribe: (fn) => { subscribers.add(fn); return () => subscribers.delete(fn); },
  };
}

/** What the rail knows before the widget has published anything. */
const EMPTY_READING = Object.freeze({
  learnerId: null, learnerName: null, subject: null,
  title: null, image: null, contentId: null,
  count: null, target: null, progressLabel: null,
  // A book waiting on deck, and whose it is: `{ title, image, learnerId, learnerName }`.
  onDeck: null,
});

/**
 * What sits in the overlay slot: the surround frame, and the Player inside it.
 *
 * Every prop is STABLE for the life of the story — they are captured once by
 * `showOverlay` and never handed back. Everything that moves arrives through
 * `store`.
 *
 * TWO OBLIGATIONS A DIRECT MOUNT INHERITS, both supplied by `SurroundStage`
 * under the host and by nobody here:
 *
 *   1. THE CLOCK. `SurroundFrame` samples nothing; it takes position/duration/
 *      playing/seeking as props. So this runs `useMediaClockState` itself.
 *   2. THE REGISTRATIONS — see the side-effect import at the top of this file.
 *   3. FLEET VISIBILITY. `ScreenPlayer` registers its Player with the screen's
 *      playback registry; a direct mount must do it itself, or the screen's
 *      state publisher reports the TV idle for the whole story and /media
 *      fleet never shows it.
 *
 * @param {{get: Function, subscribe: Function}} props.store live session state.
 * @param {object} props.play the Player's `play` object — ONE object, built once
 *   per story. An inline literal here is the identity-churn shape that once
 *   opened 495 Plex transcode sessions.
 */
export function ReadingStage({ store, play, getMediaEl, onMediaRef, onPlaybackCompleted, clear, logger = null }) {
  const reading = useSyncExternalStore(store.subscribe, store.get);
  // An ADOPTED story hands in an array of tracks, which has no `contentId`;
  // the book id the store carries keeps the clock's log lines correlated.
  const contentId = play?.contentId ?? reading?.contentId ?? null;
  const log = useMemo(
    () => logger ?? getLogger().child({ app: 'school', component: 'reading-stage' }),
    [logger],
  );
  const playerRef = useRef(null);
  usePlayerSessionBinding(() => playerRef.current);

  const { position, duration, playing, seeking } = useMediaClockState({
    getMediaEl, contentId, logger: log,
  });

  // Memoized on the moving parts only, so a 10 Hz clock tick never churns the
  // object the module memoizes against.
  const data = useMemo(
    () => ({ id: 'reading-session', definition: READING_SURROUND_DEFINITION, reading }),
    [reading],
  );

  return (
    <SchoolSurfaceProvider surfaceId="reading" density="touch"><SurroundFrame
      active
      data={data}
      contentId={contentId}
      position={position}
      duration={duration}
      playing={playing}
      seeking={seeking}
      logger={log}
    >
      <Player
        ref={playerRef}
        play={play}
        onMediaRef={onMediaRef}
        onPlaybackCompleted={onPlaybackCompleted}
        clear={clear}
        /* THE FRAME OWNS THE CHROME. `SurroundHost` clones this prop onto the
           Player it wraps for every enriched item; a DIRECT `SurroundFrame`
           mount (see the header) has no host to do it, so the reading session
           was the one surrounded surface still drawing the Player's own
           progress bar, poster and title UNDER a rail that already says all
           three. It has to be passed here, not inferred: nothing inside Player
           can see that it is inside a frame. */
        forceShader="focused"
      />
    </SurroundFrame></SchoolSurfaceProvider>
  );
}

ReadingStage.propTypes = {
  store: PropTypes.object.isRequired,
  play: PropTypes.object.isRequired,
  getMediaEl: PropTypes.func.isRequired,
  onMediaRef: PropTypes.func.isRequired,
  onPlaybackCompleted: PropTypes.func.isRequired,
  clear: PropTypes.func.isRequired,
  logger: PropTypes.object,
};

export function recentDayLabel(studyDay, currentStudyDay) {
  if (!studyDay) return '';
  if (studyDay === currentStudyDay) return 'Today';
  const current = Date.parse(`${currentStudyDay}T00:00:00Z`);
  const day = Date.parse(`${studyDay}T00:00:00Z`);
  if (Number.isFinite(current) && current - day === 86_400_000) return 'Yesterday';
  if (!Number.isFinite(day)) return studyDay;
  // FORMATTED IN UTC, BECAUSE IT WAS PARSED IN UTC. A study day is a calendar
  // date, not an instant; handing `new Date(utcMidnight)` to a local-time
  // formatter shifts it a day backwards anywhere west of Greenwich, which put
  // Wednesday's two books under a heading that read TUE — while the streak
  // wall six inches below had them on the right day.
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' }).format(new Date(day));
}

/**
 * One book on the Recent shelf: its cover, its title, and when it was read.
 *
 * The cover is the point. A child who cannot read picks a book off a shelf by
 * its picture, and this row of text-only titles was asking them to do the one
 * thing they cannot do — while the household already had every cover on file.
 *
 * The cover arrives asynchronously and the card must not move when it does, so
 * the frame holds a fixed book-shaped box from the first paint and the spine
 * placeholder occupies it until the image lands. A shelf that reflows under a
 * child's finger is worse than one that is briefly plain.
 */
function RecentBook({ read }) {
  const [cover, setCover] = useState(null);
  const contentId = read?.contentId ?? null;

  useEffect(() => {
    if (!contentId) return undefined;
    let live = true;
    bookCover(contentId).then((url) => { if (live && url) setCover(url); });
    return () => { live = false; };
  }, [contentId]);

  return (
    <li className="reading-session__recent-card" data-testid="reading-recent-card">
      <div className="reading-session__recent-cover">
        {cover
          ? <img src={cover} alt="" loading="lazy" />
          /* No alt text and aria-hidden: the title below already names the
             book, so an alt here would make a screen reader say it twice. */
          : <div className="reading-session__recent-spine" aria-hidden="true" />}
        {/* THE REPEATS, ON THE COVER THEY BELONG TO. A book read three times
            that day is one cover wearing a 3 — the count and the day it counts
            for are now the same object, which is what the old shelf could not
            say (its date and its count came from different scopes). */}
        {read.times > 1
          ? <span className="reading-session__recent-times" data-testid="reading-recent-times">{read.times}</span>
          : null}
      </div>
      <span className="reading-session__recent-title">{read.title}</span>
    </li>
  );
}

/**
 * WHERE THE NEXT BOOK GOES — and the whole reason this screen has an answer.
 *
 * The panel is a VIEW: no touch, no cursor, no focus. A child answers "what do
 * you want to read today?" by scanning a book, so the answer on screen has to
 * be a place, not a control. This is a book-shaped gap in the shelf, recessed
 * and lit from behind — never a bordered tile, never a lift on hover, nothing
 * that has ever been pressed.
 *
 * ONE slot per story still owed, and only the FIRST of them breathes: the same
 * "this is the one you are filling next" the pips drew with their live ring.
 *
 * THE LIVE SLOT ALSO CARRIES THE CLOCK. The backend closes an untouched session
 * after `idleTimeoutMs`, and on 2026-09-11 it did so 1.18 seconds before a
 * child's book card arrived — the story played and nothing was credited, with
 * no sign anywhere on this screen that anything had been counting. The picking
 * view has a countdown bar and the winding-down view has one; the single view
 * where the timeout actually costs a read showed nothing.
 *
 * So the slot's own light runs down with the window. On a panel nobody touches
 * that is the honest place for it: a child sees the light going out without
 * reading a word, and there is no second widget to explain.
 *
 * IT IS A PICTURE OF THE BACKEND'S CLOCK AND NEVER THE CLOCK ITSELF. The
 * server's idle sweep is authoritative — it alone decides when a session ends,
 * off `lastActivityAt`, which every tap moves. This CSS only depicts it, and it
 * cannot see a tap that reset the window. If the two ever disagree the sweep
 * wins; nothing here may be read back as "how long is left".
 *
 * A slot with no published window gets neither the property nor the class: a
 * screen that cannot know the window must not draw a confident clock.
 */
function EmptySlot({ live, idleTimeoutMs = null }) {
  const timed = live && Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0;
  return (
    <li
      className={`reading-session__recent-card reading-session__slot${live ? ' reading-session__slot--live' : ''}${timed ? ' reading-session__slot--timed' : ''}`}
      data-testid="reading-slot"
      style={timed ? { '--slot-idle-ms': idleTimeoutMs } : undefined}
    >
      <div className="reading-session__recent-cover reading-session__slot-well" aria-hidden="true" />
      {live && <span className="reading-session__slot-icon" aria-hidden="true"><Icon name="barcode" /></span>}
      <span className="reading-session__recent-title">{live ? 'Next story' : null}</span>
    </li>
  );
}

/**
 * One day's shelf: the label, then that day's books.
 *
 * THE DAY IS THE PARTITION. The shelf used to be a flat list deduped across a
 * whole week, so a story read on three days appeared once, wearing the newest
 * date and a `x3` that counted the other two days it no longer showed.
 */
function RecentDay({ group, studyDay, slots = 0, idleTimeoutMs = null }) {
  const books = (group?.books ?? []).filter((b) => b?.title);
  if (books.length === 0 && slots === 0) return null;
  return (
    <section className="reading-session__recent-day-group" data-testid="reading-recent-day"
      data-today={group.studyDay === studyDay ? 'true' : undefined}>
      <h2 className="reading-session__recent-day">{recentDayLabel(group.studyDay, studyDay) || 'Today'}</h2>
      <ul className="reading-session__recent-list" data-count={books.length + slots}>
        {slots > 0 && <EmptySlot live idleTimeoutMs={idleTimeoutMs} />}
        {books.map((read, index) => (
          <RecentBook key={`${read.contentId ?? read.title ?? 'book'}-${index}`} read={read} />
        ))}
        {Array.from({ length: Math.max(0, slots - 1) }, (_, i) => (
          <EmptySlot key={`slot-${i + 1}`} live={false} />
        ))}
      </ul>
    </section>
  );
}

/**
 * The shelf: today, then the days behind it.
 *
 * TODAY IS ALWAYS DRAWN, even empty — it is the only column the child can act
 * on, and it used to vanish on the exact day it mattered (`RecentDay` returned
 * null at zero books), leaving a past day sitting where the eye lands first.
 *
 * The slot count comes from the obligation, which is known before a single
 * cover has loaded — so the shelf's geometry is settled at first paint and
 * covers landing one by one never move it.
 */
function Recent({ days, studyDay, target = null, count = 0, idleTimeoutMs = null }) {
  const groups = (Array.isArray(days) ? days : [])
    .filter((g) => Array.isArray(g?.books) && g.books.some((b) => b?.title));
  const todayGroup = groups.find((g) => g.studyDay === studyDay) ?? { studyDay, books: [] };
  const past = groups.filter((g) => g.studyDay !== studyDay);
  const owed = Number.isFinite(target) ? target : 0;
  const done = Number.isFinite(count) ? count : 0;
  const slots = Math.max(0, owed - done);
  // THIS EARLY RETURN IS ALSO WHAT RE-ARMS THE SLOT'S IDLE FADE, which is not
  // obvious and is easy to break by being helpful. Every `session-open` clears
  // the summary before refetching it, so the shelf unmounts here and comes back
  // as fresh elements — and a CSS animation only restarts on a new element. Make
  // this survive a null summary (keeping the shelf mounted through a reload) and
  // the fade silently stops restarting: the next child inherits the last one's
  // spent light. If that changes, key the slot on the session instead.
  if (slots === 0 && groups.length === 0) return null;
  return (
    <section className="reading-session__recent" data-testid="reading-recent" aria-label="Recent stories">
      <div className="reading-session__recent-days">
        <RecentDay group={todayGroup} studyDay={studyDay} slots={slots} idleTimeoutMs={idleTimeoutMs} />
        {past.map((group) => (
          <RecentDay key={group.studyDay} group={group} studyDay={studyDay} />
        ))}
      </div>
    </section>
  );
}

/** `2026-09-09T21:06:33Z` -> `2:06`. The clock time, never a duration. */
export function clockTime(iso) {
  const at = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(at)) return null;
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', hour12: true })
    .format(new Date(at)).replace(/\s*[AP]M$/i, '');
}

/**
 * One book on the day's receipt: its cover, and when it finished.
 *
 * CLOCK TIME, NOT DURATION. "18 min" turns a book into a quantity and invites
 * exactly the comparison this session refuses — the obligation is a count of
 * books, never of minutes, and a child who meets it by re-reading one short
 * story has met it. The clock time teaches something instead, and it is the
 * same number the rail was showing while the book played.
 */
function DoneBook({ book }) {
  const [cover, setCover] = useState(null);
  const contentId = book?.contentId ?? null;

  useEffect(() => {
    if (!contentId) return undefined;
    let live = true;
    bookCover(contentId).then((url) => { if (live && url) setCover(url); });
    return () => { live = false; };
  }, [contentId]);

  // Newest first, capped: a favourite read five times should say so without
  // becoming a column of numbers.
  const times = (Array.isArray(book?.at) ? book.at : []).map(clockTime).filter(Boolean).slice(0, 3);
  const details = book?.times > times.length ? [...times, `${book.times} reads`] : times;

  return (
    <li className="reading-session__done-book" data-testid="reading-done-book">
      <div className="reading-session__done-cover">
        {cover ? <img src={cover} alt="" /> : <div className="reading-session__recent-spine" aria-hidden="true" />}
      </div>
      <span className="reading-session__done-title">{book.title}</span>
      {details.length > 0 && <span className="reading-session__done-times">{details.join(' · ')}</span>}
    </li>
  );
}

/** Exported for its own tests: the ceremony is driven by a playback callback,
 *  not by a socket event, so a screen-level test cannot reach it. */
export function Ceremony({ tier, name, learner, pick, summary }) {
  const day = tier === 'day';
  const aboveGoal = day && summary?.target > 0 && summary.count > summary.target;
  const goalLabel = aboveGoal
    ? `${summary.count} stories today · ${summary.count - summary.target} above goal`
    : summary?.progressLabel;
  const todaysBooks = day
    ? ((summary?.recentDays ?? []).find((g) => g.studyDay === summary?.studyDay)?.books ?? [])
    : [];

  return (
    <div
      className={`reading-session__ceremony reading-session__ceremony--${tier}`}
      data-testid={day ? 'reading-celebrate' : 'reading-book-done'}
      data-tier={tier}
    >
      <header className="reading-session__completion">
        {day && (name || learner?.id) && (
          <div className="reading-session__who">
            <ProfileAvatar id={learner?.id} name={name || learner?.id} size={256} />
          </div>
        )}
        {!day && pick?.image && <img className="reading-session__book-done-cover" src={pick.image} alt="" />}
        <div className="reading-session__completion-copy">
          {name && <p className="reading-session__completion-name">{name}</p>}
          <h1 className="reading-session__book-done-headline">
            {day ? 'Today’s reading goal is complete' : 'Story finished'}
          </h1>
          {!day && pick?.title && <p className="reading-session__completion-title">{pick.title}</p>}
          {goalLabel && summary.target >= 1 && summary.target <= MAX_PIPS && (
            <p className="reading-session__hint" aria-hidden="true">{goalLabel}</p>
          )}
          <ReadingPips
            count={summary?.count}
            target={summary?.target}
            label={goalLabel}
            className="reading-session__pips"
            testId={day ? 'reading-celebrate-count' : 'reading-book-done-count'}
          />
        </div>
      </header>

      {day && todaysBooks.length > 0 ? (
        <section className="reading-session__completed-books" aria-label="Today’s stories">
          <h2>Today’s stories</h2>
          <ul className="reading-session__done-books" data-testid="reading-done-books">
            {todaysBooks.map((book, index) => (
              <DoneBook key={`${book.contentId ?? book.title ?? 'book'}-${index}`} book={book} />
            ))}
          </ul>
        </section>
      ) : null}

      {/* J7, and ONLY here. A streak wall is for lingering over: eight states
          encoded as colour with no key, and a month to read them across. The
          waiting screen is the one screen nobody should linger on — it asks a
          question and wants an answer — so the wall moved to the close, which
          is the moment there is nothing left to do but look. It is also the
          only moment a child sees today's square turn green. */}
      {day && summary?.streak?.length > 0 && (
        <div className="reading-session__streak-section">
          <h2>Stories per day</h2>
          <StreakWall days={summary.streak} studyDay={summary.studyDay} className="reading-session__streak" />
        </div>
      )}
    </div>
  );
}

/**
 * One book a refusal suggests instead. Same `/info` lookup and the same
 * fixed-box-then-image behaviour as the Recent shelf, so the card does not
 * jump when the cover lands.
 *
 * THE TITLE IS PLEX'S once it arrives. The server only knows a never-read
 * book by its sticker's hand-typed note ("Eyes shuts"); the lookup that brings
 * the cover brings the real title in the same response, so it replaces the
 * note. The note shows until then, and stays if Plex has no title.
 */
function SuggestedBook({ book }) {
  const [info, setInfo] = useState({ cover: null, title: null });
  const contentId = book?.contentId ?? null;

  useEffect(() => {
    if (!contentId) return undefined;
    let live = true;
    bookInfo(contentId).then((next) => { if (live) setInfo(next); });
    return () => { live = false; };
  }, [contentId]);

  const title = info.title ?? book.title ?? null;
  return (
    <li className="reading-session__suggestion" data-testid="reading-suggestion">
      <div className="reading-session__suggestion-cover">
        {info.cover
          ? <img src={info.cover} alt="" />
          : <div className="reading-session__recent-spine" aria-hidden="true" />}
      </div>
      {title ? <span className="reading-session__suggestion-title">{title}</span> : null}
    </li>
  );
}

/**
 * `compact` is the idle frame: a refusal drawn over content that is still
 * playing (the D12 adoption path), where a row of 24vh covers would bury the
 * story the child is watching.
 */
function Notice({ notice, compact = false, learnerName = null, primary = false }) {
  if (!notice) return null;
  const suggestions = Array.isArray(notice.suggestions) ? notice.suggestions : [];
  const Heading = primary ? 'h1' : 'h2';
  return (
    <div className={`reading-session__notice reading-session__notice--${notice.tone}`} data-testid="reading-notice">
      {learnerName && <p className="reading-session__completion-name">{learnerName}</p>}
      <div className="reading-session__notice-copy" role="status">
        <Heading>{notice.title}</Heading>
        {suggestions.length > 0
          ? <p>{compact ? 'Tap one of these cards on the reader.' : 'Tap one of these book cards on the reader.'}</p>
          : notice.detail && <p>{notice.detail}</p>}
      </div>
      {/* A refused book offers the ones that WOULD be read — as covers, because
          the child choosing cannot read the titles. */}
      {suggestions.length ? (
        <ul
          className={`reading-session__suggestions${compact ? ' reading-session__suggestions--compact' : ''}`}
          data-testid="reading-suggestions"
          aria-label="Try one of these"
        >
          {suggestions.map((book) => <SuggestedBook key={book.contentId} book={book} />)}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * @param {object} props
 * @param {string} [props.location] - the reader whose topic this screen listens
 *   to. Comes off the screen's own widget config (`living-room.yml`).
 * @param {number} [props.confirmMs] - the change-your-mind window.
 */
export function ReadingSessionScreen({ location = 'livingroom', confirmMs = DEFAULT_CONFIRM_MS } = {}) {
  const { showOverlay, dismissOverlay, hasOverlay } = useScreenOverlay();
  // The hook needs `onPlay`; `onPlay` needs the hook's callbacks. A ref breaks
  // the cycle without making either of them re-created on every render.
  const handlers = useRef({});
  const mediaRef = useRef(null);
  const sessionSource = useSessionSourceContext();
  // An ADOPTED story resumes where it was. The Player's media controller will
  // not apply a start offset to short audio (and resets one near the end), so
  // the stage seeks its own element on the first frame — once.
  const pendingSeekRef = useRef(null);
  // STABLE identities, delegating to whatever `handlers` holds this render.
  // Listeners rebuilt per render could never be removed again — the element
  // outlives several renders, and `removeEventListener` matches by reference.
  const listeners = useRef({
    playing: (event) => {
      const seekTo = pendingSeekRef.current;
      if (seekTo != null) {
        pendingSeekRef.current = null;
        const el = event?.currentTarget;
        let applied = false;
        try { if (el) { el.currentTime = seekTo; applied = true; } } catch { /* a refused seek plays from where it is */ }
        readingLog.playback('adoption-seek', { positionSec: seekTo, applied });
      }
      handlers.current.notePlaybackStarted?.();
    },
    timeupdate: (event) => handlers.current.notePlaybackProgress?.(event.currentTarget),
  });

  // LOGGED because these listeners witness playback starting and sampled
  // progress. Completion no longer depends on their attachment: Player owns
  // natural-end semantics and calls the callback below before advance/clear.
  // `reason` distinguishes an ordinary swap from a teardown.
  const detachMedia = useCallback((reason = 'swap') => {
    const el = mediaRef.current;
    if (!el) return;
    el.removeEventListener('playing', listeners.current.playing);
    el.removeEventListener('timeupdate', listeners.current.timeupdate);
    mediaRef.current = null;
    readingLog.playback('media-detached', { reason });
  }, []);

  const attachMedia = useCallback((el) => {
    if (!el || el === mediaRef.current) return;
    detachMedia();
    mediaRef.current = el;
    el.addEventListener('playing', listeners.current.playing);
    el.addEventListener('timeupdate', listeners.current.timeupdate);
    readingLog.playback('media-attached', { tag: el.tagName?.toLowerCase?.() ?? null });
  }, [detachMedia]);

  // Live state for the rail, and the pick's own view of it. `readingSnapshotRef`
  // is what `onPlay` can see at commit time — `onPlay` is a stable callback and
  // must not close over session state that moves.
  const storeRef = useRef(null);
  if (storeRef.current === null) storeRef.current = createReadingStore(EMPTY_READING);
  const readingSnapshotRef = useRef(EMPTY_READING);

  const onPlay = useCallback((committed) => {
    // Dismiss first, and claim `high` priority: `showOverlay` REFUSES to
    // replace a mounted fullscreen overlay at default priority, so a lingering
    // art screensaver would otherwise swallow the book the child just picked —
    // the same order `ScreenActionHandler.handleMediaPlay` uses for a book
    // tapped with no session open.
    dismissOverlay();
    // The rail's first snapshot, from what the pick already knows. It is
    // published BEFORE the overlay mounts so the rail never paints a frame
    // without a face on it — the summary numbers arrive with the same object.
    storeRef.current.set({
      ...EMPTY_READING,
      ...readingSnapshotRef.current,
      contentId: committed.contentId,
      title: committed.title ?? readingSnapshotRef.current.title ?? null,
      image: committed.image ?? readingSnapshotRef.current.image ?? null,
    });
    pendingSeekRef.current = committed.adopted && Number.isFinite(committed.positionSec) && committed.positionSec > 1
      ? committed.positionSec
      : null;
    showOverlay(ReadingStage, {
      store: storeRef.current,
      // ONE object per story. Rebuilding it inline on a re-render is the
      // identity-churn shape that once opened 495 Plex transcode sessions.
      // An ADOPTION hands in the book's queue from the playing track onward
      // (an array — the Player maps array items directly, no queue fetch); a
      // pick hands in the book id.
      play: committed.play ?? { contentId: committed.contentId },
      getMediaEl: () => mediaRef.current,
      onMediaRef: attachMedia,
      onPlaybackCompleted: () => handlers.current.notePlaybackCompleted?.(),
      clear: () => {
        // The Player is done for SOME reason — end of content, a load failure,
        // a bail, a queue running out. Logged on arrival because `clear` and
        // Player's semantic completion callback are the two terminal signals, and
        // on 2026-08-28 NEITHER of them fired: without a line here there is no
        // way to tell "clear never came" from "clear came and did nothing".
        // NOT named `ended` — an earlier version was, and it measured the wrong
        // thing entirely: nothing detaches the media before `clear` on a normal
        // completed story, so it read `false` after a full playthrough and would
        // have pointed the next investigation away from the truth. This says
        // only what it can see — whether the element was already let go.
        readingLog.playback('player-cleared', { mediaAlreadyDetached: mediaRef.current === null });
        detachMedia('player-cleared');
        dismissOverlay();
        handlers.current.notePlaybackDismissed?.();
      },
    }, { chrome: 'media', priority: 'high' });
  }, [attachMedia, detachMedia, dismissOverlay, showOverlay]);

  const resolveAdoption = useCallback((bookContentId) => resolveAdoptablePlayback({
    capture: sessionSource?.capture?.() ?? null,
    bookContentId,
    fetchQueue: (cid) => DaylightAPI(`api/v1/queue/${encodeURIComponent(cid)}`),
  }), [sessionSource]);

  const session = useReadingSession({
    location, confirmMs, onPlay, onCue: cueTone,
    presentationObscured: hasOverlay,
    resolveAdoption,
  });

  // Rebound every render so the media listeners and Player completion callback
  // always call the freshest closures.
  handlers.current.notePlaybackDismissed = session.notePlaybackDismissed;
  handlers.current.notePlaybackStarted = session.notePlaybackStarted;
  handlers.current.notePlaybackCompleted = session.notePlaybackCompleted;
  handlers.current.notePlaybackProgress = session.notePlaybackProgress;

  // THE RAIL'S FEED. Everything the rail shows lives in session state that moves
  // AFTER `showOverlay` captured its props, so it can only reach the overlay
  // through the store. Derived here (one place) and published on change.
  //
  // The summary is refetched on completion, so the pips tick over WITHOUT the
  // story restarting — which is the whole reason the store exists rather than a
  // second `showOverlay`.
  // Who is at the reader, on the living room's fleet heartbeat
  // (snapshot.audience) — while a session is open, story playing or not.
  useDeviceAudience(readingAudience({ learner: session.learner, pick: session.pick }));

  const readingSnapshot = useMemo(() => ({
    // THE CHILD CREDITED, not the child at the reader: a story queued for a
    // sibling plays under that sibling's face. The two are the same child
    // for every story except one that was re-scoped while it waited.
    learnerId: session.pick?.learner?.id ?? session.learner?.id ?? null,
    learnerName: session.pick?.learner?.name ?? (session.pick?.learner?.id && session.pick.learner.id !== session.learner?.id ? null : session.learner?.name ?? null),
    subject: session.summary?.subject ?? null,
    title: session.pick?.title ?? null,
    image: session.pick?.image ?? null,
    contentId: session.pick?.contentId ?? null,
    count: session.summary?.count ?? null,
    target: session.summary?.target ?? null,
    progressLabel: session.summary?.progressLabel ?? null,
    onDeck: session.onDeck ? {
      title: session.onDeck.title ?? null, image: session.onDeck.image ?? null,
      learnerId: session.onDeck.learnerId ?? null, learnerName: session.onDeck.learnerName ?? null,
    } : null,
  }), [session.learner, session.summary, session.pick, session.onDeck]);

  readingSnapshotRef.current = readingSnapshot;
  useEffect(() => {
    // Only while a story is up: outside that window nothing is reading the
    // store, and writing to it would notify subscribers that do not exist.
    if (session.view !== 'playing') return;
    storeRef.current.set({ ...storeRef.current.get(), ...readingSnapshot });
  }, [readingSnapshot, session.view]);

  // Named, so an unmount mid-story is distinguishable in the log store from an
  // ordinary element swap. A widget that unmounts while a story is playing has
  // silently thrown away the completion, and that is worth being able to see.
  useEffect(() => () => detachMedia('unmount'), [detachMedia]);

  // The living-room screen runs the ArtMode screensaver with `showOnLoad`, and
  // a screensaver is a FULLSCREEN OVERLAY — it suppresses itself for active
  // content and for a mounted overlay, and a reading session is neither. This
  // widget renders into the layout underneath it, so without this the child
  // taps their card and keeps looking at a framed painting.
  //
  // Once, on the way OUT of `idle`. Not per event: the overlay slot is shared,
  // and a widget that dismissed on every payload would fight anything a later
  // screen legitimately mounts mid-session.
  const wasIdle = useRef(true);
  useEffect(() => {
    // An ADOPTION jumps straight from idle to playing, and `onPlay` has
    // already dismissed what was there and mounted the stage. Dismissing now
    // would take down the story the child just claimed.
    if (session.view !== 'idle' && session.view !== 'playing' && wasIdle.current) {
      dismissOverlay();
      readingLog.screen('screensaver-cleared', { view: session.view });
    }
    wasIdle.current = session.view === 'idle';
  }, [session.view, dismissOverlay]);

  // The reading widget deliberately renders nothing while Player owns the
  // screen, so an inline refusal would be invisible in the exact mid-story
  // case it exists for. Toast mode stacks above Player without replacing or
  // pausing it; `hasOverlay` intentionally excludes toasts.
  useEffect(() => {
    if (session.view !== 'playing' || !session.notice) return;
    showOverlay(Notice, { notice: session.notice }, { mode: 'toast', timeout: 7000 });
  }, [session.notice, session.view, showOverlay]);

  return <ReadingSessionView session={session} />;
}

// UI shared by the live widget and the screen layout fixture. Playback
// attaches through the screen overlay while the interstitial is absent.
export function ReadingSessionView({ session }) {
  const { view, learner, summary, pick, notice, idleTimeoutMs, confirmRemainingMs, confirmTotalMs,
    windDownSeconds, windDownTotalSeconds, windDownFailed } = session;
  if (view === 'playing' || (view === 'idle' && !notice)) return null;

  const name = learner?.name || null;
  const seconds = Number.isFinite(confirmRemainingMs) ? Math.ceil(Math.max(0, confirmRemainingMs) / 1000) : null;
  const remaining = Number.isFinite(confirmRemainingMs) && confirmTotalMs > 0
    ? Math.min(1, Math.max(0, confirmRemainingMs / confirmTotalMs))
    : 1;
  const startLabel = seconds > 0
    ? `Starts in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`
    : 'Starting your story…';

  return (
    <div className={`reading-session-layer${view === 'idle' ? ' reading-session-layer--notice' : ''}`}>
      <SchoolSurfaceProvider surfaceId="reading" density="touch">
        <div className={`reading-session reading-session--${view}`} data-testid="reading-session" data-view={view}
          data-notice={notice ? 'true' : undefined}>
          <SchoolActivityFrame layout="focus" className="reading-session__frame"
            contentLabel={view === 'open' && summary && !notice ? 'Reading session' : undefined}
            header={view === 'open' && !notice ? (
              <header className="reading-session__prompt" data-testid="reading-prompt">
                <div className="reading-session__who">
                  <ProfileAvatar id={learner?.id} name={name || learner?.id} size={256} />
                  {name && <p className="reading-session__name">{name}</p>}
                </div>
                <div className="reading-session__prompt-copy">
                  <h1 className="reading-session__ask">What do you want to read today?</h1>
                  <p className="reading-session__prompt-instruction">Tap a book card on the reader to start</p>
                </div>
              </header>
            ) : null}>
            <Notice notice={notice} compact={view === 'idle'} primary={view === 'open'}
              learnerName={view === 'open' ? name : undefined} />

            {view === 'picking' && pick && (
              <div className="reading-session__pick" data-testid="reading-pick">
                {pick.image && <div className="reading-session__cover">
                  <img src={pick.image} alt="" />
                </div>}
                <div className="reading-session__pick-details">
                  <h1 className="reading-session__title">{pick.title || 'Getting your book…'}</h1>
                  <div className="reading-session__pick-timing">
                    <p className="reading-session__start-label" role={seconds > 0 ? undefined : 'status'}>{startLabel}</p>
                    {seconds > 0 && (
                      <div
                        className="reading-session__countdown"
                        data-testid="reading-countdown"
                        role="progressbar"
                        aria-label="Time left before your story starts"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(remaining * 100)}
                        aria-valuetext={startLabel}
                      >
                        <div className="reading-session__countdown-fill" style={{ transform: `scaleX(${remaining})` }} />
                      </div>
                    )}
                  </div>
                  {seconds > 0 && <p className="reading-session__pick-instruction">To switch, tap another book card on the reader</p>}
                </div>
              </div>
            )}

            {view === 'open' && (
              <Recent
                days={summary?.recentDays} studyDay={summary?.studyDay}
                target={summary?.target} count={summary?.count}
                idleTimeoutMs={idleTimeoutMs}
              />
            )}

            {(view === 'book-done' || view === 'celebrating') && (
              <Ceremony tier={view === 'celebrating' ? 'day' : 'book'}
                name={name} learner={learner} pick={pick} summary={summary} />
            )}

            {view === 'winding-down' && (
              <div className="reading-session__completion reading-session__closing" data-testid="reading-winding-down">
                <div className="reading-session__who">
                  <ProfileAvatar id={learner?.id} name={name || learner?.id} size={256} />
                </div>
                <div className="reading-session__completion-copy">
                  {name && <p className="reading-session__completion-name">{name}</p>}
                  <h1 className="reading-session__ask">
                    {windDownFailed ? 'Reading time didn’t close'
                      : windDownSeconds === 0 ? 'Closing reading time…' : 'Tap a book card to keep reading'}
                  </h1>
                  {windDownFailed && <p className="reading-session__pick-instruction" role="status">Ask a grown-up for help.</p>}
                  {windDownSeconds > 0 && (
                    <div className="reading-session__pick-timing">
                      <p className="reading-session__closing-time">
                        Closes in {windDownSeconds} {windDownSeconds === 1 ? 'second' : 'seconds'}
                      </p>
                      {windDownTotalSeconds > 0 && (
                        <div className="reading-session__countdown" aria-hidden="true">
                          <div className="reading-session__countdown-fill"
                            style={{ transform: `scaleX(${windDownSeconds / windDownTotalSeconds})` }} />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {view === 'returning' && (
              <div className="reading-session__completion reading-session__closing" data-testid="reading-returning">
                <div className="reading-session__who">
                  <ProfileAvatar id={learner?.id} name={name || learner?.id} size={256} />
                </div>
                <div className="reading-session__completion-copy">
                  {name && <p className="reading-session__completion-name">{name}</p>}
                  <div role="status"><h1 className="reading-session__ask">Saving your reading…</h1></div>
                  {pick?.title && <p className="reading-session__completion-title">{pick.title}</p>}
                </div>
              </div>
            )}
          </SchoolActivityFrame>
        </div>
      </SchoolSurfaceProvider>
    </div>
  );
}

export default ReadingSessionScreen;
