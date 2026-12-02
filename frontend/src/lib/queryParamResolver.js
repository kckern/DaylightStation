import { DaylightAPI } from './api.mjs';

let legacyPrefixMap = null;

/**
 * Load legacy prefix mapping from backend config
 */
async function loadPrefixMap() {
  if (legacyPrefixMap) return legacyPrefixMap;

  try {
    const config = await DaylightAPI('api/v1/config/content-prefixes');
    legacyPrefixMap = config?.legacy || {};
  } catch {
    // Fallback to hardcoded if config unavailable
    legacyPrefixMap = {
      hymn: 'singalong:hymn',
      primary: 'singalong:primary',
      scripture: 'readalong:scripture',
      // talk: is its own source (local-content); readalong:talks/… answers the same item.
      talk: 'talk:',
      poem: 'readalong:poetry'
    };
  }
  return legacyPrefixMap;
}

/**
 * Resolve legacy query params to canonical contentId
 * @param {Object} params - URL query params
 * @returns {Promise<{contentId: string, queue?: boolean} | null>}
 */
export async function resolvePlayParams(params) {
  const prefixMap = await loadPrefixMap();

  // Check legacy params
  for (const [legacyKey, canonicalPrefix] of Object.entries(prefixMap)) {
    if (params[legacyKey]) {
      // "source:" maps the value straight on; "source:path" joins it with a slash.
      const sep = canonicalPrefix.endsWith(':') ? '' : '/';
      return {
        contentId: `${canonicalPrefix}${sep}${params[legacyKey]}`
      };
    }
  }

  // New canonical format
  if (params.play) {
    return { contentId: params.play };
  }
  if (params.queue) {
    return { contentId: params.queue, queue: true };
  }

  return null;
}

export default { resolvePlayParams };
