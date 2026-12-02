/**
 * The household's lists, as occasion candidates read them: the same content
 * lists registry the screen menus use (the `list` content adapter over
 * content/lists/{programs,menus,watchlists}), plus each active Agenda series
 * (one list per week, e.g. Family Home Evening) as one weekly list.
 *
 * Read at rebuild time (nightly), never during a request. The adapters are
 * reached late, through getters: the content registry is complete only after
 * boot.
 *
 * Reference: __docs/reference/media/media-app-technical.md (Occasions).
 */

const LIST_TYPES = Object.freeze([['programs', 'program'], ['menus', 'menu'], ['watchlists', 'watchlist']]);
// Agenda series created by acceptance runs are not household lists.
const TEST_SERIES = /^acceptance-/;

/** A normalized (or raw `input:`) list item → `{label, input, action, active}`. */
export function entryOf(item) {
  if (!item || typeof item !== 'object') return null;
  const input = item.input
    ?? item.play?.contentId ?? item.queue?.contentId ?? item.list?.contentId
    ?? item.display?.contentId ?? item.launch?.contentId
    ?? (item.contentId ?? null)
    ?? (item.open ? `app:${item.open}` : null)
    ?? (item.android ? `android:${item.android.package}` : null);
  if (typeof input !== 'string' || !input.trim()) return null;
  return { label: item.label ?? item.title ?? null, input: input.trim(), active: item.active !== false };
}

/** Every item of a sections-shaped (or flat) list document. */
export function entriesOf(list) {
  if (!list || typeof list !== 'object') return [];
  const sections = Array.isArray(list.sections) ? list.sections : [{ items: list.items }];
  return sections.flatMap((section) => (Array.isArray(section?.items) ? section.items : [])).map(entryOf).filter(Boolean);
}

/**
 * One Agenda series as one weekly list: the entries of its defaults and of
 * every week's plan, so a week's own hymn or clip still names the series.
 * Null for an archived series.
 */
export function agendaList(series, plans = []) {
  if (!series?.series_id || series.status !== 'active') return null;
  const entries = [
    ...entriesOf(series.defaults?.list),
    ...plans.filter((plan) => plan && plan.state !== 'cancelled').flatMap((plan) => entriesOf(plan.list)),
  ];
  return { id: `agenda:${series.series_id}`, kind: 'agenda', title: series.title ?? series.series_id, weekly: true, entries };
}

/**
 * A list's display name. A menu label wins; a title that is only the file name
 * ("lds", "office-program") is tidied: hyphens to spaces, words capitalised,
 * a word with no vowel read as an acronym ("lds" → "LDS", "tv" → "TV").
 * A title someone wrote (any capital letter or space) is kept as written.
 * @param {{id:string, title?:string|null}} list
 * @param {string|null|undefined} label
 */
export function displayTitle(list, label = null) {
  if (typeof label === 'string' && label.trim()) return label.trim();
  const slug = String(list?.id ?? '').split(':').pop();
  const title = typeof list?.title === 'string' && list.title.trim() ? list.title.trim() : slug;
  if (/[A-Z\s]/.test(title)) return title;
  return title.split(/[-_]+/).filter(Boolean)
    .map((word) => (/[aeiouy]/i.test(word) ? word[0].toUpperCase() + word.slice(1) : word.toUpperCase()))
    .join(' ');
}

export class ContentListsOccasionSource {
  #listAdapter; #agendaAdapter; #householdId; #logger;

  /**
   * @param {{listAdapter: () => Object|null, agendaAdapter?: () => Object|null,
   *   householdId?: () => string|null, logger?: Object}} deps
   */
  constructor({ listAdapter, agendaAdapter = () => null, householdId = () => null, logger = console } = {}) {
    this.#listAdapter = listAdapter;
    this.#agendaAdapter = agendaAdapter;
    this.#householdId = householdId;
    this.#logger = logger;
  }

  async lists() {
    const out = await this.#readLists();
    // The name a person sees: the label a menu gives the list (the home menu's
    // "Music"), else its title tidied when it is only the file name. A
    // programme's slot label ("Course") names the slot, not the list.
    const labels = new Map();
    for (const list of out.filter((l) => l.kind === 'menu')) {
      for (const entry of list.entries || []) {
        if (entry?.label && typeof entry.input === 'string' && !labels.has(entry.input.trim())) labels.set(entry.input.trim(), entry.label);
      }
    }
    return out.map((list) => ({ ...list, title: displayTitle(list, labels.get(list.id)) }));
  }

  async #readLists() {
    const out = [];
    const adapter = this.#listAdapter?.() ?? null;
    if (adapter && typeof adapter._getAllListNames === 'function') {
      for (const [type, kind] of LIST_TYPES) {
        for (const name of adapter._getAllListNames(type)) {
          const doc = adapter._loadList(type, name);
          if (!doc) continue;
          out.push({ id: `${kind}:${name}`, kind, title: doc.title ?? name, entries: entriesOf(doc) });
        }
      }
    } else {
      this.#logger.warn?.('media.occasions.lists-unavailable', { source: 'list' });
    }
    const agenda = this.#agendaAdapter?.() ?? null;
    const repository = agenda?.repository ?? null;
    const householdId = this.#householdId?.() ?? null;
    if (repository && householdId) {
      try {
        const series = (await repository.listSeries({ householdId })) ?? [];
        for (const result of series) {
          const doc = result?.document ?? result;
          if (!doc?.series_id || TEST_SERIES.test(doc.series_id)) continue;
          let plans = [];
          try {
            plans = (await repository.listPlans({ householdId, seriesId: doc.series_id })).map((p) => p.document ?? p);
          } catch (error) {
            this.#logger.warn?.('media.occasions.agenda-read-failed', { seriesId: doc.series_id, error: error?.message });
          }
          const list = agendaList(doc, plans);
          if (list) out.push(list);
        }
      } catch (error) {
        this.#logger.warn?.('media.occasions.agenda-read-failed', { error: error?.message });
      }
    }
    return out;
  }
}

export default ContentListsOccasionSource;
