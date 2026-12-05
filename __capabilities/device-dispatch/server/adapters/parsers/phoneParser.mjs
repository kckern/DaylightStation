/**
 * Parser for triggers/phone.yml: the phone readers and the dial-code list.
 *
 *   readers:
 *     <location>: { target, action, auth_token, listen: { port, prefix, host }, ...defaults }
 *   codes:
 *     '<digits>': { plex: 123, note: ..., ...fields }   # same fields as an NFC tag
 *
 * With `onSkip`, a bad reader or code is reported and dropped on its own.
 *
 * Layer: ADAPTER (1_adapters/trigger/parsers). Pure.
 * @module adapters/trigger/parsers/phoneParser
 */
import { ValidationError } from '#domains/core/errors/ValidationError.mjs';
import { assertSafeKey } from "./safeKey.mjs";
import { isolateEntry } from "./sourcesParser.mjs";

const RESERVED = new Set(['target', 'action', 'auth_token', 'listen', 'dial_plex', 'media_policy']);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const invalid = (message, field) => new ValidationError(message, { code: 'INVALID_PHONE_CONFIG', field });

function parseListen(raw, location) {
  if (raw === undefined || raw === null) return null;
  const port = Number(raw.port);
  const prefix = String(raw.prefix ?? '');  // empty: every dialed number is a code
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalid(`phone reader "${location}": listen.port must be a port number`, location);
  if (!/^\d*$/.test(prefix)) throw invalid(`phone reader "${location}": listen.prefix must be digits`, location);
  return { port, prefix, host: raw.host ? String(raw.host) : null };
}

export function parsePhone(raw, { onSkip = null } = {}) {
  const out = { locations: {}, codes: {} };
  if (!raw) return out;
  if (!isPlainObject(raw)) throw invalid('phone.yml root must be an object');

  for (const [location, entry] of Object.entries(raw.readers || {})) {
    isolateEntry(onSkip, 'source', location, () => {
      assertSafeKey(location, 'location');
      if (!isPlainObject(entry) || typeof entry.target !== 'string' || !entry.target) {
        throw invalid(`phone reader "${location}" must declare a target device`, location);
      }
      const defaults = {};
      for (const [k, v] of Object.entries(entry)) {
        if (!RESERVED.has(k)) defaults[assertSafeKey(k, 'reader default', location)] = v;
      }
      out.locations[location] = {
        target: entry.target,
        action: entry.action ?? 'play',
        auth_token: entry.auth_token ?? null,
        dial_plex: entry.dial_plex === true,
        media_policy: isPlainObject(entry.media_policy) ? entry.media_policy : null,
        listen: parseListen(entry.listen, location),
        defaults,
      };
      return true;
    });
  }

  for (const [code, entry] of Object.entries(raw.codes || {})) {
    isolateEntry(onSkip, 'tag', code, () => {
      if (!/^\d+$/.test(code)) throw invalid(`dial code "${code}" must be digits`, code);
      if (!isPlainObject(entry)) throw invalid(`dial code "${code}" must be an object`, code);
      for (const k of Object.keys(entry)) assertSafeKey(k, 'code field', code);
      out.codes[code] = entry;
      return true;
    });
  }
  return out;
}

export default parsePhone;
