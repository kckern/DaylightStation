/**
 * Household-time calendar for the market: weekday, minutes since local
 * midnight and day type, plus window starts for limits and the next week close.
 * dayTypeFor(dateStr) may come from the School calendar (holiday tiers);
 * without it, Saturday and Sunday are 'weekend' and other days 'school-day'.
 */
const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function localParts(nowMs, timezone) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: timezone || 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(nowMs)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: WEEKDAY[p.weekday], hour: +p.hour, minute: +p.minute, second: +p.second };
}

export class MarketCalendar {
  #tz; #dayTypeFor; #getConfig; #boundaryHour;

  constructor({ timezone, dayTypeFor = null, getConfig, boundaryHour = 4 }) {
    this.#tz = timezone || 'UTC'; this.#dayTypeFor = dayTypeFor; this.#getConfig = getConfig; this.#boundaryHour = boundaryHour;
  }

  dayType(nowMs) {
    const p = localParts(nowMs, this.#tz);
    const fromSchool = this.#dayTypeFor?.(p.date);
    if (fromSchool) return fromSchool;
    return p.weekday === 0 || p.weekday === 6 ? 'weekend' : 'school-day';
  }

  at(nowMs) {
    const p = localParts(nowMs, this.#tz);
    return { weekday: p.weekday, minutes: p.hour * 60 + p.minute, dayType: this.dayType(nowMs), date: p.date };
  }

  /** ms since local midnight (approximate across a DST change, which is fine for windows). */
  #sinceMidnightMs(nowMs) { const p = localParts(nowMs, this.#tz); return ((p.hour * 60 + p.minute) * 60 + p.second) * 1000; }

  /** Start of a limit window containing nowMs: day | study-day | week | month | year | all. */
  windowStart(per, nowMs) {
    const midnight = nowMs - this.#sinceMidnightMs(nowMs) - (nowMs % 1000);
    if (per === 'day') return midnight;
    if (per === 'study-day') { const b = midnight + this.#boundaryHour * 3600000; return nowMs >= b ? b : b - 86400000; }
    if (per === 'week') return this.weekCloseMs(nowMs) - 7 * 86400000;
    if (per === 'month') { const p = localParts(nowMs, this.#tz); return midnight - (Number(p.date.slice(8, 10)) - 1) * 86400000; }
    if (per === 'year') { const p = localParts(nowMs, this.#tz); const start = Date.UTC(+p.date.slice(0, 4), 0, 1); return start; }
    return 0;
  }

  /** The next week close at or after nowMs (config week.closes: { weekday, hour }). */
  weekCloseMs(nowMs) {
    const { weekday = 0, hour = 23 } = this.#getConfig()?.config?.week?.closes || {};
    const p = localParts(nowMs, this.#tz);
    const midnight = nowMs - this.#sinceMidnightMs(nowMs) - (nowMs % 1000);
    let days = (weekday - p.weekday + 7) % 7;
    let at = midnight + days * 86400000 + hour * 3600000;
    if (at <= nowMs) at += 7 * 86400000;
    return at;
  }

  studyDayEndMs(nowMs) { return this.windowStart('study-day', nowMs) + 86400000; }
}
