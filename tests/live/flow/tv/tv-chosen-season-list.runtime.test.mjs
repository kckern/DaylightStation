/**
 * TV App - The Chosen Season List Test
 *
 * Verifies The Chosen opens season/episode list instead of playing directly.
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

test.describe('The Chosen Season List', () => {

  test('API returns list action for Chosen (not play)', async ({ request }) => {
    console.log('[TEST] Checking API response for Chosen...');

    const response = await request.get(`${BASE_URL}/api/v1/info/watchlist/TVApp`);
    expect(response.ok()).toBe(true);

    const data = await response.json();
    const chosen = data.items?.find(item => item.label === 'Chosen');

    expect(chosen, 'Chosen should exist in TVApp menu').toBeTruthy();

    console.log('Chosen item:', JSON.stringify({ list: chosen.list, play: chosen.play, queue: chosen.queue }, null, 2));

    // Verify list action is set (for show/season navigation)
    expect(chosen.list).toBeTruthy();
    expect(chosen.list.plex).toBe('408886');

    // Should NOT have play or queue action
    expect(chosen.play).toBeFalsy();
    expect(chosen.queue).toBeFalsy();

    console.log('[PASS] Chosen has correct list action for season navigation');
  });

  test('Selecting Chosen opens season list (not Player)', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();

    try {
      await page.goto(`${BASE_URL}/tv`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('.menu-item', { timeout: 10000 });
      await expect(page.locator('.menu-item.active')).toHaveCount(1, { timeout: 5000 });

      // Find Chosen in menu
      const menuItems = await page.locator('.menu-item').all();
      let chosenIndex = -1;

      for (let i = 0; i < menuItems.length && i < 50; i++) {
        const label = await menuItems[i].locator('h3').textContent().catch(() => null);
        if (label?.trim() === 'Chosen') {
          chosenIndex = i;
          break;
        }
      }

      expect(chosenIndex, 'Chosen is not among the first 50 TV menu items: add it to the TV menu config').not.toBe(-1);

      console.log(`Found Chosen at index ${chosenIndex}`);

      // Navigate to Chosen
      await navigateGridTo(page, chosenIndex, 5);
      await expect(page.locator('.menu-item.active h3')).toHaveText(/^\s*Chosen\s*$/);

      // Select Chosen
      const rootTitle = await getMenuTitle(page);
      await page.keyboard.press('Enter');
      await waitForSelectionResult(page, rootTitle);

      // Check result - should have season/episode items, NOT Player
      const submenuItems = await page.locator('.menu-item').count();
      const videoCount = await page.locator('video').count();
      const playerVisible = await page.locator('.player, [class*="player"]').count();

      console.log(`After selecting Chosen:`);
      console.log(`  - Menu items: ${submenuItems}`);
      console.log(`  - Video elements: ${videoCount}`);
      console.log(`  - Player components: ${playerVisible}`);

      // Should have submenu items (seasons or episodes)
      expect(submenuItems).toBeGreaterThan(0);

      // Should NOT have gone to the Player
      expect(videoCount, 'Chosen opened the Player instead of its season/episode list').toBe(0);

      console.log('[PASS] Chosen opened season/episode list');

    } finally {
      await page.close();
      await context.close();
    }
  });

});
