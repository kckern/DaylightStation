/**
 * IShareDestination — somewhere shared content can be delivered that is NOT a
 * screen casting a video: today the Journalist (a journal entry), later a Notebook.
 *
 *   id                       'journal' ... (also the route: POST /to/<id>/text)
 *   label                    what the share sheet calls it (config may rename it)
 *   accepts(shared)          -> boolean: can this take what was shared?
 *   preview?(shared)         -> object|null: extra fields for the share sheet (a title)
 *   deliver(shared, sharer)  -> Promise<{ ok: true, ...summary } | { ok: false, reason, retryAfterSeconds? }>
 *   allows?(deviceKey, username) -> boolean: the destination's own device binding (narrows the share binding)
 *   maxAgeMs?                how old a share may be; absent = no limit (only screens refuse a stale share)
 *
 * `shared`  = { text, url|null }       the shared text verbatim, and its first URL
 * `sharer`  = { username, inputId, capturedAt }
 * `reason`  = 'unavailable' (not configured: try later)
 *           | 'daily_limit' (its allowance is used; with `retryAfterSeconds`)
 *           | 'unknown_user'
 *
 * A destination never logs the text.
 *
 * Reference: __docs/reference/core/share.md (Adding a share destination)
 */
export function isShareDestination(obj) {
  return !!obj && typeof obj.id === 'string' && obj.id.length > 0
    && typeof obj.accepts === 'function' && typeof obj.deliver === 'function';
}

export default isShareDestination;
