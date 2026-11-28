/**
 * The Journalist as a share destination (IShareDestination): non-castable shared text
 * becomes a journal entry, through the SAME text quick-input intake the phone's text
 * input uses (its ledger, its daily allowance, its reply in the user's conversation).
 * The text is delivered verbatim, a link included. It is never logged.
 *
 * Reference: __docs/reference/core/share.md (Adding a share destination)
 */
export const JOURNAL_DESTINATION_ID = 'journal';
const MAX_BYTES = 16 * 1024;
const INPUT_ID = /^[A-Za-z0-9_-]{1,61}$/;

/** At most `max` bytes of UTF-8, cut on a character boundary. */
export function clipUtf8(text, max = MAX_BYTES) {
  const bytes = Buffer.from(String(text), 'utf8');
  if (bytes.length <= max) return bytes;
  let end = max;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;   // do not end inside a character
  return bytes.subarray(0, end);
}

/** The Journalist input id for a share: `sh_` + the share's id, hashed when it would not fit (never truncated: two long ids must stay two). */
export async function journalInputId(inputId) {
  const id = String(inputId ?? '');
  if (INPUT_ID.test(id)) return `sh_${id}`;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
  return `sh_${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 40)}`;
}

/**
 * @param {object} deps
 * @param {() => ({ available(): boolean, conversationFor(u): string|null, submit(cmd): Promise<{kind:string}> }|null)} deps.endpoint
 *   the Journalist's text QuickInputEndpoint, read when needed (it is built after the share router)
 */
export function createJournalShareDestination({ endpoint, label = 'Journal', logger = console } = {}) {
  return {
    id: JOURNAL_DESTINATION_ID,
    label,
    // No age limit: a note is as good late as early (only a screen refuses a stale share).
    // The Journalist's own device binding: the share binding alone does not admit a phone to the journal.
    allows: (deviceKey, username) => {
      const ep = endpoint?.();
      return ep ? Boolean(ep.deviceAllowed?.(`fleet:${deviceKey}`, username)) : null;   // null: not built yet (early boot)
    },
    accepts: (shared) => typeof shared?.text === 'string' && shared.text.trim().length > 0,

    async deliver(shared, { username, inputId, capturedAt = null } = {}) {
      const ep = endpoint?.();
      if (!ep?.available?.()) return { ok: false, reason: 'unavailable' };
      const conversationId = ep.conversationFor(username);
      if (!conversationId) return { ok: false, reason: 'unknown_user' };
      const body = clipUtf8(String(shared.text).trim());
      // The share's input id, prefixed: the same share retried is one entry, never a second.
      const id = await journalInputId(inputId);
      let result;
      try {
        result = await ep.submit({ conversationId, username, inputId: id, body, mimeType: 'text/plain', recordedAt: capturedAt instanceof Date ? capturedAt.getTime() : null });
      } catch (error) {
        logger.warn?.('share.journal.failed', { reason: 'error', error: String(error.message).slice(0, 80) });
        return { ok: false, reason: 'unavailable' };
      }
      if (['accepted', 'duplicate', 'resumed'].includes(result?.kind)) {
        logger.info?.('share.journal.saved', { bytes: body.length, duplicate: result.kind !== 'accepted' });
        return { ok: true };
      }
      logger.warn?.('share.journal.failed', { reason: result?.kind ?? 'unknown' });
      if (result?.kind === 'daily_limit') return { ok: false, reason: 'daily_limit', retryAfterSeconds: result.retryAfterSeconds };
      return { ok: false, reason: result?.kind === 'unavailable' ? 'unavailable' : 'unusable' };
    },
  };
}

export default createJournalShareDestination;
