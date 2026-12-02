// __backend/src/1_adapters/secrets/InfisicalOverlaySecretsProvider.mjs

import yaml from 'js-yaml';
import { ISecretsProvider } from '#system/secrets/ISecretsProvider.mjs';

/**
 * Wraps the file-backed secrets provider and overrides selected household
 * auth entries with values read from Infisical at boot.
 *
 * Only reads are overridden. Every other call, and every household auth name
 * that is not mapped (or failed to load), goes to the inner provider, so the
 * YAML under household/auth/ stays the fallback.
 *
 * Mapping (system config `secrets.infisical.householdAuth`):
 *   daylight-android: { path: /home/daylight-android, secret: DAYLIGHT_ANDROID_PRIVATE, format: yaml }
 *
 * Logs carry names, counts and top-level keys. Never a value, and never a
 * parser message (a js-yaml error quotes the offending source line).
 */

export const DEFAULT_BOOT_TIMEOUT_MS = 5000;
export const DEFAULT_RETRY_DELAY_MS = 60_000;

function describeCause(err) {
  if (!err) return 'unknown';
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return 'timeout';
  if (err.name === 'YAMLException') {
    const line = Number.isInteger(err.mark?.line) ? ` at line ${err.mark.line + 1}` : '';
    return `yaml parse error${line}`;
  }
  if (err.name === 'InfisicalError' || err.name === 'SecretFormatError') return err.message;
  // Network errors (fetch failed, ECONNREFUSED, ENOTFOUND): name + code only.
  const code = err.cause?.code ?? err.code;
  return `${err.name || 'Error'}${code ? ` ${code}` : ''}`;
}

class SecretFormatError extends Error {
  constructor(message) { super(message); this.name = 'SecretFormatError'; }
}

export function parseSecretValue(raw, format = 'yaml') {
  if (format === 'json') {
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new SecretFormatError('json parse error'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SecretFormatError('secret is not a mapping');
    }
    return parsed;
  }
  if (format !== 'yaml') throw new SecretFormatError(`unsupported format ${String(format).slice(0, 20)}`);
  const parsed = yaml.load(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SecretFormatError('secret is not a mapping');
  }
  return parsed;
}

export class InfisicalOverlaySecretsProvider extends ISecretsProvider {
  #inner;
  #client;
  #mappings;
  #householdId;
  #logger;
  #bootTimeoutMs;
  #retryDelayMs;
  #setTimer;
  #overlay = new Map(); // service -> parsed object
  #retryTimer = null;
  #lastCause = new Map(); // service -> description of the last failure (no values)

  /**
   * @param {object} opts
   * @param {ISecretsProvider} opts.inner - file-backed provider (fallback)
   * @param {{getSecretValue: Function}} opts.client - InfisicalClient or a fake
   * @param {Object<string,{path:string,secret:string,format?:string}>} opts.mappings
   * @param {string} opts.householdId - household the mapped auth belongs to
   * @param {object} opts.logger
   * @param {number} [opts.bootTimeoutMs]
   * @param {number} [opts.retryDelayMs]
   * @param {Function} [opts.setTimer] - (fn, ms) => handle; defaults to setTimeout + unref
   */
  constructor({ inner, client, mappings, householdId, logger, bootTimeoutMs = DEFAULT_BOOT_TIMEOUT_MS, retryDelayMs = DEFAULT_RETRY_DELAY_MS, setTimer } = {}) {
    super();
    if (!inner) throw new Error('InfisicalOverlaySecretsProvider requires an inner provider');
    if (!client) throw new Error('InfisicalOverlaySecretsProvider requires a client');
    this.#inner = inner;
    this.#client = client;
    this.#mappings = mappings ?? {};
    this.#householdId = householdId;
    this.#logger = logger;
    this.#bootTimeoutMs = bootTimeoutMs;
    this.#retryDelayMs = retryDelayMs;
    this.#setTimer = setTimer ?? ((fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    });
  }

  async initialize() {
    await this.#inner.initialize();
    const failed = await this.#loadAll(Object.keys(this.#mappings), 'boot');
    if (failed.length > 0) {
      this.#retryTimer = this.#setTimer(() => {
        this.#retryTimer = null;
        this.#loadAll(failed, 'retry').catch(() => {});
      }, this.#retryDelayMs);
    }
  }

  /** Names whose Infisical value is in effect (for tests and diagnostics). */
  loadedNames() {
    return [...this.#overlay.keys()];
  }

  async #loadAll(names, attempt) {
    if (names.length === 0) return [];
    const controller = new AbortController();
    const succeeded = new Set();
    let timer;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => { controller.abort(); resolve(); }, this.#bootTimeoutMs);
      timer.unref?.();
    });
    const all = Promise.allSettled(names.map(async (name) => {
      if (await this.#loadOne(name, controller.signal, attempt)) succeeded.add(name);
    }));
    // Never wait past the deadline, even for a client that ignores the abort.
    await Promise.race([all, deadline]);
    clearTimeout(timer);
    controller.abort();

    const failed = names.filter((name) => !succeeded.has(name));
    for (const name of failed) {
      const fallback = this.#inner.getHouseholdAuth(this.#householdId, name) != null ? 'yaml' : 'empty';
      this.#logger?.error?.('secrets.infisical.load_failed', {
        name, attempt, fallback, cause: this.#lastCause.get(name) ?? 'timeout',
        willRetry: attempt === 'boot',
      });
    }
    return failed;
  }

  async #loadOne(name, signal, attempt) {
    const spec = this.#mappings[name] ?? {};
    try {
      if (!spec.secret) throw new SecretFormatError('mapping has no secret name');
      const raw = await this.#client.getSecretValue({ path: spec.path ?? '/', name: spec.secret, signal });
      if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const parsed = parseSecretValue(raw, spec.format ?? 'yaml');
      this.#overlay.set(name, parsed);
      this.#lastCause.delete(name);
      this.#logger?.info?.('secrets.infisical.loaded', {
        name, attempt, path: spec.path ?? '/', secret: spec.secret, keys: Object.keys(parsed),
        // A late load reaches readers that look up auth per call; ones that read once at boot keep the fallback until restart.
        ...(attempt === 'retry' ? { note: 'boot readers keep the fallback until restart' } : {}),
      });
      return true;
    } catch (err) {
      this.#lastCause.set(name, describeCause(err));
      return false;
    }
  }

  // ─── Reads ──────────────────────────────────────────

  getHouseholdAuth(householdId, service) {
    if (householdId === this.#householdId && this.#overlay.has(service)) {
      return this.#overlay.get(service);
    }
    return this.#inner.getHouseholdAuth(householdId, service);
  }

  getSecret(key) { return this.#inner.getSecret(key); }
  getSystemAuth(platform, key) { return this.#inner.getSystemAuth(platform, key); }
  getUserAuth(username, service) { return this.#inner.getUserAuth(username, service); }

  // ─── Writes (unchanged: they go to the file provider) ──

  setSecret(key, value) { return this.#inner.setSecret(key, value); }
  setSystemAuth(platform, key, value) { return this.#inner.setSystemAuth(platform, key, value); }
  setUserAuth(username, service, value) { return this.#inner.setUserAuth(username, service, value); }
  setHouseholdAuth(householdId, service, value) { return this.#inner.setHouseholdAuth(householdId, service, value); }

  async flush() { await this.#inner.flush?.(); }
}

export default InfisicalOverlaySecretsProvider;
