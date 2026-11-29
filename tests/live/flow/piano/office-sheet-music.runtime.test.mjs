// Sheet Music on the office piano screen, driven by simulated MIDI only.
//
// The real PianoVisualizer in a 1280×720 canvas, its backend answered by
// routes (tests/_fixtures/piano/office-sheet-music/routes.mjs), its piano the
// `midi` bus messages the recorder sends. Nothing is clicked: the screen has no
// touch, so a click passing would prove nothing.
//   launcher → Sheet Music → pick a piece → a take → result → continue → back → exit
// Every screen is checked for clipping and saved under .superpowers/office-sheet-music/.
//   npx playwright test --config tests/_infrastructure/config/playwright.office-sheet-music.config.mjs
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installOfficeRoutes, deskPieces, OFFICE_KEYBOARD } from '../../../_fixtures/piano/office-sheet-music/routes.mjs';
import { findClipping } from '../../../_fixtures/piano/office-sheet-music/clipCheck.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const SHOTS = path.join(repo, '.superpowers/office-sheet-music');
mkdirSync(SHOTS, { recursive: true });

const LOW = OFFICE_KEYBOARD.startNote;
const HIGH = OFFICE_KEYBOARD.endNote;
const KEY = { C2: 36, D2: 38, E2: 40, F2: 41, C3: 48, D3: 50, E3: 52, C4: 60, D4: 62, E4: 64, F4: 65, G4: 67, A4: 69, B4: 71, D5: 74 };
/** The menu's keys (officeMenu MENU_KEYS): one choice each, fixed. */
const MENU = { resume: KEY.C4, pieces: KEY.D4, previous: KEY.E4, next: KEY.F4, retry: KEY.G4, later: KEY.A4, leave: KEY.B4 };
const SCALE = [60, 62, 64, 65, 67, 69, 71, 72]; // the fixture score: C4 up to C5

const midi = (page, fn, ...args) => page.evaluate(([f, a]) => window.__officeMidi[f](...a), [fn, args]);
async function tap(page, note, holdMs = 90) {
  await midi(page, 'press', note);
  await page.waitForTimeout(holdMs); // deliberate: the key is held this long (a simulated MIDI press duration)
  await midi(page, 'release', note);
  await page.waitForTimeout(140); // deliberate: the gap between two key presses, as a player leaves one
}
async function chord(page, notes, holdMs) {
  for (const note of notes) await midi(page, 'press', note);
  await page.waitForTimeout(holdMs); // deliberate: the chord is held this long (the menu opens on a 2 s hold)
  for (const note of notes) await midi(page, 'release', note);
  await page.waitForTimeout(200); // deliberate: the gap after a chord before the next press
}
/** Hold the board's lowest and highest keys: in Sheet Music, the menu. */
async function openMenu(page) {
  await chord(page, [LOW, HIGH], 2300);
  await expect(page.locator('.office-menu')).toBeVisible();
}
async function noClipping(page, label, scope = '.tetris-fullscreen', ignore = []) {
  await page.screenshot({ path: path.join(SHOTS, `${label}.png`) });
  const findings = await page.evaluate(findClipping, { scope, ignore });
  expect(findings, `${label}: clipped`).toEqual([]);
}

test('the whole Sheet Music flow, on keys only', async ({ page }) => {
  const { writes } = await installOfficeRoutes(page, { studyDate: 'today', pieces: deskPieces(10) });
  await page.goto('/', { waitUntil: 'networkidle' });

  // The launcher: Sheet Music is an entry, on its own key.
  await chord(page, [LOW, HIGH], 150);
  const entry = page.locator('.nl-key', { hasText: 'Sheet Music' });
  await expect(entry).toBeVisible();
  await expect(entry).toContainText('D5');
  await noClipping(page, '01-launcher', '.note-launcher');

  // Sheet Music → the player's pieces, newest first, six a page, with level badges and the browse keys.
  await tap(page, KEY.D5);
  await expect(page.locator('.office-piece-key')).toHaveCount(6);
  await expect(page.locator('.office-piece-key').first()).toHaveAttribute('data-score', 'files:docs/sheet-music/four-bars.musicxml');
  await expect(page.locator('.office-piece-key__badge').first()).toHaveText('Bronze next');
  await expect(page.locator('.office-piece-key__badge').nth(1)).toHaveText('Gold next');
  const browseKey = (id) => page.locator(`.office-piece-picker__page[data-browse="${id}"]`);
  await expect(browseKey('switch')).toContainText('All music');
  await expect(browseKey('previous')).not.toHaveAttribute('data-enabled', 'true');
  await expect(browseKey('next')).toHaveAttribute('data-enabled', 'true');
  await expect(page.locator('button')).toHaveCount(0); // nothing to tap
  await noClipping(page, '02-picker');

  // Next turns the page; Previous turns it back.
  await tap(page, KEY.E3);
  await expect(page.locator('.office-piece-key')).toHaveCount(4);
  await expect(page.locator('.office-piece-picker__page-count')).toHaveText('2 of 2');
  await expect(browseKey('next')).not.toHaveAttribute('data-enabled', 'true');
  await noClipping(page, '03-picker-page-2');
  await tap(page, KEY.D3);
  await expect(page.locator('.office-piece-key')).toHaveCount(6);

  // All music: the shelves, one per key; a shelf lists its engraved scores six a page.
  await tap(page, KEY.C3);
  await expect(page.locator('.office-piece-key--shelf')).toHaveCount(7);
  await expect(page.locator('.office-piece-picker__head h2')).toHaveText('All music');
  await expect(browseKey('switch')).toContainText('Your pieces');
  // Each shelf says how many pieces open here (the page-image scan is not counted).
  await expect(page.locator('.office-piece-key--shelf').first()).toContainText('14 pieces');
  await noClipping(page, '03b-shelves');
  await tap(page, KEY.C4);
  await expect(page.locator('.office-piece-picker__head h2')).toHaveText('Beginner');
  await expect(page.locator('.office-piece-key')).toHaveCount(6);
  // A piece the player has started shows its progress here too; the rest are New.
  await expect(page.locator('.office-piece-key__badge').first()).toHaveText('Gold next');
  await expect(page.locator('.office-piece-key__badge').nth(1)).toHaveText('New');
  await tap(page, KEY.E3);
  await tap(page, KEY.E3);
  // 14 engraved scores: the third page holds two; the page-image scan is left off.
  await expect(page.locator('.office-piece-key')).toHaveCount(2);
  await noClipping(page, '03c-shelf-page-3');
  // Open a catalog piece, come back with the Pieces key to the same shelf and page.
  await tap(page, KEY.D4);
  await expect(page.locator('.piano-learn-lab')).toBeVisible({ timeout: 20000 });
  await openMenu(page);
  await tap(page, MENU.pieces);
  await expect(page.locator('.office-menu')).toHaveCount(0);
  await expect(page.locator('.office-piece-picker__head h2')).toHaveText('Beginner');
  await expect(page.locator('.office-piece-picker__page-count')).toHaveText('3 of 3');
  // Back to the shelves, then to the player's own pieces.
  await tap(page, KEY.C3);
  await tap(page, KEY.C3);
  await expect(page.locator('.office-piece-key').first()).toHaveAttribute('data-score', 'files:docs/sheet-music/four-bars.musicxml');

  // A piece opens straight on the coach's next step. No key under it is a command: every key is music.
  await tap(page, KEY.C4);
  await expect(page.locator('.piano-learn-lab')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'ready', { timeout: 20000 });
  await expect(page.locator('.office-key-strip')).toHaveCount(0);
  // No touch control is drawn.
  await expect(page.locator('.piano-learn-lab__back, .piano-learn-lab__run-controls, .piano-learn-speed, .piano-learn-click')).toHaveCount(0);
  await expect(page.locator('.piano-passage-path__all')).toBeHidden();
  await noClipping(page, '04-drill');
  // The menu over a drill with no take: Close, Pieces and Leave; Try again only after a result.
  await openMenu(page);
  const choice = (id) => page.locator(`.office-menu__key[data-choice="${id}"]`);
  await expect(choice('resume')).toContainText('Close');
  await expect(choice('pieces')).toHaveAttribute('data-enabled', 'true');
  await expect(choice('retry')).not.toHaveAttribute('data-enabled', 'true');
  await expect(choice('leave')).toHaveAttribute('data-enabled', 'true');
  await noClipping(page, '04b-menu-drill', '.office-menu'); // the menu covers what is under it by design
  await tap(page, MENU.resume);
  await expect(page.locator('.office-menu')).toHaveCount(0);
  // The menu's keys did not reach the music: the run is still waiting for its first note.
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'ready');

  // A take with wrong notes in it, paused half way by the menu: no credit, no failure, and Resume carries on.
  await tap(page, SCALE[0], 250);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'running');
  for (const note of [61, 63, 61, 63]) await tap(page, note, 220);
  await openMenu(page);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'paused');
  await expect(choice('resume')).toContainText('Resume');
  await expect(page.locator('.office-menu__head')).toContainText('Your take is paused');
  await noClipping(page, '04c-menu-take-paused', '.office-menu'); // the menu covers what is under it by design
  expect(writes.filter((write) => write.kind === 'coach' && write.event?.type === 'outcome')).toHaveLength(0);
  await tap(page, MENU.resume);
  await expect(page.locator('.piano-exercise-run')).not.toHaveAttribute('data-phase', 'paused', { timeout: 5000 });
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'running', { timeout: 5000 });
  for (const note of SCALE.slice(1)) await tap(page, note, 220);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'done', { timeout: 10000 });
  await expect.poll(() => writes.filter((write) => write.kind === 'coach' && write.event?.type === 'outcome' && write.user === 'learner4').length).toBe(1);
  await expect(page.locator('[data-result-armed="true"]')).toBeVisible({ timeout: 10000 });
  // The docked result card covers the step rail by design (Exercises.scss `.is-docked`).
  await noClipping(page, '05-result', undefined, ['.piano-exercise-run.is-done .piano-exercise-run__rail']);

  // The board's two edge keys are not music: holding them over the result does not continue it.
  await openMenu(page);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'done');
  await expect(choice('retry')).toHaveAttribute('data-enabled', 'true');
  await noClipping(page, '05b-menu-result', '.office-menu'); // the menu covers what is under it by design
  // Continue: Try again in the menu is a new take, not a note in one. The score is shown only at its
  // final size: every frame of the next 1.5 s that shows the engraving shows it at the height it had.
  // The size the music is drawn at: the engraving's scale on screen, screen px per engraved unit (its
  // SVG box fills the stage whatever the music inside it is scaled to), times the staff's 40-unit height.
  const shownHeight = () => page.evaluate(() => {
    const svg = document.querySelector('.piano-score-passage .musicxml-renderer__svg svg');
    return svg && getComputedStyle(svg).visibility === 'visible' ? Math.round(svg.getScreenCTM().a * 400) / 10 : null;
  });
  const heightBefore = await shownHeight();
  expect(heightBefore).toBeGreaterThan(0);
  await page.evaluate(() => {
    window.__scoreHeights = [];
    const until = performance.now() + 1500;
    const sample = () => {
      const svg = document.querySelector('.piano-score-passage .musicxml-renderer__svg svg');
      if (svg && getComputedStyle(svg).visibility === 'visible') window.__scoreHeights.push(Math.round(svg.getScreenCTM().a * 400) / 10);
      if (performance.now() < until) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await tap(page, MENU.retry);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'ready');
  await page.waitForTimeout(1600); // deliberate: outlasts the 1.5 s rAF sampling window started above
  const heights = await page.evaluate(() => window.__scoreHeights);
  expect(heights.length).toBeGreaterThan(0);
  expect(new Set(heights).size, `score heights seen: ${[...new Set(heights)].join(', ')}`).toBe(1);
  expect(heights[0]).toBe(heightBefore);
  await expect(page.locator('.piano-score-passage')).toHaveAttribute('data-engraving-ready', 'true');

  // A second take, and this time any other key continues, as on the tablet.
  for (const note of [SCALE[0], 61, 63, 61, 63, ...SCALE.slice(1)]) await tap(page, note, 220);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'done', { timeout: 10000 });
  await expect(page.locator('[data-result-armed="true"]')).toBeVisible({ timeout: 10000 }); // the card arms after its resolve beat
  await tap(page, KEY.C4);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'ready');

  // Back: Pieces in the menu returns to the list.
  await openMenu(page);
  await tap(page, MENU.pieces);
  await expect(page.locator('.office-piece-picker')).toBeVisible();
  await expect(page.locator('.piano-learn-lab')).toHaveCount(0);

  // In the picker the same hold opens the same menu: Close and Leave only. Closed, the piece keys still work.
  await openMenu(page);
  await expect(page.locator('.office-menu__key[data-enabled]')).toHaveCount(2);
  await expect(choice('resume')).toContainText('Close');
  await noClipping(page, '06b-menu-picker', '.office-menu'); // the menu covers what is under it by design
  await tap(page, MENU.resume);
  await expect(page.locator('.office-menu')).toHaveCount(0);
  await expect(page.locator('.office-sheet-music')).toBeVisible(); // the hold did not leave Sheet Music
  await tap(page, KEY.C3);
  await expect(page.locator('.office-piece-picker__head h2')).toHaveText('All music');

  // Leave, in the menu, goes back to the launcher's free play.
  await openMenu(page);
  await tap(page, MENU.leave);
  await expect(page.locator('.office-sheet-music')).toHaveCount(0);
  await expect(page.locator('.tetris-fullscreen')).toHaveCount(0);
});

test('with the menu shut the low octave is music: F2 starts a take', async ({ page }) => {
  await installOfficeRoutes(page, { studyDate: 'today', pieces: deskPieces(2) });
  await page.goto('/', { waitUntil: 'networkidle' });
  await chord(page, [LOW, HIGH], 150);
  await tap(page, KEY.D5);
  await expect(page.locator('.office-piece-key')).toHaveCount(2);
  await tap(page, KEY.C4);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'ready', { timeout: 20000 });
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-armed', 'true', { timeout: 20000 }); // a key before it arms is not heard
  // The old strip's keys (C2–G2) are notes now: in a take, F2 is graded like any other wrong note.
  await tap(page, SCALE[0], 250);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'running');
  await tap(page, KEY.F2, 250);
  await expect(page.locator('.piano-exercise-run__tally')).toContainText('Wrong 1');
  await expect(page.locator('.piano-learn-lab')).toBeVisible();
});

// ── Two rails instead of five (2026-11-24, plan Task 5) ───────────────────────────────────────────
// The office canvas: a status line on top (56 CSS px), the score, the coach rail at the bottom (72).
const RAILS = { status: '.piano-learn-lab__toolbar', prompt: '.piano-learn-lab__prompt', score: '.piano-exercise-run__stage',
  rail: '.piano-learn-lab__rail', coins: '.piano-learn-lab__rail-start', steps: '.piano-learn-lab__rail-middle', ladder: '.piano-learn-lab__rail-end' };
const rails = (page) => page.evaluate((map) => Object.fromEntries(Object.entries(map).map(([name, sel]) => {
  const b = document.querySelector(sel)?.getBoundingClientRect();
  return [name, b ? [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)] : null];
})), RAILS);
const within = (inner, outer) => inner[0] >= outer[0] && inner[1] >= outer[1] && inner[0] + inner[2] <= outer[0] + outer[2] && inner[1] + inner[3] <= outer[1] + outer[3];
const overlaps = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
const boxOf = (page, sel) => page.locator(sel).first().evaluate((el) => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; });
/** Every visible piece of text on the screen, SVG text (a coin's letter) included. */
const visibleTexts = (page) => page.evaluate(() => {
  const out = []; const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const text = node.textContent.trim(); const el = node.parentElement;
    if (!text || !el || el.closest('style,script')) continue;
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const b = el.getBoundingClientRect(); if (!b.width || !b.height) continue;
    out.push(text);
  }
  return out;
});
const countIn = (texts, pattern) => texts.reduce((n, text) => n + (text.match(pattern)?.length ?? 0), 0);

test('two rails on the office canvas: fixed heights in every state, no fact twice, the result on the rail, the score ≥ 68% above the keyboard row', async ({ page }) => {
  await installOfficeRoutes(page, { studyDate: 'today', pieces: deskPieces(2) });
  await page.goto('/', { waitUntil: 'networkidle' });
  await chord(page, [LOW, HIGH], 150);
  await tap(page, KEY.D5);
  await expect(page.locator('.office-piece-key')).toHaveCount(2);
  await tap(page, KEY.C4);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'ready', { timeout: 20000 });
  await expect(page.locator('.piano-score-passage')).toHaveAttribute('data-engraving-ready', 'true', { timeout: 20000 });
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-armed', 'true', { timeout: 20000 });

  // The drill has two rails: status line and coach rail, fixed heights, in every state.
  const ready = await rails(page);
  for (const box of Object.values(ready)) expect(box).not.toBeNull();
  expect([ready.status[1], ready.status[3]]).toEqual([0, 56]);
  expect([ready.rail[1] + ready.rail[3], ready.rail[3]]).toEqual([720, 72]);
  // The launcher's "SHEET MUSIC" bar steps aside while a drill is open; the status line carries the player.
  await expect(page.locator('.office-game-chrome')).toBeHidden();
  await expect(page.locator('.piano-learn-lab__avatar .piano-avatar')).toBeVisible();
  // The keyboard row is drawn on the office for every learner, between the score and the coach rail.
  const keys = await page.locator('.piano-exercise-run__keys').boundingBox();
  expect(keys).not.toBeNull();
  expect(keys.y).toBeGreaterThanOrEqual(ready.score[1] + ready.score[3] - 0.5);
  expect(keys.y + keys.height).toBeLessThanOrEqual(ready.rail[1] + 0.5);
  // Score share ≥ 68% of the canvas (about 70% with the keyboard row; 75% before it came back).
  expect(ready.score[2] * ready.score[3] / (1280 * 720)).toBeGreaterThanOrEqual(0.68);
  // No fact twice: the passage letter, bars and level each appear once.
  const texts = await visibleTexts(page);
  expect(countIn(texts, /\bA\b/g), texts.join(' | ')).toBe(1);
  expect(countIn(texts, /\bbars \d+–\d+/gi), texts.join(' | ')).toBe(1);
  expect(countIn(texts, /\b(Bronze|Silver|Gold|Diamond)\b/g), texts.join(' | ')).toBe(1);
  for (const gone of [/Learn A/, /steps to/, /\d+ of \d+/, /Sheet Music/i]) expect(texts.join(' | ')).not.toMatch(gone);
  const dotReady = await boxOf(page, '.piano-learn-lab__rail .drill-cluster[data-active]');
  await noClipping(page, 'rails-1-ready');

  // A take with a wrong note: the live count is on the rail, never over the notation.
  await tap(page, SCALE[0], 250);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'running');
  await tap(page, 61, 220);
  await expect(page.locator('.piano-exercise-run__tally')).toContainText('Wrong 1');
  // The live count has a slot of its own: the step dots do not move when it appears.
  expect(await boxOf(page, '.piano-learn-lab__rail .drill-cluster[data-active]')).toEqual(dotReady);
  for (const note of [63, 61]) await tap(page, note, 220); // enough wrong notes that the take is not clean
  expect(await rails(page)).toEqual(ready);
  const live = await boxOf(page, '.piano-exercise-run__tally');
  expect(overlaps(live, ready.score)).toBe(false);
  expect(within(live, ready.rail)).toBe(true);
  await noClipping(page, 'rails-2-running');

  // Paused by the menu: the rails hold under it, and the menu carries the passage map (the picker Previous and Next move along).
  await openMenu(page);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'paused');
  await expect(page.locator('.office-menu__map .piano-passage-path--rail .piano-passage-path__token')).not.toHaveCount(0);
  await noClipping(page, 'rails-3-menu-paused', '.office-menu');
  await tap(page, MENU.resume);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'running', { timeout: 5000 });
  await expect.poll(() => rails(page), { timeout: 5000 }).toEqual(ready);
  await noClipping(page, 'rails-4-resumed');

  // The result docks in the coach rail's middle zone and the score never resizes; its way on is the prompt slot.
  for (const note of SCALE.slice(1)) await tap(page, note, 220);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'done', { timeout: 10000 });
  await expect(page.locator('[data-result-armed="true"]')).toBeVisible({ timeout: 10000 });
  expect(await rails(page)).toEqual(ready);
  const result = await boxOf(page, '.piano-exercise-run__result.is-docked');
  expect(within(result, ready.steps), `${result} in ${ready.steps}`).toBe(true);
  const pills = await boxOf(page, '.piano-exercise-run__result .piano-exercise-run__tally');
  expect(overlaps(pills, ready.score)).toBe(false);
  await expect(page.locator('.piano-learn-lab__prompt')).toContainText('Play any key to');
  await noClipping(page, 'rails-5-result');

  // Counting: a clean take earns the piece its Silver (one passage) and goes back to the list; opened again,
  // the coach is on the Gold lap's first step, which counts in.
  await tap(page, KEY.C4);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'ready');
  for (const note of SCALE) await tap(page, note, 220);
  await expect(page.locator('.office-piece-picker')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.office-game-chrome')).toBeVisible(); // the picker keeps the launcher's bar
  await tap(page, KEY.C4);
  await expect(page.locator('.piano-learn-lab__heading strong')).toContainText(/rhythm|beat/i, { timeout: 30000 });
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'ready', { timeout: 20000 });
  const gold = await rails(page);
  expect([gold.status[3], gold.rail[3], gold.rail[1] + gold.rail[3]]).toEqual([56, 72, 720]);
  await noClipping(page, 'rails-6-gold-ready');
  await midi(page, 'press', SCALE[0]);
  await midi(page, 'release', SCALE[0]);
  await expect(page.locator('.piano-exercise-run')).toHaveAttribute('data-phase', 'countdown', { timeout: 5000 });
  await expect(page.locator('.piano-learn-lab__prompt .piano-learn-countin')).toBeVisible();
  expect(await rails(page)).toEqual(gold);
  await noClipping(page, 'rails-7-counting');
});

test('the picker holds a short list, an empty one and a slow one by layout', async ({ page }) => {
  // Three pieces (the usual case), then one, then none, then a list still loading.
  await installOfficeRoutes(page, { studyDate: 'today', pieces: deskPieces(3) });
  await page.goto('/', { waitUntil: 'networkidle' });
  await chord(page, [LOW, HIGH], 150);
  await tap(page, KEY.D5);
  await expect(page.locator('.office-piece-key')).toHaveCount(3);
  await expect(page.locator('.office-piece-picker__page[data-browse="next"] .office-key-card')).toHaveCount(0);
  await noClipping(page, '02b-picker-three');

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await installOfficeRoutes(page, { studyDate: 'today', pieces: deskPieces(1) });
  await page.goto('/', { waitUntil: 'networkidle' });
  await chord(page, [LOW, HIGH], 150);
  await tap(page, KEY.D5);
  await expect(page.locator('.office-piece-key')).toHaveCount(1);
  await noClipping(page, '02c-picker-one');

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await installOfficeRoutes(page, { studyDate: 'today', pieces: [] });
  await page.goto('/', { waitUntil: 'networkidle' });
  await chord(page, [LOW, HIGH], 150);
  await tap(page, KEY.D5);
  // No pieces of their own: Sheet Music opens on the shelves, saying why, with no key back to an empty list.
  await expect(page.locator('.office-piece-picker__head')).toContainText('No pieces started yet');
  await expect(page.locator('.office-piece-key--shelf')).toHaveCount(7);
  await expect(page.locator('.office-piece-picker__page[data-browse="switch"] .office-key-card')).toHaveCount(0);
  await noClipping(page, '02d-picker-empty');

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await installOfficeRoutes(page, { studyDate: 'today' });
  await page.route('**/api/v1/piano/activity/desk/**', () => {}); // never answers: the list is still loading
  await page.goto('/', { waitUntil: 'networkidle' }).catch(() => {});
  await chord(page, [LOW, HIGH], 150);
  await tap(page, KEY.D5);
  await expect(page.locator('.office-sheet-music [role="status"]')).toContainText('Finding your pieces');
  await noClipping(page, '02e-picker-loading');
});

test('with games off, Sheet Music stays on the launcher and the games are locked in place', async ({ page }) => {
  await installOfficeRoutes(page, { studyDate: 'today', gamesOffFor: ['learner4'] });
  await page.goto('/', { waitUntil: 'networkidle' });
  await chord(page, [LOW, HIGH], 150);
  await expect(page.locator('.note-launcher__notice')).toContainText('Games are off');
  await expect(page.locator('.nl-key.is-locked')).toHaveCount(8);
  await expect(page.locator('.nl-key:not(.is-locked)')).toContainText('Sheet Music');
  await noClipping(page, '06-launcher-games-off', '.note-launcher');
  // A game key does nothing; the Sheet Music key opens it.
  await tap(page, KEY.C4);
  await expect(page.locator('.tetris-fullscreen')).toHaveCount(0);
  await tap(page, KEY.D5);
  await expect(page.locator('.office-piece-picker')).toBeVisible();
});

test('a player picked on another day is asked for before anything saves', async ({ page }) => {
  const { writes } = await installOfficeRoutes(page, { studyDate: '2026-01-01' });
  await page.goto('/', { waitUntil: 'networkidle' });
  await chord(page, [LOW, HIGH], 150);
  await tap(page, KEY.D5);
  await expect(page.locator('.office-sheet-music--who .note-launcher--users')).toBeVisible();
  await expect(page.locator('.office-piece-picker')).toHaveCount(0);
  await noClipping(page, '07-who-is-practising');
  await tap(page, 62); // D4: the second player
  await expect(page.locator('.office-piece-picker')).toBeVisible();
  await expect(page.locator('.office-game-chrome')).toContainText('Learner Five');
  expect(writes).toEqual([]);
});
