/** Reading in progress and past outcomes, grouped by study day. */
import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import ShelfTile from "./ShelfTile.jsx";
import { outcomeDay } from "./readingHistory.js";
import { addDays, dayLabel, parseKey, WEEKDAY_NAMES, MONTH_NAMES, isoWeekday } from "../shared/dayGrid/dayGridModel.js";

const DONE = new Set(['finished', 'set-aside']);
const PAGE_DAYS = 7;
/**
 * The day colours, cycling. The household's own accents, not new ones: a
 * palette that already sits on this ground, and six of them so two days on
 * one row never share a colour and a week of days never repeats one.
 */
export const DAY_COLOURS = Object.freeze([
  'var(--school-accent)', 'var(--kind-video)', 'var(--kind-deck)',
  'var(--kind-audio)', 'var(--kind-app)', 'var(--school-warn)',
]);

/** `2026-09-05` from an ISO instant or a study-day key; '' when unreadable. */
function dayKey(value) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(value ?? ''));
  return m ? m[1] : '';
}

/** What a day is called from the child's chair: today, yesterday, or its name. */
export function dayHeading(key, today = null) {
  if (!key) return 'Earlier';
  if (today && key === today) return 'Today';
  if (today) {
    try { if (key === addDays(today, -1)) return 'Yesterday'; } catch { /* a bad today names nothing */ }
  }
  try { return dayLabel(key); } catch { return key; }
}

/** What makes two shelf items the same BOOK: the catalogue id, else the ISBN, else the title. */
const bookKey = (item) => item.bookId ?? item.isbn13 ?? item.book?.isbn13 ?? String(item.title ?? item.book?.title ?? item.itemId);

/**
 * What the spine says: the day-of-month as its number, the month BELOW it as
 * its own small line when the month is not this one (a "19" in September is
 * not enough on its own), and the weekday as the word running down it. Today
 * and yesterday keep their words and no number.
 *   Today / —,  Yesterday / —,  6 / Sunday,  19 · Aug / Wednesday,  Earlier / —
 *
 * THE MONTH IS A SEPARATE FIELD, not appended to the number. As one string
 * "19 Aug" wrapped inside the spine's width while a bare "8" did not, so the
 * big numeral sat at a different height on those days and the spines down a
 * column no longer lined up. Its own line keeps every numeral on one baseline.
 */
export function bookendLines(key, today = null) {
  const heading = dayHeading(key, today);
  if (!key || heading === 'Today' || heading === 'Yesterday') return { top: null, month: null, bottom: heading };
  try {
    const ms = parseKey(key);
    const d = new Date(ms);
    let thisMonth = false;
    try { thisMonth = today ? new Date(parseKey(today)).getUTCMonth() === d.getUTCMonth() : false; } catch { thisMonth = false; }
    return {
      top: String(d.getUTCDate()),
      month: thisMonth ? null : MONTH_NAMES[d.getUTCMonth()].slice(0, 3),
      bottom: WEEKDAY_NAMES[isoWeekday(ms) - 1],
    };
  } catch {
    return { top: null, month: null, bottom: heading };
  }
}

/**
 * Group the done items by the day of their outcome, newest day first — and
 * WITHIN a day, one card per book. A three-year-old who has the same board
 * book read to them three times before lunch has three finish entries, and
 * three identical cards in a row said nothing the first one had not. The
 * card keeps the first entry (the one a tap opens) and wears the count.
 */
export function groupByDay(items = []) {
  const groups = new Map();
  for (const item of items) {
    if (!item || !DONE.has(item.projection?.status)) continue;
    const key = dayKey(outcomeDay(item).day);
    if (!groups.has(key)) groups.set(key, new Map());
    const day = groups.get(key);
    const book = bookKey(item);
    if (day.has(book)) day.get(book).times += 1;
    else day.set(book, { item, times: 1 });
  }
  // Keys sort as strings; '' (unreadable) sorts last.
  return [...groups.entries()]
    .sort(([a], [b]) => (b > a ? 1 : b < a ? -1 : 0))
    .map(([key, day]) => ({ key, items: [...day.values()] }));
}

/** The day's partition: its number, its month when that needs saying, its weekday. */
function Spine({ lines, label }) {
  return (
    <h4 className="school-books-history__bookend" aria-label={label}>
      {lines.top ? <span className="school-books-history__bookend-top">{lines.top}</span> : null}
      {lines.month ? <span className="school-books-history__bookend-month">{lines.month}</span> : null}
      <span className="school-books-history__bookend-bottom">{lines.bottom}</span>
    </h4>
  );
}

/**
 * @param {object} props
 * @param {Array} props.items - everything DONE, grouped into day segments.
 * @param {Array} [props.reading] - what is in progress. Its own segment at the
 *   head of the grid: a book being read has no finish day to file it under,
 *   and burying it among finished days would hide the one thing a child came
 *   to the shelf to act on.
 * @param {React.ReactNode} [props.lead] - the Add tile, always the first cell.
 */
export default function BookHistory({ items = [], reading = [], lead = null, today = null, onSelect = null, incompatibleMetricFor = null, pageDays = PAGE_DAYS }) {
  const groups = groupByDay(items);
  const [shown, setShown] = useState(pageDays);
  const sentinel = useRef(null);

  // Reveal another week of days when the sentinel scrolls into view. A panel
  // without IntersectionObserver (none in the house) simply shows the first
  // page; nothing is lost, only deferred.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !sentinel.current || shown >= groups.length) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setShown((n) => Math.min(groups.length, n + pageDays));
    });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [shown, groups.length, pageDays]);

  const visible = groups.slice(0, shown);
  return (
    <section className="school-books-history" aria-label="Books" data-testid="book-history">
      <div className="school-books-history__scroll" data-testid="book-history-scroll">
        <div className="school-books-history__flow" data-testid="book-grid">
          {reading.length === 0 && lead}
          {reading.length > 0 && (
            <section className="school-books-history__day school-books-history__day--reading"
              data-testid="book-reading-group" style={{ '--day-colour': 'var(--school-accent)' }}>
              <Spine lines={{ top: null, month: null, bottom: 'Reading now' }} label="Reading now" />
              {lead}
              {reading.map((item) => (
                <ShelfTile key={item.itemId} item={item} onSelect={onSelect}
                  incompatibleMetric={incompatibleMetricFor?.(item) ?? null} />
              ))}
            </section>
          )}
          {visible.map((group, index) => {
            const lines = bookendLines(group.key, today);
            return (
              <section
                key={group.key || 'earlier'}
                className="school-books-history__day"
                data-testid="book-history-group"
                data-day={group.key || undefined}
                style={{ '--day-colour': DAY_COLOURS[index % DAY_COLOURS.length] }}
              >
                <Spine lines={lines} label={dayHeading(group.key, today)} />
                {group.items.map(({ item, times }) => (
                  <ShelfTile key={item.itemId} item={item} history times={times} onSelect={onSelect} />
                ))}
              </section>
            );
          })}
        </div>
        {shown < groups.length && (
          <div ref={sentinel} className="school-books-history__more" data-testid="book-history-more" aria-hidden="true" />
        )}
      </div>
    </section>
  );
}

BookHistory.propTypes = {
  items: PropTypes.array,
  reading: PropTypes.array,
  lead: PropTypes.node,
  /** (item) => metric|null — the obligation metric this book cannot count toward. */
  incompatibleMetricFor: PropTypes.func,
  /** The study day, so the top shelf can be called Today. */
  today: PropTypes.string,
  onSelect: PropTypes.func,
  pageDays: PropTypes.number,
};
