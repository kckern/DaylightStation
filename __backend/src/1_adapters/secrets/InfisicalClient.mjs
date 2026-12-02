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
 * Errors carry the HTTP status and Infisical's own `message` field, never a
 * response body that could hold a value, and never the client secret.
 */
export class InfisicalError extends Error {
  constructor(message, { status = null, step = null } = {}) {
    super(message);
    this.name = 'InfisicalError';
    this.status = status;
    this.step = step;
  }
}

export class InfisicalClient {
  #domain;
  #clientId;
  #clientSecret;
  #projectId;
  #environment;
  #fetch;
  #accessToken = null;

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
    this.#domain = String(domain).replace(/\/+$/, '');
    this.#clientId = clientId;
    this.#clientSecret = clientSecret;
    this.#projectId = projectId;
    this.#environment = environment;
    this.#fetch = fetchImpl ?? globalThis.fetch;
  }

  get domain() { return this.#domain; }
  get environment() { return this.#environment; }

  async #json(res) {
    try { return await res.json(); } catch { return null; }
  }

  async #failure(res, step) {
    const body = await this.#json(res);
    const msg = typeof body?.message === 'string' ? body.message.slice(0, 200) : res.statusText;
    return new InfisicalError(`${step} failed: HTTP ${res.status}${msg ? ` ${msg}` : ''}`, { status: res.status, step });
  }

  async login({ signal } = {}) {
    const res = await this.#fetch(`${this.#domain}/api/v1/auth/universal-auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: this.#clientId, clientSecret: this.#clientSecret }),
      signal,
    });
    if (!res.ok) throw await this.#failure(res, 'login');
    const body = await this.#json(res);
    if (!body?.accessToken) throw new InfisicalError('login failed: no accessToken in response', { step: 'login' });
    this.#accessToken = body.accessToken;
  }

  /**
   * Read one secret's raw value.
   * @param {object} opts
   * @param {string} opts.path - folder, e.g. /home/daylight-android
   * @param {string} opts.name - secret key
   * @returns {Promise<string>}
   */
  async getSecretValue({ path = '/', name, signal } = {}) {
    if (!this.#accessToken) await this.login({ signal });
    const headers = { Authorization: `Bearer ${this.#accessToken}` };
    const enc = encodeURIComponent(name);

    const v3 = new URLSearchParams({ workspaceId: this.#projectId, environment: this.#environment, secretPath: path });
    let res = await this.#fetch(`${this.#domain}/api/v3/secrets/raw/${enc}?${v3}`, { headers, signal });

    if (res.status === 404) {
      // Either the route is gone (newer instance) or the secret is missing; v4 answers both.
      const v4 = new URLSearchParams({ projectId: this.#projectId, environment: this.#environment, secretPath: path });
      res = await this.#fetch(`${this.#domain}/api/v4/secrets/${enc}?${v4}`, { headers, signal });
    }
    if (!res.ok) throw await this.#failure(res, 'read');

    const body = await this.#json(res);
    const value = body?.secret?.secretValue;
    if (typeof value !== 'string') throw new InfisicalError('read failed: response has no secret.secretValue', { step: 'read' });
    return value;
  }
}

export default InfisicalClient;
