import { ListableItem } from "../../../../../../__capabilities/content-catalog/server/items.mjs";
import { PlayableItem } from "../../../../../../__capabilities/content-catalog/server/items.mjs";

// An audiobook: heard in order, resumed in the part you were in (orderedWork.mjs).
const LIBRARY_KIND = 'books';
// Part handles kept for reuse; past this the oldest is forgotten (its lease is left
// to expire). Mirrors LibbyStreamLeaseService's maxRecords (512): the store holds no more.
const MAX_KEPT_HANDLES = 512;
// A kept handle is handed out again only with this much of its absolute life left
// (a lease lives at most 12 h from issue and cannot be extended): one minted when
// Continue listening rendered in the morning must not be the one an evening play
// starts on, then dies under mid-part.
const MIN_REUSE_LIFE_MS = 6 * 60 * 60 * 1000;

function parseId(value) {
  const localId = String(value || '').replace(/^libby:/, '');
  const match = /^loan\/(\d+)\/(\d+)(?:\/part\/([a-z0-9._~-]+))?$/.exec(localId);
  return match ? { localId, cardId: match[1], titleId: match[2], partKey: match[3] || null } : null;
}

/** Content adapter for explicitly addressed active Libby audiobook loans. */
export class LibbyAdapter {
  #client;
  #leases;
  #proxyPath;
  #now;
  #loanReuseMs;
  #loanWindows = new Map();
  #opening = new Map();
  #handles = new Map();

  constructor({ client, leases, proxyPath = '/api/v1/proxy/libby/stream', now = Date.now, loanReuseMs = 60_000 } = {}) {
    if (!client?.openLoan) throw new Error('LibbyAdapter requires client');
    if (!leases?.issue) throw new Error('LibbyAdapter requires leases');
    if (typeof now !== 'function') throw new Error('LibbyAdapter requires clock');
    if (!Number.isFinite(loanReuseMs) || loanReuseMs < 0) throw new Error('LibbyAdapter requires non-negative loan reuse window');
    this.#client = client;
    this.#leases = leases;
    this.#proxyPath = proxyPath.replace(/\/$/, '');
    this.#now = now;
    this.#loanReuseMs = loanReuseMs;
  }

  get source() { return 'libby'; }
  get prefixes() { return [{ prefix: 'libby' }]; }

  async #loan(parsed) {
    const key = `${parsed.cardId}/${parsed.titleId}`;
    const now = this.#now();
    const cached = this.#loanWindows.get(key);
    if (cached && now < cached.reuseUntil && now < cached.loanExpiresAt) return cached.loan;

    // Two parts of one book on a cold cache share one open (one sidecar fulfillment).
    const inFlight = this.#opening.get(key);
    if (inFlight) return inFlight;
    this.#loanWindows.delete(key);
    const opening = this.#open(parsed, key);
    this.#opening.set(key, opening);
    try { return await opening; } finally { this.#opening.delete(key); }
  }

  async #open(parsed, key) {
    const loan = await this.#client.openLoan({ cardId: parsed.cardId, titleId: parsed.titleId });
    const now = this.#now();
    const loanExpiresAt = Number.isFinite(loan?.expiresAt) ? loan.expiresAt : Infinity;
    const reuseUntil = Math.min(now + this.#loanReuseMs, loanExpiresAt);
    if (now < reuseUntil) this.#loanWindows.set(key, { loan, reuseUntil, loanExpiresAt });
    return loan;
  }

  #coverPath(parsed) {
    return `/api/v1/proxy/libby/cover/${encodeURIComponent(parsed.cardId)}/${encodeURIComponent(parsed.titleId)}`;
  }

  /**
   * The part's stream handle: the one already issued while its lease lives (with
   * MIN_REUSE_LIFE_MS left) and the loan is the same borrow (same expiry), else a
   * new one. Re-listing a book (Continue listening every few minutes) must not mint
   * leases until the store evicts the one that is playing. The lease is only peeked:
   * listing is not a use, and the stream refreshes its own part from the loan.
   */
  #handleFor(parsed, loan, part) {
    const key = `${parsed.cardId}/${parsed.titleId}/${part.key}`;
    const kept = this.#handles.get(key);
    if (kept && kept.loanExpiresAt === (loan.expiresAt ?? null) && typeof this.#leases.peek === 'function') {
      const found = this.#leases.peek(kept.handle);
      const left = Number(found?.lease?.absoluteExpiresAt) - this.#now();
      if (found?.kind === 'found' && left >= MIN_REUSE_LIFE_MS) return kept.handle;
    }
    this.#handles.delete(key);
    const { handle } = this.#leases.issue({ loan, part });
    this.#handles.set(key, { handle, loanExpiresAt: loan.expiresAt ?? null });
    while (this.#handles.size > MAX_KEPT_HANDLES) this.#handles.delete(this.#handles.keys().next().value);
    return handle;
  }

  #partItem(parsed, loan, part) {
    const handle = this.#handleFor(parsed, loan, part);
    return new PlayableItem({
      id: `libby:loan/${parsed.cardId}/${parsed.titleId}/part/${part.key}`,
      source: 'libby', title: part.title || `${loan.title} — Part ${part.index + 1}`,
      mediaType: 'audio', mediaUrl: `${this.#proxyPath}/${handle}`,
      duration: part.duration, resumable: true, thumbnail: this.#coverPath(parsed),
      description: loan.description,
      metadata: {
        type: 'track', provider: 'libby', libraryKind: LIBRARY_KIND, subtitle: loan.subtitle, author: loan.author, narrator: loan.narrator,
        // The book, as its local id: Continue listening folds a book's parts into one row by it.
        parentId: `loan/${parsed.cardId}/${parsed.titleId}`, parentTitle: loan.title, partIndex: part.index, loanExpiresAt: loan.expiresAt,
      },
      continuous: true,
    });
  }

  async getItem(id) {
    const parsed = parseId(id);
    if (!parsed) return null;
    const loan = await this.#loan(parsed);
    if (parsed.partKey) {
      const part = loan.parts.find((candidate) => candidate.key === parsed.partKey);
      return part ? this.#partItem(parsed, loan, part) : null;
    }
    return new ListableItem({
      id: `libby:loan/${parsed.cardId}/${parsed.titleId}`,
      source: 'libby', title: loan.title, itemType: 'container', childCount: loan.parts.length,
      mediaType: 'audio', thumbnail: this.#coverPath(parsed), description: loan.description,
      metadata: { type: 'audiobook', provider: 'libby', libraryKind: LIBRARY_KIND, subtitle: loan.subtitle, author: loan.author, narrator: loan.narrator, loanExpiresAt: loan.expiresAt },
    });
  }

  async getList(id) { return this.resolvePlayables(id); }

  async resolvePlayables(id) {
    const parsed = parseId(id);
    if (!parsed || parsed.partKey) return [];
    const loan = await this.#loan(parsed);
    return loan.parts.map((part) => this.#partItem(parsed, loan, part));
  }

  async resolveSiblings() { return null; }
  getStoragePath() { return 'libby'; }

  getCapabilities(item) {
    if (item?.itemType === 'container') return ['listable', 'queueable'];
    return item?.mediaUrl ? ['playable'] : [];
  }
}

export default LibbyAdapter;
