import { test, expect } from '@playwright/test';
import { stopHere } from './lib/playerBar.mjs';
import { markFirstUseDone } from './lib/firstUse.mjs';
import { SEED, resetHouseholdAt, recordHouseholdRequests, captureProgressLogs, pinBrowserIdentity, household } from './lib/household.mjs';
import { openDetailMore } from './lib/search.mjs';
import { aimHere } from './lib/aim.mjs';
import { revealTile } from './lib/home.mjs';

import fs from 'node:fs';
import path from 'node:path';

test.beforeEach(async ({ context }) => { await markFirstUseDone(context); });

// Media redesign batch A — the start page and item surfaces over the
// household media memory (FIND.7a/9a/10a/11a/12a/12b/13a, PLAY.4a).
//
// Runs against `tests/_lib/media-redesign-server.mjs` (exact-SHA preview).
// That server mounts the REAL household services (memory, suggestions, play
// ledger, favourites/removed lists, mark-watched, per-screen spots) over a
// throwaway data dir seeded from `tests/_fixtures/media-household-seed/`, so
// nothing about the household rules is faked in this file: removed ids hidden,
// favourites, Undo, spots, next episodes and the day's picks are the
// backend's own answers to the seed. The start page is laid out by job
// (2026-12-01): Playing now, Carry on, Something for now, Find (with the
// favourites), the History link; each section is one line of whole tiles and
// See all opens the rest, so a tile past the line is in the DOM but hidden
// until its section is opened whole (revealTile). Each test starts from the seed again, and
// the journeys read the seed's ids from `lib/household.mjs`. Catalog, play and
// stream reads are the real ones, so a Play is real native playback of an
// authorized acceptance title. Real household data is never written.

test.use({ trace: 'retain-on-failure' });
test.beforeEach(async ({ request, baseURL }) => { await resetHouseholdAt(request, baseURL); });

const VIEWPORTS = {
  phone: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  laptop: { width: 1440, height: 900 },
};
const SHOTS = process.env.MEDIA_HOUSEHOLD_SHOTS
  || path.join(process.env.MEDIA_P0_EVIDENCE_DIR || '/tmp', 'media-household-shots');

const ARRIVAL = SEED.ARRIVAL;
const DISCLOSURE = SEED.DISCLOSURE;
const BLUEY = SEED.BLUEY;
const HOSPITAL = SEED.HOSPITAL;
const FAITH = SEED.FAITH;
const COUNTDOWN = SEED.COUNTDOWN;
const RED_COAST = SEED.RED_COAST;
const ANATOMY = SEED.ANATOMY;

/** Record what the page asks of the household routes (the server answers for real). */
async function installHousehold(page) {
  const state = { requests: recordHouseholdRequests(page), playLogs: await captureProgressLogs(page) };
  return state;
}

async function shot(page, name) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false });
}

async function openHome(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/media', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('home-view'), `page errors: ${errors.join(' | ')}`).toBeVisible({ timeout: 60000 });
  await expect(page.getByTestId('home-row-carry-on')).toBeVisible({ timeout: 30000 });
}

/** An item's info view, straight from the URL (the nav model's `view=detail`). */
async function openDetail(page, contentId) {
  await page.goto(`/media?view=detail&contentId=${encodeURIComponent(contentId)}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 30000 });
}

async function openTileMenu(page, testId) {
  const tile = page.getByTestId(testId);
  await tile.scrollIntoViewIfNeeded();
  await tile.getByRole('button', { name: /More actions for/ }).click();
  // The menu leads with four verbs; the rest sit behind its More (k), which
  // expands in place (smart long lists). Show them all: these journeys pick
  // verbs from the whole set.
  await expandMenuMore(page, testId);
  return page.getByTestId(`${testId}-menu`);
}

async function expandMenuMore(page, testId) {
  const more = page.getByTestId(`${testId}-verb-more-more`);
  await more.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await more.isVisible().catch(() => false)) await more.click();
}

async function stopLocal(page) {
  if (page.isClosed()) return;
  await stopHere(page);
}

for (const [size, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`household start page — ${size}`, () => {
    test.use({ viewport, actionTimeout: 15000 });
    test.afterEach(async ({ page }) => stopLocal(page));

    test(`[FIND.7a/AC1][FIND.7a/AC3][FIND.12a/AC2][FIND.12b/AC1][FIND.10a/AC1][FIND.10a/AC2][FIND.10a/AC4] ${size}: sections by job, one line of whole tiles each; carry on with where each screen stopped; picks with reasons; favourites under Find`, async ({ page }) => {
      test.setTimeout(120000);
      const state = await installHousehold(page);
      await openHome(page);
      // This screen's own id asks for its suggestions.
      const ask = state.requests.find(r => r.path.endsWith('/suggestions'));
      expect(ask.query.deviceId).toMatch(/^(browser|fleet):/);
      expect(ask.query.deviceId).toBe(ask.device);
      await expect(page.getByTestId('home-row-picks')).toBeVisible({ timeout: 30000 });
      const order = await page.locator('[data-testid^="home-row-"]').evaluateAll(nodes => nodes.map(n => n.dataset.testid));
      expect(order.filter(id => ['home-row-carry-on', 'home-row-picks', 'home-row-find'].includes(id)))
        .toEqual(['home-row-carry-on', 'home-row-picks', 'home-row-find']);
      // No New, no "Usually at this time", no Recent row; History is a link.
      for (const gone of ['home-row-time-of-day', 'home-row-new', 'home-row-recent']) await expect(page.getByTestId(gone)).toHaveCount(0);
      await expect(page.getByTestId('home-history')).toBeVisible();
      // Carry on's first card is the largest thing in it.
      await expect(page.getByTestId('home-row-carry-on').locator('.home-tile').first()).toHaveClass(/home-tile--large/);
      // A pick says why it is offered.
      await expect(page.getByTestId('home-tile-picks-plex:675677')).toContainText('Added this week');
      // Favourites follow the library areas, under Find.
      const fav = page.getByTestId(`home-tile-favourites-${BLUEY}`);
      await expect(page.getByTestId('home-row-find').getByTestId(`home-tile-favourites-${BLUEY}`)).toHaveCount(1);
      await expect(fav).toContainText('Bluey');
      // The next part lives in the tile's ⋯ menu (no per-tile action bar).
      await fav.scrollIntoViewIfNeeded();
      await fav.getByTestId(`home-tile-favourites-${BLUEY}-more`).click();
      await expect(page.getByTestId(`home-tile-favourites-${BLUEY}-verb-continue`)).toContainText(/Continue Keepy Uppy/);
      await page.keyboard.press('Escape');
      // Unfinished means 5 minutes or 5 %: Countdown (200 s, 6 %) is carry on, Red Coast (170 s, 4 %) is not,
      // and Anatomy of a Fall (310 s but on the removed list) is nowhere.
      await expect(page.getByTestId(`home-tile-carry-on-${COUNTDOWN}`)).toHaveCount(1);
      await expect(page.getByTestId(`home-tile-carry-on-${RED_COAST}`)).toHaveCount(0);
      // Finished (credits: 90 %) drops off on its own: Hospital (91 %) and Faith (100 %) are not carry on.
      await expect(page.getByTestId(`home-tile-carry-on-${HOSPITAL}`)).toHaveCount(0);
      await expect(page.getByTestId(`home-tile-carry-on-${FAITH}`)).toHaveCount(0);
      await expect(page.locator(`[data-testid$="-${ANATOMY}"]`)).toHaveCount(0);
      // A favourite item and a favourite collection, both in the favourites line.
      await expect(page.getByTestId(`home-tile-favourites-${RED_COAST}`)).toHaveCount(1);
      // Carry on: where it stopped, the next episode, and both spots when screens differ.
      const arrival = page.getByTestId(`home-tile-carry-on-${ARRIVAL}`);
      await expect(arrival).toContainText('1 h 26 min left');
      await expect(arrival).toContainText('Acceptance receiver');
      const disclosure = page.getByTestId(`home-tile-carry-on-${DISCLOSURE}`);
      await expect(disclosure).toContainText("12 m on Kid's tablet");
      await expect(disclosure).toContainText('1 h 20 m on Acceptance receiver');
      await expect(fav).toContainText('Next: Keepy Uppy');
      // The next episode of a favourite show is that favourite's Continue.
      await expect(page.getByTestId('home-row-carry-on')).not.toContainText('Keepy Uppy');
      // Nothing scrolls sideways, and no line shows a partial tile.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      for (const line of await page.locator('.home-line').all()) {
        expect(await line.evaluate(el => [...el.children].filter(c => !c.hidden)
          .every(c => c.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1))).toBe(true);
      }
      // A line that left tiles out says how many, and See all opens them all.
      const seeAll = page.getByTestId('home-see-all-carry-on');
      if (await seeAll.count()) {
        const hidden = await page.getByTestId('home-line-carry-on').locator('.home-line-cell[hidden]').count();
        await expect(seeAll).toHaveText(`See all (${hidden})`);
      }
      await expect.poll(() => page.locator(`[data-testid="home-tile-favourites-${BLUEY}-picture"] img`).evaluate(img => img.naturalWidth), { timeout: 30000 }).toBeGreaterThan(0);
      await shot(page, `home-${size}`);
    });

    test(`[FIND.13a/AC1][FIND.13a/AC2][FIND.13a/AC3] ${size}: remove from the household list in one step, gone from every list, Undo brings it back`, async ({ page, browser }) => {
      test.setTimeout(120000);
      const state = await installHousehold(page);
      await openHome(page);
      await revealTile(page, 'carry-on', `home-tile-carry-on-${DISCLOSURE}`);
      const menu = await openTileMenu(page, `home-tile-carry-on-${DISCLOSURE}`);
      await menu.getByTestId(`home-tile-carry-on-${DISCLOSURE}-verb-hide`).click();
      const row = page.locator('[data-testid^="dispatch-row-"]').filter({ hasText: 'Removed Disclosure Day from the household list' });
      await expect(row).toBeVisible();
      expect(state.requests.filter(r => r.method === 'POST' && r.path.endsWith('/household/removed')).map(r => r.body)).toEqual([{ id: DISCLOSURE }]);
      // The household really holds it now (the real removed list, in the temp data dir).
      expect((await household(page, '/household/removed')).items.map(i => i.id)).toContain(DISCLOSURE);
      // Disappears from carry on and suggestions on refetch.
      await expect(page.getByTestId(`home-tile-carry-on-${DISCLOSURE}`)).toHaveCount(0);
      await shot(page, `home-removed-${size}`);
      // On every screen: another browser (another screen) no longer sees it in any row either.
      const otherContext = await browser.newContext({ viewport });
      await markFirstUseDone(otherContext);
      const other = await otherContext.newPage();
      await openHome(other);
      await expect(other.locator(`[data-testid*="${DISCLOSURE}"]`)).toHaveCount(0);
      await expect(other.getByTestId(`home-tile-carry-on-${ARRIVAL}`)).toHaveCount(1);
      await otherContext.close();
      await row.getByTestId('item-action-undo').click();
      await expect(page.getByTestId(`home-tile-carry-on-${DISCLOSURE}`)).toHaveCount(1);
      expect(state.requests.filter(r => r.method === 'DELETE' && r.path.endsWith('/household/removed')).map(r => r.query.id)).toEqual([DISCLOSURE]);
      expect((await household(page, '/household/removed')).items.map(i => i.id)).not.toContain(DISCLOSURE);
    });

    test(`[FIND.12a/AC1][FIND.12a/AC2][FIND.12a/AC3][FIND.10a/AC6] ${size}: favourite in one step from details, first in the start page's favourites; mark watched from a tile`, async ({ page, browser }) => {
      test.setTimeout(120000);
      const state = await installHousehold(page);
      // A finished song is on no start-page section (History is its page): favourite it from its details.
      await openDetail(page, FAITH);
      await openDetailMore(page);
      await expect(page.getByTestId('detail-favourite')).toHaveText('Add to favourites');
      await page.getByTestId('detail-favourite').click();
      await expect(page.locator('[data-testid^="dispatch-row-"]').filter({ hasText: 'Added Faith to favourites' })).toBeVisible();
      await openHome(page);
      const favRow = page.getByTestId('home-row-favourites');
      await expect(favRow.getByTestId(`home-tile-favourites-${FAITH}`)).toBeVisible();
      await expect(favRow.locator('.home-tile').first()).toHaveAttribute('data-testid', `home-tile-favourites-${FAITH}`);
      // Watched / unwatched on any playable item.
      await revealTile(page, 'carry-on', `home-tile-carry-on-${ARRIVAL}`);
      let menu = await openTileMenu(page, `home-tile-carry-on-${ARRIVAL}`);
      await menu.getByTestId(`home-tile-carry-on-${ARRIVAL}-verb-watched`).click();
      await expect(page.locator('[data-testid^="dispatch-row-"]').filter({ hasText: 'Marked Arrival watched' })).toBeVisible();
      expect(state.requests.filter(r => r.method === 'POST' && r.path.endsWith('/household/watched')).map(r => r.body)).toEqual([{ contentId: ARRIVAL, watched: true }]);
      // Marked for real: the watched item leaves carry on in the household's own list.
      expect((await household(page, '/household/carry-on')).items.map(i => i.contentId)).not.toContain(ARRIVAL);
      // Favourites are the household's: another browser sees it too, and anyone can remove it — here, from its details.
      const otherContext = await browser.newContext({ viewport });
      await markFirstUseDone(otherContext);
      const other = await otherContext.newPage();
      await openHome(other);
      await expect(other.getByTestId(`home-tile-favourites-${FAITH}`)).toBeVisible();
      const otherState = recordHouseholdRequests(other);
      menu = await openTileMenu(other, `home-tile-favourites-${FAITH}`);
      await menu.getByTestId(`home-tile-favourites-${FAITH}-verb-details`).click();
      await expect(other.getByTestId('detail-view')).toBeVisible({ timeout: 30000 });
      // Favourites are in the info view's More ⋯ menu.
      await openDetailMore(other);
      await expect(other.getByTestId('detail-favourite')).toHaveText('Remove from favourites');
      await other.getByTestId('detail-favourite').click();
      await openDetailMore(other);
      await expect(other.getByTestId('detail-favourite')).toHaveText('Add to favourites');
      expect(otherState.filter(r => r.method === 'DELETE' && r.path.endsWith('/household/favourites')).map(r => r.query.id)).toEqual([FAITH]);
      await otherContext.close();
      // The first browser, which added it, sees it gone after a refetch.
      await openHome(page);
      await expect(page.getByTestId('home-row-find')).toBeVisible({ timeout: 30000 });
      await expect(page.getByTestId(`home-tile-favourites-${FAITH}`)).toHaveCount(0);
      // And Remove from details also works from the browser that added it.
      await openDetail(page, FAITH);
      await openDetailMore(page);
      await page.getByTestId('detail-favourite').click();
      await openHome(page);
      await expect(page.getByTestId(`home-tile-favourites-${FAITH}`)).toBeVisible();
      menu = await openTileMenu(page, `home-tile-favourites-${FAITH}`);
      await menu.getByTestId(`home-tile-favourites-${FAITH}-verb-details`).click();
      await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 30000 });
      const toggle = page.getByTestId('detail-favourite');
      await openDetailMore(page);
      await expect(toggle).toHaveText('Remove from favourites');
      await toggle.click();
      await openDetailMore(page);
      await expect(toggle).toHaveText('Add to favourites');
      expect(state.requests.filter(r => r.method === 'DELETE' && r.path.endsWith('/household/favourites')).map(r => r.query.id)).toEqual([FAITH]);
      expect((await household(page, '/household/favourites')).items.map(i => i.id)).not.toContain(FAITH);
      await shot(page, `detail-favourite-${size}`);
    });

    test(`[FIND.7a/AC2][FIND.12b/AC2] ${size}: the tap rule on the start page's tiles; full verb set; Surprise me`, async ({ page }) => {
      test.setTimeout(120000);
      await installHousehold(page);
      await openHome(page);
      // A collection's picture opens it.
      await page.getByTestId(`home-tile-favourites-${BLUEY}-picture`).click();
      await expect(page.getByTestId('browse-view')).toBeVisible({ timeout: 30000 });
      await expect(page.getByTestId('browse-dispatch-header')).toBeVisible();
      await page.getByTestId('browse-crumb-home').click();
      await expect(page.getByTestId('home-row-carry-on')).toBeVisible();
      // Every item has the same verbs as anywhere else.
      await revealTile(page, 'carry-on', `home-tile-carry-on-${ARRIVAL}`);
      const menu = await openTileMenu(page, `home-tile-carry-on-${ARRIVAL}`);
      for (const verb of ['playNow', 'playNext', 'playFirst', 'add', 'playOn', 'addOn', 'details', 'favourite', 'hide']) {
        await expect(menu.getByTestId(`home-tile-carry-on-${ARRIVAL}-verb-${verb}`)).toBeVisible();
      }
      await page.waitForTimeout(400); // let the menu finish fading in before the picture
      await shot(page, `home-menu-${size}`);
      await page.keyboard.press('Escape');
      // A playable item's picture opens it (looking); only its ▶ plays.
      await page.getByTestId(`home-tile-carry-on-${ARRIVAL}-picture`).click();
      await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 30000 });
      await page.goBack();
      await expect(page.getByTestId('home-view').or(page.getByTestId('home-section-view')).first()).toBeVisible();
      await openHome(page);
      // ▶ on a pick plays at the aim with the same confirmation and Undo; Surprise me plays one of the picks.
      await aimHere(page);
      const pick = await revealTile(page, 'picks', 'home-tile-picks-plex:675677');
      await pick.getByTestId('home-tile-picks-plex:675677-play').click();
      const row = page.locator('[data-testid^="dispatch-row-"]').filter({ hasText: 'Mario Kart Arcade GP' }).first();
      await expect(row).toBeVisible({ timeout: 15000 });
      await expect(row.getByTestId('item-action-undo')).toBeVisible();
      // Playing here: the handle names it and offers Pause once native playback runs.
      await expect(page.getByTestId('media-mini-player')).toContainText('Mario Kart', { timeout: 30000 });
      await expect(page.getByTestId('mini-toggle')).toHaveAttribute('aria-label', 'Pause', { timeout: 45000 });
    });
  });
}

test.describe('Unfinished by seconds (FIND.10a/AC5)', () => {
  test.use({ viewport: VIEWPORTS.laptop, actionTimeout: 15000 });

  test('[FIND.10a/AC5] 5 minutes counts as unfinished even when it is under 5 %: a 310 s legacy spot on a 2 h 25 min film is carry on once it is on the household list again', async ({ page }) => {
    test.setTimeout(120000);
    // Anatomy of a Fall is seeded as removed (hidden everywhere). Put it back through the real route: this is setup, the assertions are what Home shows.
    await page.goto('/media', { waitUntil: 'domcontentloaded' });
    await household(page, `/household/removed?id=${encodeURIComponent(ANATOMY)}`, { method: 'DELETE' });
    await openHome(page);
    const tile = page.getByTestId(`home-tile-carry-on-${ANATOMY}`);
    await expect(tile).toHaveCount(1);
    await expect(tile).toContainText('Anatomy of a Fall');
    // 310 s of 8709 s is 4 %: only the 5-minute rule keeps it, and its single (legacy) spot is the one it continues from.
    await expect(tile).toContainText('2 h 20 min left');
  });
});

test.describe('saved spots and Start over (PLAY.4a)', () => {
  test.use({ viewport: VIEWPORTS.laptop, actionTimeout: 15000 });
  test.afterEach(async ({ page }) => stopLocal(page));

  test('[PLAY.4a/AC1][PLAY.4a/AC2][PLAY.4a/AC3] continue from the saved spot with Start over; choose between screens; progress reported with this device', async ({ page }) => {
    test.setTimeout(240000);
    const state = await installHousehold(page);
    const plays = [];
    page.on('request', request => { if (/\/api\/v1\/play\/plex/.test(request.url())) plays.push(request.url()); });
    await openHome(page);
    // A tile's picture only opens the item; its ▶ plays (at the aim: here).
    await aimHere(page);
    // Screens hold different spots: the person chooses.
    await revealTile(page, 'carry-on', `home-tile-carry-on-${DISCLOSURE}`);
    await page.getByTestId(`home-tile-carry-on-${DISCLOSURE}-play`).click();
    const chooser = page.getByRole('dialog');
    // The chooser names each spot as a clock (SpotChooser: formatTime).
    await expect(chooser).toContainText('12:00 on Kid\'s tablet');
    await expect(chooser).toContainText('1:20:00 on Acceptance receiver');
    await expect(chooser).toContainText('From the beginning');
    for (const choice of await chooser.getByRole('button', { name: /on |beginning/ }).all()) {
      expect((await choice.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await shot(page, 'spot-chooser-laptop');
    await chooser.getByRole('button', { name: /1:20:00 on Acceptance receiver/ }).click();
    // The confirmation says where it continues and offers Start over.
    const row = page.locator('[data-testid^="dispatch-row-"]').filter({ hasText: 'Playing Disclosure Day here' }).first();
    await expect(row).toContainText('Continuing from 1 h 20 m', { timeout: 15000 });
    const video = page.locator('video').first();
    await expect.poll(() => video.evaluate(el => !el.paused && el.readyState >= 2).catch(() => false), { timeout: 60000 }).toBe(true);
    // The chosen spot is asked for explicitly: no server resume.
    expect(plays.some(url => url.includes('/play/plex') && url.includes('697368') && url.includes('resume=false')), plays.join('\n')).toBe(true);
    await expect.poll(() => video.evaluate(el => el.currentTime), { timeout: 30000 }).toBeGreaterThan(4790);
    await shot(page, 'start-over-offer-laptop');
    // Start over on that confirmation plays it here from the beginning.
    await expect(row.getByRole('button', { name: 'Start over' })).toBeVisible();
    await row.getByRole('button', { name: 'Start over' }).click();
    await expect(page.locator('[data-testid^="dispatch-row-"]').filter({ hasText: 'Started Disclosure Day over' })).toBeVisible({ timeout: 15000 });
    await expect.poll(() => video.evaluate(el => !el.paused && el.currentTime < 60).catch(() => false), { timeout: 60000 }).toBe(true);
    // Local playback reports its progress as this device.
    await expect.poll(() => state.playLogs.length, { timeout: 60000 }).toBeGreaterThan(0);
    const self = state.requests.find(r => r.path.endsWith('/suggestions')).query.deviceId;
    expect(state.playLogs.every(log => log.device === self)).toBe(true);
    expect(state.playLogs.some(log => String(log.body.assetId).includes('697368'))).toBe(true);
    expect(state.playLogs.every(log => !('origin' in log.body))).toBe(true);
  });

  test('[PLAY.4a/AC1] one saved spot: Continue starts from exactly that screen\'s spot, not the server\'s last playhead', async ({ page }) => {
    test.setTimeout(180000);
    await installHousehold(page);
    const plays = [];
    page.on('request', request => { if (/\/api\/v1\/play\/plex/.test(request.url())) plays.push(request.url()); });
    await openHome(page);
    // A tile's picture only opens the item; its ▶ plays (at the aim: here).
    await aimHere(page);
    await revealTile(page, 'carry-on', `home-tile-carry-on-${ARRIVAL}`);
    await page.getByTestId(`home-tile-carry-on-${ARRIVAL}-play`).click();
    const row = page.locator('[data-testid^="dispatch-row-"]').filter({ hasText: 'Playing Arrival here' }).first();
    await expect(row).toContainText('Continuing from 30 m', { timeout: 15000 });
    await expect(row.getByRole('button', { name: 'Start over' })).toBeVisible();
    const video = page.locator('video').first();
    await expect.poll(() => video.evaluate(el => !el.paused && el.readyState >= 2).catch(() => false), { timeout: 60000 }).toBe(true);
    expect(plays.some(url => url.includes('55854') && url.includes('resume=false')), plays.join('\n')).toBe(true);
    await expect.poll(() => video.evaluate(el => el.currentTime), { timeout: 30000 }).toBeGreaterThan(1790);
  });

  test('[PLAY.4a/AC3] no saved spot: it simply starts, with no Start over', async ({ page }) => {
    test.setTimeout(180000);
    await installHousehold(page);
    await openHome(page);
    await aimHere(page);
    // Added this week and never played: one of the day's picks.
    await revealTile(page, 'picks', 'home-tile-picks-plex:675677');
    await page.getByTestId('home-tile-picks-plex:675677-play').click();
    const row = page.locator('[data-testid^="dispatch-row-"]').filter({ hasText: 'Mario Kart Arcade GP' }).first();
    await expect(row).toBeVisible({ timeout: 15000 });
    await expect(row.getByRole('button', { name: 'Start over' })).toHaveCount(0);
  });
});

test.describe('Played earlier (FIND.11a)', () => {
  for (const [size, viewport] of Object.entries(VIEWPORTS)) {
    test.describe(size, () => {
      test.use({ viewport, actionTimeout: 15000 });
      test.afterEach(async ({ page }) => stopLocal(page));

      test(`[FIND.11a] ${size}: Played earlier left this device's Now Playing (owner ruling 2026-11-27); the start page leads to History`, async ({ page }) => {
        test.setTimeout(180000);
        await pinBrowserIdentity(page);
        await installHousehold(page);
        await openHome(page);
        await aimHere(page);
        await (await revealTile(page, 'picks', 'home-tile-picks-plex:675677')).getByTestId('home-tile-picks-plex:675677-play').click();
        await expect(page.getByTestId('media-mini-player')).toContainText('Mario Kart', { timeout: 30000 });
        await page.getByTestId('mini-player-open-nowplaying').click();
        await expect(page.getByTestId('queue-panel').or(page.getByTestId('queue-empty'))).toBeVisible({ timeout: 30000 });
        await expect(page.getByTestId('now-playing-view').getByTestId('played-earlier')).toHaveCount(0);
        await page.getByTestId('now-playing-back').click();
        await expect(page.getByTestId('home-history')).toBeVisible({ timeout: 30000 });
        await shot(page, `played-earlier-${size}`);
      });
    });
  }
});

test.describe('Now on another screen (FIND.10a/AC3)', () => {
  test.use({ viewport: VIEWPORTS.laptop, actionTimeout: 15000 });

  test('[FIND.10a/AC3] an item playing on a screen shows as a Playing now row with Pause, Stop, Remote and Move here, never as carry on; Move here brings it here and stops that screen', async ({ context, page: sender }) => {
    test.setTimeout(300000);
    await installHousehold(sender);
    const receiver = await context.newPage();
    await receiver.goto('/screen/living-room', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => receiver.evaluate(async () => {
      const r = await fetch('/api/v1/device/acceptance-media/receiver-ready');
      return r.ok && (await r.json()).ready;
    }).catch(() => false), { timeout: 60000 }).toBe(true);
    await openHome(sender);
    // Send Arrival to the receiver through the ordinary Play on… verb.
    await revealTile(sender, 'carry-on', `home-tile-carry-on-${ARRIVAL}`);
    const menu = await openTileMenu(sender, `home-tile-carry-on-${ARRIVAL}`);
    await menu.getByTestId(`home-tile-carry-on-${ARRIVAL}-verb-playOn`).click();
    await sender.getByTestId('picker-device-acceptance-media').click();
    await expect.poll(async () => (await sender.evaluate(async () => {
      const r = await fetch('/api/v1/device/acceptance-media/receiver-state');
      return r.ok ? r.json() : null;
    }))?.snapshot?.state ?? null, { timeout: 90000 }).toBe('playing');
    // The household now reports it playing there (the real now-playing reader sees the receiver's published state).
    await openHome(sender);
    const card = sender.getByTestId('home-now-acceptance-media');
    await expect(card).toContainText('Arrival');
    await expect(card.getByTestId('home-now-acceptance-media-where')).toContainText('Acceptance receiver');
    await expect(card.getByRole('button', { name: /More actions for Arrival/ })).toBeVisible();
    await expect(card.getByRole('button', { name: /Pause|Resume/ })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Stop' })).toBeVisible();
    await expect(sender.getByTestId(`home-tile-carry-on-${ARRIVAL}`)).toHaveCount(0);
    // The server's own suggestions leave out anything playing on any screen (FIND.7a/AC3).
    const self = await sender.evaluate(() => (window.localStorage.getItem('media-app.client-id')));
    const suggested = await household(sender, `/suggestions?deviceId=${encodeURIComponent(`browser:${self}`)}`);
    expect(JSON.stringify(suggested.rows.flatMap(r => r.items.map(i => i.id)))).not.toContain(ARRIVAL);
    await shot(sender, 'now-on-laptop');
    await card.getByRole('button', { name: 'Remote' }).click();
    await expect(sender.getByTestId('peek-panel')).toBeVisible({ timeout: 30000 });
    await sender.goBack();
    await expect(card).toBeVisible({ timeout: 30000 });
    await card.getByRole('button', { name: 'Move here' }).click();
    // The move reports itself until it is done, then confirms.
    await expect(sender.locator('[data-testid^="dispatch-row-"]').filter({ hasText: /Moving Arrival here|Moved Arrival here/ })).toBeVisible({ timeout: 10000 });
    await expect(sender.locator('[data-testid^="dispatch-row-"]').filter({ hasText: 'Moved Arrival here' })).toBeVisible({ timeout: 60000 });
    const video = sender.locator('video').first();
    await expect.poll(() => video.evaluate(el => !el.paused && el.readyState >= 2).catch(() => false), { timeout: 60000 }).toBe(true);
    await expect.poll(async () => (await sender.evaluate(async () => {
      const r = await fetch('/api/v1/device/acceptance-media/receiver-state');
      return r.ok ? r.json() : null;
    }))?.snapshot?.state ?? null, { timeout: 30000 }).not.toBe('playing');
    await stopLocal(sender);
  });
});
