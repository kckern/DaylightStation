import { test, expect } from '@playwright/test';
import { markFirstUseDone } from './lib/firstUse.mjs';

test.beforeEach(async ({ context }) => { await markFirstUseDone(context); });
import { revealBrowseRow } from '../../../_lib/mediaBrowseScroll.mjs';
import { resetHouseholdAt } from './lib/household.mjs';
import { aimAt, aimHere } from './lib/aim.mjs';
import { answerSpotChooser } from './lib/search.mjs';
test.beforeEach(async ({ request, baseURL }) => { await resetHouseholdAt(request, baseURL); });

// FIND.1b's result-row More → Play Now journey already proves Search locally
// at phone, tablet, and laptop widths. This file covers the other finite
// entrypoints against the real acceptance receiver, without interception.
test.use({ trace: 'retain-on-failure' });

const viewports = [
  ['phone', { width: 390, height: 844 }, true],
  ['tablet', { width: 768, height: 1024 }, false],
  ['laptop', { width: 1440, height: 900 }, false],
];
const entries = [
  ['Browse leaf', async (page, nav) => {
    await page.getByTestId(nav('browse')).click();
    await page.getByTestId('browse-open-plex:').click();
    await page.getByTestId('browse-open-plex:library/sections/6/all').click();
    const content = await revealBrowseRow(page, 'browse-row-plex:55854');
    await expect(content).toBeVisible({ timeout: 30000 });
    // Arrival is on the receiver, so its row reads "On Acceptance receiver"
    // (pause/resume) instead of ▶; Play Now is in the row's ⋯ menu.
    await page.getByTestId('result-more-plex:55854').click();
    return { content, action: page.getByTestId('result-action-playNow-plex:55854') };
  }],
  ['Detail', async (page, nav) => {
    await page.getByTestId(nav('browse')).click();
    await page.getByTestId('browse-open-plex:').click();
    await page.getByTestId('browse-open-plex:library/sections/6/all').click();
    await revealBrowseRow(page, 'browse-row-plex:55854');
    await page.getByTestId('browse-open-plex:55854').click();
    const content = page.getByTestId('detail-view');
    await expect(content).toBeVisible({ timeout: 30000 });
    // On a screen already: PLAY is "Start over on <screen>"; its ▾ list's This
    // device plays it here (the action opens the list; the row is the play).
    return { content, action: page.getByTestId('detail-play-choose'), then: page.getByTestId('detail-play-choose-list-row-local') };
  }],
  ['Home Recents', async (page, nav) => {
    // Home's Recent is the household's list (GET /api/v1/media/household/recent),
    // answered by the seeded household backend of the acceptance server
    // (Arrival is in the seed); the tap, aim and playback below stay real.
    // Leave and re-enter Home so it reads the list afresh.
    await page.getByTestId(nav('browse')).click();
    await page.getByTestId(nav('home')).click();
    const content = page.getByTestId('home-tile-recent-plex:55854');
    await expect(content).toBeVisible({ timeout: 10000 });
    // Arrival is on the receiver, so the tile's disc pauses it there; a fresh
    // start is the tile's ⋯ Play Now (a tap on its picture opens the info view).
    await content.getByRole('button', { name: /More actions for/ }).click();
    return { content, action: page.getByTestId('home-tile-recent-plex:55854-verb-playNow') };
  }],
];

const receiverState = page => page.evaluate(async () => {
  const response = await fetch('/api/v1/device/acceptance-media/receiver-state');
  return response.ok ? response.json() : null;
});

function receiverSnapshot(state) {
  const s = state?.snapshot;
  const q = s?.queue;
  const visit = q?.items?.[q.currentIndex];
  const owner = s?.meta?.playbackOwner;
  return {
    sessionId: s?.sessionId ?? null,
    ownerId: s?.meta?.ownerId ?? null,
    currentItem: s?.currentItem ? { contentId: s.currentItem.contentId, title: s.currentItem.title } : null,
    playbackOwner: owner ? {
      ownerInstanceId: owner.ownerInstanceId,
      playbackRevision: owner.playbackRevision,
      queueRevision: owner.queueRevision,
      contentId: owner.contentId,
      queueItemId: owner.queueItemId,
    } : null,
    currentVisit: visit ? { contentId: visit.contentId, queueItemId: visit.queueItemId } : null,
    queueItemIds: Array.isArray(q?.items) ? q.items.map(item => item.queueItemId) : [],
  };
}

async function openSearch(page, phone) {
  if (!phone) {
    const input = page.getByRole('textbox', { name: 'Search media…', exact: true });
    await expect(input).toBeVisible({ timeout: 30000 });
    return input;
  }
  await page.getByTestId('media-search-launcher').click();
  await expect(page.getByTestId('search-mode')).toBeVisible();
  return page.getByTestId('search-mode-input');
}
async function closeSearch(page, phone) {
  if (!phone) return;
  await page.getByTestId('search-mode-close').click();
  await expect(page.getByTestId('search-mode')).toBeHidden();
}
function arrivalResult(page, phone) {
  return page.getByTestId(phone ? 'search-mode-result-plex:55854' : 'combobox-option-plex:55854');
}
async function setReceiverAim(page, phone) {
  if (phone) {
    const searchSurface = page.getByTestId('search-mode');
    await aimAt(page, 'acceptance-media');
    await expect(searchSurface.getByTestId('search-destination-chip')).toHaveText(/Acceptance receiver/);
    return;
  }
  await aimAt(page, 'acceptance-media');
}
async function setLocalAim(page, phone) {
  if (phone) {
    await page.getByTestId('media-search-launcher').click();
    const searchSurface = page.getByTestId('search-mode');
    await expect(searchSurface).toBeVisible();
    await aimHere(page);
    await expect(searchSurface.getByTestId('search-destination-chip')).toHaveText(/This device/);
    return closeSearch(page, true);
  }
  await aimHere(page);
}

async function prepare({ context, sender, phone }) {
  const receiver = await context.newPage();
  const loads = [];
  const transports = [];
  const localPlays = [];
  sender.on('request', request => {
    const url = new URL(request.url());
    const path = url.pathname;
    if (path.endsWith('/api/v1/device/acceptance-media/load')) loads.push(request);
    if (path.endsWith('/api/v1/device/acceptance-media/session/transport')) transports.push(request);
    if (path === '/api/v1/play/plex:55854') {
      localPlays.push({ request, session: url.searchParams.get('session') });
    }
  });
  await sender.goto('/media', { waitUntil: 'domcontentloaded' });
  await receiver.goto('/screen/living-room', { waitUntil: 'domcontentloaded' });
  await expect.poll(async () => sender.evaluate(async () => {
    const r = await fetch('/api/v1/device/acceptance-media/receiver-ready');
    return r.ok && (await r.json()).ready;
  }), { timeout: 30000 }).toBe(true);

  // A native local play records the actual Recents source; no localStorage seed.
  // A row's ▶ is PLAY (selecting the row only opens its info view); a fresh
  // browser has no destination yet, so This device is chosen first.
  const search = await openSearch(sender, phone);
  await aimHere(sender);
  await search.fill('arrival');
  await expect(arrivalResult(sender, phone)).toBeVisible({ timeout: 30000 });
  await sender.getByTestId('result-play-all-plex:55854').click();
  await answerSpotChooser(sender);
  const localVideo = sender.locator('.video-player video');
  await expect(localVideo).toBeVisible({ timeout: 60000 });
  await expect.poll(() => localVideo.evaluate(v => v.readyState >= 2 && !v.paused && v.currentTime > 0), { timeout: 30000 }).toBe(true);
  await setReceiverAim(sender, phone);
  await search.fill('arrival');
  await expect(arrivalResult(sender, phone)).toBeVisible({ timeout: 30000 });
  await sender.getByTestId('result-play-all-plex:55854').click();
  await answerSpotChooser(sender);
  await expect.poll(() => loads.length, { timeout: 10000 }).toBe(1);
  const native = receiver.locator('.video-player video');
  await expect(native).toBeVisible({ timeout: 60000 });
  await expect.poll(() => native.evaluate(v => v.readyState >= 2 && !v.paused && v.currentTime > 0), { timeout: 30000 }).toBe(true);
  await search.fill('disclosure day');
  await sender.getByTestId('result-more-plex:697368').click();
  await sender.getByTestId('result-action-add-plex:697368').click();
  await expect.poll(async () => {
    const queue = (await receiverState(sender))?.snapshot?.queue;
    return queue?.items?.at(-1)?.contentId === 'plex:697368' && Boolean(queue.items.at(-1)?.queueItemId);
  }, { timeout: 30000 }).toBe(true);
  await closeSearch(sender, phone);
  return { receiver, loads, transports, localPlays, localVideo };
}

for (const [name, viewport, phone] of viewports) {
  for (const [entryName, open] of entries) {
    test(`[PLAY.1b/AC1,AC2] ${name} ${entryName}: This device stays local and retains route`, async ({ context, page: sender }) => {
      test.setTimeout(180000);
      await sender.setViewportSize(viewport);
      const { receiver, loads, transports, localPlays, localVideo } = await prepare({ context, sender, phone });
      try {
        // This device first: an entry may leave its ⋯ menu open on the verb.
        await setLocalAim(sender, phone);
        const { action, content, then } = await open(sender, area => `${phone ? 'app-tab' : 'app-nav'}-${area}`);
        await expect(content).toBeVisible();
        const route = sender.url();
        const before = receiverSnapshot(await receiverState(sender));
        const loadCount = loads.length;
        const transportCount = transports.length;
        const localPlayCount = localPlays.length;
        const oldLocalSession = localPlays.at(-1)?.session;
        expect(oldLocalSession).toBeTruthy();
        const oldLocalTime = await localVideo.evaluate(v => v.currentTime);
        await sender.waitForTimeout(750); // baseline must be settled before the action
        expect(receiverSnapshot(await receiverState(sender))).toEqual(before);
        expect(loads).toHaveLength(loadCount);
        expect(transports).toHaveLength(transportCount);

        await action.click();
        if (then) await then.click();
        await answerSpotChooser(sender);
        await expect.poll(() => localPlays.length, { timeout: 30000 }).toBe(localPlayCount + 1);
        const newLocalPlay = localPlays.at(-1);
        expect(newLocalPlay?.session).toBeTruthy();
        expect(newLocalPlay?.session).not.toBe(oldLocalSession);
        await expect.poll(() => localVideo.evaluate((v, oldTime) => v.currentTime < oldTime, oldLocalTime), { timeout: 30000 }).toBe(true);
        const newVisitTime = await localVideo.evaluate(v => v.currentTime);
        await expect.poll(() => localVideo.evaluate((v, start) => (
          v.readyState >= 2 && !v.paused && v.currentTime > start
        ), newVisitTime), { timeout: 30000 }).toBe(true);
        await expect(sender.getByTestId('media-mini-player')).toContainText('Arrival');
        await expect(sender.getByTestId('mini-player-video-dock')).toBeVisible();
        expect(sender.url()).toBe(route);
        await expect(content).toBeVisible();
        expect(receiverSnapshot(await receiverState(sender))).toEqual(before);
        expect(loads).toHaveLength(loadCount);
        expect(transports).toHaveLength(transportCount);
      } finally {
        await receiver.close();
      }
    });
  }
}
