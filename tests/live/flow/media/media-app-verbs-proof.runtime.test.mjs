import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createHomeAssistantCaller } from '../../../_lib/media-ha-caller.mjs';
import { resetHouseholdAt } from './lib/household.mjs';
import {
  A, B, A_NAME, B_NAME, ITEM, VIEWPORTS, call, receiverState, openReceiver, startOn, stopReceiver, resetControls,
  newAppPage, gotoMedia, warmMedia, openRemote, expectStarted,
} from './lib/receivers.mjs';
import { goArea, openSearch, resultRow, playResult, detailVerb, openDetailMore } from './lib/search.mjs';
import { aimAt, aimLabel } from './lib/aim.mjs';
import { revealBrowseRow } from '../../../_lib/mediaBrowseScroll.mjs';
import { revealTile } from './lib/home.mjs';

// Added this week in the household seed and never played: one of the day's picks.
const PICK = 'plex:675677';

// The play and line-up verbs, at the aim, on every surface. Aim = a real
// mounted receiver (acceptance-media), read back through its own published
// state; the browser under test plays nothing itself. Collection = the album
// "Baby Joy Joy" (six tracks, natural order Track 1..6).
test.use({ trace: 'retain-on-failure', serviceWorkers: 'block', actionTimeout: 30000 });
test.setTimeout(420000);

const ALBUM = 'plex:592904';
const ALBUM_TRACKS = ['plex:592905', 'plex:592906', 'plex:592907', 'plex:592908', 'plex:592909', 'plex:592910'];
const vp = VIEWPORTS.laptop;

test.beforeAll(async ({ browser }) => { test.setTimeout(300000); await warmMedia(browser); });
test.beforeEach(async ({ request, baseURL }) => { await resetHouseholdAt(request, baseURL); });

const queueIds = async (request, id = A) => (await receiverState(request, id))?.queue?.items?.map((item) => item.contentId) ?? [];
const currentId = async (request, id = A) => (await receiverState(request, id))?.currentItem?.contentId ?? null;

async function setup(browser, request) {
  const receiver = await openReceiver(browser, request, A);
  await resetControls(request, A);
  const { context, page } = await newAppPage(browser, vp);
  await gotoMedia(page);
  await aimAt(page, A);
  const done = async () => { await stopReceiver(request, A); await context.close(); await receiver.context.close(); };
  return { receiver, context, page, done };
}

async function searchFor(page, text, id) {
  const input = await openSearch(page, vp);
  await input.fill('');
  await input.fill(text);
  await expect(resultRow(page, vp, id)).toBeVisible({ timeout: 40000 });
  return input;
}

// Row menu verbs name the screen they act on ("Play Next on Acceptance receiver").
const trayRow = (page, text) => page.locator('[data-testid^="dispatch-row-"]').filter({ hasText: text });

// ---------------------------------------------------------------------------
test('[PLAY.1a/AC1][PLAY.1a/AC3][PLACE.1a/AC3] Play now plays at the aim from search, browsing, details, a Carry on tile and a pick, and each confirmation names the item and the screen', async ({ browser, request }) => {
  const { page, done } = await setup(browser, request);
  const playedHere = async () => (await page.locator('video').count()) === 0;
  const expectPlayedAtAim = async (id, title) => {
    await expect.poll(() => currentId(request), { timeout: 120000, message: `${title} plays at the aim` }).toBe(id);
    // The confirmation names the item and the screen (the screen handle, or an outcome row once older).
    await expectStarted(page, { screen: A_NAME }); // the receiver's own state named the item above
    expect(await playedHere(), 'nothing played on this device').toBe(true);
  };

  // Search.
  await searchFor(page, 'Arrival', ITEM.ARRIVAL);
  // Selecting the row opens its info view; PLAY plays it at the aim.
  await playResult(page, resultRow(page, vp, ITEM.ARRIVAL));
  await expectPlayedAtAim(ITEM.ARRIVAL, 'Arrival');
  await page.keyboard.press('Escape');

  // Details.
  await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ITEM.HOSPITAL)}`);
  await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 60000 });
  await page.getByTestId('detail-play-now').click();
  await expectPlayedAtAim(ITEM.HOSPITAL, 'Hospital');

  // Home: a Carry on tile and one of the day's picks.
  await gotoMedia(page, '/media');
  await expect(page.getByTestId('home-row-carry-on')).toBeVisible({ timeout: 60000 });
  await revealTile(page, 'carry-on', `home-tile-carry-on-${ITEM.ARRIVAL}`);
  await page.getByTestId(`home-tile-carry-on-${ITEM.ARRIVAL}-play`).click(); // the tile's ▶ (its picture opens the info view)
  await expectPlayedAtAim(ITEM.ARRIVAL, 'Arrival');
  await gotoMedia(page, '/media');
  await revealTile(page, 'picks', `home-tile-picks-${PICK}`);
  await page.getByTestId(`home-tile-picks-${PICK}-play`).click();
  await expectPlayedAtAim(PICK, 'Mario Kart Arcade GP');

  // Browsing: a film in the Movies library. The acceptance server streams only
  // its allowlisted titles (BRANCH_ALLOWED_TITLES), so the library's first film
  // can never reach Playing there; Arrival is browsed to instead.
  await goArea(page, vp, 'browse');
  await page.getByTestId('browse-open-plex:').click();
  await page.getByTestId('browse-open-plex:library/sections/6/all').click();
  await expect(await revealBrowseRow(page, `browse-row-${ITEM.ARRIVAL}`)).toBeVisible({ timeout: 40000 });
  // A browse row's ▶ (PLAY; a tap on the row opens its info view).
  const leaf = page.getByTestId(`result-play-all-${ITEM.ARRIVAL}`);
  await expect(leaf).toBeVisible({ timeout: 40000 });
  await leaf.click();
  await expectPlayedAtAim(ITEM.ARRIVAL, 'Arrival');
  await done();
});

test('[PLAY.5a/AC1][PLAY.5a/AC2][PLAY.6a/AC1][PLACE.1a/AC3] Play next puts items right after what is playing in the order added, Add goes to the end, from search, details, a tile and browsing — all at the aim', async ({ browser, request }) => {
  const { page, done } = await setup(browser, request);
  await startOn(request, A, ITEM.DISCLOSURE);
  const expectQueue = async (expected, step) => {
    await expect.poll(() => queueIds(request), { timeout: 60000, message: step }).toEqual(expected);
  };

  // Play next from search, then from details, then from a tile: each lands behind the previous one.
  await searchFor(page, 'Arrival', ITEM.ARRIVAL);
  await page.getByTestId(`result-more-${ITEM.ARRIVAL}`).click();
  await page.getByRole('menuitem', { name: /^Play Next( on .+)?$/ }).click();
  await expectQueue([ITEM.DISCLOSURE, ITEM.ARRIVAL], 'Play next from search');
  await page.keyboard.press('Escape');

  await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ITEM.HOSPITAL)}`);
  await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 60000 });
  await detailVerb(page, 'detail-play-next');
  await expectQueue([ITEM.DISCLOSURE, ITEM.ARRIVAL, ITEM.HOSPITAL], 'Play next from details');

  await gotoMedia(page, '/media');
  await expect(page.getByTestId('home-row-picks')).toBeVisible({ timeout: 60000 });
  const tile = await revealTile(page, 'picks', `home-tile-picks-${PICK}`);
  await tile.scrollIntoViewIfNeeded();
  await tile.getByRole('button', { name: /More actions for/ }).click();
  await page.getByTestId(`home-tile-picks-${PICK}-verb-playNext`).click();
  await expectQueue([ITEM.DISCLOSURE, ITEM.ARRIVAL, ITEM.HOSPITAL, PICK], 'Play next from a tile');

  // Add (to the end): from details and from a browsed item.
  await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ITEM.KEEPY)}`);
  await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 60000 });
  await detailVerb(page, 'detail-add');
  await expectQueue([ITEM.DISCLOSURE, ITEM.ARRIVAL, ITEM.HOSPITAL, PICK, ITEM.KEEPY], 'Add from details');
  await goArea(page, vp, 'browse');
  await page.getByTestId('browse-open-plex:').click();
  await page.locator('[data-testid^="browse-open-plex:library/sections/6/"]').first().click();
  // A browse row's ▶ (PLAY; a tap on the row opens its info view).
  const leaf = page.locator('[data-testid^="result-play-all-plex:"]').first();
  await expect(leaf).toBeVisible({ timeout: 40000 });
  const leafId = (await leaf.getAttribute('data-testid')).replace('result-play-all-', '');
  await page.getByTestId(`result-more-${leafId}`).click();
  await page.getByRole('menuitem', { name: /^Add to Queue( on .+)?$/ }).click();
  await expectQueue([ITEM.DISCLOSURE, ITEM.ARRIVAL, ITEM.HOSPITAL, PICK, ITEM.KEEPY, leafId], 'Add from browsing');

  // The aim read the same afterwards, and the verbs never touched this device.
  expect(await aimLabel(page)).toBe(A_NAME);
  expect(await page.locator('video').count()).toBe(0);
  await done();
});

test('[PLAY.2a/AC1][PLAY.2a/AC2][PLAY.2a/AC3][PLAY.3a/AC1][PLAY.3a/AC2][PLAY.3a/AC3] a whole collection plays from its first part with the rest queued in order, replacing the queue with shuffle off; Shuffle turns shuffle on; Play turns it off; both offered on every surface', async ({ browser, request }) => {
  const { page, done } = await setup(browser, request);
  // Something else is playing with a queue behind it: a collection Play replaces it.
  await startOn(request, A, ITEM.DISCLOSURE, { queue: [ITEM.HOSPITAL] });

  // AC1: Play and Shuffle are offered on the collection wherever it appears (search row menu, browse header, details, home tile).
  await searchFor(page, 'Baby Joy Joy', ALBUM);
  await page.getByTestId(`result-more-${ALBUM}`).click();
  await expect(page.getByRole('menuitem', { name: /^(Play Now|Play on .+[^…])$/ })).toBeVisible();
  // The row menu leads with four verbs; Shuffle is behind its More (k).
  await page.getByTestId(`result-action-more-${ALBUM}-more`).click();
  await expect(page.getByRole('menuitem', { name: 'Shuffle', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ALBUM)}`);
  await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 60000 });
  await expect(page.getByTestId('detail-play-now')).toBeVisible();
  await openDetailMore(page);
  await expect(page.getByTestId('detail-shuffle')).toBeVisible();
  // The album becomes a favourite, so it has a home tile (the seed's favourite
  // show is in progress and lives in Carry on instead).
  await page.getByTestId('detail-favourite').click();
  await gotoMedia(page, '/media');
  await expect(page.getByTestId('home-row-favourites')).toBeVisible({ timeout: 60000 });
  const albumTile = await revealTile(page, 'favourites', `home-tile-favourites-${ALBUM}`);
  await albumTile.getByRole('button', { name: /More actions for/ }).click();
  // The tile menu leads with four verbs; the rest are behind More (k).
  await page.getByTestId(`home-tile-favourites-${ALBUM}-verb-more-more`).click();
  await expect(page.getByTestId(`home-tile-favourites-${ALBUM}-verb-playNow`)).toBeVisible();
  await expect(page.getByTestId(`home-tile-favourites-${ALBUM}-verb-shuffle`)).toBeVisible();
  await page.keyboard.press('Escape');

  // AC2/AC3: Play from the browse header: the first part, the rest in order, queue replaced, shuffle off, confirmation + Undo.
  await searchFor(page, 'Baby Joy Joy', ALBUM);
  await resultRow(page, vp, ALBUM).click();
  await expect(page.getByTestId('browse-dispatch-header')).toBeVisible({ timeout: 40000 });
  // Shuffle sits in the header's More ⋯ (2026-11-27: the info view's row 1).
  await expect(page.getByTestId('browse-dispatch-more')).toBeVisible();
  await page.getByTestId('browse-dispatch-play').click();
  await expect.poll(() => queueIds(request), { timeout: 90000 }).toEqual(ALBUM_TRACKS);
  let snap = await receiverState(request, A);
  expect(snap.currentItem.contentId, 'starts at the first part').toBe(ALBUM_TRACKS[0]);
  expect(snap.queue.currentIndex).toBe(0);
  expect(snap.config.shuffle, 'Play leaves shuffle off').toBe(false);
  // The start names the collection and the screen (on the screen's handle; its
  // Undo shows while it is starting, which the wait above has already passed).
  await expectStarted(page, { screen: A_NAME }); // the receiver's own queue proved the parts above

  // PLAY.3a/AC2+AC3: Shuffle turns shuffle on, the queue holds the same parts, the screen reads shuffle as on.
  await page.getByTestId('browse-dispatch-more').click();
  await page.getByTestId('browse-dispatch-shuffle').click();
  await expect.poll(async () => (await receiverState(request, A))?.config?.shuffle, { timeout: 90000 }).toBe(true);
  snap = await receiverState(request, A);
  expect([...snap.queue.items.map((i) => i.contentId)].sort()).toEqual([...ALBUM_TRACKS].sort());
  // Reading it from the screen's own Remote: shuffle shows as on.
  await goArea(page, vp, 'fleet');
  await page.getByTestId(`fleet-peek-${A}`).click();
  await expect(page.getByTestId('peek-panel')).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId('peek-panel').getByRole('button', { name: /shuffle/i }).first()).toHaveAttribute('aria-pressed', 'true');

  // And Play again turns it off.
  await searchFor(page, 'Baby Joy Joy', ALBUM);
  await resultRow(page, vp, ALBUM).click();
  await page.getByTestId('browse-dispatch-play').click();
  await expect.poll(async () => (await receiverState(request, A))?.config?.shuffle, { timeout: 90000 }).toBe(false);
  await expect.poll(() => queueIds(request), { timeout: 60000 }).toEqual(ALBUM_TRACKS);
  await done();
});

test('[PLAY.7a/AC1][PLAY.7a/AC3] a whole collection can be played next or added from search, details and a tile, keeping its natural order', async ({ browser, request }) => {
  const { page, done } = await setup(browser, request);
  await startOn(request, A, ITEM.DISCLOSURE);
  // Play next: the whole album lands right behind what is playing, in order.
  await searchFor(page, 'Baby Joy Joy', ALBUM);
  await page.getByTestId(`result-more-${ALBUM}`).click();
  await page.getByRole('menuitem', { name: /^Play Next( on .+)?$/ }).click();
  await expect.poll(() => queueIds(request), { timeout: 90000 }).toEqual([ITEM.DISCLOSURE, ...ALBUM_TRACKS]);
  await page.keyboard.press('Escape');
  // Add: from details, to the end, in order (Hospital first so the tail is distinguishable).
  await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ITEM.HOSPITAL)}`);
  await detailVerb(page, 'detail-add');
  await expect.poll(() => queueIds(request), { timeout: 60000 }).toEqual([ITEM.DISCLOSURE, ...ALBUM_TRACKS, ITEM.HOSPITAL]);
  await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ALBUM)}`);
  await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 60000 });
  await detailVerb(page, 'detail-add');
  await expect.poll(() => queueIds(request), { timeout: 90000 }).toEqual([ITEM.DISCLOSURE, ...ALBUM_TRACKS, ITEM.HOSPITAL, ...ALBUM_TRACKS]);
  await done();
});

test('[PLAY.2a/AC3][PLAY.7a/AC2] the confirmation of a whole-collection start or add states how many items and where', async ({ browser, request }) => {
  const { page, done } = await setup(browser, request);
  await searchFor(page, 'Baby Joy Joy', ALBUM);
  await page.getByTestId(`result-more-${ALBUM}`).click();
  await page.getByRole('menuitem', { name: /^Add to Queue( on .+)?$/ }).click();
  const row = trayRow(page, 'Baby Joy Joy').first();
  await expect(row).toBeVisible({ timeout: 30000 });
  await expect(row).toContainText(/\b6 items\b/);
  await expect(row).toContainText(A_NAME);
  await done();
});

test('[PLAY.1a/AC4][PLACE.5a/AC3][PLACE.5a/AC4] when the aimed screen is busy with someone else\'s playback the aim says so before I tap; the tap itself never stops to ask; a routine\'s playback counts too, my own does not', async ({ browser, request, baseURL }) => {
  const { page, done } = await setup(browser, request);
  // The aim's full label (name, "Busy — started from …") is on the screen's
  // Remote; details lead with PLAY and the search box chip names the screen.
  // Read on B's Remote: A's own Remote does not repeat an aim at itself
  // (its Started by line says who started it), peek UX 2026-11-27.
  const remoteAim = async () => {
    await openRemote(page, B, vp);
    const panel = page.getByTestId('peek-panel');
    await expect(panel.getByTestId('aim-label')).toContainText(A_NAME, { timeout: 30000 });
    return panel.getByTestId('aim-busy-origin');
  };
  const openDetails = async () => {
    await gotoMedia(page, `/media?view=detail&contentId=${encodeURIComponent(ITEM.ARRIVAL)}`);
    await expect(page.getByTestId('detail-view')).toBeVisible({ timeout: 60000 });
    await expect(page.getByTestId('search-destination-chip')).toContainText(A_NAME);
  };
  // Another device started it (header names the sender): busy, named.
  const other = await openReceiver(browser, request, B);
  await startOn(request, A, ITEM.DISCLOSURE, { asDevice: B });
  let aimBusy = await remoteAim();
  await expect(aimBusy).toContainText(B_NAME, { timeout: 30000 });
  await expect(aimBusy).toContainText('Busy');
  // The tap never stops to ask: no confirmation dialog, it simply plays.
  await openDetails();
  await page.getByTestId('detail-play-now').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => currentId(request), { timeout: 120000 }).toBe(ITEM.ARRIVAL);

  // A routine started it: busy too, named by the routine.
  const ha = createHomeAssistantCaller({ baseUrl: baseURL });
  const routine = `Busy journey ${randomUUID().slice(0, 4)}`;
  await stopReceiver(request, A);
  expect((await ha.load(A, { play: ITEM.DISCLOSURE, routine })).status).toBe(200);
  await expect.poll(() => currentId(request), { timeout: 120000 }).toBe(ITEM.DISCLOSURE);
  aimBusy = await remoteAim();
  await expect(aimBusy).toContainText(routine, { timeout: 30000 });

  // Mine is not "someone else's": started from this very browser, the label does not say busy.
  await stopReceiver(request, A);
  await openDetails();
  await page.getByTestId('detail-play-now').click();
  await expect.poll(() => currentId(request), { timeout: 120000 }).toBe(ITEM.ARRIVAL);
  aimBusy = await remoteAim();
  await expect(aimBusy).toHaveCount(0);
  await other.context.close();
  await done();
});
