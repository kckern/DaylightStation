/**
 * TextService: one text answer for every text kind (spec 4.2) and the household's
 * anchors ("The reading is here", spec 4.4).
 *
 * `item(source, localId)` resolves the canonical text item (plan P1) through the
 * content catalog, turns its verses, paragraphs or stanzas into blocks, and answers
 * the timing home knows: `estimated` (lead-in and tail from the collection manifest)
 * or `anchored` (anchors saved for this text revision and recording).
 *
 * `rev` is the text-only hash anchors are validated against. `etag` (beside `text`,
 * not in it) also changes when the timing changes; the router sends it as the ETag.
 *
 * Layer: APPLICATION. Depends on the content catalog gateway, ITextAnchorStore and a
 * manifest timing reader, all injected.
 */
import { canonicalTextId, textKindOf } from '../../domain/text/textIds.mjs';
import { scriptureBlocks, talkBlocks, stanzaBlocks, talkByline } from '../../domain/text/textBlocks.mjs';
import { timingAnswer, mergeAnchor, textRev, timedIndexes, textEtag } from '../../domain/text/textTiming.mjs';

const DEFAULT_RECORDING = 'default';
const errorText = (err) => String(err?.message ?? err);

/** A YAML date (js-yaml reads `2025-10-04` as a Date) or a string, as `YYYY-MM-DD`. */
function dayOf(v) {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString().slice(0, 10);
  return v == null || v === '' ? undefined : String(v);
}

/** Drops undefined and null fields (the answer never carries `session: null`). */
/** A playable item (PlayableItem.isPlayable, or a plain item with media). Containers are not text items. */
function isPlayableItem(item) {
  return typeof item?.isPlayable === 'function' ? Boolean(item.isPlayable()) : Boolean(item?.mediaUrl);
}

function compact(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

export class TextService {
  #catalog;
  #anchors;
  #manifestTiming;
  #logger;

  /**
   * @param {object} deps
   * @param {{resolve:Function, getItem:Function}} deps.contentCatalog the content catalog gateway
   * @param {import('../ports/ITextAnchorStore.mjs').ITextAnchorStore} deps.anchorStore
   * @param {(kind:string, recording:string)=>{leadInMs:number, tailMs:number}} deps.manifestTiming
   * @param {object} [deps.logger] structured logger
   */
  constructor({ contentCatalog, anchorStore, manifestTiming, logger = {} } = {}) {
    if (!contentCatalog) throw new TypeError('TextService requires contentCatalog');
    if (!anchorStore) throw new TypeError('TextService requires anchorStore');
    this.#catalog = contentCatalog;
    this.#anchors = anchorStore;
    this.#manifestTiming = typeof manifestTiming === 'function' ? manifestTiming : () => ({ leadInMs: 0, tailMs: 0 });
    this.#logger = logger || {};
  }

  /**
   * @returns {Promise<{kind:'ok', text:object, etag:string} | {kind:'none', id:string} | {kind:'not_found'} | {kind:'failed'}>}
   */
  async item(source, localId) {
    const started = Date.now();
    const got = await this.#build(source, localId);
    if (got.kind === 'ok') {
      this.#logger.sampled?.('text.item.served', {
        source, kind: got.text.kind, blocks: got.text.blocks.length, timing: got.text.timing.source, ms: Date.now() - started,
      }, { level: 'debug', maxPerMinute: 30, aggregate: true });
      return { kind: 'ok', text: got.text, etag: got.etag };
    } else if (got.kind === 'none') {
      this.#logger.info?.('text.item.none', { source, id: got.id });
    }
    return got;
  }

  /**
   * Records one anchor `{block, positionMs, rev}` for the item's recording.
   * @returns {Promise<{kind:'ok', timing:object, deltaMs:number, etag:string} | {kind:'refused', why:string}
   *   | {kind:'none', id:string} | {kind:'not_found'} | {kind:'failed'}>}
   */
  async anchor(source, localId, { block, positionMs, rev } = {}) {
    const got = await this.#build(source, localId);
    if (got.kind !== 'ok') return got;
    // An anchor file that could not be read must never be replaced by one holding only
    // this press: fail the post (already logged once by the load) and save nothing.
    if (got.anchorsUnreadable) return { kind: 'failed' };
    const { id, kind, blocks } = got.text;
    const recording = got.recording;
    // Re-read, merge and save with no await in between: #build awaited the catalog, so
    // its copy may be older than another post's save (two concurrent presses would
    // otherwise keep only the last). #build's copy stays the GET timing and deltaMs baseline.
    const current = this.#loadAnchors(id, recording);
    if (current.unreadable) return { kind: 'failed' };
    const merged = mergeAnchor(current.anchors, { block, positionMs, rev }, { blocks, rev: got.text.rev });
    if (!merged.ok) {
      this.#logger.warn?.('text.anchor.refused', { source, id, block, why: merged.why });
      return { kind: 'refused', why: merged.why };
    }
    // Everything the answer needs is computed before the save, so a save is never
    // followed by a failed request.
    const timing = timingAnswer({ blocks, anchors: merged.anchors, ...this.#timing(kind, recording) });
    try {
      this.#anchors.save(id, recording, merged.anchors);
    } catch (err) {
      this.#logger.warn?.('text.anchor.failed', { source, id, recording, error: errorText(err) });
      return { kind: 'failed' };
    }
    // Best effort, for the log only: how far the press moved the start home had for this block.
    const deltaMs = Math.round(positionMs - (got.text.timing.starts?.[block] ?? positionMs));
    this.#logger.info?.('text.anchor.saved', { source, id, block, recording, deltaMs });
    return { kind: 'ok', timing, deltaMs, etag: textEtag(got.text.rev, timing) };
  }

  async #build(source, localId) {
    const requested = canonicalTextId(`${source}:${localId}`);
    const kind = textKindOf(requested);
    if (!kind) return { kind: 'not_found' };
    let item;
    try {
      const resolution = this.#catalog.resolve(requested);
      item = resolution ? await this.#catalog.getItem(resolution) : null;
    } catch (err) {
      this.#logger.warn?.('text.item.failed', { source, id: requested, error: errorText(err) });
      return { kind: 'failed' };
    }
    // A container (a conference, a collection) is not a text item: 404, never 204.
    if (!item || !isPlayableItem(item)) return { kind: 'not_found' };
    // A scripture container request (`readalong:scripture/bom`) answers the chapter the catalog picked:
    // the text, its anchors and its id are that chapter's.
    const own = item.id ? canonicalTextId(item.id) : null;
    // Talks only: LocalContentAdapter answers a conference id (`talk:ldsgc/ldsgc202510`)
    // or a folder alias (a `latest`-style id) with a talk it picked from the folder.
    // Neither has text of its own, so a talk that is not the one asked for is
    // not_found (scripture keeps the chapter pick for a volume id).
    if (kind === 'talk' && own && own !== requested) return { kind: 'not_found' };
    const id = own && textKindOf(own) === kind ? own : requested;
    const blocks = this.#blocks(kind, item);
    if (!timedIndexes(blocks).length) return { kind: 'none', id };
    const rev = textRev(blocks);
    const recording = this.#recording(kind, item);
    const { anchors: savedAnchors, unreadable } = this.#loadAnchors(id, recording);
    const anchors = savedAnchors.filter(a => a.rev === rev);
    const timing = timingAnswer({ blocks, anchors, ...this.#timing(kind, recording) });
    return {
      kind: 'ok',
      text: { id, kind, ...this.#heading(kind, item, recording), blocks, timing, rev },
      etag: textEtag(rev, timing),
      recording,
      anchorsUnreadable: unreadable,
    };
  }

  #blocks(kind, item) {
    if (kind === 'scripture') return scriptureBlocks(item.content?.data ?? item.metadata?.verses);
    if (kind === 'talk') return talkBlocks(item.metadata?.content ?? item.content?.data);
    return stanzaBlocks(item.content?.data ?? item.metadata?.verses);
  }

  /** Scripture: the resolved audio recording (plan P6); every other kind: `default`. */
  #recording(kind, item) {
    if (kind !== 'scripture') return DEFAULT_RECORDING;
    return item.metadata?.resolved?.audioRecording || DEFAULT_RECORDING;
  }

  #heading(kind, item, recording) {
    const md = item.metadata || {};
    const title = item.title ?? '';
    if (kind === 'scripture') {
      const r = md.resolved || {};
      const m = /^(.*?)\s+(\d+)$/.exec(String(title).trim());
      return {
        title,
        byline: md.parentTitle ?? '',
        context: compact({ volume: r.volume, book: m ? m[1] : title, chapter: m ? Number(m[2]) : undefined, version: r.textVersion, recording }),
      };
    }
    if (kind === 'talk') {
      // Adapters put the byline in speaker and the office beside it (textMetadata); talkByline
      // is idempotent on a clean name and still splits a raw line from an older item.
      const parsed = talkByline(md.speaker);
      const office = md.office ?? parsed.office;
      // Session only when the data names one (plan P2); never derived from the file number.
      return { title, byline: parsed.byline, context: compact({ conference: md.conference ?? md.parentTitle, session: md.session, date: dayOf(md.date), office }) };
    }
    if (kind === 'poem') return { title, byline: md.author ?? '', context: {} };
    const number = md.number ?? md.hymn_num;
    return { title, byline: number != null ? `Hymn ${number}` : '', context: compact({ number }) };
  }

  /** The saved anchors; a store that throws is logged once and read as none (`unreadable`). */
  #loadAnchors(id, recording) {
    try {
      return { anchors: this.#anchors.load(id, recording) || [], unreadable: false };
    } catch (err) {
      this.#logger.warn?.('text.anchor.load-failed', { id, recording, error: errorText(err) });
      return { anchors: [], unreadable: true };
    }
  }

  /** Lead-in and tail; a manifest that cannot be read never fails the request. */
  #timing(kind, recording) {
    try {
      return this.#manifestTiming(kind, recording) || { leadInMs: 0, tailMs: 0 };
    } catch (err) {
      this.#logger.warn?.('text.timing.manifest-failed', { kind, recording, error: errorText(err) });
      return { leadInMs: 0, tailMs: 0 };
    }
  }
}

export default TextService;
