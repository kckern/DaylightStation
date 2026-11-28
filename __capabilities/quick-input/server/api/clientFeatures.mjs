/**
 * The features a client advertises in `X-Daylight-Share-Features` (a comma list). One parser for every route that
 * reads them: lower-cased, each a short slug, at most 8; anything else is dropped.
 */
export function parseClientFeatures(header) {
  return String(header ?? '').split(',').map((f) => f.trim().toLowerCase())
    .filter((f) => /^[a-z0-9-]{1,24}$/.test(f)).slice(0, 8);
}
