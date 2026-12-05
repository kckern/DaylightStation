/**
 * Phone resolver: a dialed code, looked up in the household's code list.
 * A code carries the same content fields as an NFC tag. Precedence:
 * reader defaults < code entry.
 *
 * Only listed codes resolve, so dialing a number can never reach arbitrary
 * library content.
 *
 * Layer: DOMAIN service (2_domains/trigger/services). Stateless.
 * @module domains/trigger/services/PhoneResolver
 */
import { expandShorthand } from "./NfcResolver.mjs";

const FIELDS = new Set(['action', 'target', 'content', 'note']);

export class PhoneResolver {
  static resolve({ location, value, registry, contentIdResolver }) {
    const reader = registry?.locations?.[location];
    const entry = reader && Object.hasOwn(registry.codes || {}, value) ? registry.codes[value] : null;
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
