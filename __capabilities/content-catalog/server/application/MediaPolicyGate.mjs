/**
 * MediaPolicyGate — decides whether a playable item is inside a media policy:
 * a default-deny allowlist by library, ancestor, label or playlist.
 *
 * Shared by every surface that lets someone ask for media by name or number
 * (voice satellites, phone dials). Each surface keeps its policy in its own
 * config; this class only evaluates it.
 *
 * Policy shape, either flat or keyed by content source (`plex: {...}`):
 *   auto_approved_libraries: (string|number)[]  // library IDs allowed outright
 *   ancestor_gated:                             // allow by the item or an ancestor
 *     allowed_ids: (string|number)[]            //   the item itself, its parent
 *                                               //   (album, season, book) or its
 *                                               //   grandparent (artist, author, show)
 *   label_gated:                                // allow by label (optional)
 *     libraries: (string|number)[]
 *     required_labels: string[]                 //   any of these on item / ancestors
 *     check_ancestors: boolean (default true)
 *   playlist_gated:                             // allow by playlist membership
 *     allowed_playlist_ids: (string|number)[]
 *
 * A source-keyed policy applies the block for the item's `source`; an item from
 * a source with no block is denied. A flat policy applies to every source.
 *
 * Paths are OR-combined; anything else is denied. `decide()` answers in the
 * shape of the access layer's decision (`effect` + `reason`), so a policy can
 * later feed it unchanged.
 *
 * Vendor-agnostic: the gate reads `librarySectionID`, `ratingKey`,
 * `parentRatingKey`, `grandparentRatingKey` and `labels` from the item, and
 * calls injected lookups (`labelLookup`, `playlistMembershipLookup`) for the
 * rest. The composition root wires them to the content sources.
 */
const RULE_KEYS = new Set(['auto_approved_libraries', 'ancestor_gated', 'label_gated', 'playlist_gated']);

/** The rules that apply to `item`: the source's block, the flat policy, or none. */
export function rulesFor(policy, item) {
  if (!policy || typeof policy !== 'object') return null;
  const keys = Object.keys(policy);
  if (keys.some(k => RULE_KEYS.has(k))) return policy;           // flat
  const source = item?.source ?? null;
  const block = source && policy[source];
  return block && typeof block === 'object' ? block : null;    // source-keyed; no block = no rules
}

export class MediaPolicyGate {
  #labelLookup;
  #playlistMembershipLookup;
  #logger;
  #cache = new Map();
  #playlistMembersCache = new Map();   // playlistId → Promise<Set<itemId>>

  /**
   * @param {Object} deps
   * @param {(item: object, opts: { includeAncestors: boolean }) => Promise<string[]>} [deps.labelLookup]
   *   Returns labels considered relevant for the item. Optional.
   * @param {(playlistId: string|number) => Promise<Set<string>>} [deps.playlistMembershipLookup]
   *   Returns the set of member item IDs for a given playlist. Optional.
   * @param {Object} [deps.logger]
   */
  constructor({ labelLookup = null, playlistMembershipLookup = null, logger = console } = {}) {
    this.#labelLookup = labelLookup;
    this.#playlistMembershipLookup = playlistMembershipLookup;
    this.#logger = logger;
  }

  /**
   * @param {Array} items - resolved playable items
   * @param {Object} satellite - satellite with optional media_policy
   * @returns {Promise<Array>} filtered items
   */
  async apply(items, satellite) {
    const policy = satellite?.media_policy;
    if (!policy) return items;
    const out = [];
    for (const item of items) {
      if ((await this.decide(item, policy)).effect === 'allow') out.push(item);
    }
    return out;
  }

  /**
   * Decide one item against a policy.
   * @returns {Promise<{effect: 'allow'|'deny', reason: string}>}
   */
  async decide(item, policy) {
    const rules = rulesFor(policy, item);
    if (!rules) return { effect: 'deny', reason: 'no_rules_for_source' };
    const path = await this.#allowedBy(item, rules);
    return path ? { effect: 'allow', reason: path } : { effect: 'deny', reason: 'not_in_policy' };
  }

  async #allowedBy(item, policy) {
    // Path 1: auto-approved libraries (unconditional allow).
    const libId = String(item?.librarySectionID ?? item?.metadata?.librarySectionID ?? '');
    const auto = (policy.auto_approved_libraries ?? []).map(String);
    if (libId && auto.includes(libId)) return 'library';

    // Path 2: the item or an ancestor (album, season, book; artist, author, show).
    const allowedIds = (policy.ancestor_gated?.allowed_ids ?? []).map(String);
    if (allowedIds.length) {
      const own = [
        item?.ratingKey ?? item?.metadata?.ratingKey,
        item?.parentRatingKey ?? item?.metadata?.parentRatingKey,
        item?.grandparentRatingKey ?? item?.metadata?.grandparentRatingKey,
      ].filter(v => v != null).map(String);
      if (own.some(id => allowedIds.includes(id))) return 'ancestor';
    }

    // Path 3: label-based allow (item or ancestor has a required label).
    if (libId && policy.label_gated) {
      const gated = policy.label_gated;
      const gatedLibs = (gated.libraries ?? []).map(String);
      if (gatedLibs.includes(libId)) {
        const required = new Set((gated.required_labels ?? []).map(s => String(s).toLowerCase()));
        if (required.size > 0) {
          const includeAncestors = gated.check_ancestors !== false;
          const labels = await this.#getLabels(item, includeAncestors);
          if (labels.some(l => required.has(l))) return 'label';
        }
      }
    }

    // Path 4: playlist membership (item is in any allowed playlist).
    if (policy.playlist_gated && this.#playlistMembershipLookup) {
      const allowedIds = (policy.playlist_gated.allowed_playlist_ids ?? []).map(String);
      if (allowedIds.length > 0) {
        const itemKey = String(item?.ratingKey ?? item?.metadata?.ratingKey ?? item?.localId ?? '');
        if (itemKey) {
          for (const playlistId of allowedIds) {
            const members = await this.#getPlaylistMembers(playlistId);
            if (members.has(itemKey)) return 'playlist';
          }
        }
      }
    }

    return false;
  }

  async #getPlaylistMembers(playlistId) {
    if (this.#playlistMembersCache.has(playlistId)) return this.#playlistMembersCache.get(playlistId);
    const promise = (async () => {
      try {
        const set = await this.#playlistMembershipLookup(playlistId);
        return set instanceof Set ? set : new Set();
      } catch (err) {
        this.#logger.warn?.('media.policy.playlist_lookup_failed', {
          playlistId, error: err.message,
        });
        return new Set();
      }
    })();
    this.#playlistMembersCache.set(playlistId, promise);
    return promise;
  }

  async #getLabels(item, includeAncestors) {
    // Item-level labels (vendor-agnostic — every adapter exposes a `labels`
    // array on resolved items, or doesn't and we treat it as []).
    const own = (item?.labels ?? item?.metadata?.labels ?? []).map(s => String(s).toLowerCase());

    if (!includeAncestors || !this.#labelLookup) return own;

    // Caller-provided lookup adds ancestor labels (vendor-aware).
    const cacheKey = `${item?.source ?? '?'}::${item?.id ?? item?.localId ?? '?'}`;
    if (this.#cache.has(cacheKey)) return this.#cache.get(cacheKey);

    let combined = own;
    try {
      const ancestor = await this.#labelLookup(item, { includeAncestors: true });
      const norm = (ancestor ?? []).map(s => String(s).toLowerCase());
      combined = [...own, ...norm];
    } catch (err) {
      this.#logger.warn?.('media.policy.label_lookup_failed', {
        item_id: item?.id, error: err.message,
      });
    }
    this.#cache.set(cacheKey, combined);
    return combined;
  }
}

export default MediaPolicyGate;
