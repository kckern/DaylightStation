/**
 * LibbySharedMediaSource — the share router's Libby source (ISharedMediaSource, DIRECT: `resolve`, no `fetch`).
 * A Libby link shared from the phone names a title; when that title is an active audiobook loan on one of the
 * household's cards, the share plays the loan (`libby:loan/<cardId>/<titleId>`) with no fetch.
 *
 *   https://share.libbyapp.com/title/<titleId>          (the Libby app's share sheet: no card)
 *   https://libbyapp.com/open/loan/<cardId>/<titleId>   (a Libby web loan link)
 *
 * Only the digit ids are kept from a link; anything else is not this source's (null). The link itself is never
 * logged. The loan list is one `client.sync()`; a sync is reused for SYNC_MEMO_MS so the share sheet's preview
 * and the send that follows it ask Libby once.
 *
 * Reference: __docs/reference/core/share.md
 */
import { ISharedMediaSource } from "../../../../../../__app_modules/media/media/server/application/share/ports/ISharedMediaSource.mjs";

export const LIBBY_PROVIDER = 'libby';
/** A loan list read is reused this long (a preview, then the send seconds later). */
export const SYNC_MEMO_MS = 30_000;

const DIGITS = /^\d{1,20}$/;
const SHARE_HOST = 'share.libbyapp.com';
const WEB_HOST = 'libbyapp.com';

export class LibbySharedMediaSource extends ISharedMediaSource {
  #client;
  #logger;
  #now;
  #memo = null; // { at, state }

  constructor({ client, logger = console, now = Date.now } = {}) {
    super();
    if (typeof client?.sync !== 'function') throw new Error('LibbySharedMediaSource requires a client with sync()');
    this.#client = client;
    this.#logger = logger;
    this.#now = now;
  }

  get label() { return 'Libby audiobook'; }

  /** OverDrive's cover CDN (img1.od-cdn.com, …): the share image relay matches the host and its subdomains. */
  get imageHosts() { return ['od-cdn.com']; }

  recognize(url) {
    let parsed;
    try { parsed = new URL(String(url ?? '')); } catch { return null; }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return null;
    const host = parsed.hostname.toLowerCase();
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (host === SHARE_HOST && parts.length === 2 && parts[0] === 'title' && DIGITS.test(parts[1])) {
      return { provider: LIBBY_PROVIDER, sourceId: parts[1] };
    }
    if (host === WEB_HOST && parts.length === 4 && parts[0] === 'open' && parts[1] === 'loan'
      && DIGITS.test(parts[2]) && DIGITS.test(parts[3])) {
      return { provider: LIBBY_PROVIDER, sourceId: `${parts[2]}/${parts[3]}` };
    }
    return null;
  }

  async resolve(sourceId, { signal } = {}) {
    const ids = String(sourceId ?? '').split('/');
    const [cardId, titleId] = ids.length === 2 ? ids : [null, ids[0]];
    if (ids.length > 2 || !DIGITS.test(titleId ?? '') || (cardId !== null && !DIGITS.test(cardId))) {
      return { declined: 'not-loaned' };
    }
    const state = await this.#sync(signal);
    const loan = (state?.loans || []).find((item) => String(item?.id) === titleId
      && (cardId === null || String(item?.cardId) === cardId));
    const answer = this.#answerFor(loan, titleId);
    this.#logger.info?.('libby.share.resolved', { titleId, outcome: answer.declined ?? 'played' });
    return answer;
  }

  #answerFor(loan, titleId) {
    if (!loan) return { declined: 'not-loaned' };
    if (loan.type?.id !== 'audiobook') return { declined: 'not-audiobook' };
    const expiresAt = Date.parse(loan.expireDate || loan.expires || '');
    if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) return { declined: 'not-loaned' };
    // The player opens the loan through getActiveLoan, which refuses a loan with no website identity.
    if (!['string', 'number'].includes(typeof loan.websiteId) || !String(loan.websiteId).trim()) return { declined: 'unavailable' };
    return {
      contentId: `libby:loan/${String(loan.cardId)}/${titleId}`, load: 'queue', mediaKind: 'audio',
      title: loan.title || null, channel: loan.firstCreatorName ?? null,
      thumbnail: loan.covers?.cover510Wide?.href ?? loan.covers?.cover300Wide?.href ?? null, durationSec: null,
    };
  }

  async #sync(signal) {
    const memo = this.#memo;
    if (memo && this.#now() - memo.at < SYNC_MEMO_MS) return memo.state;
    const state = await this.#client.sync({ signal });
    this.#memo = { at: this.#now(), state };
    return state;
  }
}

export default LibbySharedMediaSource;
