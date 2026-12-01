#!/usr/bin/env node
/**
 * Content-filter review page render harness. Screenshots the real page against fixtures: every API
 * call is answered from tests/_fixtures/content-filter/reviewRender.fixture.mjs, WebSockets are
 * swallowed, non-GETs are acknowledged and discarded, and anything off the dev server's origin is
 * aborted, so a render never joins a live session or writes anything.
 *
 *   node tests/_infrastructure/harnesses/cf-review-render.mjs --base http://localhost:3150 --out /tmp/x.png \
 *     [--state default|fix|original|refine|pending-mark|draft|no-peaks] [--size 1920x1080]
 *
 * The dev server is the caller's to start (from frontend/: npx vite --port 3150 --strictPort) and stop.
 * Exit 1 when `.cf-review-page` is not visible within 20 s.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import pkg from 'playwright';
import { reviewRenderFixture } from '../../_fixtures/content-filter/reviewRender.fixture.mjs';

const { chromium } = pkg;
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
// The URL vite serves the page's own previewStore from, so the fake player binds the module the page uses.
const STORE_URL = `/@fs${repo}/__app_modules/media/media/browser/content-filter/preview/previewStore.js`;
const STATES = ['default', 'fix', 'original', 'refine', 'pending-mark', 'draft', 'no-peaks'];

const { values } = parseArgs({ options: {
  base: { type: 'string' }, out: { type: 'string' }, state: { type: 'string', default: 'default' }, size: { type: 'string', default: '1920x1080' },
} });
if (!values.base || !values.out || !STATES.includes(values.state) || !/^\d+x\d+$/.test(values.size)) {
  process.stderr.write(`usage: cf-review-render.mjs --base <url> --out <png> [--state ${STATES.join('|')}] [--size 1920x1080]\n`);
  process.exit(2);
}
const [width, height] = values.size.split('x').map(Number);
const origin = new URL(values.base).origin;
const fixture = reviewRenderFixture();
const API = `/api/v1/content-filter/${fixture.ratingKey}`;
const peaksPath = new URL(fixture.clips.clips[0].peaksUrl, origin).pathname;

const browser = await chromium.launch();
let code = 0;
try {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width, height } });
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.fallback() : route.abort()));
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => { if (new URL(r.url()).origin === origin) problems.push(`requestfailed: ${r.url()}`); });
  await page.routeWebSocket(/.*/, () => {});
  await page.route('**/api/**', (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() !== 'GET') return route.fulfill({ json: {} });
    if (pathname === `${API}/review`) return route.fulfill({ json: fixture.review });
    if (pathname === `${API}/clips`) return route.fulfill({ json: fixture.clips });
    if (pathname === peaksPath) return values.state === 'no-peaks' ? route.fulfill({ status: 404, json: { error: 'no peaks' } }) : route.fulfill({ json: fixture.peaks });
    if (pathname.endsWith('/supervision/bootstrap')) return route.fulfill({ json: { enabled: false } });
    return route.fulfill({ json: {} });
  });

  await page.goto(`${values.base}/admin/content/filter/${fixture.ratingKey}/cue:c17`);
  try {
    await page.locator('.cf-review-page').waitFor({ state: 'visible', timeout: 20000 });
  } catch {
    process.stderr.write(`cf-review-render: .cf-review-page not visible within 20 s\n${problems.slice(0, 10).join('\n')}\n`);
    await page.screenshot({ path: values.out }).catch(() => {});
    throw Object.assign(new Error('page not visible'), { exitCode: 1 });
  }

  // A fake player on the page's own previewStore module (the URL vite serves it from).
  await page.evaluate(async (storeUrl) => {
    const { previewStore } = await import(/* @vite-ignore */ storeUrl);
    window.__cfRender = { at: 3507.4, previewStore };
    previewStore.bind({
      position: () => window.__cfRender.at, duration: () => 6180, seek: (s) => { window.__cfRender.at = s; }, play() {}, hold() {}, pause() {},
      togglePlay: () => 'paused', peek: (id) => previewStore.publish({ peeking: id }), unpeek: () => previewStore.publish({ peeking: null }),
    });
  }, STORE_URL);
  const setPosition = (at) => page.evaluate((t) => { window.__cfRender.at = t; }, at);
  const press = (key) => page.keyboard.press(key);
  switch (values.state) {
    case 'fix': await press('e'); break;
    case 'original': await press('w'); break;
    case 'refine': await page.getByRole('tab', { name: /Refine/ }).click(); break;
    case 'pending-mark': await setPosition(3600); await press('i'); await setPosition(3604); break;
    case 'draft': await press('/'); break;
    default: break;
  }
  await page.waitForTimeout(800);
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  await page.screenshot({ path: values.out });
  process.stdout.write(`${resolve(values.out)}\n`);
} catch (error) {
  process.stderr.write(`cf-review-render: ${error.message}\n`);
  code = error.exitCode ?? 1;
} finally {
  await browser.close();
}
process.exit(code);
