// __backend/src/1_adapters/secrets/InfisicalClient.mjs

/**
 * Minimal read-only Infisical client: Universal Auth login, then one secret
 * read at a time. No write calls exist here on purpose.
 *
 * Endpoints (self-hosted instance exposes both v3 and v4):
 *   POST {domain}/api/v1/auth/universal-auth/login  {clientId, clientSecret} -> {accessToken}
 *   GET  {domain}/api/v3/secrets/raw/{name}?workspaceId=&environment=&secretPath=
 *   GET  {domain}/api/v4/secrets/{name}?projectId=&environment=&secretPath=   (fallback on 404)
 *
 * Error text never carries a value:
 *   - login errors carry the HTTP status only (a server may echo the request);
 *   - read errors keep Infisical's `message` after redacting the client secret,
 *     the access token, every value named by a registered sensitive source, and
 *     any run of 32+ token characters (the shape of a device token or a JWT).
 */
export class InfisicalError extends Error {
  constructor(message, { status = null, step = null } = {}) {
    super(message);
    this.name = 'InfisicalError';
    this.status = status;
    this.step = step;
  }
}

const LONG_TOKEN = /[A-Za-z0-9_\-.+/=]{32,}/g;
const MIN_REDACT_LENGTH = 6;

/** https only, except a loopback host (a local test instance). */
export function isAllowedInfisicalDomain(domain) {
  let url;
  try { url = new URL(String(domain)); } catch { return false; }
  if (url.protocol === 'https:') return true;
  if (url.protocol !== 'http:') return false;
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
}

export class InfisicalClient {
  #domain;
  #clientId;
  #clientSecret;
  #projectId;
  #environment;
  #fetch;
  #accessToken = null;
  #sensitiveSources = [];

  /**
   * @param {object} opts
   * @param {string} opts.domain - e.g. https://secrets.example.net (no trailing slash needed)
   * @param {string} opts.clientId
   * @param {string} opts.clientSecret
   * @param {string} opts.projectId
   * @param {string} [opts.environment='prod']
   * @param {Function} [opts.fetch=globalThis.fetch]
   */
  constructor({ domain, clientId, clientSecret, projectId, environment = 'prod', fetch: fetchImpl } = {}) {
    if (!domain || !clientId || !clientSecret || !projectId) {
      throw new InfisicalError('InfisicalClient requires domain, clientId, clientSecret and projectId', { step: 'construct' });
    }
    if (!isAllowedInfisicalDomain(domain)) {
      throw new InfisicalError('INFISICAL_DOMAIN must be an https URL (http only for localhost)', { step: 'construct' });
    }
    this.#domain = String(domain).replace(/\/+$/, '');
    this.#clientId = clientId;
    this.#clientSecret = clientSecret;
    this.#projectId = projectId;
    this.#environment = environment;
    this.#fetch = fetchImpl ?? globalThis.fetch;
  }

  get domain() { return this.#domain; }
  get environment() { return this.#environment; }

  /** @param {() => Iterable<string>} source - values that must never appear in an error */
  addSensitiveSource(source) {
    if (typeof source === 'function') this.#sensitiveSources.push(source);
  }

  redact(text) {
    let out = String(text ?? '');
    const values = [this.#clientSecret, this.#accessToken];
    for (const source of this.#sensitiveSources) {
      try { for (const v of source() ?? []) values.push(v); } catch { /* a broken source redacts nothing extra */ }
    }
    for (const v of values) {
      if (typeof v === 'string' && v.length >= MIN_REDACT_LENGTH) out = out.split(v).join('[redacted]');
    }
    return out.replace(LONG_TOKEN, '[redacted]');
  }

  async #json(res) {
    try { return await res.json(); } catch { return null; }
  }

  async #readFailure(res) {
    const body = await this.#json(res);
    const raw = typeof body?.message === 'string' ? body.message.slice(0, 200) : '';
    const msg = this.redact(raw);
    return new InfisicalError(`read failed: HTTP ${res.status}${msg ? ` ${msg}` : ''}`, { status: res.status, step: 'read' });
  }

  async login({ signal } = {}) {
    this.#accessToken = null;
    const res = await this.#fetch(`${this.#domain}/api/v1/auth/universal-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: this.#clientId, clientSecret: this.#clientSecret }),
      signal,
    });
    // Status only: a login error body may echo what was sent.
    if (!res.ok) throw new InfisicalError(`login failed: HTTP ${res.status}`, { status: res.status, step: 'login' });
    const body = await this.#json(res);
    if (!body?.accessToken) throw new InfisicalError('login failed: no accessToken in response', { step: 'login' });
    this.#accessToken = body.accessToken;
  }

  async #read({ path, name, signal }) {
    const headers = { Authorization: `Bearer ${this.#accessToken}` };
    const enc = encodeURIComponent(name);
    const v3 = new URLSearchParams({ workspaceId: this.#projectId, environment: this.#environment, secretPath: path });
    let res = await this.#fetch(`${this.#domain}/api/v3/secrets/raw/${enc}?${v3}`, { headers, signal });
    if (res.status === 404) {
      // Either the route is gone (newer instance) or the secret is missing; v4 answers both.
      const v4 = new URLSearchParams({ projectId: this.#projectId, environment: this.#environment, secretPath: path });
      res = await this.#fetch(`${this.#domain}/api/v4/secrets/${enc}?${v4}`, { headers, signal });
    }
    return res;
  }

  /**
   * Read one secret's raw value. A 401 on a token from an earlier login (it
   * expired, or was revoked) clears it, logs in again and reads once more.
   * @param {object} opts
   * @param {string} opts.path - folder, e.g. /home/daylight-android
   * @param {string} opts.name - secret key
   * @returns {Promise<string>}
   */
  async getSecretValue({ path = '/', name, signal } = {}) {
    let freshLogin = false;
    if (!this.#accessToken) { await this.login({ signal }); freshLogin = true; }
    let res = await this.#read({ path, name, signal });
    if (res.status === 401 && !freshLogin) {
      this.#accessToken = null;
      await this.login({ signal });
      res = await this.#read({ path, name, signal });
    }
    if (!res.ok) throw await this.#readFailure(res);

    const body = await this.#json(res);
    const value = body?.secret?.secretValue;
    if (typeof value !== 'string') throw new InfisicalError('read failed: response has no secret.secretValue', { step: 'read' });
    return value;
  }
}

export default InfisicalClient;
