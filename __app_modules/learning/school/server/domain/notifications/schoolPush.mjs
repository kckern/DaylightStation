/**
 * The phone's copy of a school event (design:
 * ops:docs/superpowers/specs/2026-09-22-household-push-notifications-design.md §1).
 *
 * Title: `{emoji} {Child} — {Course}: {Lesson}`. Body: one plain line, no
 * percentages, no ids, no trailing period. Returns null when the phone
 * should hear nothing. The room siren is decided elsewhere (the HA script
 * branches on `result`), so a null here never silences the room.
 */
import { findPushTextDefects, formatStudyDay, pushData } from '#domains/notification/push/pushText.mjs';
import { rowList } from "../documents/scanNotices.mjs";
import { humanizeSettingIds } from "../cardLadder/settingLabels.mjs";

const LANES = {
  progress: { channel: 'School progress', importance: 'low' },
  needsYou: { channel: 'School needs you', importance: 'high' },
};

const CODE_TEXT = {
  CARD_ID_UNREADABLE: "The card number couldn't be read — rescan the card",
  OMR_COLUMN_COUNT: "The reader couldn't line up the card — rescan it",
  unknown_card: "This card isn't one School printed — check it's the right card",
  dead_card: 'This card was already retired — print a fresh one',
  ALLOCATION_ROW_MAPPING_DRIFT: "The card's rows didn't match its worksheet — check the School teacher view",
  SCAN_ROW_PLAN_INVALID: "The card's rows didn't match its worksheet — check the School teacher view",
};
const CODE_FALLBACK = "Card couldn't be graded — check the School teacher view";

const REVIEW_REASON = {
  'key-alignment-suspected': 'answers may be on the wrong rows',
  ambiguous: 'two answers filled in',
  free_response: 'written answers to grade',
};

// A dotted setting name (`session.capMinutes`) left after humanizing.
const DOTTED_ID = /\b[a-z]+\.[a-z][A-Za-z]*\b/;

const isCount = (value) => Number.isInteger(value) && value >= 0;
const scoreText = (earned, total) => (isCount(earned) && isCount(total) && total > 0
  ? `${earned} of ${total} correct`
  : null);

function lateSuffix({ studyDay, today }) {
  if (!studyDay || !today || studyDay >= today) return '';
  const day = formatStudyDay(studyDay);
  return day ? ` · from ${day}` : '';
}

// "Unknown card" is only for a card with no learner at all. A known learner
// whose name lookup came back empty is not an unknown card; the title just
// drops the name.
function titleOf(emoji, { child, course, lesson, learnerId }, unknownChild) {
  const subject = [course, lesson].filter(Boolean).join(': ') || 'School card';
  const who = child ?? (unknownChild && !learnerId ? 'Unknown card' : null);
  return who ? `${emoji} ${who} — ${subject}` : `${emoji} ${subject}`;
}

function metadata(event, lane, key) {
  return pushData({
    ...LANES[lane],
    tag: event.learnerId ? `school-${event.learnerId}-${key}` : `school-card-${key}`,
    group: event.learnerId ? `school-${event.learnerId}` : 'school',
  });
}

function push(emoji, event, message, lane, { unknownChild = false } = {}) {
  // `tagSessionId`: a retake's original sheet, so its result replaces that card.
  const key = event.tagSessionId ?? event.sessionId ?? event.testId ?? 'unknown';
  return { title: titleOf(emoji, event, unknownChild), message, data: metadata(event, lane, key) };
}

// The 6 pm parent digest. One line per child; a line longer than LINE_MAX
// drops its tail clauses (rescans, then failure, then passes, then silver) and a body past
// DIGEST_MAX keeps the first children and counts the rest. No push standard
// limit exists for length; these keep the card readable when expanded.
const LINE_MAX = 100;
const DIGEST_MAX = 600;
const FAILURE_TEXT = {
  print_failed: 'a print failed',
  code_rejected: 'a code was turned away',
  old_code: 'an old code was typed',
  issue_failed: "a sheet couldn't be made",
};
// Below this a rescan is a grown-up double-checking; at it, it is play.
export const REPEAT_SCANS_SHOWN = 3;
const ORDINALS = { 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth' };

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

function digestLine(row, coins, who) {
  const work = row.judged === false ? "couldn't be checked"
    : !isCount(row.asked) || row.asked === 0 ? 'nothing asked'
      : `${isCount(row.served) ? row.served : 0} of ${row.asked} done`;
  const tail = [
    coins === 'live' && isCount(row.silverEarned) && row.silverEarned > 0 ? `${row.silverEarned} silver` : null,
    isCount(row.passesUsed) && row.passesUsed > 0 ? `${plural(row.passesUsed, 'pass', 'passes')} used` : null,
    FAILURE_TEXT[row.failure] ?? null,
    isCount(row.repeatScans) && row.repeatScans >= REPEAT_SCANS_SHOWN
      ? `counted sheets rescanned ${row.repeatScans} times` : null,
  ];
  let line;
  for (let keep = tail.length; keep >= 0; keep -= 1) {
    line = [`${who}: ${work}`, ...tail.slice(0, keep).filter(Boolean)].join(' · ');
    if (Array.from(line).length <= LINE_MAX) return line;
  }
  // By code point, so an emoji in a name is never cut in half.
  return Array.from(line).slice(0, LINE_MAX).join('');
}

function digestBody(learners, coins) {
  // A child with no name is numbered, never shown by id.
  let unnamed = 0;
  const lines = learners.map((row) => digestLine(row, coins, row.child || `A learner (${unnamed += 1})`));
  const footer = coins === 'dry-run' ? ['Coins not live yet'] : [];
  const fits = (body) => body.join('\n').length <= DIGEST_MAX;
  if (fits([...lines, ...footer])) return [...lines, ...footer].join('\n');
  for (let keep = lines.length - 1; keep >= 1; keep -= 1) {
    const body = [...lines.slice(0, keep), ...footer, `+${lines.length - keep} more in the teacher view`];
    if (fits(body)) return body.join('\n');
  }
  return [lines[0], ...footer, `+${lines.length - 1} more in the teacher view`].join('\n');
}

export function composeSchoolPush(event = {}) {
  switch (event.kind) {
    case 'graded': {
      const score = scoreText(event.earned, event.total);
      const late = lateSuffix(event);
      // A hold (`CloseSessionOutcome`'s `teacherHold`) has no retake to point at.
      if (event.result === 'needs_remediation' && event.held) {
        return push('🙋', event, `${score ?? 'Not passed yet'} — retries used up, needs you for this one${late}`, 'needsYou');
      }
      if (event.result === 'needs_remediation') {
        return push('🔁', event, `${score ?? 'Not passed yet'} — retake is on the receipt${late}`, 'needsYou');
      }
      const body = event.retake ? `Retake: ${score ?? 'passed'}` : (score ?? 'Passed');
      return push('✅', event, `${body}${late}`, 'progress');
    }
    case 'review': {
      const count = isCount(event.pendingReview) && event.pendingReview > 0 ? event.pendingReview : null;
      const what = count === 1 ? "1 answer needs a grown-up's check"
        : count ? `${count} answers need a grown-up's check`
          : "Answers need a grown-up's check";
      const reason = (Array.isArray(event.reasons) ? event.reasons : [])
        .map((code) => REVIEW_REASON[code]).find(Boolean);
      return push('👀', event, reason ? `${what} — ${reason}` : what, 'needsYou');
    }
    case 'partial': {
      const blanks = rowList(event.blankRows);
      const doubles = rowList(event.ambiguousRows);
      const parts = [];
      if (blanks) parts.push(`${blanks} blank`);
      if (doubles) parts.push(`${doubles} ${doubles.startsWith('Rows') ? 'have' : 'has'} two marks`);
      const body = parts.length ? `${parts.join(', ')} — fill in and rescan` : 'Not finished — fill in and rescan';
      return push('⚠️', event, body, 'needsYou', { unknownChild: true });
    }
    case 'unmarked': {
      if (event.otherWorkGraded) return null;
      const ranges = (Array.isArray(event.rowRanges) ? event.rowRanges : [])
        .filter((range) => isCount(range?.start) && isCount(range?.end))
        .map((range) => (range.start === range.end ? `${range.start}` : `${range.start}–${range.end}`));
      const where = ranges.length ? ` (rows ${ranges.join(', ')})` : '';
      return push('⚠️', event, `Nothing new was marked on this card${where} — fill in today's rows and rescan`,
        'needsYou', { unknownChild: true });
    }
    case 'card-replaced':
      return event.retired
        ? push('⚠️', event, "Card couldn't be read — unfinished work reprinted on a new card", 'needsYou', { unknownChild: true })
        : push('⚠️', event, "Card can't be read any more — needs you", 'needsYou', { unknownChild: true });
    case 'unresolved':
    case 'refused':
      return push('⚠️', event, CODE_TEXT[event.code] ?? CODE_FALLBACK, 'needsYou', { unknownChild: true });
    case 'piano': {
      const unit = event.unitProgress;
      const where = unit && isCount(unit.completed) && isCount(unit.total) && unit.total > 0
        ? `${unit.label ? `${unit.label}: ` : ''}${unit.completed} of ${unit.total} lessons`
        : null;
      const lesson = event.lesson ?? 'Piano lesson';
      return {
        title: event.child ? `🎹 ${event.child} — ${lesson}` : `🎹 ${lesson}`,
        message: ['Piano lesson done', where].filter(Boolean).join(' · '),
        data: metadata(event, 'progress', `piano-${event.studyDay ?? 'today'}`),
      };
    }
    case 'card-ladder': {
      // The tuning agent read the day as a concern (card-ladder spec §7). Its
      // notes are model text: tunable setting ids become plain words, and a
      // note is shown only if it then reads cleanly (no ids, dotted setting
      // names, slugs or enums), else the generic line. The tag is per learner per
      // package, so the next day's concern replaces this card.
      const note = (Array.isArray(event.notes) ? event.notes : [])
        .map((text) => (typeof text === 'string' ? humanizeSettingIds(text).trim().replace(/[.\s]+$/, '') : ''))
        .find((text) => text && text.length <= 120 && !DOTTED_ID.test(text) && findPushTextDefects(text).length === 0);
      const day = formatStudyDay(event.day);
      const subject = event.deck ?? 'Word practice';
      return {
        title: event.child ? `🔤 ${event.child} — ${subject}` : `🔤 ${subject}`,
        message: [note ?? "Word practice needs a grown-up's look", day].filter(Boolean).join(' · '),
        data: metadata(event, 'needsYou', `card-ladder-${event.package ?? 'words'}`),
      };
    }
    case 'debrief-hook': {
      // A conversation starter written by the debrief questioner (model text):
      // shown only if it reads cleanly, else the grown-up hears nothing.
      const hook = typeof event.hook === 'string' ? event.hook.trim().replace(/[.\s]+$/, '') : '';
      if (!hook || DOTTED_ID.test(hook) || findPushTextDefects(hook).length) return null;
      const day = formatStudyDay(event.studyDay);
      return {
        title: event.child ? `💬 ${event.child} — after school` : '💬 After school',
        message: [hook, day].filter(Boolean).join(' · '),
        data: metadata(event, 'progress', `debrief-${event.studyDay ?? 'today'}`),
      };
    }
    case 'digest': {
      const learners = Array.isArray(event.learners) ? event.learners.filter(Boolean) : [];
      if (!learners.length) return null;
      const day = event.today && event.studyDay && event.studyDay !== event.today ? formatStudyDay(event.studyDay) : null;
      return {
        title: day ? `School · ${day}` : 'School today',
        message: digestBody(learners, event.coins),
        data: pushData({ ...LANES.progress, tag: 'school-digest', group: 'school' }),
      };
    }
    case 'zero-days': {
      const days = Number.isInteger(event.days) && event.days >= 2 ? event.days : 2;
      const run = ORDINALS[days]
        ? `Nothing done for the ${ORDINALS[days]} study day in a row`
        : `Nothing done for ${days} study days in a row`;
      // A push held overnight names the day it was about.
      const message = `${run}${lateSuffix(event)}`;
      return {
        title: event.child ? `📭 ${event.child} — School` : '📭 School',
        message,
        data: metadata(event, 'needsYou', 'zero-days'),
      };
    }
    default:
      return null;
  }
}

export default composeSchoolPush;
