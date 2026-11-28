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

/**
 * @param {object} deps
 * @param {() => ({ available(): boolean, conversationFor(u): string|null, submit(cmd): Promise<{kind:string}> }|null)} deps.endpoint
 *   the Journalist's text QuickInputEndpoint, read when needed (it is built after the share router)
 */
export function createJournalShareDestination({ endpoint, label = 'Journal', logger = console } = {}) {
  return {
    id: JOURNAL_DESTINATION_ID,
    label,
    accepts: (shared) => typeof shared?.text === 'string' && shared.text.trim().length > 0,

    async deliver(shared, { username, inputId } = {}) {
      const ep = endpoint?.();
      if (!ep?.available?.()) return { ok: false, reason: 'unavailable' };
      const conversationId = ep.conversationFor(username);
      if (!conversationId) return { ok: false, reason: 'unknown_user' };
      const body = Buffer.from(String(shared.text).trim().slice(0, MAX_BYTES), 'utf8');
      // The share's input id, prefixed: the same share retried is one entry, never a second.
      const id = `sh_${String(inputId ?? '').replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 64);
      let result;
      try {
        result = await ep.submit({ conversationId, username, inputId: id, body, mimeType: 'text/plain', recordedAt: null });
      } catch (error) {
        logger.warn?.('share.journal.failed', { reason: 'error', error: String(error.message).slice(0, 80) });
        return { ok: false, reason: 'unavailable' };
      }
      if (['accepted', 'duplicate', 'resumed'].includes(result?.kind)) {
        logger.info?.('share.journal.saved', { bytes: body.length, duplicate: result.kind !== 'accepted' });
        return { ok: true };
      }
      logger.warn?.('share.journal.failed', { reason: result?.kind ?? 'unknown' });
      return { ok: false, reason: result?.kind === 'daily_limit' || result?.kind === 'unavailable' ? 'unavailable' : 'unusable' };
    },
  };
}

export default createJournalShareDestination;
