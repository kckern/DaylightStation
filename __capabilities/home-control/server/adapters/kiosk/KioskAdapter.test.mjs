/**
 * KioskAdapter — the Fully Kiosk Browser (FKB) query-string control path.
 *
 * Driven over the REAL system HttpClient. The only fake is `fetch`, which plays
 * a Fully Kiosk REST server: it reads the query string the way a real HTTP
 * server does (decoded once), answers `/home` with a page that shows the URL
 * the WebView is on, and moves that URL on `cmd=loadUrl`. A wrong password
 * gets FKB's HTML login page with a 200, which is how the real one answers
 * (see CLAUDE.md, Shield TV / FKB operations). The clock is faked so the 1-2 s
 * poll loops run instantly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { KioskAdapter } from './KioskAdapter.mjs';
import { HttpClient } from '#system/services/HttpClient.mjs';

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };

const HOST = 'kiosk.test';
const PORT = 2323;
const DAYLIGHT = 'http://daylight.test';
// The household FKB password carries URL-special characters (CLAUDE.md).
const PASSWORD = 'p%2a&w#d+1=';

function fakeFullyKiosk({ password = PASSWORD, downFor = 0, navigateAfterPolls = 0, ignoreLoads = false } = {}) {
  const fkb = {
    currentUrl: `${DAYLIGHT}/blank`,
    commands: [],
    passwordsSeen: [],
    requests: 0,
  };
  let pendingUrl = null;
  let pollsUntilNavigate = 0;

  const fetchImpl = vi.fn(async (rawUrl) => {
    fkb.requests += 1;
    if (fkb.requests <= downFor) {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }
    const url = new URL(rawUrl);
    const params = url.searchParams;
    fkb.passwordsSeen.push(params.get('password'));
    if (params.get('password') !== password) {
      return new Response('<html><form>Please enter password</form></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (url.pathname === '/home') {
      if (pendingUrl !== null && pollsUntilNavigate-- <= 0) { fkb.currentUrl = pendingUrl; pendingUrl = null; }
      // FKB shows a space or `+` in the current URL as %20 — the reason the
      // adapter rewrites its needle the same way.
      const shown = fkb.currentUrl.replace(/[ +]/g, '%20');
      return new Response(`<html><td>Current URL</td><td>${shown}</td></html>`, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    const cmd = params.get('cmd');
    fkb.commands.push({ cmd, params: Object.fromEntries(params) });
    if (cmd === 'loadUrl' && !ignoreLoads) {
      pendingUrl = params.get('url');
      pollsUntilNavigate = navigateAfterPolls;
    }
    return new Response(JSON.stringify({ status: 'OK' }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  return { fkb, fetchImpl };
}

function build(config = {}) {
  return new KioskAdapter(
    { host: HOST, port: PORT, password: PASSWORD, daylightHost: DAYLIGHT, ...config },
    { httpClient: new HttpClient({ logger: silentLogger }), logger: silentLogger },
  );
}

async function settle(promise) {
  await vi.runAllTimersAsync();
  return promise;
}

let fake;
function useKiosk(opts) {
  fake = fakeFullyKiosk(opts);
  vi.stubGlobal('fetch', fake.fetchImpl);
  return fake.fkb;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('construction and configuration', () => {
  it('refuses to build without an http client', () => {
    expect(() => new KioskAdapter({ host: HOST })).toThrow(/httpClient/);
  });

  it('is configured only with host, port, password and app host all present', () => {
    expect(build().isConfigured()).toBe(true);
    expect(build({ password: '' }).isConfigured()).toBe(false);
    expect(build({ daylightHost: undefined }).isConfigured()).toBe(false);
  });

  it('names its provider fully-kiosk in metrics', () => {
    expect(build().getMetrics()).toMatchObject({ provider: 'fully-kiosk', host: HOST });
  });
});

describe('sendCommand', () => {
  it('sends the command with the password exactly as configured and asks for JSON', async () => {
    const fkb = useKiosk();
    const result = await build().sendCommand('screenOn');
    expect(result.ok).toBe(true);
    expect(fkb.commands).toEqual([{ cmd: 'screenOn', params: { cmd: 'screenOn', password: PASSWORD, type: 'json' } }]);
  });

  it('passes extra parameters through', async () => {
    const fkb = useKiosk();
    await build().sendCommand('setBooleanSetting', { key: 'motionDetection', value: 'false' });
    expect(fkb.commands[0].params).toMatchObject({ key: 'motionDetection', value: 'false' });
  });

  it('answers ok:false, and counts an error, when the kiosk is unreachable', async () => {
    useKiosk({ downFor: 1 });
    const kiosk = build();
    const result = await kiosk.sendCommand('screenOn');
    expect(result.ok).toBe(false);
    expect(typeof result.error).toBe('string');
    expect(kiosk.getMetrics().requests).toMatchObject({ total: 1, errors: 1, success: 0 });
  });
});

describe('waitForKiosk', () => {
  it('is ready on the first answer', async () => {
    useKiosk();
    await expect(settle(build().waitForKiosk())).resolves.toMatchObject({ ok: true, attempts: 1 });
  });

  it('keeps polling while the kiosk is down, then reports how many tries it took', async () => {
    const fkb = useKiosk({ downFor: 3 });
    const result = await settle(build().waitForKiosk({ intervalMs: 500 }));
    expect(result).toMatchObject({ ok: true, attempts: 4 });
    expect(fkb.requests).toBe(4);
  });

  it('gives up after maxAttempts without sleeping past the last one', async () => {
    const fkb = useKiosk({ downFor: 1000 });
    const result = await settle(build().waitForKiosk({ maxAttempts: 3, intervalMs: 1000 }));
    expect(result).toMatchObject({ ok: false, attempts: 3 });
    expect(fkb.requests).toBe(3);
    // Two sleeps between three attempts, none after the last.
    expect(result.elapsedMs).toBe(2000);
  });

  it('sends the password to /home exactly as configured', async () => {
    const fkb = useKiosk();
    await settle(build().waitForKiosk());
    expect(fkb.passwordsSeen).toEqual([PASSWORD]);
  });
});

describe('waitForUrl', () => {
  it('finds the URL the WebView is on', async () => {
    const fkb = useKiosk();
    fkb.currentUrl = `${DAYLIGHT}/tv?queue=morning+program`;
    await expect(settle(build().waitForUrl(`${DAYLIGHT}/tv?queue=morning program`, { maxAttempts: 1 }))).resolves.toBe(true);
  });

  it('answers false after maxAttempts when the page never arrives', async () => {
    const fkb = useKiosk();
    await expect(settle(build().waitForUrl(`${DAYLIGHT}/somewhere`, { maxAttempts: 4 }))).resolves.toBe(false);
    expect(fkb.requests).toBe(4);
  });

  it('waitForBlank reports the blank page', async () => {
    useKiosk();
    await expect(settle(build().waitForBlank())).resolves.toMatchObject({ ok: true });
  });
});

describe('loadUrl', () => {
  it('navigates the kiosk to the app path with its query, and confirms it arrived', async () => {
    const fkb = useKiosk({ navigateAfterPolls: 2 });
    const result = await settle(build().loadUrl('/tv', { queue: 'morning-program', shuffle: '1' }));
    const expected = `${DAYLIGHT}/tv?queue=morning-program&shuffle=1`;
    expect(result).toMatchObject({ ok: true, url: expected });
    // What FKB decoded from the request is the URL itself, ready to load —
    // not a percent-encoded copy of it.
    expect(fkb.commands.filter((c) => c.cmd === 'loadUrl').map((c) => c.params.url)).toEqual([expected]);
    expect(fkb.currentUrl).toBe(expected);
  });

  it('loads a path with no query without a trailing ?', async () => {
    const fkb = useKiosk();
    const result = await settle(build().loadUrl('/blank'));
    expect(result).toMatchObject({ ok: true, url: `${DAYLIGHT}/blank` });
    expect(fkb.commands[0].params.url).toBe(`${DAYLIGHT}/blank`);
  });

  it('works with a password that carries URL-special characters', async () => {
    const fkb = useKiosk();
    const result = await settle(build().loadUrl('/office'));
    expect(result.ok).toBe(true);
    expect(new Set(fkb.passwordsSeen)).toEqual(new Set([PASSWORD]));
  });

  it('retries the load when the kiosk never shows the page, and stops at maxRetries', async () => {
    const fkb = useKiosk({ ignoreLoads: true });
    const result = await settle(build().loadUrl('/tv', {}, { maxRetries: 2 }));
    expect(result).toEqual({ ok: false, error: 'Failed to load URL after 2 attempts' });
    expect(fkb.commands.filter((c) => c.cmd === 'loadUrl')).toHaveLength(2);
  });

  it('reports a kiosk that never becomes ready, without sending a load', async () => {
    const fkb = useKiosk({ downFor: 1000 });
    const result = await settle(build().loadUrl('/tv'));
    expect(result).toMatchObject({ ok: false, error: 'Kiosk not ready' });
    expect(fkb.commands).toEqual([]);
  });
});
