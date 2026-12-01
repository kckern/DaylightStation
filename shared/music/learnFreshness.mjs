/**
 * Freshness (2026-12-01, owner): how recently a certified unit was played, on an expanding schedule.
 * It never removes a certificate or changes a coin's state: a unit that is due is drawn as a dulled coin.
 * Pure and clock-free; every day is a household day `YYYY-MM-DD`.
 * ops:docs/superpowers/plans/2026-12-01-learn-coach-regression-reinforcement.md (Stage 3)
 */

/** Days until the next review at each level: a pass moves up one, a missed review goes back to the first. */
export const FRESH_INTERVALS = Object.freeze([1, 3, 7, 16, 35]);
/**
 * `rolloutDay` (`sheetmusic.learn.freshness.rolloutDay`): the first day freshness can reach a certificate earned
 * before it. Those certificates are spread over the seven days from it, so a learner never finds every coin dull at once.
 */
export const FRESHNESS_DEFAULTS = Object.freeze({ rolloutDay: '2026-12-08' });

const MS = 86400000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (value) => typeof value === 'string' && DAY.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
  && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const day = (value) => String(value ?? '').slice(0, 10);
const plus = (dayKey, days) => new Date(Date.parse(`${day(dayKey)}T00:00:00Z`) + days * MS).toISOString().slice(0, 10);
/** A stable 0-6 day offset for a unit id, so the seeded due days spread over the week and never move. */
const spread = (id) => [...String(id)].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 7, 0);

/**
 * The freshness policy with anything invalid replaced by its default. YAML reads an unquoted `rolloutDay: 2026-12-08` as a
 * Date, which reaches the kiosk as a timestamp string: both are read as their (UTC) day.
 */
export function normalizeFreshness(raw) {
  const value = raw?.rolloutDay;
  const asDay = value instanceof Date ? (Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : null)
    : typeof value === 'string' ? value.slice(0, 10) : null;
  return { rolloutDay: validDay(asDay) ? asDay : FRESHNESS_DEFAULTS.rolloutDay };
}

/**
 * A unit's freshness: `{ level, lapses, dueDay, due }`, or null with no certificate. `certificate` is the unit's
 * newest coin (`{ at, dayKey? }`: Gold if it has one, else Silver); `entry` is its saved `state.retention[id]`.
 * Without an entry the first review is the day after the certificate, unless that falls before the rollout day. An
 * undated certificate (legacy, or no achievement) is seeded like an early one: due between the rollout day and six days after it.
 */
export function freshnessOf({ certificate, entry, dayKey, id, rolloutDay = FRESHNESS_DEFAULTS.rolloutDay }) {
  if (!certificate) return null;
  const rollout = validDay(rolloutDay) ? rolloutDay : FRESHNESS_DEFAULTS.rolloutDay;
  const earned = validDay(day(certificate.dayKey)) ? day(certificate.dayKey) : validDay(day(certificate.at)) ? day(certificate.at) : null;
  const natural = earned ? plus(earned, FRESH_INTERVALS[0]) : null;
  const base = entry?.dueDay ? entry : { level: 0, lapses: 0, dueDay: natural && natural >= rollout ? natural : plus(rollout, spread(id)) };
  return { level: base.level ?? 0, lapses: base.lapses ?? 0, dueDay: base.dueDay, due: Boolean(dayKey) && day(dayKey) >= base.dueDay };
}

/** A passing review on `dayKey`: up one level (no entry is level 0; the top level stays), due again after that level's interval. */
export function refreshed(entry, dayKey) {
  const level = Math.min(FRESH_INTERVALS.length - 1, (entry?.level ?? 0) + 1);
  return { level, lapses: entry?.lapses ?? 0, lastDay: day(dayKey), dueDay: plus(dayKey, FRESH_INTERVALS[level]) };
}

/** A missed review on `dayKey`: back to the first level, due tomorrow, one more lapse. The coin is kept. */
export function lapsed(entry, dayKey) {
  return { level: 0, lapses: (entry?.lapses ?? 0) + 1, lastDay: day(dayKey), dueDay: plus(dayKey, FRESH_INTERVALS[0]) };
}
