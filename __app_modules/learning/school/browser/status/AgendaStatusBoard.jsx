import { SchoolButton } from '../portal/SchoolButton.jsx';
/**
 * AgendaStatusBoard — a read-only, at-a-glance board of every student's school
 * day: WHICH subjects are on the plan and which of them are done. The
 * per-assignment discs carry the subject wall's own icons, so a kid walking
 * past reads their day as pictures rather than as a bar chart. Extra completed
 * work owned by one assignment rides on that disc as a `+N` badge instead of
 * inflating the assigned day; one big number beside the pins says how many
 * are left (a check mark once none are).
 *
 * A CLEARED DAY IS A STATE, NOT A SENTENCE. When every disc is filled the card
 * itself goes green — the child should be able to see they are finished from
 * across the room, without reading anything. That is the whole reward this
 * board offers.
 *
 * IT DOES NOT MOVE, and that is a settled decision rather than an omission.
 * The cleared card has been a breathing glow (which reads as blinking, because
 * it changes brightness) and a dot crawl (which holds luminance but still
 * pulls the eye). Both were distracting for the same reason: a wall panel sits
 * in peripheral vision all day, and anything moving there asks for attention
 * it does not need. Colour alone carries it. Do not re-add motion here.
 *
 * RINGS ARE A SECOND, INDEPENDENT READ (2026-08-26). The discs say what school
 * work is planned and done; the ring count comes from the active
 * `fitness.weekly-rings` State Gate progress projection. The request is fired
 * alongside the per-learner plans and a failure costs the number, never the
 * card.
 *
 * The ring is STATIC here, for the same reason the cleared card is: nothing on
 * this panel moves. `RingIcon` spins only where motion is already the idiom —
 * inside the fitness app.
 *
 * FITNESS NOW SPEAKS TWICE, and deliberately (2026-09-09). The chip is the
 * week's cumulative ring count; the workout DISC is a plain yes-or-no about
 * today, sitting in the subject row with the school work. They answer
 * different questions from different places on the card. The disc is
 * supplemental in the same sense reading is — pushed after the counts, never
 * pending, never amber, absent entirely on a day nobody worked out — because
 * physical education is credited, never assigned. See `agendaStatusModel.js`.
 *
 * Deliberately NON-INTERACTIVE (kiosk spec wave 5): it renders on the locked
 * Portal beside the keypad as a reminder/preview only — codes and printed
 * agendas remain the only entry path, so the rows accept no taps and the
 * board must never block or delay the keypad. It reads the same models the
 * teacher console uses: the agenda dry-run preview (the plan) and the teacher
 * day digest (what's done). Exported for reuse by adult surfaces that may
 * mount a more interactive variant later.
 *
 * Two read-only doors are the exceptions: the two weeks open the term popup
 * (TermModal) and the coin cell opens that kid's bank screen through
 * `onOpenBank(learnerId)`, which the Portal wires to its economy-bank launch.
 * Neither starts tracked work. Without `onOpenBank` the cell is plain.
 * A third, beside the coins: the gem door opens the family's Gem Board
 * (`onOpenGems(learnerId)`, focused on that kid; spec
 * ops:docs/superpowers/specs/2026-11-04-achievement-gems-design.md). Given,
 * the gems leave the coin grid for their own button — a gem inside the bank
 * door would be a button inside a button — and it shows even at zero, so the
 * board is always one tap away.
 *
 * THE COIN CEREMONY (2026-10-21; ledger ruling 2026-11-09). When a child's
 * bank history gains MINTED EARNING entries (payouts and earn-rule mints, not
 * deposits, corrections, refunds, conversions or spends) that an earlier
 * network read did not hold, a short "+N" pop with their face and the new
 * silver total appears over the board pane (never the keypad) and the coin
 * cue plays (`useCoinCeremony`, `coinCeremonyModel.js`). It is the one moving
 * thing, and it is transient. The cards themselves still do not move.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useWebSocketSubscription } from "../../../../../frontend/src/hooks/useWebSocket.js";
import ProfileAvatar from "../../../../../frontend/src/lib/identity/ProfileAvatar.jsx";
import RingIcon from "../../../../../frontend/src/lib/icons/RingIcon.jsx";
import Icon from "../home/icons/Icon.jsx";
import { hasIcon } from "../home/icons/iconRegistry.js";
import { useSchoolApi } from '../runtime/useSchoolApi.js';
import { useSchoolInvalidation } from '../runtime/useSchoolInvalidation.js';
import { useSchoolRingGates } from './useSchoolRingGates.js';
import { schoolLog } from "../schoolLog.js";
import DayGrid from "../shared/dayGrid/DayGrid.jsx";
import { weekStart, addDays } from "../shared/dayGrid/dayGridModel.js";
import {
  dayOffTitle, dayStatus, makeupLines, summarize, ringProgressByLearner, triangleRows, earningsByLearner, figureInWeek,
  applyBoardChange, boardChangeFromSchoolEvent, boardChangeFromGateEvent, serverViewOf,
} from "./agendaStatusModel.js";
import CoinIcon from "../../../../../frontend/src/lib/icons/CoinIcon.jsx";
import { coinFigure } from "../../../../../frontend/src/lib/coins/coinFigure.js";
import RewardsChest from '../rewards/RewardsChest.jsx';
import GemIcon from "../../../../../frontend/src/lib/icons/GemIcon.jsx";
import { readBoardCache, writeBoardCache } from "./boardCache.js";
import TermModal from "./TermModal.jsx";
import CoinCeremony from "./CoinCeremony.jsx";
import { useCoinCeremony } from "./useCoinCeremony.js";
import { SCHOOL_REFRESH_EVENTS, DAY_SCOPED_EVENTS, COINS_CHANGED, GEMS_LOOK_EVENT, coalescer } from "./schoolRefreshEvents.js";

const REFRESH_MS = 5 * 60_000;
/**
 * A FAILED RE-READ IS TRIED AGAIN SOON (2026-11-30). A child finished his last
 * language sitting, the server marked the day complete, and the board's re-read
 * timed out on a starved backend (35 s transport timeout, reads taking minutes).
 * The card kept its old discs, which is right, but the next attempt was the
 * five-minute poll, which timed out too. A learner whose read failed is read
 * again on this backoff (the last step repeats until a read lands); any read
 * that lands resets it.
 */
export const REREAD_RETRY_MS = [15_000, 30_000, 60_000, 120_000];

/** A monotonic clock for event latency; `Date.now` where there is none. */
const clockMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? performance.now() : Date.now());

// The subject wall's own icon set, addressed by subject id (icons/MANIFEST.md:
// "filenames are the subject ids"), so the board and the wall say the same
// thing about `math` without a second mapping to keep in sync. An agenda can
// name a subject that is not one of the nine shelves — the planner's `other`
// bucket, a legacy id — and those get the school's own apple rather than a
// blank disc, because a segment with no mark reads as a rendering bug.
const FALLBACK_ICON = 'apple';
// Warned-about subjects, remembered for the life of the tab: this runs inside
// render on a board that repaints every five minutes forever, and a wall
// fixture must not turn one missing file into an endless log.
const warnedSubjects = new Set();
const warnedAssignmentIcons = new Set();
// A disc can name its ASSIGNMENT's icon (`segment.icon`, from the plan entry's
// `icon:` or a program default such as piano's `music`), so two arts discs can
// show a music note and a crayon instead of two palettes. The server cannot
// see this registry, so a name it does not know falls back to the shelf icon
// here, warned once per name.
function iconFor(subject, assignmentIcon = null) {
  if (assignmentIcon) {
    if (hasIcon(assignmentIcon)) return assignmentIcon;
    if (!warnedAssignmentIcons.has(assignmentIcon)) {
      warnedAssignmentIcons.add(assignmentIcon);
      schoolLog.surface('assignment-icon-missing', { icon: assignmentIcon, subject: subject ?? null });
    }
  }
  if (hasIcon(subject)) return subject;
  if (!warnedSubjects.has(subject)) {
    warnedSubjects.add(subject);
    schoolLog.surface('subject-icon-missing', { subject: subject ?? null });
  }
  return FALLBACK_ICON;
}

function labelForSegment(segment) {
  const state = segment.state === 'passed' ? 'done'
    : segment.state === 'needs-retry' ? 'try again'
      : segment.state === 'in-progress' ? 'in progress'
        : 'not done';
  // An unfinished elective is optional, never "not done" in the day's sense.
  const optional = segment.elective && segment.state !== 'passed' ? 'optional, ' : '';
  const extra = segment.extraCount > 0
    ? `, ${segment.extraCount} extra ${segment.extraCount === 1 ? 'item' : 'items'} completed`
    : '';
  const reading = segment.readingActivity;
  const fitness = segment.fitnessActivity;
  const counts = reading ? [
    [reading.bookCount, 'book', 'books'], [reading.finishedCount, 'finish', 'finishes'], [reading.progressCount, 'progress entry', 'progress entries'],
  ] : fitness ? [
    [fitness.rings, 'ring', 'rings'],
  ] : [];
  const activity = counts
    .filter(([count]) => Number.isInteger(count) && count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`).join(', ');
  return `${segment.label}: ${optional}${state}${extra}${activity ? `, ${activity}` : ''}`;
}

/**
 * The assignments as bowling pins: rows from `triangleRows`, filled in the
 * order `summarize` returns them — reading order, top row first — so the
 * subject a child sees first today is the one they saw first yesterday.
 * Each row is its own list; the disc is decorative and the NAME rides on the
 * icon (Icon's `label` gives it role="img"), which keeps the list semantics.
 */
/** Rows nest (hex, √3/2) only when they differ by ONE disc: a row two wider
 * puts its middle disc straight under the one above, so that pair stacks
 * at a full pitch. The sum of the pitch factors is what the height math
 * needs; each row carries its own so the CSS can place it. */
const HEX = 0.8660254;
function pitchFactors(rows) {
  return rows.map((width, i) => (i === 0 ? 0 : ((width - rows[i - 1]) % 2 === 1 ? HEX : 1)));
}

/**
 * The disc, as a DOOR — only where `onOpen` is given, which `SchoolApp` does
 * solely for a board mounted without a panel screen id (a grown-up's
 * browser). On the Portal every disc is the inert `<li>` it always was.
 */
function Disc({ segment, onOpen }) {
  const icon = <Icon name={iconFor(segment.subject, segment.icon)} label={labelForSegment(segment)} />;
  if (!onOpen) return icon;
  return (
    <SchoolButton variant="plain"
      type="button"
      className="school-status-board__pill-door"
      aria-label={`Open ${segment.label}`}
      onClick={() => onOpen(segment)}
    >
      {icon}
    </SchoolButton>
  );
}

function Pins({ segments, onOpen = null }) {
  const rows = triangleRows(segments.length);
  const factors = pitchFactors(rows);
  const stack = factors.reduce((sum, f) => sum + f, 0);
  let cursor = 0;
  // `--base` and `--stack` size the disc: the base row must fit the width and
  // the stack (disc + Σ pitch) must fit the height; the disc is whichever is
  // smaller, capped.
  return (
    <div className="school-status-board__pins" style={{ '--base': Math.max(...rows), '--stack': stack }}>
      {rows.map((width, r) => {
        const slice = segments.slice(cursor, cursor + width);
        cursor += width;
        return (
          <ul key={r} className="school-status-board__pills" style={{ '--pitch': factors[r] }}>
            {slice.map((segment, i) => (
              <li
                // Two sections can share a subject; the index keeps the key
                // unique without pretending order is meaningful.
                key={`${segment.unitId ?? segment.subject}-${r}-${i}`}
                className="school-status-board__pill"
                data-state={segment.state}
                // `data-done` kept alongside `data-state` for anything still
                // selecting on the boolean; the tri-state is the one to read.
                data-done={segment.state === 'passed' ? 'true' : 'false'}
                // Elective work: shown, never counted, so it must not look owed.
                data-elective={segment.elective ? 'true' : undefined}
              >
                <Disc segment={segment} onOpen={onOpen} />
                {segment.extraCount > 0 && (
                  <span className="school-status-board__extra" aria-hidden="true">
                    +{segment.extraCount}
                  </span>
                )}
              </li>
            ))}
          </ul>
        );
      })}
    </div>
  );
}

const WEEKDAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

/**
 * LAST WEEK AND THIS WEEK, a row each, from the same term rows as ever: on a
 * Monday morning this week is blank, and last week is what tells the story.
 * Today is outlined; days after it are outlines, not verdicts. Nothing while
 * the term is in flight; nothing at all without one.
 *
 * `anchor` is the day the board shows — a pinned `day` when there is one. The
 * term read is never pinned (its `today` is always the real today), so
 * anchoring on `term.today` drew the wrong fortnight for a pinned past day.
 */
function TwoWeeks({ term, anchor }) {
  if (!term?.today || !anchor) return null;
  const thisWeek = weekStart(anchor);
  const from = addDays(thisWeek, -7);
  const to = addDays(thisWeek, 6);
  const days = (term.days ?? []).filter((d) => d.studyDay >= from && d.studyDay <= to)
    .map((d) => ({
      studyDay: d.studyDay, state: d.state, reason: d.reason,
      label: d.dayOff && d.dayOff.tier !== 'normal' ? d.dayOff.label : null,
    }));
  return (
    <div className="school-status-board__two-weeks">
      <ol className="school-status-board__week-letters" aria-hidden="true">
        {WEEKDAY_LETTERS.map((letter, i) => <li key={i}>{letter}</li>)}
      </ol>
      <DayGrid
        days={days.length ? days : [{ studyDay: anchor, state: 'unknown' }]}
        orientation="weeks-as-rows"
        from={from}
        to={to}
        studyDay={anchor}
        className="school-status-board__grid school-status-board__grid--weeks"
        testId="board-days-grid"
        todayTestId="board-days-today"
        ariaLabel={`Last two weeks: ${days.filter((d) => d.state === 'met').length} days met`}
      />
    </div>
  );
}

/**
 * HOW MANY ARE LEFT, as one big number beside the pins — or, once the day is
 * finished, one big check mark. The number is the progress bar for a screen
 * reader ("2 of 7 done"); to the eye it is the across-the-room fact.
 */
/**
 * Lay the server's day verdict (GetLearnerDayCompletion, via the teacher day
 * digest's `dayCompletion`) over the board's own count. Discs stay the board's;
 * whether the day is DONE is the server's call, so this board can never say
 * "1 left" while the gate has unlocked games, or a check while work is owed.
 */
export function withServerVerdict(summary, dayCompletion) {
  const state = dayCompletion?.state;
  if (!summary || !state || state === 'indeterminate') return summary;
  return { ...summary, serverDone: state === 'complete' || state === 'no_work_today' };
}

function DayCount({ summary }) {
  if (!summary || summary.total <= 0) return null;
  // The server's verdict, when present, decides the check mark — the same
  // answer the agenda, term grid and day-complete gate give (one source).
  const finished = summary.serverDone ?? (summary.done >= summary.total);
  if (finished) {
    return (
      <span className="school-status-board__check" data-testid="board-day-done" role="img" aria-label="Done for the day">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </span>
    );
  }
  return (
    <span
      className="school-status-board__left"
      data-testid="board-day-count"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={summary.total}
      aria-valuenow={summary.done}
      aria-label={`${summary.done} of ${summary.total} done`}
    >
      {/* Server says work is owed though every disc reads green: never "0 left". */}
      {summary.serverDone === false ? Math.max(1, summary.total - summary.done) : summary.total - summary.done}
    </span>
  );
}

/**
 * A NAMED household day off ("Christmas break — no school"). An unnamed rest
 * day (a weekend) shows nothing (2026-11-21): the owner dropped "No school
 * today" and its "Scan your card for extra work" hint. Optional work needs no
 * signal; a child who wants it scans their card.
 */
function RestDayStatus({ title }) {
  return (
    <span className="school-status-board__status school-status-board__status--rest">{title}</span>
  );
}

/**
 * @param {object} props
 * @param {Array<{id: string, name: string}>} props.kids
 * @param {string} [props.day]
 * @param {((learnerId: string, segment: object) => void)|null} [props.onOpenSegment]
 *   THE BROWSER'S TESTING DOOR. Given, each disc becomes a button that hands
 *   its learner and subject back — `SchoolApp` then mints that subject's
 *   code and types it into the keypad path, so the tap is "the child typed
 *   the code" and nothing else. NEVER passed for a panel: the board on the
 *   Portal stays the read-only fixture the kiosk spec requires, and the
 *   decision lives in `SchoolApp` on `isPanelSurface(screenId)`, not in a
 *   flag this component could be handed by mistake.
 */
/**
 * THE COINS: silver (EARNED this week, from the earnings preview, big), gold
 * (lasting, smaller) and gems (only while some are held). This silver is
 * not the bank: the Portal's bank strip shows what is IN the bank (the ledger
 * balance, less anything spent), so the two may differ and each is named for
 * what it is. As a two-column grid — icon cell, number cell — so
 * the coins centre on one line and the numbers start at one edge, down every
 * card. ONE NUMBER PER COIN, no faded "+N" (2026-10-21): silver is what was
 * earned; gems are what is HELD this week, the contest gem included while its
 * holder leads (see `earningsByLearner`). No captions: the icon is the
 * label; the words are for a screen reader. Nothing until a read lands, and
 * nothing for a cached silver figure from another week.
 */
function Coins({ figure, gold, studyDay, hideGems = false }) {
  const week = figureInWeek(figure, studyDay);
  const hasGold = Number.isFinite(gold);
  if (!week && !hasGold) return null;
  const showGems = !hideGems && week && week.gems > 0;
  return (
    <div className="school-status-board__coin-grid">
      {week && (
        <>
          <CoinIcon className="school-status-board__coin-icon school-status-board__coin-icon--silver" metal="silver" />
          <span className="school-status-board__figure school-status-board__figure--silver" role="img" aria-label={`${week.silver} silver earned this week`}>
            {week.silver}
          </span>
        </>
      )}
      {hasGold && (
        <>
          <CoinIcon className="school-status-board__coin-icon school-status-board__coin-icon--gold" metal="gold" />
          <span className="school-status-board__figure school-status-board__figure--gold" role="img" aria-label={`${coinFigure(gold)} gold`}>{coinFigure(gold)}</span>
        </>
      )}
      {showGems && (
        <>
          <GemIcon className="school-status-board__coin-icon school-status-board__coin-icon--gem" />
          <span className="school-status-board__figure school-status-board__figure--gem" role="img" aria-label={`${week.gems} gem${week.gems === 1 ? '' : 's'} this week`}>
            {week.gems}
          </span>
        </>
      )}
    </div>
  );
}

/** The gem door: this week's gems (faint at zero) — opens the Gem Board. */
function GemDoor({ name, figure, studyDay, onOpen }) {
  const week = figureInWeek(figure, studyDay);
  const gems = week?.gems ?? 0;
  return (
    <SchoolButton variant="plain"
      type="button"
      className={`school-status-board__gems-door${gems > 0 ? '' : ' is-zero'}`}
      data-testid="board-gems-door"
      aria-label={`Gem board, ${name}: ${gems} gem${gems === 1 ? '' : 's'} this week`}
      onClick={onOpen}
    >
      <GemIcon className="school-status-board__coin-icon school-status-board__coin-icon--gem" />
      {gems > 0 && <span className="school-status-board__figure school-status-board__figure--gem">{gems}</span>}
    </SchoolButton>
  );
}

const coinDoorLabel = (name, week) => (week ? `${name}'s bank, ${week.silver} silver this week` : `${name}'s bank`);

// School passes onOpenRewards: identical chest doors replace the legacy
// coin/gem figures and public coin ceremony. Other consumers can retain the
// explicit onOpenBank/onOpenGems controls described above.
const NO_KIDS = Object.freeze([]);
export default function AgendaStatusBoard({ kids = NO_KIDS, day, onOpenSegment = null, onOpenBank = null, onOpenGems = null, onOpenRewards = null, rewardsReady = null, coinCeremony = null }) {
  const schoolApi = useSchoolApi(); const readGates = useSchoolRingGates();
  const [openingRewardsFor, setOpeningRewardsFor] = useState(null);
  useEffect(() => {
    if (openingRewardsFor && !kids.some(kid => kid.id === openingRewardsFor)) setOpeningRewardsFor(null);
  }, [kids, openingRewardsFor]);
  // Seeded ONCE from the last snapshot this browser painted (see boardCache.js):
  // a reload shows the board as it last stood, then each card is re-read and
  // replaced in place. A pinned `day` only trusts a snapshot of that same day.
  const [seed] = useState(() => {
    const cached = readBoardCache();
    return cached && (!day || cached.studyDay === day) ? cached : null;
  });
  const [rows, setRows] = useState(null);
  const [studyDay, setStudyDay] = useState(day ?? seed?.studyDay ?? null);
  // Kept out of `rows` on purpose: the plan reads settle per-card and this one
  // covers the whole roster, so folding it in would mean re-settling every
  // card when it lands — and a slow State Gates read would hold the plans back.
  const [rings, setRings] = useState(() => seed?.rings ?? {});
  // This week's silver (the earnings preview), learnerId -> figure + the week
  // it prices. Settles independently of the plans, like the rings.
  const [earnings, setEarnings] = useState(() => seed?.earnings ?? {});
  const [gold, setGold] = useState(() => seed?.gold ?? {});
  // THE COIN CEREMONY: fed by the EARNING entries in each learner's bank
  // history (the ledger), read over the network in `refreshCoins` only, never
  // by the cache seed, the week's projection or a bare balance, so a reload
  // never replays a pop and a deposit never celebrates. Called through a ref
  // so `refreshCoins` keeps its identity (its identity drives the first-read
  // effect).
  const ceremonyConfig = useMemo(() => onOpenRewards ? { ...coinCeremony, enabled: false } : coinCeremony, [coinCeremony, onOpenRewards]);
  const ceremony = useCoinCeremony({ kids, config: ceremonyConfig });
  const observeCoinsRef = useRef(ceremony.observe);
  observeCoinsRef.current = ceremony.observe;
  const openBank = useCallback((kidId) => {
    schoolLog.selfService('status-board.bank-open', { learnerId: kidId });
    onOpenBank?.(kidId);
  }, [onOpenBank]);
  // Whose term popup is open (a learner id), or null.
  const [termFor, setTermFor] = useState(null);
  // Earlier days this week still owed, per learner, from the LIVE day's
  // agenda preview (`makeup`, GetMakeupWork). Shown only in the term popup: a
  // tap on the week is the child asking what is missing (2026-11-21); the card
  // itself carries no makeup line (2026-11-20).
  const [makeup, setMakeup] = useState({});
  const openTerm = useCallback((kidId) => {
    schoolLog.selfService('status-board.term-open', { learnerId: kidId });
    setTermFor(kidId);
  }, []);
  const closeTerm = useCallback(() => {
    setTermFor((current) => {
      if (current) schoolLog.selfService('status-board.term-close', { learnerId: current });
      return null;
    });
  }, []);
  // The term read, per learner — the board draws only last week and this week
  // from it: `undefined` while in flight, `null` when the read failed (the
  // card then simply has no squares), else the term read model.
  // Settles independently, like the rings — the server replays today and
  // yesterday on every read and serves the rest from its cache.
  const [terms, setTerms] = useState(() => Object.fromEntries(
    Object.entries(seed?.learners ?? {}).filter(([, entry]) => entry.term !== undefined)
      .map(([id, entry]) => [id, entry.term]),
  ));
  const rosterIds = useMemo(() => new Set(kids.map((kid) => kid.id)), [kids]);
  // The study day the discs on screen belong to. When a read names another
  // (the 4am rollover, or a snapshot from yesterday), every card's discs are
  // dropped back to skeletons rather than standing in for today's.
  const shownDayRef = useRef(seed?.studyDay ?? null);
  // Per-learner read generation: a slow read that a newer one has overtaken
  // must not land on top of it.
  const generationRef = useRef({});
  // Which cards have something on them (a settled read or a cached one), so a
  // failed re-read can tell "keep what is showing" from "nothing to keep".
  const settledRef = useRef(new Set());
  const aliveRef = useRef(true);
  // Per learner: the pending retry timer and how many retries in a row failed.
  const retryRef = useRef({});
  const refreshRef = useRef(null);
  // EVENT MARKS (2026-12-01), per learner: each event that re-read a card,
  // `{event, receivedAt, generation, applied}`. The read that lands with that
  // generation (or a later one) logs `reread-landed` and checks what the event
  // painted (`applied`) against the server (`reconcile-mismatch`).
  const eventMarksRef = useRef({});
  // Painted from an event and waiting for React to commit: mark -> learnerId,
  // logged as `event-applied` by the effect below.
  const appliedPendingRef = useRef(new Map());
  // Step events already painted (story reads, printed sheets), key -> the
  // painting change, so a repeated broadcast of one never steps a disc twice.
  const stepKeysRef = useRef(new Map());
  /**
   * A re-read landed for `kidId` at `generation`: every event mark it answers
   * is measured (`reread-landed`) and, where the event painted the card, the
   * paint is checked against the server's answer, which is what stays.
   * Refs only, so the copy `refresh` closed over is as good as this one.
   */
  function landEventMarks(kidId, generation, summary) {
    const marks = eventMarksRef.current[kidId];
    if (!marks?.length) return;
    const now = clockMs();
    const answered = marks.filter((mark) => mark.generation != null && mark.generation <= generation);
    eventMarksRef.current[kidId] = marks.filter((mark) => !answered.includes(mark));
    for (const mark of answered) {
      schoolLog.selfService('status-board.reread-landed', {
        learnerId: kidId, event: mark.event, msFromEvent: Math.round(now - mark.receivedAt),
      });
      if (!mark.applied) continue;
      const server = serverViewOf(summary, mark.applied);
      const applied = 'serverDone' in mark.applied ? mark.applied.serverDone : mark.applied.state;
      if (server !== applied) {
        schoolLog.selfService('status-board.reconcile-mismatch', {
          learnerId: kidId, event: mark.event, unitId: mark.applied.unitId ?? null, applied, server,
        });
      }
    }
  }

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      for (const entry of Object.values(retryRef.current)) clearTimeout(entry?.timer);
      retryRef.current = {};
    };
  }, []);

  /**
   * ONE CARD PER KID FROM THE FIRST PAINT, filled in as each read lands.
   *
   * This used to `Promise.all` the day digest and every learner's agenda and
   * render nothing at all until the slowest one returned. Measured against the
   * real Portal: the digest is ~150ms, and a learner with no open work answers
   * in ~70ms — but a learner whose day still holds a PROGRAM subject (piano,
   * whose launcher resolves against Plex) takes ~1s, so the whole board sat
   * blank for as long as the slowest child's plan took. Four kids, four blank
   * seconds, nothing on screen to say the panel was even working.
   *
   * The roster is known synchronously, so the cards, their rails, and their
   * disc rows are drawn immediately — from the cached snapshot when there is
   * one, as skeletons when there is not — and each one swaps its own contents
   * in place. Nothing moves when a plan arrives — the card was already the size
   * it is going to be — and one slow learner no longer holds the other three
   * hostage. It also stops being all-or-nothing: a single failed read now costs
   * that learner's card, not the board.
   *
   * A CARD THAT HAS DATA NEVER GOES BACK TO A SKELETON (2026-09-25). Every
   * refresh used to reset all four cards to shimmering placeholders and wipe
   * every term grid, and any bus event triggered one — a fitness ring update
   * for any child blanked the whole board for the ~9 s the reads take. Now a
   * refresh re-reads only what it was asked about and replaces the values when
   * they land; until then the card keeps showing what it showed.
   */
  useEffect(() => {
    if (!kids.length) return;
    setRows((current) => kids.map((kid) => {
      const existing = current?.find((row) => row.kid.id === kid.id);
      if (existing) return { ...existing, kid };
      const cached = seed?.learners?.[kid.id];
      if (cached && cached.summary !== undefined) {
        settledRef.current.add(kid.id);
        return { kid, summary: cached.summary, loading: false };
      }
      return { kid, summary: null, loading: true };
    }));
  }, [kids, seed]);

  const refreshRings = useCallback(() => {
    if (!schoolApi.stateGates) return;
    // Fired alongside the plans, never awaited by them. A failed or slow
    // State Gates read costs the ring numbers and nothing else — and a failed
    // RE-read keeps the numbers already on the card.
    readGates({ fresh: true })
      .then((res) => {
        if (!aliveRef.current) return;
        if (res?.ok) setRings(ringProgressByLearner(res.data));
      })
      .catch((error) => {
        schoolLog.selfServiceError?.('status-board.state-gates-failed', { error: error?.message });
      });
  }, [schoolApi, readGates]);

  // Earnings reads overlap (scans, school events, gate events and the coins
  // burst all fire one), so they can land out of order. Each is numbered and a
  // response older than the last one APPLIED is dropped: otherwise a stale
  // lower figure would flicker the card back and reset the ceremony's
  // baseline, and the next read would pop the same rise twice.
  const earningsSentRef = useRef(0);
  const earningsAppliedRef = useRef(0);
  const bankSentRef = useRef({});
  const bankAppliedRef = useRef({});
  const refreshCoins = useCallback(() => {
    // Personal rewards are read fresh inside their modal; no roster balances or
    // public earning announcements are needed on the resting School screen.
    if (onOpenRewards) return;
    if (schoolApi.earningsRoster) {
      // One roster read prices everyone. Fired alongside the plans, never
      // awaited; a failed read keeps the figures already on the cards.
      const seq = ++earningsSentRef.current;
      Promise.resolve(schoolApi.earningsRoster(day ?? null))
        .then((res) => {
          if (!aliveRef.current) return;
          if (res?.ok && seq < earningsAppliedRef.current) {
            schoolLog.selfService('status-board.earnings-stale-dropped', { seq, applied: earningsAppliedRef.current });
            return;
          }
          if (res?.ok) {
            earningsAppliedRef.current = seq;
            // The projection feeds the figure on the card only. It never
            // feeds the ceremony: a projected-but-unminted amount is no news.
            setEarnings(earningsByLearner(res.data));
          } else if (res) schoolLog.selfServiceError?.('status-board.earnings-failed', { status: res.status ?? null });
        })
        .catch((error) => {
          schoolLog.selfServiceError?.('status-board.earnings-failed', { error: error?.message });
        });
    }
    // The ceremony's feed: each learner's bank history, whose EARNING entries
    // (`earnedSilver`) are what was minted. Reads can land out of order; one
    // older than the last applied is dropped (it would reset the baseline and
    // pop the same entries twice).
    if (schoolApi.economyBank) {
      for (const kid of kids) {
        const bankSeq = (bankSentRef.current[kid.id] ?? 0) + 1;
        bankSentRef.current[kid.id] = bankSeq;
        Promise.resolve(schoolApi.economyBank(kid.id))
          .then((res) => {
            if (!aliveRef.current || !res?.ok || !Array.isArray(res.data?.history)) return;
            if (bankSeq < (bankAppliedRef.current[kid.id] ?? 0)) return;
            bankAppliedRef.current[kid.id] = bankSeq;
            observeCoinsRef.current({ [kid.id]: { lines: res.data.history, silver: res.data.balances?.silver ?? null } });
          })
          .catch((error) => {
            schoolLog.selfServiceError?.('status-board.bank-failed', { learnerId: kid.id, error: error?.message });
          });
      }
    }
    if (!schoolApi.wallet) return;
    // One wallet per learner; each lands (or fails) on its own and a failure
    // keeps that learner's figure.
    for (const kid of kids) {
      Promise.resolve(schoolApi.wallet(kid.id))
        .then((res) => {
          if (!aliveRef.current) return;
          if (res && !res.ok) {
            schoolLog.selfServiceError?.('status-board.wallet-failed', { learnerId: kid.id, status: res.status ?? null });
            return;
          }
          // `balance` is the SILVER figure; gold is `balances.gold`. A wallet
          // with no `balances` shows no gold rather than the silver number.
          const goldBalance = res?.ok ? res.data?.balances?.gold : undefined;
          if (!Number.isFinite(goldBalance)) return;
          setGold((current) => ({ ...current, [kid.id]: goldBalance }));
        })
        .catch((error) => {
          schoolLog.selfServiceError?.('status-board.wallet-failed', { learnerId: kid.id, error: error?.message });
        });
    }
  }, [day, kids, onOpenRewards, schoolApi]);

  /**
   * Re-read the given learners (all of them when `learnerIds` is omitted).
   * Every value is replaced in place as its read lands.
   */
  const refresh = useCallback((learnerIds = null) => {
    if (!kids.length) return;
    const scope = learnerIds ? kids.filter((kid) => learnerIds.includes(kid.id)) : kids;
    if (!scope.length) return;

    const settle = (kidId, generation, patch) => {
      if (!aliveRef.current || generationRef.current[kidId] !== generation) return;
      settledRef.current.add(kidId);
      landEventMarks(kidId, generation, patch.summary);
      setRows((current) => (current ?? []).map((row) => (
        row.kid.id === kidId ? { ...row, ...patch, loading: false } : row
      )));
    };

    const readLanded = (kidId) => {
      const entry = retryRef.current[kidId];
      if (entry) { clearTimeout(entry.timer); delete retryRef.current[kidId]; }
    };
    const scheduleRetry = (kidId) => {
      if (!aliveRef.current) return;
      const entry = retryRef.current[kidId] ?? { attempts: 0, timer: null };
      if (entry.timer) return; // one retry pending per learner is enough
      const delay = REREAD_RETRY_MS[Math.min(entry.attempts, REREAD_RETRY_MS.length - 1)];
      entry.attempts += 1;
      entry.timer = setTimeout(() => {
        entry.timer = null;
        if (aliveRef.current) refreshRef.current?.([kidId]);
      }, delay);
      retryRef.current[kidId] = entry;
      schoolLog.selfService('status-board.reread-retry', { learnerId: kidId, attempt: entry.attempts, delayMs: delay });
    };
    /**
     * A read that did not land. The transport answers a timeout or a network
     * failure with `{ok:false}` rather than throwing, so this is the common
     * failure, not the catch below. A card already on the board — settled, or
     * painted from the snapshot — keeps exactly what it shows; only a card
     * with nothing on it yet takes the fallback. Either way it is read again.
     */
    const readFailed = (kidId, generation, read, response, fallback) => {
      if (!aliveRef.current || generationRef.current[kidId] !== generation) return;
      schoolLog.selfServiceError?.('status-board.reread-failed', {
        learnerId: kidId, read, status: response?.status ?? null, kind: response?.error?.kind ?? null,
      });
      scheduleRetry(kidId);
      setRows((current) => (current ?? []).map((row) => {
        if (row.kid.id !== kidId) return row;
        if (settledRef.current.has(kidId) || (row.summary && !row.loading)) return { ...row, loading: false };
        settledRef.current.add(kidId);
        return { ...row, ...fallback(), loading: false };
      }));
    };

    // EACH CARD READS ITS OWN DIGEST, AND ITS PLAN AT THE SAME TIME (2026-11-20).
    // The roster digest cost 1.7 s alone and 9.5 s beside the board's other
    // first-paint reads, and every plan waited for it: a finished child's card
    // sat grey 12-20 s on the Portal. One learner's digest is ~0.36 s, the four
    // run side by side, and the plan no longer waits — the card settles when
    // the slower of its own two reads lands.
    const digestFor = (kidId) => (schoolApi.teacherDay
      ? schoolApi.teacherDay(day ?? null, { learnerId: kidId })
      : Promise.resolve({ ok: false }))
      .catch((error) => {
        schoolLog.selfServiceError?.('status-board.digest-failed', { learnerId: kidId, error: error?.message });
        return { ok: false };
      });
    const digests = [];
    // The plan's day when it is already known — pinned, last shown, or the
    // painted snapshot's — so the plan can start beside the digest. Unknown, it
    // waits for the digest's day: a dayless preview reads the LIVE day, which
    // is not the household study day before the 4 a.m. boundary.
    const planDay = day ?? shownDayRef.current ?? readBoardCache()?.studyDay ?? null;

    const readLearner = (kid) => {
      const generation = (generationRef.current[kid.id] ?? 0) + 1;
      generationRef.current[kid.id] = generation;

      // The term, one read per learner, never awaited by the plan. A failed
      // read costs that card's grid (or, on a re-read, nothing at all).
      if (schoolApi.learnerTerm) {
        schoolApi.learnerTerm(kid.id)
          .then((res) => {
            if (!aliveRef.current || generationRef.current[kid.id] !== generation) return;
            setTerms((current) => ({ ...current, [kid.id]: res?.ok ? res.data : (current[kid.id] ?? null) }));
          })
          .catch((error) => {
            if (aliveRef.current) setTerms((current) => ({ ...current, [kid.id]: current[kid.id] ?? null }));
            schoolLog.selfServiceError?.('status-board.term-failed', { learnerId: kid.id, error: error?.message });
          });
      }

      // A live board uses the household study day, including its pre-4am
      // boundary. Each learner settles independently after the shared digest.
      const digest = digestFor(kid.id);
      digests.push(digest);
      const planRead = planDay === null ? null : Promise.resolve().then(() => schoolApi.agendaPreview(kid.id, planDay));
      planRead?.catch(() => {}); // awaited below when used; a skipped read must not be an unhandled rejection
      (async () => {
        const dayResponse = await digest;
        if (!aliveRef.current || generationRef.current[kid.id] !== generation) return;
        const effectiveDay = day ?? dayResponse?.data?.studyDay;
        const learner = dayResponse?.ok
          ? dayResponse.data?.learners?.find((row) => row.learnerId === kid.id) : null;
        const readingActivity = learner?.readingActivity ?? null;
        const fitnessActivity = learner?.fitnessActivity ?? null;
        const planless = () => {
          const summary = summarize([], [], [], readingActivity, fitnessActivity);
          return { summary: summary.segments.length ? summary : null };
        };
        const settleWithoutPlan = () => settle(kid.id, generation, planless());
        try {
          // Read beside the digest; re-read only if the digest names another day.
          const plan = planRead && effectiveDay === planDay
            ? await planRead
            : await schoolApi.agendaPreview(kid.id, effectiveDay);
          // A read that failed never redraws a card from less than it shows:
          // without the digest the card has no sessions and no server verdict,
          // so a finished day would read unfinished.
          if (!plan?.ok) return readFailed(kid.id, generation, 'plan', plan, planless);
          const withPlan = () => ({
            summary: {
              ...withServerVerdict(
                summarize(plan.data?.sections, learner?.sessions ?? [], plan.data?.entries, readingActivity, fitnessActivity,
                  plan.data?.dayOff ?? null),
                learner?.dayCompletion),
            },
          });
          // Only a live read carries makeup; a pinned day's preview never does.
          if (!day) setMakeup((current) => ({ ...current, [kid.id]: plan.data?.makeup ?? null }));
          if (!dayResponse?.ok) return readFailed(kid.id, generation, 'digest', dayResponse, withPlan);
          readLanded(kid.id);
          settle(kid.id, generation, withPlan());
          if (plan.data?.dayOff) {
            schoolLog.selfServiceDebug('status-board.day-off', { learnerId: kid.id, tier: plan.data.dayOff.tier });
          }
        } catch (error) {
          schoolLog.selfServiceError?.('status-board.load-failed', { learnerId: kid.id, error: error?.message });
          scheduleRetry(kid.id);
          // A failed RE-read keeps the card as it was; only a card with nothing
          // on it yet falls back to the plan-less summary.
          if (!settledRef.current.has(kid.id)) settleWithoutPlan();
        }
      })();
    };

    scope.forEach(readLearner);

    // The study day comes from whichever card's digest answers first with one.
    Promise.any(digests.map((d) => d.then((r) => (r?.data?.studyDay ? r : Promise.reject(new Error('no day'))))))
      .catch(() => ({ ok: false }))
      .then((dayResponse) => {
      if (!aliveRef.current) return;
      const effectiveDay = day ?? dayResponse?.data?.studyDay ?? null;
      if (!effectiveDay) return;
      setStudyDay(effectiveDay);
      if (shownDayRef.current && shownDayRef.current !== effectiveDay) {
        // The day turned over under the board: nothing on it is about today.
        // Every card goes back to a skeleton, and the ones this refresh was
        // not reading are read now.
        schoolLog.selfService('status-board.day-rolled', { from: shownDayRef.current, to: effectiveDay });
        const outOfScope = kids.filter((kid) => !scope.includes(kid));
        settledRef.current.clear();
        setRows((current) => (current ?? []).map((row) => ({ ...row, summary: null, loading: true })));
        shownDayRef.current = effectiveDay;
        outOfScope.forEach(readLearner);
        return;
      }
      shownDayRef.current = effectiveDay;
    });
  }, [kids, day, schoolApi]);
  refreshRef.current = refresh;

  /**
   * AN EVENT CHANGES THE CARD NOW, ITS RE-READ CONFIRMS IT (2026-12-01).
   *
   * The re-read below is still the answer: a learner's fresh recompute took
   * 0.5-1 s on the loaded host, and the disc waited for it. So where the event
   * itself names the disc and what happened to it (`boardChangeFromSchoolEvent`,
   * `boardChangeFromGateEvent`: a sheet graded, a lesson finished, the day
   * gate satisfied), that is painted first, in the same render. The re-read
   * replaces the whole card when it lands; if it disagrees with the paint,
   * `status-board.reconcile-mismatch` says so. Display only: nothing here
   * credits, gates or pays anything.
   *
   * Every event-driven re-read is measured from the moment the event arrived:
   * `event-applied` once the paint is committed, `reread-landed` when the
   * server's answer replaces it.
   */
  const rereadForEvent = useCallback((learnerId, event, change = null) => {
    const mark = { event, receivedAt: clockMs(), applied: null, generation: null };
    if (change) {
      const token = change;
      setRows((current) => (current ?? []).map((row) => {
        if (row.kid.id !== learnerId || !row.summary || row.loading) return row;
        // The same story read or sheet, broadcast again, is not a second one.
        const owner = change.key ? stepKeysRef.current.get(change.key) : null;
        if (owner && owner !== token) return row;
        const result = applyBoardChange(row.summary, change);
        if (!result) return row;
        // Idempotent: React may run this updater twice.
        if (change.key) {
          if (stepKeysRef.current.size > 500) stepKeysRef.current.clear();
          stepKeysRef.current.set(change.key, token);
        }
        mark.applied = result.applied;
        appliedPendingRef.current.set(mark, learnerId);
        return { ...row, summary: result.summary };
      }));
    }
    refresh([learnerId]);
    mark.generation = generationRef.current[learnerId] ?? null;
    (eventMarksRef.current[learnerId] ??= []).push(mark);
  }, [refresh]);

  // The paint is on screen: how long it took from the event.
  useEffect(() => {
    if (!appliedPendingRef.current.size) return;
    const now = clockMs();
    for (const [mark, learnerId] of appliedPendingRef.current) {
      schoolLog.selfService('status-board.event-applied', {
        learnerId, event: mark.event, msFromEvent: Math.round(now - mark.receivedAt),
      });
    }
    appliedPendingRef.current.clear();
  }, [rows]);

  // First read, and again whenever the roster or the pinned day changes.
  useEffect(() => {
    refresh();
    refreshRings();
    refreshCoins();
  }, [refresh, refreshRings, refreshCoins]);

  // Periodic refresh — minutes, not seconds; a hidden panel refreshes nothing.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') { refresh(); refreshRings(); refreshCoins(); }
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh, refreshRings, refreshCoins]);

  // Persist what has settled, so the next mount paints it immediately.
  useEffect(() => {
    if (!studyDay || !rows?.length || studyDay !== shownDayRef.current) return;
    const learners = {};
    for (const row of rows) {
      learners[row.kid.id] = {
        summary: row.loading ? undefined : row.summary,
        term: terms[row.kid.id],
      };
    }
    writeBoardCache({ studyDay, learners, rings, earnings, gold });
  }, [rows, terms, rings, earnings, gold, studyDay]);

  /**
   * COMPLETED WORK CHANGES THE BOARD NOW, not in up to five minutes.
   *
   * The poll above is the floor, not the mechanism. When a worksheet is scanned
   * its result receipt usually prints, and a printed receipt SUPPRESSES the
   * on-screen ceremony on purpose — the paper carries the news and the panel
   * must never show a score the report card will. The consequence, until now,
   * was that the most legible moment in the whole flow (a disc turning green)
   * was invisible to the child standing right there.
   *
   * So the board listens to the same `omr` topic the ceremony does and to the
   * School events emitted by story time, piano, and program bypasses, then
   * re-reads. It never reads a score off the `omr` payload (`percent`,
   * `correctCount`): this board cannot display one even by accident. Since
   * 2026-12-01 a `school` event that names a disc and its new STATE (passed,
   * needs a retry, started) is painted first (`rereadForEvent`); the re-read's
   * answer still replaces the card, so a pushed update and a polled one end
   * up the same, and a disagreement is logged.
   *
   * It re-reads ONLY the learner the event names (every learner when a scan
   * names none), so one child's scan flips that child's disc and leaves the
   * other three cards untouched. A ring update re-reads the rings and the
   * learner it names (the workout disc comes from the same moment).
   *
   * Any terminal scan outcome triggers it, not just a pass — a failed sheet
   * turns a disc yellow and that is just as much news. School events are scoped
   * to the displayed roster; story reads are also scoped to this study day.
   */
  const onScan = useCallback((payload) => {
    const event = payload?.event;
    if (!event || !String(event).startsWith('scan-')) return;
    const learnerId = payload.learnerId ?? null;
    if (learnerId && !rosterIds.has(learnerId)) return;
    schoolLog.scan('status-board.refresh', {
      source: 'omr', event, learnerId, studyDay,
    });
    if (learnerId) rereadForEvent(learnerId, event); else refresh(null);
    // Graded work is what moves the week's silver.
    refreshCoins();
  }, [studyDay, rosterIds, refresh, refreshCoins, rereadForEvent]);
  useWebSocketSubscription('omr', onScan, [onScan]);

  // Coins moved on the ledger (gold after a convert): the coin figures only,
  // once per burst (at most 3 s late), since a payout run mints entry by
  // entry. The timer calls the LATEST refreshCoins through a ref, so a roster
  // change mid-burst is not read stale.
  const refreshCoinsRef = useRef(refreshCoins);
  refreshCoinsRef.current = refreshCoins;
  // Coins minted or a day finished can mean a gem: the Portal's gem ceremony
  // (SchoolApp) looks now instead of waiting out its minute poll. Each look is
  // a fresh read, so a payout burst asks once, with the coalesced coin read.
  const lookForGems = useCallback(() => {
    try { window.dispatchEvent(new Event(GEMS_LOOK_EVENT)); } catch { /* no window, no ceremony */ }
  }, []);
  const coinsBurst = useMemo(() => coalescer(() => {
    if (!aliveRef.current) return;
    refreshCoinsRef.current();
    lookForGems();
  }), [lookForGems]);
  useEffect(() => () => coinsBurst.cancel(), [coinsBurst]);
  const onSchool = useCallback((payload) => {
    const event = payload?.event;
    if (!SCHOOL_REFRESH_EVENTS.has(event)) return;
    const learnerId = payload?.learnerId ?? null;
    // A household-wide change (the calendar, a pass mark) names nobody and
    // can move every card: re-read the whole roster, once.
    if (event === 'record-changed' && learnerId == null) {
      schoolLog.selfService('status-board.refresh', { source: 'school', event, learnerId: null, kind: payload?.kind ?? null });
      refresh(null);
      return;
    }
    if (!learnerId || !rosterIds.has(learnerId)) return;
    if (event === COINS_CHANGED) {
      coinsBurst.poke();
      return;
    }

    const eventStudyDay = payload?.studyDay ?? payload?.studyDate ?? null;
    // A piece of work that belongs to another study day (a late scan,
    // yesterday's lesson) has nothing to say about today's board. Not every
    // event: a backdated book-log undo still changes today's reading circle.
    if (DAY_SCOPED_EVENTS.has(event) && eventStudyDay && eventStudyDay !== studyDay) return;

    schoolLog.selfService('status-board.refresh', {
      source: 'school', event, learnerId, studyDay: eventStudyDay ?? studyDay,
    });
    rereadForEvent(learnerId, event, boardChangeFromSchoolEvent(payload));
    refreshCoins();
  }, [studyDay, rosterIds, refreshCoins, coinsBurst, lookForGems, rereadForEvent]);
  useWebSocketSubscription('school', onSchool, [onSchool]);

  const onStateGates = useCallback((event) => {
    // A learner's school day turned complete (or reopened): that learner's
    // card, at once. The rings are not involved.
    if (event?.kind === 'GateStateChanged' && event?.payload?.gateId === 'school.day-complete') {
      const dayLearner = event.payload.subject?.id ?? null;
      if (!dayLearner || !rosterIds.has(dayLearner)) return;
      schoolLog.selfService('status-board.refresh', { source: 'state-gates', event: 'school.day-complete', learnerId: dayLearner });
      // The gate's own word on the day, painted now, unless it is about
      // another day than the one on screen.
      const change = boardChangeFromGateEvent(event);
      const sameDay = !change?.studyDay || !studyDay || change.studyDay === studyDay;
      rereadForEvent(dayLearner, 'school.day-complete', sameDay ? change : null);
      refreshCoins();
      lookForGems();
      return;
    }
    const current = event?.payload?.current;
    const gateId = current?.gateId ?? event?.payload?.gateId ?? null;
    if (gateId !== 'fitness.weekly-rings') return;
    const learnerId = current?.subject?.id ?? event?.payload?.subject?.id ?? null;
    if (learnerId && !rosterIds.has(learnerId)) return;
    schoolLog.selfService('status-board.refresh', {
      source: 'state-gates', event: event?.kind ?? null, learnerId,
    });
    // The rings, and that learner's card: closing a workout is what moves the
    // gate, and the day digest's Fitness disc rides on the same event.
    refreshRings();
    refreshCoins();
    refresh(learnerId ? [learnerId] : null);
  }, [rosterIds, refreshRings, refreshCoins, refresh, lookForGems, rereadForEvent, studyDay]);
  useWebSocketSubscription('state-gates', onStateGates, [onStateGates]);
  // Date-scoped event handling above stays local; shared repair covers missed
  // notifications when the existing connection or the surface returns.
  useSchoolInvalidation({ topics: [], events: [], refresh: () => { refresh(); refreshRings(); refreshCoins(); } });


  const visible = useMemo(() => rows ?? [], [rows]);
  // Once EVERY card has settled with nothing to show, the board is not a
  // board — it steps off the panel entirely rather than standing there as
  // four empty rows. While anything is still loading it stays put.
  const settledEmpty = visible.length > 0
    && visible.every((row) => !row.loading && row.summary === null);
  if (!visible.length || settledEmpty) return null;
  return (
    <div className={`school-status-board${onOpenRewards ? ' school-status-board--personal-rewards' : ''}`} data-testid="agenda-status-board">
      {/* One card per student, equal height whether or not a plan loaded —
          the board is a wall fixture, and four uneven rows read as broken. */}
      <ul className="school-status-board__rows">
        {visible.map(({ kid, summary, loading }) => (
          <li
            key={kid.id}
            className={`school-status-board__row${loading ? ' is-loading' : ''}`}
            data-status={summary ? dayStatus(summary) : null}
            data-complete={summary && summary.total > 0 && summary.done >= summary.total ? 'true' : 'false'}
            aria-busy={loading ? 'true' : undefined}
          >
            {/* THE NAME RIDES WITH THE FACE. Together they are one rail — who
                this card belongs to — which frees the whole width of the card
                for the day itself, and lets the avatar grow into the height
                the name used to take out of the row. */}
            <div className="school-status-board__rail">
              <span className="school-status-board__name">{kid.name}</span>
              <ProfileAvatar id={kid.id} name={kid.name} size={192} />
            </div>
            {/* THE DAY: the assignments as a bowling-pin triangle, with how
                many are left beside them. The card reads left to right —
                who, today, coins, the last two weeks — and each partition is
                one thing with its own number inside it, not a count floating
                away from the thing it counts. No "Today" heading: the
                position names it; the label is kept for anyone reading the
                page rather than looking at it. */}
            <div className="school-status-board__day" data-testid="board-day" role="group" aria-label="Today">
              {/* Only when there is a count or pins to hold: a rest day or a
                  plan-less card would otherwise carry an empty row above its
                  copy. The pins sit in their own room so their width is
                  measured against what is left beside the count. */}
              {(loading || (summary && (summary.total > 0 || summary.segments.length > 0))) && (
                <div className="school-status-board__today">
                  {loading ? null : <DayCount summary={summary} />}
                  <div className="school-status-board__pins-room">
                    {loading ? (
                      // SKELETON PINS while the plan is in flight — a three-disc
                      // pyramid, the row's height fixed by the disc size rather than
                      // by how many there turn out to be. They shimmer so the panel
                      // reads as working rather than as broken.
                      <div className="school-status-board__pins" aria-hidden="true">
                        {[[0], [1, 2]].map((row, r) => (
                          <ul key={r} className="school-status-board__pills">
                            {row.map((i) => <li key={i} className="school-status-board__pill school-status-board__pill--skeleton" />)}
                          </ul>
                        ))}
                      </div>
                    ) : summary.segments.length > 0 ? (
                      <Pins segments={summary.segments} onOpen={onOpenSegment ? (segment) => onOpenSegment(kid.id, segment) : null} />
                    ) : null}
                  </div>
                </div>
              )}
              {loading ? null : summary && summary.total > 0 ? (
                // A stay-home day with kept work: the discs above, and the
                // day's name under them, so the child knows why it is short.
                dayOffTitle(summary.dayOff) ? (
                  <span className="school-status-board__status school-status-board__status--dayoff">
                    {dayOffTitle(summary.dayOff)}
                  </span>
                ) : null
              ) : summary?.restDay ? (
                // A DAY OFF IS NOT AN EMPTY PLAN (2026-09-26): never "No plan
                // to show". Named, it says its name; a plain weekend says
                // nothing at all (2026-11-21).
                dayOffTitle(summary.dayOff) ? <RestDayStatus title={dayOffTitle(summary.dayOff)} /> : null
              ) : summary?.segments.length > 0 ? (
                // Only optional work on the board (an elective sheet on a day
                // nothing is owed): the discs are real, the plan is not empty.
                <span className="school-status-board__status school-status-board__status--none">Nothing owed today</span>
              ) : (
                <span className="school-status-board__status school-status-board__status--none">No plan to show</span>
              )}
            </div>
            <div className="school-status-board__coins" data-testid="board-coins">
              {onOpenRewards ? (
                <RewardsChest name={kid.name}
                  disabled={Boolean((openingRewardsFor && openingRewardsFor !== kid.id) || (rewardsReady && !rewardsReady[kid.id]))}
                  onBeginOpening={() => {
                    schoolLog.selfService('board.rewards-opening', { learnerId: kid.id });
                    setOpeningRewardsFor(kid.id);
                  }}
                  onOpen={() => { setOpeningRewardsFor(null); onOpenRewards(kid.id); }} />
              ) : onOpenBank && (figureInWeek(earnings[kid.id], studyDay) || Number.isFinite(gold[kid.id])) ? (
                // The coin cell is the door to this kid's bank screen: a real
                // button, so keyboard/OK reach it. Opening the bank starts no
                // tracked work; the bank screen's Back returns to the keypad.
                <SchoolButton variant="plain"
                  type="button"
                  className="school-status-board__coins-door"
                  data-testid="board-coins-door"
                  aria-label={coinDoorLabel(kid.name, figureInWeek(earnings[kid.id], studyDay))}
                  onClick={() => openBank(kid.id)}
                >
                  <Coins figure={earnings[kid.id]} gold={gold[kid.id]} studyDay={studyDay} hideGems={Boolean(onOpenGems)} />
                </SchoolButton>
              ) : (
                <Coins figure={earnings[kid.id]} gold={gold[kid.id]} studyDay={studyDay} hideGems={Boolean(onOpenGems)} />
              )}
              {!onOpenRewards && onOpenGems && (
                <GemDoor name={kid.name} figure={earnings[kid.id]} studyDay={studyDay} onOpen={() => onOpenGems(kid.id)} />
              )}
            </div>
            {/* LAST WEEK AND THIS WEEK, and the fitness rings under them.
                Rings render only once the number has arrived — a placeholder
                zero would be a claim we cannot support yet. The count stands
                alone until a weekly goal is authored (`ringProgressByLearner`). */}
            <div className="school-status-board__days" data-testid="board-days">
              {terms[kid.id]?.today ? (
                // THE ONE DOOR ON A PANEL BOARD: it opens the read-only term
                // popup and starts no work, so it is safe on the Portal.
                <SchoolButton variant="plain"
                  type="button"
                  className="school-status-board__days-door"
                  aria-label={`Show ${kid.name}'s term`}
                  onClick={() => openTerm(kid.id)}
                >
                  <TwoWeeks term={terms[kid.id]} anchor={day ?? terms[kid.id]?.today} />
                </SchoolButton>
              ) : (
                <TwoWeeks term={terms[kid.id]} anchor={day ?? terms[kid.id]?.today} />
              )}
              {Number.isFinite(rings[kid.id]?.current) && (
                <span className="school-status-board__rings" title="Rings this week">
                  <RingIcon size="1.4em" label={`${rings[kid.id].current} rings this week`} />
                  <span className="school-status-board__rings-count">
                    {rings[kid.id].current}
                    {Number.isFinite(rings[kid.id].target) ? ` of ${rings[kid.id].target}` : ''}
                  </span>
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
      {termFor && terms[termFor]?.from && (
        <TermModal
          kid={visible.find((row) => row.kid.id === termFor)?.kid ?? { id: termFor, name: termFor }}
          term={terms[termFor]}
          makeup={makeupLines(makeup[termFor], terms[termFor]?.today ?? studyDay)}
          onClose={closeTerm}
        />
      )}
      {!onOpenRewards && ceremony.toast && (
        <CoinCeremony key={ceremony.toast.id} toast={ceremony.toast} durationMs={ceremony.durationMs} onDone={ceremony.done} />
      )}
    </div>
  );
}
