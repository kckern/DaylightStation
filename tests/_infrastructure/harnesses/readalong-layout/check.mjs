// Real-geometry check for the readalong viewer at the Portal's exact 1280x800.
// jsdom cannot see layout; this can. Run from the worktree root:
//   node tests/_infrastructure/harnesses/readalong-layout/check.mjs [--shots-dir DIR]
// Starts the harness vite server itself, drives headless Chromium, asserts the
// geometry that the live bug broke, and saves screenshots.
import { mkdirSync } from 'node:fs';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const worktreeRoot = path.resolve(__dirname, '../../../..');
const shotsDirArg = process.argv.indexOf('--shots-dir');
const shotsDir = shotsDirArg > -1 ? process.argv[shotsDirArg + 1] : __dirname;
mkdirSync(shotsDir, { recursive: true });

// Playwright lives in the main repo's node_modules (worktree root symlinks it).
const require = createRequire(path.join(worktreeRoot, 'node_modules', 'noop.js'));
const { chromium } = require('playwright');

const PORT = 5199;

// Generate the 149s silent WAV fixture (gitignored — 1.2MB of silence has no
// business in the repo). 149s matches the live incident's 2:29 audio.
{
  const { writeFileSync, mkdirSync } = await import('fs');
  const sr = 8000; const secs = 149; const n = sr * secs;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + n, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(sr, 24); header.writeUInt32LE(sr, 28);
  header.writeUInt16LE(1, 32); header.writeUInt16LE(8, 34);
  header.write('data', 36); header.writeUInt32LE(n, 40);
  mkdirSync(path.join(__dirname, 'public'), { recursive: true });
  writeFileSync(path.join(__dirname, 'public/fixture.wav'), Buffer.concat([header, Buffer.alloc(n, 128)]));
}

const vite = spawn(
  path.join(worktreeRoot, 'frontend/node_modules/.bin/vite'),
  ['--config', path.join(__dirname, 'vite.config.mjs'), '--port', String(PORT), '--strictPort'],
  { cwd: worktreeRoot, stdio: ['ignore', 'pipe', 'pipe'] }
);
const viteOut = [];
vite.stdout.on('data', (d) => viteOut.push(String(d)));
vite.stderr.on('data', (d) => viteOut.push(String(d)));

const waitForServer = async () => {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://localhost:${PORT}/`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`vite never came up:\n${viteOut.join('')}`);
};

const failures = [];
const check = (label, ok, detail) => {
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`${mark}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(label);
};

try {
  await waitForServer();
  const browser = await chromium.launch({
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', error => console.error(error.message));
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForSelector('.content-scroller .verse-text', { timeout: 10000 }).catch(async error => {
    console.error(viteOut.join(''), await page.locator('body').innerText());
    throw error;
  });
  await page.waitForFunction(() => {
    const el = document.querySelector('audio');
    return el && Number.isFinite(el.duration) && el.duration > 0;
  }, { timeout: 15000 });

  // ---- The bug under test: the verse panel must own the screen. ----
  const geo = await page.evaluate(() => {
    const rect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
    };
    const firstVisibleVerse = (() => {
      const panel = document.querySelector('.textpanel');
      if (!panel) return null;
      const pr = panel.getBoundingClientRect();
      for (const v of document.querySelectorAll('.verse-text')) {
        const r = v.getBoundingClientRect();
        if (r.height > 0 && r.top >= pr.top - 1 && r.bottom <= pr.bottom + 1) {
          return { top: r.top, bottom: r.bottom, text: v.textContent };
        }
      }
      return null;
    })();
    return {
      playlist: rect('.school-readalong'),
      stage: rect('.readalong-playlist__stage'),
      player: rect('.readalong-playlist__stage .player'),
      scroller: rect('.content-scroller'),
      textpanel: rect('.textpanel'),
      controls: rect('.readalong-playlist__controls'),
      timeline: rect('.content-scroller .controls'),
      firstVisibleVerse,
      verseCount: document.querySelectorAll('.verse-text').length,
    };
  });

  check('playlist fills the 800px screen', Math.round(geo.playlist?.height) === 800, `height=${geo.playlist?.height}`);
  check('stage has real height', (geo.stage?.height ?? 0) > 400, `height=${geo.stage?.height}`);
  check('.player fills the stage (the collapsed link in the live bug)',
    Math.abs((geo.player?.height ?? 0) - (geo.stage?.height ?? -1)) <= 2,
    `player=${geo.player?.height} stage=${geo.stage?.height}`);
  check('scroller fills the player', Math.abs((geo.scroller?.height ?? 0) - (geo.player?.height ?? -1)) < 2,
    `scroller=${geo.scroller?.height}`);
  check('verse panel owns most of the stage', (geo.textpanel?.height ?? 0) > 350, `height=${geo.textpanel?.height}`);
  check('verse text is present and visible in the panel', Boolean(geo.firstVisibleVerse),
    geo.firstVisibleVerse ? `"${geo.firstVisibleVerse.text.slice(0, 40)}"` : `verseCount=${geo.verseCount}`);
  check('transport row stays within the shared frame footer', geo.controls?.bottom >= 770 && geo.controls?.bottom <= 800, `bottom=${geo.controls?.bottom}`);
  check('playback timeline is visible below the text', geo.timeline?.height > 0 && geo.timeline.top >= geo.textpanel?.bottom, `height=${geo.timeline?.height}`);

  // The textpanel fades in over 6s by design — wait it out so the screenshot
  // shows the settled page, not the fade.
  await page.waitForTimeout(6500);
  await page.screenshot({ path: path.join(shotsDir, 'readalong-after-start.png') });

  // ---- Mid-playback state (0:53 of 2:29, matching the live incident). ----
  await page.evaluate(() => { document.querySelector('audio').currentTime = 53; });
  await page.waitForTimeout(1200); // let the scroll transition settle
  const mid = await page.evaluate(() => {
    const panel = document.querySelector('.textpanel').getBoundingClientRect();
    const scrollOffset = new DOMMatrix(getComputedStyle(document.querySelector('.scrolled-content')).transform).m42;
    const visibleVerses = [...document.querySelectorAll('.verse-text')].filter((v) => {
      const r = v.getBoundingClientRect();
      return r.height > 0 && r.bottom > panel.top && r.top < panel.bottom;
    }).length;
    const audio = document.querySelector('audio');
    const fill = document.querySelector('.readalong-playlist__chapter.is-current .readalong-playlist__chapter-fill i');
    return {
      visibleVerses,
      currentTime: audio.currentTime,
      chipFillWidth: fill ? fill.style.width : null,
      scrollOffset,
    };
  });
  check('verses still visible mid-chapter after seek', mid.visibleVerses > 3, `visible=${mid.visibleVerses}`);
  check('chapter chip fill tracks playback (the dead onProgress path, fixed)',
    parseFloat(mid.chipFillWidth) > 20, `fill=${mid.chipFillWidth} t=${mid.currentTime}`);
  check('synchronized text scrolls after seeking mid-chapter', mid.scrollOffset < 0, `offset=${mid.scrollOffset}`);

  await page.screenshot({ path: path.join(shotsDir, 'readalong-after-mid.png') });
  for (const width of [320, 390, 1280]) {
    const view = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width < 500 });
    const url = `http://localhost:${PORT}/`;
    const shot = (name) => view.screenshot({ path: path.join(shotsDir, `${name}-${width}.png`), animations: 'disabled' });
    const button = (name) => view.getByRole('button', { name, exact: true });
    await view.goto(url);
    await view.locator('.verse-text').first().waitFor({ state: 'attached' });
    await view.waitForFunction(() => document.querySelector('audio')?.duration > 0);
    const transport = await view.locator('.readalong-playlist__controls').boundingBox();
    check(`${width}px transport fits the screen`, transport && transport.x >= 0 && transport.width + transport.x <= width && transport.height + transport.y <= 800);
    await view.waitForFunction(() => {
      const stage = document.querySelector('.readalong-playlist__stage');
      const panel = document.querySelector('.textpanel');
      return stage?.clientHeight > 300 && panel?.clientHeight > 250;
    });
    await shot('reading');
    if (width < 500) await view.getByRole('combobox', { name: 'Chapter 1 of 4' }).selectOption('2');
    else await button('Play Psalms 51').click();
    await view.locator('.readalong-playlist__chapter[aria-current=step][aria-label="Play Psalms 51"]').waitFor({ state: 'attached' });
    await button('Next').click();
    await view.locator('.readalong-playlist__chapter[aria-current=step][aria-label="Play Psalms 61"]').waitFor({ state: 'attached' });
    await view.locator('.scroller-header-title').getByText('Psalms 61', { exact: true }).waitFor();
    await view.getByText('This sample transcript belongs to chapter 61.').waitFor();
    await view.waitForFunction(() => document.querySelector('audio')?.src.endsWith('chapter=61'));
    check(`${width}px chapter selection changes text and audio source`, true);
    await shot('chapter');
    for (const scenario of ['code', 'empty', 'more', 'unavailable']) {
      await view.goto(`${url}?state=${scenario}`);
      if (scenario === 'more' || scenario === 'unavailable') {
        await view.waitForFunction(() => document.querySelector('audio')?.duration > 0);
        await view.locator('audio').evaluate(el => el.dispatchEvent(new Event('ended', { bubbles: true })));
      }
      if (scenario === 'empty') await view.getByText('No audio is available for this reading.').waitFor();
      else await view.getByTestId('readalong-finish').waitFor();
      const action = button(scenario === 'empty' ? 'Back' : scenario === 'more' ? 'Keep going' : 'Done');
      const box = await action.boundingBox();
      check(`${width}px ${scenario} action is visible`, Boolean(box && box.y + box.height <= 800));
      await shot(scenario);
      if (scenario === 'more') {
        await button('Keep going').click();
        await view.locator('.readalong-playlist__controls').waitFor();
      } else {
        await button(scenario === 'empty' ? 'Back' : 'Done').click();
        check(`${width}px ${scenario} exits`, await view.locator('body').getAttribute('data-exited') === 'true');
      }
    }
    await view.close();
  }
  await browser.close();
} finally {
  vite.kill('SIGTERM');
}

if (failures.length) {
  console.error(`\n${failures.length} geometry check(s) FAILED`);
  process.exit(1);
}
console.log('\nAll geometry checks passed.');
