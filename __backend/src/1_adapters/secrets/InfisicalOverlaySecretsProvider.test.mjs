import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createSecretsProvider, resolveInfisicalSettings } from './createSecretsProvider.mjs';
import { InfisicalClient } from './InfisicalClient.mjs';
import { ConfigService } from '#system/config/ConfigService.mjs';
import { SecretsHandler } from '#system/secrets/SecretsHandler.mjs';
import { createDeferredLogger } from '#system/logging/deferredLogger.mjs';
import { createDeviceTokenCheck, createHouseholdTokenLookup } from '#composition/modules/phoneInbox.mjs';

// Fake values only. Distinct strings so a leak into any log call is detectable.
const YAML_TOKEN = 'yaml-file-token-aaaaaaaa';
const INF_TOKEN = 'infisical-token-zzzzzzzz';
const CLIENT_SECRET = 'fake-client-secret-qqqq';
const ACCESS_TOKEN = 'fake-access-token-wwww';

const INFISICAL_YAML = [
  'portal: { host: portal.test, token: infisical-token-portal-1 }',
  'piano: { host: piano.test, token: infisical-token-piano-2 }',
  `shield: { host: shield.test, token: ${INF_TOKEN} }`,
  'phone: { host: phone.test, token: infisical-token-phone-3 }',
  'gametab: { host: gametab.test, token: infisical-token-gametab-4 }',
  `livingroom-tv: { host: shield.test, token: ${INF_TOKEN} }`,
  'placeholders: { SPEAKER_HOST: speaker.test }',
  '',
].join('\n');

const ENV = {
  INFISICAL_DOMAIN: 'https://secrets.test',
  INFISICAL_CLIENT_ID: 'fake-client-id',
  INFISICAL_CLIENT_SECRET: CLIENT_SECRET,
  INFISICAL_PROJECT_ID: 'fake-project',
};

const SYSTEM_CONFIG = {
  defaultHouseholdId: 'default',
  secrets: {
    infisical: {
      householdAuth: {
        'daylight-android': { path: '/home/daylight-android', secret: 'DAYLIGHT_ANDROID_PRIVATE', format: 'yaml' },
      },
    },
  },
};

function makeLogger() {
  const calls = [];
  const logger = {};
  for (const level of ['debug', 'info', 'warn', 'error']) {
    logger[level] = vi.fn((event, data) => calls.push({ level, event, data }));
  }
  return { logger, calls };
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, statusText: `S${status}`, json: async () => body };
}

/** A fake Infisical server. `value` is what the secret read returns. */
function fakeFetch({ value = INFISICAL_YAML, loginStatus = 200, readStatus = 200, v3Missing = false, hang = false, loginMessage = 'Invalid credentials', readMessage = 'Forbidden' } = {}) {
  const valueNow = () => (typeof value === 'function' ? value() : value);
  const statusNow = (s) => (typeof s === 'function' ? s() : s);
  const requests = [];
  const fn = vi.fn(async (url, init = {}) => {
    requests.push({ url, method: init.method ?? 'GET', headers: init.headers ?? {} });
    if (hang) {
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }
    if (url.endsWith('/api/v1/auth/universal-auth/login')) {
      const st = statusNow(loginStatus);
      return st === 200
        ? jsonResponse(200, { accessToken: ACCESS_TOKEN, expiresIn: 7200 })
        : jsonResponse(st, { message: loginMessage });
    }
    if (url.includes('/api/v3/secrets/raw/')) {
      if (v3Missing) return jsonResponse(404, { message: 'Not found' });
      const st = statusNow(readStatus);
      return st === 200
        ? jsonResponse(200, { secret: { secretKey: 'DAYLIGHT_ANDROID_PRIVATE', secretValue: valueNow() } })
        : jsonResponse(st, { message: readMessage });
    }
    if (url.includes('/api/v4/secrets/')) {
      return jsonResponse(200, { secret: { secretKey: 'DAYLIGHT_ANDROID_PRIVATE', secretValue: valueNow() } });
    }
    return jsonResponse(404, { message: 'no route' });
  });
  fn.requests = requests;
  return fn;
}

let dataDir;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'infisical-overlay-'));
  const authDir = path.join(dataDir, 'household', 'auth');
  fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(path.join(authDir, 'daylight-android.yml'),
    `shield: { host: yaml-shield.test, token: ${YAML_TOKEN} }\nlivingroom-tv: { host: yaml-shield.test, token: ${YAML_TOKEN} }\n`);
  fs.writeFileSync(path.join(authDir, 'plex.yml'), 'token: fake-plex\n');
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function build({ env = ENV, fetch = fakeFetch(), systemConfig = SYSTEM_CONFIG, timers = [], bootTimeoutMs, now, logger: givenLogger } = {}) {
  const made = makeLogger();
  const logger = givenLogger ?? made.logger;
  const { calls } = made;
  const provider = createSecretsProvider(dataDir, systemConfig, {
    env, logger, fetch, bootTimeoutMs, now,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
  });
  await provider.initialize();
  const config = new ConfigService({ system: { defaultHouseholdId: 'default' } }, new SecretsHandler(provider));
  return { provider, config, logger, calls, timers, fetch };
}

function expectNoSecretInLogs(calls) {
  const text = JSON.stringify(calls);
  for (const secret of [YAML_TOKEN, INF_TOKEN, CLIENT_SECRET, ACCESS_TOKEN, 'infisical-token-']) {
    expect(text).not.toContain(secret);
  }
}

describe('createSecretsProvider with Infisical', () => {
  it('env absent: reads the YAML exactly as before and logs not_configured once', async () => {
    const { config, calls, fetch } = await build({ env: {} });
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(YAML_TOKEN);
    expect(fetch).not.toHaveBeenCalled();
    const notConfigured = calls.filter((c) => c.event === 'secrets.infisical.not_configured');
    expect(notConfigured).toHaveLength(1);
    expect(notConfigured[0].level).toBe('info');
    expect(notConfigured[0].data.missing).toContain('INFISICAL_CLIENT_SECRET');
  });

  it('no env option at all (CLI path): returns the file provider and logs nothing', async () => {
    const { logger, calls } = makeLogger();
    const provider = createSecretsProvider(dataDir, SYSTEM_CONFIG, { logger });
    await provider.initialize();
    expect(provider.getHouseholdAuth('default', 'daylight-android').shield.token).toBe(YAML_TOKEN);
    expect(calls).toHaveLength(0);
  });

  it('success: Infisical overrides the YAML and logs names and keys only', async () => {
    const { config, calls, fetch, timers } = await build();
    const auth = config.getHouseholdAuth('daylight-android');
    expect(auth.shield.token).toBe(INF_TOKEN);
    expect(Object.keys(auth)).toEqual(['portal', 'piano', 'shield', 'phone', 'gametab', 'livingroom-tv', 'placeholders']);
    // Unmapped names still come from the YAML.
    expect(config.getHouseholdAuth('plex').token).toBe('fake-plex');

    const loaded = calls.find((c) => c.event === 'secrets.infisical.loaded');
    expect(loaded.level).toBe('info');
    expect(loaded.data).toMatchObject({ name: 'daylight-android', secret: 'DAYLIGHT_ANDROID_PRIVATE', path: '/home/daylight-android' });
    expect(loaded.data.keys).toContain('livingroom-tv');
    expect(timers).toHaveLength(0);

    const read = fetch.requests.find((r) => r.url.includes('/api/v3/secrets/raw/'));
    expect(read.url).toContain('workspaceId=fake-project');
    expect(read.url).toContain('environment=prod');
    expect(read.url).toContain('secretPath=%2Fhome%2Fdaylight-android');
    expect(read.headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expectNoSecretInLogs(calls);
  });

  it('livingroom-tv alias resolves through ConfigService', async () => {
    const { config } = await build();
    expect(config.getHouseholdAuth('daylight-android')['livingroom-tv'].token).toBe(INF_TOKEN);
  });

  it('falls back to the v4 route when v3 answers 404', async () => {
    const fetch = fakeFetch({ v3Missing: true });
    const { config } = await build({ fetch });
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(INF_TOKEN);
    const v4 = fetch.requests.find((r) => r.url.includes('/api/v4/secrets/'));
    expect(v4.url).toContain('projectId=fake-project');
  });

  it('failure: keeps the YAML, logs load_failed with a cause, schedules one retry', async () => {
    const { config, calls, timers } = await build({ fetch: fakeFetch({ loginStatus: 401 }) });
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(YAML_TOKEN);
    const failed = calls.find((c) => c.event === 'secrets.infisical.load_failed');
    expect(failed.level).toBe('error');
    expect(failed.data).toMatchObject({ name: 'daylight-android', fallback: 'yaml', attempt: 'boot', willRetry: true });
    expect(failed.data.cause).toMatch(/login failed: HTTP 401/);
    expect(timers).toHaveLength(1);
    expectNoSecretInLogs(calls);
  });

  it('failure with no YAML file: empty, not a crash', async () => {
    fs.rmSync(path.join(dataDir, 'household', 'auth', 'daylight-android.yml'));
    const { config, calls } = await build({ fetch: fakeFetch({ readStatus: 403 }) });
    expect(config.getHouseholdAuth('daylight-android')).toBeNull();
    expect(calls.find((c) => c.event === 'secrets.infisical.load_failed').data.fallback).toBe('empty');
  });

  it('the background retry applies the value when it succeeds later', async () => {
    let fail = true;
    const inner = fakeFetch();
    const fetch = vi.fn(async (url, init) => (fail ? Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })) : inner(url, init)));
    const { config, calls, timers } = await build({ fetch });
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(YAML_TOKEN);
    expect(calls.find((c) => c.event === 'secrets.infisical.load_failed').data.cause).toBe('TypeError ECONNREFUSED');

    fail = false;
    await timers[0].fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(INF_TOKEN);
    expect(calls.find((c) => c.event === 'secrets.infisical.loaded').data.attempt).toBe('retry');
    expect(timers).toHaveLength(1); // retried once, no further timer
    expectNoSecretInLogs(calls);
  });

  it('a hung server is cut off at the boot timeout and falls back', async () => {
    const started = Date.now();
    const { config, calls } = await build({ fetch: fakeFetch({ hang: true }), bootTimeoutMs: 50 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(YAML_TOKEN);
    expect(calls.find((c) => c.event === 'secrets.infisical.load_failed').data.cause).toBe('timeout');
  });

  it('malformed YAML: logs an error without the source text, keeps the YAML file, no crash', async () => {
    const bad = `shield: { host: x, token: ${INF_TOKEN}\n  broken: [unclosed\n`;
    const { config, calls } = await build({ fetch: fakeFetch({ value: bad }) });
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(YAML_TOKEN);
    const failed = calls.find((c) => c.event === 'secrets.infisical.load_failed');
    expect(failed.level).toBe('error');
    expect(failed.data.cause).toMatch(/^yaml parse error/);
    expectNoSecretInLogs(calls);
  });

  it('a value that parses to a scalar is rejected', async () => {
    const { config, calls } = await build({ fetch: fakeFetch({ value: INF_TOKEN }) });
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(YAML_TOKEN);
    expect(calls.find((c) => c.event === 'secrets.infisical.load_failed').data.cause).toBe('secret is not a mapping');
    expectNoSecretInLogs(calls);
  });

  it('configured env but no mapping in system config: warns and reads YAML', async () => {
    const { config, calls, fetch } = await build({ systemConfig: { defaultHouseholdId: 'default' } });
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(YAML_TOKEN);
    expect(fetch).not.toHaveBeenCalled();
    expect(calls.find((c) => c.event === 'secrets.infisical.no_mappings').level).toBe('warn');
  });

  it('the token never appears in any logger call across every path', async () => {
    const all = [];
    for (const fetch of [fakeFetch(), fakeFetch({ loginStatus: 500 }), fakeFetch({ value: `x: [${INF_TOKEN}` })]) {
      const { calls } = await build({ fetch });
      all.push(...calls);
    }
    expect(all.length).toBeGreaterThan(0);
    expectNoSecretInLogs(all);
  });
});

describe('resolveInfisicalSettings', () => {
  it('defaults environment to prod and takes the project id from config when env lacks it', () => {
    const { INFISICAL_PROJECT_ID, ...rest } = ENV;
    const r = resolveInfisicalSettings(rest, { projectId: 'from-config' });
    expect(r.configured).toBe(true);
    expect(r.settings).toMatchObject({ projectId: 'from-config', environment: 'prod' });
  });

  it('env wins over config', () => {
    const r = resolveInfisicalSettings({ ...ENV, INFISICAL_ENVIRONMENT: 'staging' }, { projectId: 'cfg', environment: 'dev' });
    expect(r.settings).toMatchObject({ projectId: 'fake-project', environment: 'staging' });
  });
});

describe('InfisicalClient errors', () => {
  it('does not put the response body or credentials in the error', async () => {
    const fetch = vi.fn(async () => jsonResponse(401, { message: 'Invalid credentials', echo: CLIENT_SECRET }));
    const client = new InfisicalClient({ domain: 'https://secrets.test/', clientId: 'id', clientSecret: CLIENT_SECRET, projectId: 'p', fetch });
    const err = await client.getSecretValue({ path: '/', name: 'X' }).catch((e) => e);
    expect(err.name).toBe('InfisicalError');
    expect(err.message).toBe('login failed: HTTP 401');
    expect(err.message).not.toContain(CLIENT_SECRET);
    expect(fetch.mock.calls[0][0]).toBe('https://secrets.test/api/v1/auth/universal-auth/login');
  });
});

// ── Rotation reaches the phone-inbox token check ─────────────────────────

describe('phone-inbox token check over the Infisical overlay', () => {
  const OLD_PHONE = 'phone-token-old-1111111111111111111111';
  const NEW_PHONE = 'phone-token-new-2222222222222222222222';
  const YAML_PHONE = 'phone-token-yaml-333333333333333333333';
  const valueWith = (token) => `phone: { host: phone.test, token: ${token} }\nplaceholders: {}\n`;

  beforeEach(() => {
    fs.writeFileSync(path.join(dataDir, 'household', 'auth', 'daylight-android.yml'),
      `phone: { host: yaml-phone.test, token: ${YAML_PHONE} }\n`);
  });

  function inboxCheck(config, readFresh) {
    let clock = 0;
    const check = createDeviceTokenCheck({
      tokenFor: createHouseholdTokenLookup({ configService: config, readFresh, authRefFor: () => undefined }),
      now: () => clock,
    });
    return { check, advance: (ms) => { clock += ms; } };
  }

  it('a token rotated in Infisical is accepted after a refresh and the old one is refused', async () => {
    let current = OLD_PHONE;
    let clock = 0;
    const { config } = await build({ fetch: fakeFetch({ value: () => valueWith(current) }), now: () => clock });
    const readFresh = vi.fn(() => ({ phone: { token: YAML_PHONE } }));
    const { check } = inboxCheck(config, readFresh);

    expect(check('phone', OLD_PHONE)).toBe(true);

    current = NEW_PHONE; // rotated in Infisical
    clock += 31_000;
    expect(check('phone', NEW_PHONE)).toBe('wrong_token'); // the miss starts the refresh
    await config.refreshHouseholdAuth('daylight-android'); // single-flight: the same refresh
    expect(check('phone', NEW_PHONE)).toBe(true);
    expect(check('phone', OLD_PHONE)).toBe('wrong_token');
    // The YAML is never consulted for a name served from Infisical.
    expect(check('phone', YAML_PHONE)).toBe('wrong_token');
    expect(readFresh).not.toHaveBeenCalled();
  });

  it('with no overlay configured, a miss re-reads the YAML file as before', async () => {
    const { config } = await build({ env: {} });
    const readFresh = vi.fn(() => ({ phone: { token: NEW_PHONE } }));
    const { check } = inboxCheck(config, readFresh);
    expect(check('phone', YAML_PHONE)).toBe(true);
    expect(check('phone', NEW_PHONE)).toBe(true);
    expect(readFresh).toHaveBeenCalledWith('daylight-android');
    expect(config.refreshHouseholdAuth('daylight-android')).toBeNull();
  });

  it('refresh is single-flight and at most once per 30 s per name', async () => {
    let clock = 0;
    const fetch = fakeFetch({ value: () => valueWith(OLD_PHONE) });
    const { config } = await build({ fetch, now: () => clock });
    const reads = () => fetch.requests.filter((r) => r.url.includes('/secrets/')).length;
    expect(reads()).toBe(1);

    clock += 30_000;
    const a = config.refreshHouseholdAuth('daylight-android');
    const b = config.refreshHouseholdAuth('daylight-android');
    expect(a).toBe(b);
    expect(await a).toEqual({ refreshed: true });
    expect(reads()).toBe(2);

    clock += 10_000;
    expect(await config.refreshHouseholdAuth('daylight-android')).toEqual({ refreshed: false, reason: 'rate_limited' });
    expect(reads()).toBe(2);

    clock += 20_000;
    expect(await config.refreshHouseholdAuth('daylight-android')).toEqual({ refreshed: true });
    expect(reads()).toBe(3);
  });

  it('a failed refresh keeps the Infisical value, never the YAML', async () => {
    let clock = 0;
    let status = 200;
    const { config, calls } = await build({ fetch: fakeFetch({ value: valueWith(OLD_PHONE), readStatus: () => status }), now: () => clock });
    status = 503;
    clock += 31_000;
    expect(await config.refreshHouseholdAuth('daylight-android')).toEqual({ refreshed: false, reason: 'failed' });
    expect(config.getHouseholdAuth('daylight-android').phone.token).toBe(OLD_PHONE);
    expect(config.householdAuthSource('daylight-android')).toBe('infisical');
    const warn = calls.find((c) => c.event === 'secrets.infisical.refresh_failed');
    expect(warn.level).toBe('warn');
    expect(warn.data).toMatchObject({ name: 'daylight-android', keeping: 'infisical' });
    expectNoSecretInLogs(calls);
  });

  it('an unmapped name is not refreshed', async () => {
    const { config } = await build();
    expect(config.refreshHouseholdAuth('plex')).toBeNull();
    expect(config.householdAuthSource('plex')).toBe('file');
  });
});

// ── Nothing secret in error text ─────────────────────────────────────────

describe('echoed values never reach logs or errors', () => {
  const UNKNOWN_TOKEN = 'unknown-device-token-abcdefghijklmnopqrstuvwxyz0123';

  function echo() {
    return `bad request: clientSecret=${CLIENT_SECRET} token=${YAML_TOKEN} other=${UNKNOWN_TOKEN} access=${ACCESS_TOKEN}`;
  }

  function assertClean(text) {
    for (const secret of [CLIENT_SECRET, YAML_TOKEN, UNKNOWN_TOKEN, ACCESS_TOKEN, INF_TOKEN]) {
      expect(text).not.toContain(secret);
    }
  }

  it('login and read errors that echo secrets are not logged, through the deferred logger too', async () => {
    for (const fetch of [
      fakeFetch({ loginStatus: 400, loginMessage: echo() }),
      fakeFetch({ readStatus: 403, readMessage: echo() }),
    ]) {
      const lines = [];
      const real = makeLogger();
      let ready = false;
      const deferred = createDeferredLogger(() => real.logger, { write: (line) => lines.push(line), isReady: () => ready });
      const { calls } = await build({ fetch, logger: deferred });
      ready = true;
      deferred.flush();
      expect(real.calls.some((c) => c.event === 'secrets.infisical.load_failed')).toBe(true);
      assertClean(JSON.stringify(real.calls));
      assertClean(JSON.stringify(calls));
      assertClean(lines.join('\n'));
      expect(lines.join('\n')).toContain('secrets.infisical.load_failed');
    }
  });

  it('thrown errors carry the status only for login, and a redacted message for reads', async () => {
    const loginClient = new InfisicalClient({ ...settings(), fetch: fakeFetch({ loginStatus: 400, loginMessage: echo() }) });
    const loginErr = await loginClient.getSecretValue({ path: '/', name: 'X' }).catch((e) => e);
    expect(loginErr.message).toBe('login failed: HTTP 400');

    const readClient = new InfisicalClient({ ...settings(), fetch: fakeFetch({ readStatus: 403, readMessage: echo() }) });
    readClient.addSensitiveSource(() => [YAML_TOKEN]);
    const readErr = await readClient.getSecretValue({ path: '/', name: 'X' }).catch((e) => e);
    expect(readErr.message).toMatch(/^read failed: HTTP 403 bad request: /);
    expect(readErr.message).toContain('[redacted]');
    assertClean(readErr.message);
    assertClean(readErr.stack);
  });

  function settings() {
    return { domain: 'https://secrets.test', clientId: 'id', clientSecret: CLIENT_SECRET, projectId: 'p' };
  }
});

// ── Smaller guards ───────────────────────────────────────────────────────

describe('guards', () => {
  it('refuses a non-https INFISICAL_DOMAIN and reads YAML; loopback http is allowed', async () => {
    const fetch = fakeFetch();
    const { config, calls } = await build({ env: { ...ENV, INFISICAL_DOMAIN: 'http://secrets.test' }, fetch });
    expect(fetch).not.toHaveBeenCalled();
    expect(config.getHouseholdAuth('daylight-android').shield.token).toBe(YAML_TOKEN);
    expect(calls.find((c) => c.event === 'secrets.infisical.config_invalid').level).toBe('error');
    expect(resolveInfisicalSettings({ ...ENV, INFISICAL_DOMAIN: 'http://localhost:8080' }).configured).toBe(true);
    expect(() => new InfisicalClient({ domain: 'http://secrets.test', clientId: 'a', clientSecret: 'b', projectId: 'c' })).toThrow(/https/);
  });

  it('a 401 on a cached access token logs in again once and reads', async () => {
    let pending401 = 0;
    const fetch = fakeFetch({ readStatus: () => (pending401-- > 0 ? 401 : 200) });
    const client = new InfisicalClient({ domain: 'https://secrets.test', clientId: 'a', clientSecret: CLIENT_SECRET, projectId: 'c', fetch });
    await client.getSecretValue({ path: '/', name: 'X' });
    pending401 = 1; // the cached access token has expired
    const value = await client.getSecretValue({ path: '/', name: 'X' });
    expect(value).toBe(INFISICAL_YAML);
    expect(fetch.requests.filter((r) => r.url.endsWith('/login'))).toHaveLength(2);
  });

  it('a 401 straight after a fresh login is not retried', async () => {
    const fetch = fakeFetch({ readStatus: 401 });
    const client = new InfisicalClient({ domain: 'https://secrets.test', clientId: 'a', clientSecret: CLIENT_SECRET, projectId: 'c', fetch });
    await expect(client.getSecretValue({ path: '/', name: 'X' })).rejects.toThrow(/HTTP 401/);
    expect(fetch.requests.filter((r) => r.url.endsWith('/login'))).toHaveLength(1);
  });

  it('returns a copy: mutating what a caller got changes nothing', async () => {
    const { config } = await build();
    const first = config.getHouseholdAuth('daylight-android');
    first.shield.token = 'mutated';
    delete first.portal;
    const again = config.getHouseholdAuth('daylight-android');
    expect(again.shield.token).toBe(INF_TOKEN);
    expect(again.portal).toBeDefined();
  });
});
