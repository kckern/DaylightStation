import { SchoolButton } from '../portal/SchoolButton.jsx';
/**
 * TermModal — one learner's whole term, opened by tapping the two weeks on
 * their status-board card.
 *
 * The card shows only last week and this week; the term lives here. It is
 * read-only — it starts no work — which is why it may open on the Portal,
 * where everything else on the board stays inert. A tap on the backdrop (or the
 * close button) closes it, and it closes by itself after `AUTO_CLOSE_MS` so
 * the wall is never left showing one child's term.
 *
 * Weeks are columns (time runs left to right), with week numbers above and
 * months below on the same column template as the cells, so a label can only
 * ever sit over its own week. The eighth row appears only when a week carries
 * week-level work.
 *
 * STILL TO DO (2026-11-21). A child taps an amber day to ask what is missing.
 * When earlier days this week can still be made up, the popup lists them by
 * day and says how: scan your card (the agenda it prints carries the makeup
 * sheet's code). The list is the server's (`makeupLines`), so it names only
 * work that would still count.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { SchoolActivityFrame } from '../portal/SchoolActivityFrame.jsx';
import { SchoolDialog } from '../portal/SchoolDialogFrame.jsx';
import { useSchoolDialogTimeout } from '../portal/useSchoolDialogTimeout.js';
import ProfileAvatar from "../../../../../frontend/src/lib/identity/ProfileAvatar.jsx";
import DayGrid from "../shared/dayGrid/DayGrid.jsx";
import { schoolLog } from "../schoolLog.js";

export const AUTO_CLOSE_MS = 30_000;

const weekdayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Week numbers (every fourth) and month labels (where a month begins), per week column. */
export function termAxes(weeks) {
  const weekNumbers = weeks.map((w, i) => (i % 4 === 0 ? String(i + 1) : ''));
  let lastMonth = null;
  const months = weeks.map((w) => {
    // The month a week belongs to is the month most of it is in: Thursday's.
    const thursday = new Date(Date.parse(`${w.weekId}T00:00:00Z`) + 3 * 86_400_000);
    const month = thursday.getUTCMonth();
    if (month === lastMonth) return '';
    lastMonth = month;
    return MONTH_SHORT[month];
  });
  return { weekNumbers, months };
}

const calendarStatuses = [
  ['met', 'Complete'],
  ['partial', 'In progress'],
  ['exempt', 'Excused'],
  ['dayoff', 'Day off'],
];

function TermGrid({ term, onActivity }) {
  const weeks = Array.isArray(term.weeks) ? term.weeks : [];
  const hasWeeklyWork = weeks.some((w) => (w.asked ?? 0) > 0);
  const { weekNumbers, months } = termAxes(weeks);
  const chartRef = useRef(null);
  const plotRef = useRef(null);
  const [canScroll, setCanScroll] = useState(false);
  const statuses = new Set((term.days ?? []).map(day => day.state));
  useLayoutEffect(() => {
    const chart = chartRef.current;
    const measure = () => setCanScroll(chart.scrollWidth > chart.clientWidth + 1);
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(chart);
    observer.observe(plotRef.current);
    return () => observer.disconnect();
  }, []);
  const revealToday = useCallback(() => {
    const chart = chartRef.current;
    const today = chart.querySelector('.school-daygrid__cell--today');
    if (!today || chart.scrollWidth <= chart.clientWidth) return;
    const offset = today.getBoundingClientRect().left - chart.getBoundingClientRect().left;
    const weekdaysWidth = chart.querySelector('.school-term-modal__weekdays')?.offsetWidth ?? 0;
    chart.scrollLeft += offset - (chart.clientWidth + weekdaysWidth - today.offsetWidth) / 2;
  }, []);
  useLayoutEffect(revealToday, [term.today, revealToday]);
  const axisStyle = { '--grid-cols': weeks.length };
  return (
    <>
      {(term.today || canScroll) && (
        <div className="school-term-modal__calendar-tools">
          <p className="school-term-modal__label">
            {term.today && <>Outlined day is {new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${term.today}T00:00:00Z`))}. </>}
            {canScroll && 'Scroll across for more weeks.'}
          </p>
          {canScroll && term.today && (
            <SchoolButton variant="secondary" density="compact" onClick={() => {
              revealToday();
              chartRef.current?.focus({ preventScroll: true });
            }}>Find today</SchoolButton>
          )}
        </div>
      )}
      <ul className="school-term-modal__legend" aria-label="Calendar legend">
        {calendarStatuses.filter(([state]) => statuses.has(state)).map(([state, label]) => (
          <li key={state} data-state={state}>{label}</li>
        ))}
      </ul>
      <div ref={chartRef} onScroll={onActivity} className="school-term-modal__chart" tabIndex={0} role="region" aria-label="Term calendar by week">
        <div ref={plotRef} className="school-term-modal__plot">
          <ol className="school-term-modal__axis" style={axisStyle} aria-hidden="true">
            {weekNumbers.map((n, i) => <li key={weeks[i].weekId}>{n && `W${n}`}</li>)}
          </ol>
          <ol className="school-term-modal__weekdays" aria-hidden="true">
            {weekdayLabels.map(day => <li key={day}>{day}</li>)}
            {hasWeeklyWork && <li>Weekly</li>}
          </ol>
          <DayGrid
            days={(term.days ?? []).map((d) => ({
              studyDay: d.studyDay, state: d.state, reason: d.reason,
              label: d.dayOff && d.dayOff.tier !== 'normal' ? d.dayOff.label : null,
            }))}
            orientation="weeks-as-columns"
            from={term.from}
            to={term.to}
            studyDay={term.today ?? null}
            highlightCurrentWeek
            extraRow={hasWeeklyWork ? weeks.map((w) => ({ weekId: w.weekId, state: w.state })) : null}
            className="school-status-board__grid school-term-modal__grid"
            testId="term-modal-grid"
            todayTestId="term-modal-today"
            ariaLabel={`${term.label ?? 'This term'}: ${(term.days ?? []).filter((d) => d.state === 'met').length} days met`}
          />
          <ol className="school-term-modal__axis school-term-modal__axis--months" style={axisStyle} aria-hidden="true">
            {months.map((m, i) => <li key={weeks[i].weekId}>{m}</li>)}
          </ol>
        </div>
      </div>
    </>
  );
}

/**
 * @param {object} props
 * @param {{id: string, name: string}} props.kid
 * @param {object} props.term  a loaded term (`from`, `to`, `days`, `weeks`, `today`)
 * @param {{days: Array<{day: string, weekday: string, subjects: string[]}>, due: string|null}|null} [props.makeup]
 *   earlier days this week still owed (`makeupLines`), or null
 * @param {() => void} props.onClose
 */
function StillToDo({ makeup }) {
  const titleId = useId();
  return (
    <section className="school-term-modal__todo" data-testid="term-modal-makeup" aria-labelledby={titleId}>
      <h3 id={titleId} className="school-term-modal__todo-title">Makeup work</h3>
      <ul className="school-term-modal__todo-days">
        {makeup.days.map((row) => (
          <li key={row.day}>
            <span className="school-term-modal__todo-day">{row.weekday}</span>
            {' '}{row.subjects.join(', ')}
          </li>
        ))}
      </ul>
      <p className="school-term-modal__todo-hint">
        {makeup.due && <><strong>{makeup.due === 'today' ? 'Due today.' : `Due by ${makeup.due}.`}</strong>{' '}</>}
        Scan your card for an agenda, then use the makeup code on it.
      </p>
    </section>
  );
}

export default function TermModal({ kid, term, makeup = null, onClose }) {
  useEffect(() => {
    if (makeup) {
      schoolLog.selfService('status-board.term-makeup-shown', {
        learnerId: kid.id, days: makeup.days.map((row) => row.day), due: makeup.due,
      });
    }
    // Once per opening; the list does not change while the popup is up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kid.id]);
  const { secondsLeft, reset } = useSchoolDialogTimeout(AUTO_CLOSE_MS, onClose);
  const closeButton = useRef(null);
  return (
    <SchoolDialog className="school-term-modal" label={`${kid.name}'s term`}
      onClose={onClose} onActivity={reset} initialFocusRef={closeButton} dismissOnBackdrop>
      <SchoolActivityFrame className="school-dialog-frame__panel school-term-modal__sheet" header={
        <header className="school-term-modal__header">
          <ProfileAvatar id={kid.id} name={kid.name} size={96} />
          <div>
            <h2 className="school-term-modal__title">{kid.name}'s term</h2>
            {term.label && <p className="school-term-modal__label">{term.label}</p>}
            {secondsLeft <= 10 && (
              <p className="school-term-modal__label">Closes in {secondsLeft}s if idle.</p>
            )}
          </div>
          <SchoolButton ref={closeButton} variant="secondary" density="compact" type="button" className="school-term-modal__close" onClick={onClose}>
            Close
          </SchoolButton>
        </header>
      }>
        <div className="school-term-modal__details" data-makeup={Boolean(makeup)} onWheel={reset}>
          {makeup && <StillToDo makeup={makeup} />}
          <section className="school-term-modal__calendar">
            <h3 className="school-term-modal__calendar-title">Term calendar</h3>
            <TermGrid term={term} onActivity={reset} />
          </section>
        </div>
      </SchoolActivityFrame>
    </SchoolDialog>
  );
}
