#!/usr/bin/env node
/**
 * Content-filter review page render harness. Screenshots the real page against fixtures: every API
 * call is answered from tests/_fixtures/content-filter/reviewRender.fixture.mjs, WebSockets are
 * swallowed, non-GETs are acknowledged and discarded, and anything off the dev server's origin is
 * aborted, so a render never joins a live session or writes anything.
 *
 *   node tests/_infrastructure/harnesses/cf-review-render.mjs --serve --out /tmp/x.png \
 *     [--state default|saving|nudge-out|fix|fix-hand|fix-picture|fix-worst|original|refine|approve|verdict|pending-mark|draft|no-peaks|unsure|plays|subtitles-pending|subtitles-failed|subtitles-empty|subtitles-evidence] [--size 1920x1080]
 *
 * `--serve` (the way Render tasks call it) starts the worktree's vite from frontend/ on a free port
 * (3150 by default, `--port` to change; never 3111-3113), waits for it, and kills its whole process group on the
 * way out, failure included. Without it, `--base <url>` must already be reachable.
 * Needs `__app_modules/node_modules` and `__capabilities/node_modules` links (checked up front, commands in the message).
 * Exit 1 when `.cf-review-page` is not visible within 20 s (after one retry); 2 for bad usage or setup.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import pkg from 'playwright';
import { reviewRenderFixture } from '../../_fixtures/content-filter/reviewRender.fixture.mjs';

const { chromium } = pkg;
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
// The URL vite serves the page's own previewStore from, so the fake player binds the module the page uses.
const STORE_URL = `/@fs${repo}/__app_modules/media/media/browser/content-filter/preview/previewStore.js`;

// One map: its keys are the valid --state values, its values drive the page. A state a later task adds goes here.
const STATE_ACTIONS = {
  default: async () => {},
  fix: async ({ press }) => press('e'),
  // The fix row at its fullest: a hand-fixed word part nudged once, so Undo timing change and Back to measured timing both show.
  'fix-hand': async ({ press, page }) => { await press('e'); await press(','); await page.waitForTimeout(2000); },
  // A shown part: every effect that fits a picture.
  'fix-picture': async ({ press }) => press('e'),
  // Both at once: a hand-fixed picture part with timing history.
  'fix-worst': async ({ press, page }) => { await press('e'); await press(','); await page.waitForTimeout(2000); },
  original: async ({ press }) => press('w'),
  refine: async ({ page }) => page.getByRole('tab', { name: /Refine/ }).click(),
  // Plays open: one part made a part that plays, so the tab has a count and the "× Back" word shows.
  plays: async ({ page }) => page.getByRole('tab', { name: /Plays/ }).click(),
  approve: async ({ page }) => page.getByRole('tab', { name: /Approve/ }).click(),
  // A verdict given (F), so the decision bar carries Undo: the widest it gets.
  verdict: async ({ press, page }) => { await press('f'); await page.waitForTimeout(1500); },
  // A new part being marked away from the part in hand (Task 10): I at 1:00:00, the playhead 4 s on.
  'pending-mark': async ({ press, setPosition }) => { await setPosition(3600); await press('i'); await setPosition(3604); },
  'nudge-out': async ({ press, setPosition }) => { await setPosition(3508.2); await press('o'); await press('.'); }, // Out becomes the active handle, then moves 50 ms
  // A timing save that never lands: the nudge POST is held open, so the strip caption reads Saving…
  saving: async ({ press, page, setPosition }) => { await setPosition(3508.2); await press('o'); await press('.'); await page.waitForTimeout(1500); },
  draft: async ({ press }) => press('/'),
  unsure: async ({ page }) => page.locator('[data-row-id="cue:c3"] .cf-review__pick').click(), // a part refine could not pin: the state chip's warning tone
  'no-peaks': async () => {}, // the peaks route answers 404 for this state
  // A film started from its subtitles (subtitle-to-cue pipeline, Task 8): the review payload is swapped below.
  'subtitles-pending': async () => {}, // the read is running: the run lock, no list
  'subtitles-failed': async () => {}, // the read failed: its error, Try again, Start empty instead
  'subtitles-empty': async () => {}, // the read flagged nothing, with one stretch not read
  'subtitles-evidence': async () => {}, // the part in hand came from the subtitles: Jev's doubt and the lines it was read from
};
const STATES = Object.keys(STATE_ACTIONS);

const { values } = parseArgs({ options: {
  serve: { type: 'boolean', default: false }, port: { type: 'string', default: '3150' }, base: { type: 'string' },
  out: { type: 'string' }, at: { type: 'string' }, zoom: { type: 'string' }, state: { type: 'string', default: 'default' }, size: { type: 'string', default: '1920x1080' },
} });
const usage = (why) => {
  process.stderr.write(`cf-review-render: ${why}\nusage: cf-review-render.mjs (--serve [--port 3150] | --base <url>) --out <png> [--state ${STATES.join('|')}] [--size 1920x1080] [--at <seconds>] [--zoom <seconds>]\n`);
  process.exit(2);
};
if (!values.out) usage('--out is required');
if (!values.serve && !values.base) usage('give --serve or --base');
if (!STATES.includes(values.state)) usage(`unknown --state ${values.state}`);
if (!/^\d+x\d+$/.test(values.size)) usage('--size must look like 1920x1080');
if (values.serve && ['3111', '3112', '3113'].includes(values.port)) usage('port is reserved for the app');
values.base = values.serve ? `http://localhost:${values.port}` : values.base;
const [width, height] = values.size.split('x').map(Number);
const origin = new URL(values.base).origin;
const fixture = reviewRenderFixture();
// Fixture variants the fix-row states need: the part in hand (cue:c17) as a hand-fixed word, a shown part, or both.
const IN_HAND = { 'fix-hand': { handFixed: true }, 'fix-picture': { kind: 'picture', modality: 'shown', group: 'sex_any', effect: 'blur' },
  'fix-worst': { handFixed: true, kind: 'picture', modality: 'shown', group: 'sex_any', effect: 'blur' } };
if (values.state === 'plays') Object.assign(fixture.review.rows.find((r) => r.id === 'cue:c3'), { acts: false, why: 'settings', effect: 'off' });
if (IN_HAND[values.state]) Object.assign(fixture.review.rows.find((r) => r.id === 'cue:c17'), IN_HAND[values.state]);
// The subtitles states: a pending read (GET review -> { pending: 'subtitles', job }), or a household film the read made.
const readJob = (status, extra = {}) => ({ id: 'r-sub', kind: 'subtitles', status, step: 'subtitles',
  steps: [{ name: 'subtitles', status, startedAt: new Date(Date.now() - 4 * 60000).toISOString(), ...(status === 'running' ? { progress: { phase: 'read', done: 5, total: 14 } } : {}) }], ...extra });
const SUBTITLES = {
  'subtitles-pending': () => ({ title: fixture.review.title, year: fixture.review.year, pending: 'subtitles', job: readJob('running'), rows: [] }),
  'subtitles-failed': () => ({ title: fixture.review.title, year: fixture.review.year, pending: 'subtitles', rows: [],
    job: readJob('failed', { error: 'Jev did not answer for 3 stretches in a row. Try again later.' }) }),
  'subtitles-empty': () => ({ ...fixture.review, household: true, certification: { level: 'none' }, rows: [], reviewed: 0, total: 0, parts: null,
    signOff: { ready: false, missing: ['No parts yet: press / at a moment to add one'], parent: null },
    status: { filters: { present: true, parts: 0 }, refined: { present: false, measured: 0, of: 0 }, certified: 'none', household: true, next: 'add-parts' },
    subtitles: { language: 'eng', lines: 1412, stretches: { total: 14, read: 13, failed: 1 }, unread: [{ in: 2412.5, out: 2655, reason: 'timeout' }] } }),
};
if (SUBTITLES[values.state]) fixture.review = SUBTITLES[values.state]();
if (values.state === 'subtitles-evidence') {
  Object.assign(fixture.review.rows.find((r) => r.id === 'cue:c17'), { timing: 'rough', unsure: ['subtitles-innocent'], reviewed: null, verdict: null,
    evidence: [{ at: 3504.2, text: 'Get your hands off that, you idiot!' }, { at: 3506.9, text: 'Oh, damn it. Not again.' }, { at: 3509.1, text: 'Who left this here?' }] });
  fixture.review.subtitles = { language: 'eng', lines: 1412, stretches: { total: 14, read: 14, failed: 0 }, unread: [] };
}
// A pending read has no parts: open the film itself, not a part's permalink.
const filmPath = SUBTITLES[values.state] ? '' : '/cue:c17';
const API = `/api/v1/content-filter/${fixture.ratingKey}`;
const peaksPath = new URL(fixture.clips.clips[0].peaksUrl, origin).pathname;

const reachable = async (url) => { try { return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } };

// The vite config resolves packages next to the shared sources; a fresh worktree has no such links.
const modulesTarget = resolve(repo, 'frontend/node_modules');
const missingLinks = ['__app_modules', '__capabilities'].filter((d) => !existsSync(resolve(repo, d, 'node_modules/react')));
if (values.serve && (missingLinks.length || !existsSync(modulesTarget))) {
  const target = existsSync(modulesTarget) ? realpathSync(modulesTarget) : '<a complete frontend/node_modules, e.g. the nightly-gate worktree\'s>';
  usage(`node_modules links missing. Run from the worktree root (frontend/node_modules points at the nightly-gate install; the main checkout's is stale):\n${missingLinks.map((d) => `  ln -sfn ${target} ${d}/node_modules`).join('\n')}`);
}

let server = null;
let group = null; // the server's process group: npx and the vite it starts
const stopServer = () => { if (group) { try { process.kill(-group, 'SIGKILL'); } catch { /* already gone */ } } group = null; server = null; };
process.on('SIGINT', () => { stopServer(); process.exit(130); });
process.on('SIGTERM', () => { stopServer(); process.exit(143); });

let browser = null;
let code = 0;
try {
  if (values.serve) {
    if (await reachable(values.base)) throw Object.assign(new Error(`port ${values.port} already serves something; stop it or pick --port`), { exitCode: 2 });
    server = spawn('npx', ['vite', '--port', values.port, '--strictPort'], { cwd: resolve(repo, 'frontend'), detached: true, stdio: 'ignore' });
    group = server.pid;
    server.on('error', (e) => { process.stderr.write(`cf-review-render: could not start vite (${e.message}); is npx on PATH?\n`); stopServer(); process.exit(2); });
    server.on('exit', () => { server = null; });
    const until = Date.now() + 60000;
    while (!(await reachable(values.base))) {
      if (!server) throw new Error('vite exited before it was reachable');
      if (Date.now() > until) throw new Error('vite not reachable within 60 s');
      await new Promise((r) => setTimeout(r, 500));
    }
  } else if (!(await reachable(values.base))) {
    throw Object.assign(new Error(`${values.base} is not reachable; start vite or use --serve`), { exitCode: 2 });
  }
  browser = await chromium.launch();
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width, height } });
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === origin ? route.fallback() : route.abort()));
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => { if (new URL(r.url()).origin === origin) problems.push(`requestfailed: ${r.url()}`); });
  await page.routeWebSocket(/.*/, () => {});
  // Vite proxies these prefixes to a live backend. Nothing may reach it: writes are acknowledged and dropped,
  // reads answered from the fixture, `{}`, or an empty document/script/stylesheet by type. Only the backend's
  // prefixes, never a source path that merely contains /api/ (vite serves `__capabilities/*/server/api/…` as modules).
  const PROXIED = /^\/(api|vendor|harvest|home|print|data|ws)(\/|$)/;
  const EMPTY = { document: ['text/html', ''], script: ['text/javascript', ''], stylesheet: ['text/css', ''], font: ['font/woff2', ''] };
  await page.route((url) => url.origin === origin && PROXIED.test(url.pathname), (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() !== 'GET') return values.state === 'saving' ? undefined : route.fulfill({ json: {} }); // saving: the write never answers
    const empty = EMPTY[request.resourceType()];
    if (empty && !pathname.startsWith('/api/')) return route.fulfill({ contentType: empty[0], body: empty[1] });
    if (pathname === `${API}/review`) return route.fulfill({ json: fixture.review });
    if (pathname === `${API}/clips`) return route.fulfill({ json: fixture.clips });
    if (pathname === peaksPath) return values.state === 'no-peaks' ? route.fulfill({ status: 404, json: { error: 'no peaks' } }) : route.fulfill({ json: fixture.peaks });
    if (pathname.endsWith('/supervision/bootstrap')) return route.fulfill({ json: { enabled: false } });
    return route.fulfill({ json: {} });
  });

  // vite's first load after a cold start reloads once for dependency optimisation: one retry.
  const open = async () => {
    await page.goto(`${values.base}/admin/content/filter/${fixture.ratingKey}${filmPath}`);
    await page.locator('.cf-review-page, .cf-review-pending').first().waitFor({ state: 'visible', timeout: 20000 });
  };
  try {
    try { await open(); } catch { await open(); }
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
  if (values.at != null) await setPosition(Number(values.at)); // the fake player's film time, before the state acts
  await STATE_ACTIONS[values.state]({ page, press, setPosition });
  // --zoom <seconds>: wheel-zoom the strip (at its middle) until its window is about that wide. The wheel zooms by
  // 2 ** (dy * 0.002), once a frame, so each step asks for the factor still needed.
  if (values.zoom != null) {
    const target = Number(values.zoom);
    const box = await page.locator('.cf-strip__track').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // The strip's window: the part in hand's Start handle carries its lower bound, its End handle the upper.
    const windowWidth = () => page.evaluate(() => Number(document.querySelector('[data-part="__focus"][data-edge="1"]').getAttribute('aria-valuemax')) - Number(document.querySelector('[data-part="__focus"][data-edge="0"]').getAttribute('aria-valuemin')));
    for (let i = 0; i < 12; i += 1) {
      const width = await windowWidth();
      if (Math.abs(Math.log2(width / target)) < 0.15) break;
      await page.mouse.wheel(0, Math.max(-1500, Math.min(1500, Math.round(Math.log2(target / width) / 0.002))));
      await page.waitForTimeout(150);
    }
    process.stdout.write(`zoom: window ${await windowWidth()} s\n`);
  }
  // No video exists here: hide the player's own config text and spinner so the picture reads as plain black.
  await page.addStyleTag({ content: '.cf-review__player > :not(.cf-review__original) { visibility: hidden !important; }' });
  await page.waitForTimeout(800);
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  await page.screenshot({ path: values.out });
  process.stdout.write(`${resolve(values.out)}\n`);
  // The layout's measures (Task 8 checklist): the picture's share of the side column, the strip's height,
  // and whether the page scrolls.
  const measures = await page.evaluate(() => {
    const box = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; };
    const side = box('.cf-review__side');
    const picture = box('.cf-review__player');
    const doc = document.scrollingElement;
    return { side, picture, head: box('.cf-card-part__head'), strip: box('.cf-card-part__timing'), draft: box('.cf-part-draft'),
      ratio: side && picture ? Math.round((picture.h / side.h) * 1000) / 1000 : null,
      // The document can scroll for the Admin shell's own nav; the review page itself must end inside the viewport.
      pageScrolls: doc.scrollHeight > doc.clientHeight, reviewBottom: Math.round(document.querySelector('.cf-review-page')?.getBoundingClientRect().bottom ?? 0), viewport: window.innerHeight,
      // Rows that must never clip: px their content needs beyond their box (0 = whole).
      clipped: Object.fromEntries(['.cf-decide', '.cf-fix__controls', '.cf-transport'].map((q) => { const e = document.querySelector(q); return [q, e ? Math.max(0, e.scrollWidth - e.clientWidth) : null]; })),
      // What I / O will do (Task 10): the caption's label, its mode, its box and the caption row's height,
      // and where the pending band shows.
      markMode: (() => { const e = document.querySelector('.cf-markmode'); if (!e) return null; const r = e.getBoundingClientRect();
        return { text: e.textContent, mode: e.dataset.mode, w: Math.round(r.width), h: Math.round(r.height), clipped: e.scrollWidth > e.clientWidth }; })(),
      caption: box('.cf-strip-caption'),
      pending: [...document.querySelectorAll('[data-pending-mark]')].map((e) => ({ cls: e.className, shape: e.style.display === 'none' ? 'hidden' : e.dataset.shape, w: Math.round(e.getBoundingClientRect().width) })),
      sideOverflows: (() => { const s = document.querySelector('.cf-review__side'); return s ? s.scrollHeight > s.clientHeight + 1 : null; })() };
  });
  process.stdout.write(`${JSON.stringify(measures)}\n`);
} catch (error) {
  process.stderr.write(`cf-review-render: ${error.message}\n`);
  code = error.exitCode ?? 1;
} finally {
  await browser?.close();
  stopServer();
}
process.exit(code);
