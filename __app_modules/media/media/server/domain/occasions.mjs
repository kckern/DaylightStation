/**
 * Occasions (job 3): what the household does with media, by name, worked out
 * from its own lists and its play history, never asked for. Pure: candidates,
 * the evidence for each, the plain words the typed-decision gateway reads, the
 * hard rules that decide without it, and the order the start page shows them in.
 *
 * Spec: __docs/reference/media/media-app.md, "The start page, section by section"
 * (Occasions) and "The context of a play".
 *
 * @module domains/media/occasions
 */

/** The verdicts the gateway chooses from (with the hard rules' own). */
export const OCCASION_VERDICTS = Object.freeze({
  living: 'A named activity the household does regularly and starts on purpose.',
  automatic: 'A regular activity that starts by itself or belongs to another app.',
  ambient: 'Background listening with no fixed occasion.',
  seasonal: 'Used only at one time of year.',
  dormant: 'Set up by the household but not in use.',
  one_off: 'A single event or a test, not a habit.',
});

/** Below this confidence a verdict is `uncertain` and gets no tile. */
export const MIN_CONFIDENCE = 0.6;
/** The start page shows at most this many occasions. */
export const MAX_OCCASIONS = 6;
export const WINDOW_DAYS = 60;
/** Used on fewer days than this in the window, and not lately, is not a habit: dormant without asking. */
export const MIN_HABIT_DAYS = 3;
/** A list used within this many days is judged even on one or two days (it may be coming into season). */
export const RECENT_DAYS = 14;

// Entries that open something else (another list, an app, a device) rather
// than play media.
const NAVIGATION_SOURCES = new Set(['menu', 'menus', 'list', 'program', 'programs', 'watchlist', 'query', 'agenda', 'app', 'android', 'retroarch']);
// Items that are short by nature: quick starts of these are a queue running on, not a test.
const SHORT_KINDS = new Set(['track', 'hymn', 'primary', 'sacred', 'chapter', 'verse', 'poem', 'clip', 'sfx']);
const BURST_MIN_PLAYS = 5;
const BURST_GAP_MS = 2 * 60 * 1000;
const CONTENT_ID = /^([a-z][a-z0-9-]*):(\S+)$/i;
const WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
const KIND_PRIORITY = Object.freeze({ agenda: 0, program: 1, watchlist: 2, menu: 3 });

function contentIdOf(input) {
  if (typeof input !== 'string') return null;
  const match = input.trim().replace(/^([a-z][a-z0-9-]*):\s+/i, '$1:').match(CONTENT_ID);
  return match ? `${match[1].toLowerCase()}:${match[2]}` : null;
}

function sourceOf(contentId) {
  return contentId ? contentId.slice(0, contentId.indexOf(':')) : null;
}

/**
 * One candidate per household list that has at least one active playable entry.
 * A menu whose active entries mostly open other lists, apps or devices is a
 * screen's own menu, not an occasion, and is skipped. A weekly series (an
 * Agenda: one list per week) is one candidate: its entries' ids change every
 * week, so an entry with a path (`singalong:hymn/1023`, `files:clips/dog.mp4`)
 * also matches its whole collection (`singalong:hymn/`).
 *
 * @param {Array<{id:string, kind:'program'|'menu'|'watchlist'|'agenda', title?:string,
 *   entries:Array<{label?:string, input:string, active?:boolean}>, weekly?:boolean}>} lists
 * @returns {Array<{id, name, source:'list', listKind, contentIds:string[], contentPrefixes:string[]}>}
 */
export function listCandidates(lists) {
  const out = [];
  for (const list of Array.isArray(lists) ? lists : []) {
    if (!list?.id || !Array.isArray(list.entries)) continue;
    const active = list.entries.filter((entry) => entry && entry.active !== false);
    const ids = active.map((entry) => contentIdOf(entry.input)).filter(Boolean);
    const playable = ids.filter((id) => !NAVIGATION_SOURCES.has(sourceOf(id)));
    if (!playable.length) continue;
    if (list.kind === 'menu' && playable.length * 2 < active.length) continue;
    const contentPrefixes = list.weekly
      ? [...new Set(playable.filter((id) => id.includes('/')).map((id) => id.slice(0, id.lastIndexOf('/') + 1)))]
      : [];
    out.push({
      id: list.id,
      name: typeof list.title === 'string' && list.title.trim() ? list.title.trim() : null,
      source: 'list',
      listKind: list.kind ?? 'menu',
      contentIds: [...new Set(ids)],
      contentPrefixes,
    });
  }
  return out;
}

function itemIds(item) {
  return [item?.contentId, item?.parentId, item?.grandparentId].filter((id) => typeof id === 'string' && id);
}

/** What a sitting is mostly made of: a series, an album, songs, or a kind from one source. */
export function sittingGroup(sitting) {
  const counts = new Map();
  for (const item of Array.isArray(sitting?.items) ? sitting.items : []) {
    let group;
    if (item.kind === 'episode') group = item.grandparentId || item.parentId || item.contentId;
    else if (item.kind === 'track') group = 'music';
    else group = item.grandparentId || item.parentId || `${sourceOf(item.contentId) ?? 'item'}:${item.kind || 'item'}`;
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  let best = null;
  for (const [group, n] of counts) if (!best || n > best[1]) best = [group, n];
  return best ? best[0] : null;
}

/**
 * Whether a sitting belongs to a candidate: launched from the list itself, or
 * holding an item (or its season or series) the list names. A history
 * candidate matches its own screen and group.
 */
export function sittingMatches(candidate, sitting) {
  if (!candidate || !sitting) return false;
  if (candidate.source === 'history') {
    return sitting.deviceId === candidate.deviceId && sittingGroup(sitting) === candidate.group;
  }
  if (sitting.launchedFrom?.id && sitting.launchedFrom.id === candidate.id) return true;
  const ids = new Set(candidate.contentIds ?? []);
  const prefixes = candidate.contentPrefixes ?? [];
  return (sitting.items ?? []).some((item) => itemIds(item).some((id) => ids.has(id) || prefixes.some((p) => id.startsWith(p))));
}

/**
 * Patterns in the play history that no list names: sittings grouped by screen
 * and what they are mostly made of; a group seen on at least `minDays`
 * different days is a candidate.
 * @param {Object[]} sittings - groupSittings output
 * @param {{minDays?:number, lists?:Object[]}} [opts] - `lists`: list candidates whose sittings are left out
 */
export function historyCandidates(sittings, { minDays = 5, lists = [] } = {}) {
  const clusters = new Map();
  for (const sitting of Array.isArray(sittings) ? sittings : []) {
    if (lists.some((candidate) => sittingMatches(candidate, sitting))) continue;
    const group = sittingGroup(sitting);
    const date = localDate(sitting);
    // Items of unknown kind (rows from before kinds were recorded) say nothing about an occasion.
    if (!group || group.endsWith(':item') || !date || !sitting.deviceId) continue;
    const key = `${sitting.deviceId}|${group}`;
    if (!clusters.has(key)) clusters.set(key, { deviceId: sitting.deviceId, group, days: new Set() });
    clusters.get(key).days.add(date);
  }
  return [...clusters.values()]
    .filter((cluster) => cluster.days.size >= minDays)
    .sort((a, b) => b.days.size - a.days.size)
    .map(({ deviceId, group }) => ({
      id: `history:${deviceId}:${group}`, name: null, source: 'history', deviceId, group,
      // A series or an album can be opened; songs or "films on this screen" cannot.
      target: /^[a-z][a-z0-9-]*:\d+$/i.test(group) ? group : null,
    }));
}

function localDate(sitting) {
  const t = sitting?.localTime;
  return typeof t === 'string' && /^\d{4}-\d\d-\d\d/.test(t) ? t.slice(0, 10) : null;
}

function localHour(localTime) {
  const match = typeof localTime === 'string' ? localTime.match(/^\d{4}-\d\d-\d\d[ T](\d\d):(\d\d)/) : null;
  return match ? Number(match[1]) + Number(match[2]) / 60 : null;
}

function weekdayOf(date) {
  return WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const round1 = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

/**
 * The evidence for one candidate over the window's sittings. Every number the
 * gateway reads comes from here.
 * `burstDays`: days with five or more of its plays each replaced by another
 * within two minutes (songs, hymns and read-along chapters excepted), which is
 * someone testing, not watching.
 *
 * @param {Object} candidate
 * @param {Object[]} sittings - groupSittings output for the window
 * @returns {{days:number, sittings:number, weekdays:Object<string,number>, hours:{min,median,max}|null,
 *   screens:Object<string,number>, medianItems:number|null, medianMinutes:number|null, burstDays:number,
 *   kinds:Object<string,number>, firstDay:string|null, lastDay:string|null}}
 */
export function occasionEvidence(candidate, sittings) {
  const matching = (Array.isArray(sittings) ? sittings : []).filter((s) => sittingMatches(candidate, s) && localDate(s));
  const days = new Set();
  const weekdays = {};
  const screenDays = new Map();
  const kinds = {};
  const quickByDay = new Map();
  for (const sitting of matching) {
    const date = localDate(sitting);
    if (!days.has(date)) {
      days.add(date);
      const wd = weekdayOf(date);
      weekdays[wd] = (weekdays[wd] ?? 0) + 1;
    }
    if (!screenDays.has(sitting.deviceId)) screenDays.set(sitting.deviceId, new Set());
    screenDays.get(sitting.deviceId).add(date);
    kinds[sitting.kind ?? 'media'] = (kinds[sitting.kind ?? 'media'] ?? 0) + 1;
    const items = (sitting.items ?? []).map((item) => ({ item, t: Date.parse(item.startedAt) })).filter(({ t }) => Number.isFinite(t));
    for (let i = 0; i < items.length - 1; i += 1) {
      if (SHORT_KINDS.has(items[i].item.kind)) continue;
      if (items[i + 1].t - items[i].t < BURST_GAP_MS) quickByDay.set(date, (quickByDay.get(date) ?? 0) + 1);
    }
  }
  const hours = matching.map((s) => localHour(s.localTime)).filter(Number.isFinite);
  const minutes = matching.map((s) => (Date.parse(s.lastStartedAt) - Date.parse(s.startedAt)) / 60000).filter(Number.isFinite);
  const sortedDays = [...days].sort();
  return {
    days: days.size,
    sittings: matching.length,
    weekdays,
    hours: hours.length ? { min: round1(Math.min(...hours)), median: round1(median(hours)), max: round1(Math.max(...hours)) } : null,
    screens: Object.fromEntries([...screenDays].map(([id, set]) => [id, set.size]).sort((a, b) => b[1] - a[1])),
    medianItems: median(matching.map((s) => s.count)),
    medianMinutes: matching.length ? Math.round(median(minutes)) : null,
    burstDays: [...quickByDay.values()].filter((n) => n >= BURST_MIN_PLAYS).length,
    kinds,
    firstDay: sortedDays[0] ?? null,
    lastDay: sortedDays.at(-1) ?? null,
  };
}

/** Weekdays that carry at least a fifth of the days (and two of them). */
export function usualWeekdays(evidence) {
  const days = evidence?.days ?? 0;
  return WEEKDAYS.filter((wd) => (evidence?.weekdays?.[wd] ?? 0) >= Math.max(2, days * 0.2));
}

const FLEET_SCREEN = /^(fleet|screen):\S+$/;
/** Device types (devices.yml `type`) that are not screens: a personal phone, a speaker. */
export const NON_SCREEN_TYPES = Object.freeze(new Set(['phone', 'speaker']));

/**
 * The fleet screen it is usually on, merged duplicates folded in. Never a
 * browser (a laptop or a phone tab is not where an occasion is started), never
 * a device whose type (`typeOf`, devices.yml `type`) is not a screen (a phone,
 * a speaker), and never a screen that belongs to an app (`appScreens`). Null
 * when no such screen played it: the occasion is offered as Pick, never Start.
 */
export function usualScreen(evidence, { appScreens = {}, resolve = (id) => id, typeOf = () => null } = {}) {
  const days = new Map();
  for (const [id, n] of Object.entries(evidence?.screens ?? {})) {
    const screen = resolve(id) ?? id;
    if (!FLEET_SCREEN.test(screen) || NON_SCREEN_TYPES.has(typeOf(screen))) continue;
    if (appScreens[screen] || appScreens[id]) continue;
    days.set(screen, (days.get(screen) ?? 0) + n);
  }
  let best = null;
  for (const [id, n] of days) if (!best || n > best[1]) best = [id, n];
  return best ? best[0] : null;
}

function clock(hour) {
  if (!Number.isFinite(hour)) return null;
  const halves = Math.round(hour * 2);
  const h24 = Math.floor(halves / 2) % 24;
  const half = halves % 2 ? ':30' : '';
  const suffix = h24 < 12 ? 'am' : 'pm';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}${half} ${suffix}`;
}

const LIST_WORDS = Object.freeze({
  program: 'a programme (items played in sequence)',
  watchlist: 'a watchlist (played in order, next item each time)',
  menu: 'a menu of separate things to choose from',
  agenda: 'a weekly list (a new list each week, same shape)',
});

/** What the candidate is, in words: the gateway's `thing`. */
export function candidateText(candidate) {
  if (candidate?.source === 'history') {
    return `No household list. Pattern in the play history: sittings made mostly of ${candidate.group === 'music' ? 'songs' : candidate.group} on screen ${candidate.deviceId}.`;
  }
  const kind = LIST_WORDS[candidate?.listKind] ?? 'a list';
  return `Household list '${candidate?.name ?? candidate?.id}' (${kind}, id ${candidate?.id}).`;
}

/**
 * The plain-language evidence the gateway reads. Numbers only from `evidence`.
 * @param {Object} candidate
 * @param {Object} evidence - occasionEvidence
 * @param {{windowDays?:number, screenName?:(id:string)=>string|null}} [opts]
 */
export function evidenceText(candidate, evidence, { windowDays = WINDOW_DAYS, screenName = null } = {}) {
  const window = `Observation window: the last ${windowDays} days.`;
  if (!evidence?.days) return `${window} Not played in the window.`;
  const name = (id) => (typeof screenName === 'function' ? screenName(id) : null) ?? id;
  const weekdays = Object.entries(evidence.weekdays).sort((a, b) => b[1] - a[1]).map(([wd, n]) => `${wd} ${n}`).join(', ');
  const screens = Object.entries(evidence.screens).map(([id, n]) => `${name(id)} on ${n} day${n === 1 ? '' : 's'}`).join(', ');
  const parts = [
    window,
    `Played on ${evidence.days} different day${evidence.days === 1 ? '' : 's'} (${evidence.sittings} sitting${evidence.sittings === 1 ? '' : 's'}), from ${evidence.firstDay} to ${evidence.lastDay}.`,
    `Days of the week: ${weekdays}.`,
  ];
  if (evidence.hours) {
    parts.push(`Usually started around ${clock(evidence.hours.median)} (earliest ${clock(evidence.hours.min)}, latest ${clock(evidence.hours.max)}).`);
  }
  parts.push(`Screens: ${screens}.`);
  parts.push(`A sitting holds a median of ${evidence.medianItems} item${evidence.medianItems === 1 ? '' : 's'}, started over ${evidence.medianMinutes} minutes.`);
  const kinds = Object.entries(evidence.kinds ?? {});
  const notPicked = kinds.filter(([kind]) => kind === 'scheduled' || kind === 'app');
  if (notPicked.length) {
    parts.push(`Of its sittings, ${notPicked.map(([kind, n]) => `${n} ${kind === 'app' ? 'were played by another app' : 'were started by a schedule'}`).join(' and ')}.`);
  }
  if (evidence.burstDays) {
    parts.push(`On ${evidence.burstDays} of those days, five or more of its items were started and replaced within two minutes each.`);
  }
  return parts.join(' ');
}

/**
 * Hard rules that decide before the gateway, so the call is skipped:
 * not played in the window → dormant; every day it was played was a burst of
 * quick starts → one_off; played on fewer than MIN_HABIT_DAYS days, the last
 * more than RECENT_DAYS before `today` → dormant (a recent one or two days go
 * to the gateway, which can say seasonal or one_off); every sitting was started by a schedule or played by
 * another app → automatic; a history pattern with nothing to open (songs, "films
 * on this screen") could never be a tile → unclassified, its evidence kept.
 * Null when the gateway must decide.
 */
export function hardVerdict(evidence, candidate = null, { today = null } = {}) {
  if (!evidence?.days) return 'dormant';
  if (evidence.burstDays >= evidence.days) return 'one_off';
  if (evidence.days < MIN_HABIT_DAYS) {
    const last = Date.parse(`${evidence.lastDay}T12:00:00Z`);
    const now = Date.parse(`${today}T12:00:00Z`);
    const recent = Number.isFinite(last) && Number.isFinite(now) && now - last <= RECENT_DAYS * 86400000;
    if (!recent) return 'dormant';
  }
  const kinds = Object.entries(evidence.kinds ?? {});
  if (kinds.length && kinds.every(([kind]) => kind === 'scheduled' || kind === 'app')) return 'automatic';
  if (candidate?.source === 'history' && !candidate.target) return 'unclassified';
  return null;
}

/** Start for a programme or a watchlist (it knows its sequence); Pick for the rest. */
export function occasionMode(candidate) {
  return candidate?.source === 'list' && (candidate.listKind === 'program' || candidate.listKind === 'watchlist') ? 'start' : 'pick';
}

/** When several lists match exactly the same sittings, they are one occasion: keep the most specific. */
export function dedupeCandidates(entries) {
  const seen = new Map();
  const rank = (e) => (e.candidate.source === 'history' ? 9 : KIND_PRIORITY[e.candidate.listKind] ?? 5);
  for (const entry of entries) {
    const key = entry.evidence.days ? entry.matched.join(',') : `none|${entry.candidate.id}`;
    const held = seen.get(key);
    if (!held || rank(entry) < rank(held) || (rank(entry) === rank(held) && entry.candidate.id < held.candidate.id)) seen.set(key, entry);
  }
  return entries.filter((entry) => [...seen.values()].includes(entry));
}

function hourDistance(a, b) {
  const d = Math.abs(a - b) % 24;
  return Math.min(d, 24 - d);
}

/**
 * The start page's occasions, likeliest now first: living ones, and seasonal
 * ones still in season (played in the last `seasonDays`). Its usual weekday,
 * an hour within 90 minutes of its usual hour, and its screen being this
 * device's or the one it plays to each add to the fit; more days breaks ties.
 *
 * @param {Object[]} occasions - the store's
 * @param {{now:string, screens?:string[], max?:number, seasonDays?:number}} opts - `now` is local `YYYY-MM-DD HH:mm`
 */
export function rankOccasions(occasions, { now, screens = [], max = MAX_OCCASIONS, seasonDays = 21 } = {}) {
  const date = typeof now === 'string' ? now.slice(0, 10) : null;
  const hour = localHour(now);
  const weekday = date ? weekdayOf(date) : null;
  const today = date ? Date.parse(`${date}T12:00:00Z`) : NaN;
  const inSeason = (o) => {
    const last = Date.parse(`${o.evidence?.lastDay}T12:00:00Z`);
    return Number.isFinite(last) && Number.isFinite(today) && today - last <= seasonDays * 86400000;
  };
  const wanted = new Set(screens.filter(Boolean));
  return (Array.isArray(occasions) ? occasions : [])
    .filter((o) => o?.verdict === 'living' || (o?.verdict === 'seasonal' && inSeason(o)))
    .map((o) => {
      let fit = 0;
      if (weekday && (o.usualWeekdays ?? []).includes(weekday)) fit += 2;
      if (Number.isFinite(hour) && Number.isFinite(o.usualHour) && hourDistance(hour, o.usualHour) <= 1.5) fit += 2;
      if (o.usualScreen && wanted.has(o.usualScreen)) fit += 1;
      return { o, fit };
    })
    .sort((a, b) => b.fit - a.fit || (b.o.evidence?.days ?? 0) - (a.o.evidence?.days ?? 0) || String(a.o.id).localeCompare(String(b.o.id)))
    .slice(0, max)
    .map(({ o, fit }) => ({ ...o, fit }));
}
