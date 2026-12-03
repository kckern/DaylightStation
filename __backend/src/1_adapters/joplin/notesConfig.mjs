const KEYS = [
  ['data_api_url', 'JOPLIN_DATA_API_URL', 'url'],
  ['data_api_token', 'JOPLIN_DATA_API_TOKEN', 'token'],
  ['owner', 'JOPLIN_OWNER', 'owner'],
];

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/**
 * Notes connection settings: household auth file `joplin.yml` first, process
 * env as fallback, per key. Empty strings count as unset. `missing` lists the
 * file-style key names still unset (never values).
 */
export function resolveNotesConfig({ getHouseholdAuth, env = process.env } = {}) {
  let auth = {};
  try { auth = getHouseholdAuth?.('joplin') || {}; } catch { auth = {}; }
  const out = { source: 'none', missing: [] };
  let fromFile = false;
  let fromEnv = false;
  for (const [fileKey, envKey, prop] of KEYS) {
    const f = clean(auth[fileKey]);
    const e = clean(env?.[envKey]);
    out[prop] = f ?? e;
    if (f) fromFile = true; else if (e) fromEnv = true;
    if (!out[prop]) out.missing.push(fileKey);
  }
  out.source = fromFile ? 'file' : fromEnv ? 'env' : 'none';
  return out;
}
