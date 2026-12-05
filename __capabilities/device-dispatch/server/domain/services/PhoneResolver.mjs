/**
 * Phone resolver: a dialed code, looked up in the household's code list.
 * A code carries the same content fields as an NFC tag. Precedence:
 * reader defaults < code entry.
 *
 * Only listed codes resolve, unless the reader sets `dial_plex`: then any other
 * number is taken as a Plex rating key.
 *
 * Layer: DOMAIN service (2_domains/trigger/services). Stateless.
 * @module domains/trigger/services/PhoneResolver
 */
import { expandShorthand } from "./NfcResolver.mjs";

const FIELDS = new Set(['action', 'target', 'content', 'note']);

export class PhoneResolver {
  static resolve({ location, value, registry, contentIdResolver }) {
    const reader = registry?.locations?.[location];
    let entry = reader && Object.hasOwn(registry.codes || {}, value) ? registry.codes[value] : null;
    // dial_plex: a number that is not a listed code is a Plex rating key.
    if (!entry && reader?.dial_plex && /^\d{1,9}$/.test(value)) entry = { plex: Number(value) };
    if (!entry) return null;

    const merged = { ...(reader.defaults || {}), ...entry };
    let content = merged.content;
    let consumed = null;
    if (!content) {
      const { action, target, note, ...candidates } = merged;
      const shorthand = expandShorthand(candidates, contentIdResolver);
      if (shorthand) ({ compound: content, key: consumed } = shorthand);
    }
    if (!content) return null;

    const params = {};
    for (const [k, v] of Object.entries(merged)) {
      if (!FIELDS.has(k) && k !== consumed) params[k] = v;
    }
    return {
      action: merged.action ?? reader.action,
      target: merged.target ?? reader.target,
      location,
      content,
      params,
    };
  }
}

export default PhoneResolver;
