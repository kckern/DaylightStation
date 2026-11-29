// tests/live/flow/tv/tv-fhe-back-navigation.runtime.test.mjs
// Repro: FHE > Opening Hymn > Escape should return to FHE menu, not base menu.
// Bug: Escape dismisses entire MenuStack overlay instead of popping the Player.
import { test, expect } from '@playwright/test';
import { BACKEND_URL } from '#fixtures/runtime/urls.mjs';

const SCREEN_URL = `${BACKEND_URL}/screens/living-room`;

test.describe.configure({ mode: 'serial' });

let sharedPage, sharedContext;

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

test.describe('FHE Back Navigation Bug', () => {
  test.beforeAll(async ({ browser }) => {
    sharedContext = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
    });
    sharedPage = await sharedContext.newPage();

    // The player must actually start for the Escape repro to mean anything
    const cdp = await sharedContext.newCDPSession(sharedPage);
    await cdp.send('Emulation.setAutoplayPolicy', { autoplayPolicy: 'no-user-gesture-required' });
  });

  test.afterAll(async () => {
    await sharedPage?.close();
    await sharedContext?.close();
  });

  test('Screen loads with root menu', async () => {
    await sharedPage.goto(SCREEN_URL, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });

    await sharedPage.waitForSelector('.menu-item', { timeout: 10000 });
    await expect(sharedPage.locator('.menu-item.active')).toHaveCount(1, { timeout: 5000 });

    const count = await sharedPage.locator('.menu-item').count();
    console.log(`Root menu: ${count} items`);
    expect(count).toBeGreaterThan(0);

    // Confirm FHE exists in root menu
    const labels = await sharedPage.locator('.menu-item h3').allTextContents();
    console.log('Root menu items:', labels.map(l => l.trim()).join(', '));
    expect(labels.map(l => l.trim())).toContain('FHE');
  });

  test('Navigate to FHE submenu', async () => {
    // Find FHE and navigate to it
    const menuItems = await sharedPage.locator('.menu-item').all();
    let fheIndex = -1;
    for (let i = 0; i < menuItems.length; i++) {
      const label = await menuItems[i].locator('h3').textContent();
      if (label?.trim() === 'FHE') {
        fheIndex = i;
        break;
      }
    }
    expect(fheIndex, 'FHE should exist in root menu').toBeGreaterThanOrEqual(0);

    // Navigate with arrow keys (5-column grid)
    await navigateGridTo(sharedPage, fheIndex, 5);

    // Verify and select FHE
    const activeLabel = await sharedPage.locator('.menu-item.active h3').textContent();
    expect(activeLabel?.trim()).toBe('FHE');
    await sharedPage.keyboard.press('Enter');

    // Wait for FHE submenu
    await expect(async () => {
      const labels = await sharedPage.locator('.menu-item h3').allTextContents();
      expect(labels.map(l => l.trim())).toContain('Opening Hymn');
    }).toPass({ timeout: 10000 });

    const fheLabels = await sharedPage.locator('.menu-item h3').allTextContents();
    console.log('FHE menu items:', fheLabels.map(l => l.trim()).join(', '));
  });

  test('Select Opening Hymn — player launches', async () => {
    test.setTimeout(30000);

    // Opening Hymn should be at index 0 (first item)
    const activeLabel = await sharedPage.locator('.menu-item.active h3').textContent();
    console.log(`Active after entering FHE: "${activeLabel?.trim()}"`);

    // If not already on Opening Hymn, it's index 0 so just make sure
    if (activeLabel?.trim() !== 'Opening Hymn') {
      // Press Home or navigate to first item
      for (let i = 0; i < 10; i++) {
        await sharedPage.keyboard.press('ArrowUp');
      }
      for (let i = 0; i < 10; i++) {
        await sharedPage.keyboard.press('ArrowLeft');
      }
    }
    await expect(sharedPage.locator('.menu-item.active h3'),
      'Opening Hymn should be highlighted before Enter').toHaveText(/^\s*Opening Hymn\s*$/, { timeout: 3000 });

    await sharedPage.keyboard.press('Enter');

    // Wait for audio/player to appear (singalong)
    await expect.poll(() => sharedPage.evaluate(() => {
      return !!document.querySelector('audio[src], video[src], .singalong-scroller, .content-scroller');
    }), { timeout: 15000, message: 'Player/singalong should have launched' }).toBe(true);
    console.log('Player launched successfully');

    // deliberate: let the player run briefly before Escape; the bug repro is Escape from a running player
    await sharedPage.waitForTimeout(2000);
  });

  test('Escape from player should return to FHE menu, NOT base menu', async () => {
    test.setTimeout(15000);

    // Press Escape to go back
    await sharedPage.keyboard.press('Escape');

    // Wait for the player to close and a menu to be showing again
    await expect.poll(() => sharedPage.evaluate(() => {
      const playerOpen = !!document.querySelector('audio[src], video[src], .singalong-scroller, .content-scroller');
      return !playerOpen && document.querySelectorAll('.menu-item').length > 0;
    }), { timeout: 10000, message: 'Escape did not close the player back to a menu' }).toBe(true);

    // Get the menu items now visible
    const labels = await sharedPage.locator('.menu-item h3').allTextContents();
    const trimmed = labels.map(l => l.trim());
    console.log('Menu after Escape:', trimmed.join(', '));

    // THE BUG: if we see root menu items (Cartoons, Games, Music, etc.) instead of FHE items
    const isBaseMenu = trimmed.includes('Cartoons') || trimmed.includes('Games') || trimmed.includes('Music');
    const isFHEMenu = trimmed.includes('Opening Hymn') || trimmed.includes('Closing Hymn');

    if (isBaseMenu && !isFHEMenu) {
      console.error('BUG CONFIRMED: Escape returned to BASE menu instead of FHE submenu');
      console.error('Expected: FHE items (Opening Hymn, Spotlight, User_2, ...)');
      console.error('Got: Base menu items (Cartoons, Games, Music, ...)');
    }

    expect(isFHEMenu, 'Should return to FHE submenu, not base menu').toBe(true);
    expect(isBaseMenu, 'Should NOT be at base menu').toBe(false);
  });
});
