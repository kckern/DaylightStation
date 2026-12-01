import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createHomeAssistantCaller } from '../../../_lib/media-ha-caller.mjs';
import { resetHouseholdAt, pinBrowserIdentity } from './lib/household.mjs';
import { installFakeClock } from './lib/fakeClock.mjs';
import { scriptReceiver, SCRIPTED } from './lib/scriptedReceiver.mjs';
import {
  A, B, A_NAME, B_NAME, ITEM, VIEWPORTS, receiverState, openReceiver, startOn, stopReceiver, pauseReceiver, resetControls,
  newAppPage, gotoMedia, warmMedia, openHouse, openRemote, expectStarted,
} from './lib/receivers.mjs';
import { isPhone, goArea, openSearch, closeSearch, resultRow, searchSurface, detailVerb, openDetailMore, openRowMenuAll, openTileMenuAll, showAllRows } from './lib/search.mjs';
import { aimAt, aimHere, aimLabel, seedAim } from './lib/aim.mjs';
import { revealTile } from './lib/home.mjs';

// PLACE — where things go: the aim, Play on…, the receiver picker states, and
// the stale-screen rule. Receivers are real mounted screen pages; the screens
// no page is mounted for (den TV, speaker) are put into states with the
// scripted-receiver fixture (they publish exactly what a screen would).
test.use({ trace: 'retain-on-failure', serviceWorkers: 'block', actionTimeout: 30000 });
test.setTimeout(420000);

test.beforeAll(async ({ browser }) => { test.setTimeout(300000); await warmMedia(browser); });
test.beforeEach(async ({ request, baseURL }) => { await resetHouseholdAt(request, baseURL); });

const AIM = 'dispatch-aim'; // marker only; the aim is read from whichever aim label the surface has
const aimNodes = (page) => page.locator('[data-testid="search-destination-chip"], [data-testid="destination-line-name"], [data-testid="aim-label"]');

// The chip names ONE screen (one destination, shown where you type) on every
// width; no control aims at several. A stored aim can still name several and
// the surfaces must read it, so several screens are seeded (`seedAim`).
// `add`: widen the aim by these screens instead of replacing it.
async function setAim(page, vp, deviceIds, { add = false } = {}) {
  if (!add && deviceIds.length === 1) {
    await aimAt(page, deviceIds[0]);
    return;
  }
  const current = add ? await page.evaluate(() => JSON.parse(localStorage.getItem('media-app.cast-target') || '{}').targetIds ?? []) : [];
  await seedAim(page, [...new Set([...current, ...deviceIds])]);
}

for (const [label, vp] of Object.entries(VIEWPORTS)) {
  test(`[PLACE.1a/AC1] ${label}: the aim is visible on every surface that has a play or line-up action`, async ({ browser }) => {
    const { context, page } = await newAppPage(browser, vp);
    await gotoMedia(page);
    await setAim(page, vp, [A]);
    const expectAim = async (surface) => {
      await expect(aimNodes(page).filter({ hasText: A_NAME }).first(), `the aim (${A_NAME}) is on screen at ${surface}`).toBeVisible({ timeout: 30000 });
    };
    await expectAim('home');
    await goArea(page, vp, 'browse');
    await expectAim('browse');
    await page.getByTestId('browse-open-plex:').click();
    await page.locator('[data-testid^="browse-open-plex:library/sections/6/"]').first().click();
    await expect(page.locator('[data-testid^="result-play-all-plex:"]').first()).toBeVisible({ timeout: 40000 });
    await expectAim('a browsed list');
    await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ITEM.ARRIVAL)}`);
    await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 60000 });
    await expectAim('details');
    const input = await openSearch(page, vp);
    await input.fill('Arrival');
    await expectAim('search');
    await context.close();
  });
}

test('[PLACE.1a/AC2] the aim reads as the screen\'s name and room, "This device (name)", or a list or count of screens', async ({ browser }) => {
  const vp = VIEWPORTS.laptop;
  // The full aim label (name and room, This device with its name, a list or a
  // count) is on a screen's Remote; details lead with PLAY and the search box
  // chip names one destination.
  // Read on another screen's Remote: a Remote does not repeat an aim at the
  // very screen it steers (its header already names it), peek UX 2026-11-27.
  const remoteAim = async (pg, viewport, steer = B) => {
    await openRemote(pg, steer, viewport);
    return pg.getByTestId('peek-panel').getByTestId('aim-label');
  };
  // This device, named: the browser knows its own name.
  const named = await browser.newContext({ viewport: vp, serviceWorkers: 'block' });
  await pinBrowserIdentity(named, { clientId: 'dad-phone', name: "Dad's phone" });
  const namedPage = await named.newPage();
  await namedPage.addInitScript(() => { try { localStorage.setItem('media-app.first-use-done', 'journey'); } catch { /* ignore */ } });
  await gotoMedia(namedPage);
  await aimHere(namedPage);
  let label = await remoteAim(namedPage, vp);
  await expect(label).toContainText('This device');
  await expect(label).toContainText("Dad's phone");
  await named.close();

  const { context, page } = await newAppPage(browser, vp);
  await gotoMedia(page);
  // One screen: its name and its room.
  await setAim(page, vp, [A]);
  label = await remoteAim(page, vp);
  await expect(label).toContainText(`${A_NAME} · `);
  // ...and on A's own Remote the aim is not repeated under the hero.
  await openRemote(page, A, vp);
  await expect(page.getByTestId('peek-panel').getByTestId('aim-label')).toHaveCount(0);
  label = await remoteAim(page, vp);
  // (the room is the screen's configured location: "Virtual browser" for the fixture screens)
  await expect(label).toContainText('Virtual browser');
  await context.close();
  // Two screens: both names. Four: a count. (No control aims at several; the
  // stored aim is seeded and every surface must read it.)
  const pvp = VIEWPORTS.phone;
  const phone = await newAppPage(browser, pvp);
  await gotoMedia(phone.page);
  await setAim(phone.page, pvp, [A, B]);
  label = await remoteAim(phone.page, pvp);
  await expect(label).toContainText(`${A_NAME} + ${B_NAME}`);
  await gotoMedia(phone.page);
  await setAim(phone.page, pvp, [SCRIPTED.POWER, SCRIPTED.SPEAKER], { add: true });
  label = await remoteAim(phone.page, pvp);
  await expect(label).toContainText('4 screens');
  await phone.context.close();
});


test('[PLACE.3a/AC1][PLACE.3a/AC2][PLACE.3a/AC3] Play on… is offered on items everywhere, sends only that item to the chosen screen, names the item and the screen, and leaves the aim as it was', async ({ browser, request }) => {
  const vp = VIEWPORTS.laptop;
  const receiver = await openReceiver(browser, request, B);
  const { context, page } = await newAppPage(browser, vp);
  await gotoMedia(page);
  // A fresh browser has chosen nothing yet: the chip asks.
  expect(await aimLabel(page)).toBe('Choose a screen');
  // The aim itself (what was chosen), read where the app keeps it.
  const storedAim = () => page.evaluate(() => JSON.parse(localStorage.getItem('media-app.cast-target') ?? 'null')?.targetIds ?? []);
  const aimBefore = await storedAim();

  // Offered: search row, a browsed item, details, a home tile.
  const input = await openSearch(page, vp);
  await input.fill('Arrival');
  await expect(resultRow(page, vp, ITEM.ARRIVAL)).toBeVisible({ timeout: 40000 });
  // Play on… leads the row menu; Add on… is behind its More (k).
  await openRowMenuAll(page, ITEM.ARRIVAL);
  await expect(page.getByRole('menuitem', { name: 'Play on…', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Add on…', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await closeSearch(page, vp);
  await goArea(page, vp, 'browse');
  await page.getByTestId('browse-open-plex:').click();
  await page.locator('[data-testid^="browse-open-plex:library/sections/6/"]').first().click();
  const leaf = page.locator('[data-testid^="result-more-"]').first();
  await expect(leaf).toBeVisible({ timeout: 40000 });
  await leaf.click();
  await expect(page.getByRole('menuitem', { name: 'Play on…', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  // Escape closes the menu and nothing else: the shell's deferred dismiss task (one macrotask after
  // the key) must find the menu's registered layer and not run Back. Flush that task, then prove the
  // browse page is still the page, before leaving it.
  await expect(page.getByRole('menuitem', { name: 'Play on…', exact: true })).toBeHidden();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0))));
  await expect(leaf).toBeVisible();
  await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ITEM.ARRIVAL)}`);
  await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 60000 });
  await openDetailMore(page);
  await expect(page.getByTestId('detail-add-on')).toBeVisible();
  await page.keyboard.press('Escape');
  // Play on… on the info view: its own button, or PLAY itself when ▶ would ask where
  // ("Play on…", or "Resume on… · 30:00" for an unfinished item; ItemActionRow never
  // asks the same question twice).
  await expect(page.getByTestId('detail-view').getByRole('button', { name: /^(Play|Resume) on…/ }).first()).toBeVisible();
  await gotoMedia(page);
  await expect(page.getByTestId('home-row-carry-on')).toBeVisible({ timeout: 60000 });
  await revealTile(page, 'carry-on', `home-tile-carry-on-${ITEM.ARRIVAL}`);
  await openTileMenuAll(page, `home-tile-carry-on-${ITEM.ARRIVAL}`); // Add on… is behind the tile menu's More (k)
  await expect(page.getByTestId(`home-tile-carry-on-${ITEM.ARRIVAL}-verb-playOn`)).toBeVisible();
  await expect(page.getByTestId(`home-tile-carry-on-${ITEM.ARRIVAL}-verb-addOn`)).toBeVisible();

  // Choose a screen: only that item goes there; the confirmation names item and screen; the aim does not change.
  await page.getByTestId(`home-tile-carry-on-${ITEM.ARRIVAL}-verb-playOn`).click();
  await page.getByTestId(`picker-device-${B}`).click();
  await expect.poll(async () => (await receiverState(request, B))?.currentItem?.contentId, { timeout: 120000 }).toBe(ITEM.ARRIVAL);
  // The start reads on the screen handle (or, once older, an outcome row), naming item and screen.
  await expectStarted(page, { screen: B_NAME, title: 'Arrival' });
  // The aim is untouched (the chip may now name the screen this browser last
  // chose for a film — a learned habit — but nothing was aimed).
  expect(await storedAim()).toEqual(aimBefore);
  expect(await page.locator('video').count()).toBe(0);
  await stopReceiver(request, B);
  await context.close();
  await receiver.context.close();
});

test('[PLACE.5a/AC1][PLACE.5a/AC2] each screen choice shows name, room and whether it is playing (title), paused, ready or off; a screen not heard from for two minutes is marked uncertain', async ({ browser, request }) => {
  const vp = VIEWPORTS.laptop;
  const idleReceiver = await openReceiver(browser, request, A);
  await stopReceiver(request, A);
  const { context, page } = await newAppPage(browser, vp);
  const clock = await installFakeClock(page);
  await gotoMedia(page);
  // Said once and then silent (the den TV stops reporting); the speaker keeps reporting. Scripted after the page is up,
  // so everything is observed inside the screen's liveness window.
  await scriptReceiver(request, { deviceId: SCRIPTED.POWER, state: 'playing', title: 'Arrival', duration: 7000, position: 1000, heartbeatMs: 0 });
  await scriptReceiver(request, { deviceId: SCRIPTED.SPEAKER, state: 'paused', title: 'Faith', duration: 200, position: 50 });
  // The picker used by Play on… carries the same status lines.
  await page.keyboard.press('Escape');
  // A song, so every kind of screen is offered (a film's picker lists only screens that show video).
  await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ITEM.FAITH)}`);
  await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 60000 });
  await detailVerb(page, 'detail-add-on');
  await expect(page.getByTestId('dispatch-target-picker')).toBeVisible();
  await showAllRows(page, 'picker'); // asleep screens sit behind the picker's More (k)
  const line = (id) => page.getByTestId(`picker-device-status-${id}`);
  // The calm picker's one "Room · status" line: what plays (no countdown), paused, Ready (idle) or Off.
  await expect(line(SCRIPTED.POWER)).toContainText('Playing: Arrival', { timeout: 30000 });
  await expect(line(SCRIPTED.SPEAKER)).toContainText('Paused: Faith');
  await expect(line(A)).toContainText('Ready');
  await expect(line('acceptance-offline')).toContainText(/Asleep|Off/); // a screen that cannot be reached reads Asleep
  // Name and room on each choice.
  await expect(page.getByTestId(`picker-device-${SCRIPTED.POWER}`)).toContainText('Acceptance den TV');
  await expect(page.getByTestId(`picker-device-${SCRIPTED.POWER}`)).toContainText('Acceptance den');
  await expect(page.getByTestId(`picker-device-${SCRIPTED.SPEAKER}`)).toContainText('Acceptance kitchen');
  await page.keyboard.press('Escape');

  // AC2: two minutes without hearing from a screen: it reads uncertain in the house overview.
  await goArea(page, vp, 'fleet');
  await expect(page.getByTestId(`fleet-state-${SCRIPTED.POWER}`)).not.toContainText(/uncertain/i);
  await clock.advance(121_000);
  await expect(page.getByTestId(`fleet-state-${SCRIPTED.POWER}`)).toContainText(/uncertain/i, { timeout: 15000 });
  await context.close();
  await idleReceiver.context.close();
});

test('[PLACE.2a/AC4] the aim\'s two-hour idle clock does not run while the aimed screen is playing something this device is steering', async ({ browser, request }) => {
  const vp = VIEWPORTS.laptop;
  const receiver = await openReceiver(browser, request, A);
  const { context, page } = await newAppPage(browser, vp);
  const clock = await installFakeClock(page);
  await gotoMedia(page);
  await setAim(page, vp, [A]);
  await startOn(request, A, ITEM.HOSPITAL);
  // Steering: this device opens the screen's controls and presses Pause then Play.
  await openHouse(page, vp);
  await page.getByTestId(`fleet-peek-${A}`).click();
  await expect(page.getByTestId('peek-panel')).toBeVisible({ timeout: 30000 });
  await page.getByTestId('peek-panel').getByTestId('np-toggle').click();
  await expect.poll(async () => (await receiverState(request, A))?.state, { timeout: 60000 }).toBe('paused');
  await page.getByTestId('peek-panel').getByTestId('np-toggle').click();
  await expect.poll(async () => (await receiverState(request, A))?.state, { timeout: 60000 }).toBe('playing');
  // Three hours pass, steadily (the screen keeps playing and reporting).
  for (let i = 0; i < 6; i += 1) { await clock.advanceMinutes(30); await page.waitForTimeout(300); }
  await expect.poll(() => aimLabel(page)).toContain(A_NAME);
  await stopReceiver(request, A);
  await context.close();
  await receiver.context.close();
});
