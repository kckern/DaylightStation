/**
 * TV App - Watchlist Submenu Navigation Test
 *
 * Verifies watchlist items open submenus instead of routing to Player.
 */
import { test, expect } from '@playwright/test';
import { BACKEND_URL } from '#fixtures/runtime/urls.mjs';

const BASE_URL = BACKEND_URL;

/** Index of the highlighted `.menu-item`, or -1. */
async function getActiveIndex(page) {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll('.menu-item')];
    return items.findIndex(el => el.classList.contains('active'));
  });
}

/** Arrow-key to `index` in a `columns`-wide grid, waiting for the highlight to move on each press. */
async function navigateGridTo(page, index, columns = 5) {
  expect(await getActiveIndex(page), 'Menu did not open on its first item').toBe(0);
  const row = Math.floor(index / columns);
  const col = index % columns;
  for (let i = 0; i < row; i++) {
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => getActiveIndex(page), { timeout: 2000 }).toBe((i + 1) * columns);
  }
  for (let i = 0; i < col; i++) {
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => getActiveIndex(page), { timeout: 2000 }).toBe(row * columns + i + 1);
  }
}

async function getMenuTitle(page) {
  return page.evaluate(() => document.querySelector('.menu-header h2')?.textContent?.trim() || null);
}

/** After Enter, wait until a video appears or the menu header changes (a submenu opened). */
async function waitForSelectionResult(page, titleBefore) {
  await expect.poll(async () => {
    if (await page.locator('video').count() > 0) return true;
    return (await getMenuTitle(page)) !== titleBefore;
  }, { timeout: 10000, message: `Enter did nothing: no video and the menu stayed on "${titleBefore}"` }).toBe(true);
}

test.describe('TV Watchlist Submenu Navigation', () => {

  test('API returns list action for watchlist items', async ({ request }) => {
    console.log('[TEST] Checking API response for FHE watchlist...');

    const response = await request.get(`${BASE_URL}/api/v1/info/watchlist/TVApp`);
    expect(response.ok()).toBe(true);

    const data = await response.json();
    const fhe = data.items?.find(item => item.label === 'FHE');

    expect(fhe, 'FHE is not in the TVApp watchlist (/api/v1/info/watchlist/TVApp): add it to the TV menu config').toBeTruthy();

    console.log('FHE item:', JSON.stringify({ list: fhe.list, play: fhe.play }, null, 2));

    // Verify list action is set (not play)
    expect(fhe.list).toBeTruthy();
    expect(fhe.list.list).toBe('FHE');

    // play should be undefined or null for watchlist items
    expect(fhe.play).toBeFalsy();  // Watchlist items should have no play action

    console.log('FHE has correct list action');
  });

  test('Selecting FHE opens submenu (not Player)', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();

    try {
      await page.goto(`${BASE_URL}/tv`, { waitUntil: 'domcontentloaded', timeout: 30000 });

      // Wait for menu items to load
      await page.waitForSelector('.menu-item', { timeout: 10000 });
      await expect(page.locator('.menu-item.active')).toHaveCount(1, { timeout: 5000 });

      // Find FHE in menu
      const menuItems = await page.locator('.menu-item').all();
      let fheIndex = -1;

      for (let i = 0; i < menuItems.length && i < 50; i++) {
        const label = await menuItems[i].locator('h3').textContent();
        if (label?.trim() === 'FHE') {
          fheIndex = i;
          break;
        }
      }

      expect(fheIndex, 'FHE is not among the first 50 TV menu items: add it to the TV menu config').not.toBe(-1);

      console.log(`Found FHE at index ${fheIndex}`);

      // Navigate to FHE
      await navigateGridTo(page, fheIndex, 5);
      await expect(page.locator('.menu-item.active h3')).toHaveText(/^\s*FHE\s*$/);

      // Select FHE
      const rootTitle = await getMenuTitle(page);
      await page.keyboard.press('Enter');

      // Wait for the submenu (header changes) or a video player (the bug)
      await waitForSelectionResult(page, rootTitle);
      const submenuItems = await page.locator('.menu-item').count();
      const videoCount = await page.locator('video').count();

      console.log(`After selecting FHE: ${submenuItems} submenu items, ${videoCount} video elements`);

      // Should NOT have video player (that would mean it incorrectly played the watchlist)
      if (videoCount > 0) {
        throw new Error('FHE watchlist incorrectly opened in player instead of submenu');
      }

      // Submenu should have items
      expect(submenuItems).toBeGreaterThan(0);

      console.log('FHE submenu opened successfully');

    } finally {
      await page.close();
      await context.close();
    }
  });

});
