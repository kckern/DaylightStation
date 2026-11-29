import { test, expect } from '@playwright/test';

test.describe('Office Screen Menu Switching', () => {
  test.beforeEach(async ({ page }) => {
    // NumpadAdapter.attach() fetches the keymap, then installs its keydown handler
    let keymapStatus = null;
    page.on('response', res => {
      if (res.url().includes('/api/v1/home/keyboard/')) keymapStatus = res.status();
    });
    // Retry page load up to 3 times — container may still be starting
    let loaded = false;
    for (let attempt = 0; attempt < 3 && !loaded; attempt++) {
      await page.goto('/screen/office', { waitUntil: 'networkidle' });
      try {
        await page.waitForSelector('.screen-root:not(.screen-root--loading)', { timeout: 10000 });
        loaded = true;
      } catch {
        // deliberate: back off while the container finishes starting; asserted below
        await page.waitForTimeout(3000);
      }
    }
    expect(loaded, 'office screen should render').toBe(true);
    // Wait for numpad adapter keymap to load
    await expect.poll(() => keymapStatus, {
      timeout: 15000,
      message: 'office numpad keymap (/api/v1/home/keyboard/:id) should load',
    }).toBe(200);
  });

  test('pressing F while health menu is open should open ambient menu, not advance cursor', async ({ page }) => {
    // Press E — opens health menu
    await page.keyboard.press('e');
    await page.waitForSelector('.screen-overlay--fullscreen', { timeout: 10000 });

    // Fingerprint the open menu by its items' text (stable once items render,
    // unlike image srcs or innerHTML, which change as art lazy-loads)
    const ITEM_SEL = '.menu-item, .menu-row, [data-content-id], .tv-menu-card';
    const fingerprint = () => page.evaluate((sel) => {
      const overlay = document.querySelector('.screen-overlay--fullscreen');
      if (!overlay) return null;
      const items = [...overlay.querySelectorAll(sel)];
      return JSON.stringify({ count: items.length, labels: items.slice(0, 5).map(el => el.textContent.trim()) });
    }, ITEM_SEL);

    await expect(
      page.locator('.screen-overlay--fullscreen').locator(ITEM_SEL).first(),
      'health menu (E) should render items'
    ).toBeVisible({ timeout: 10000 });
    const stateAfterE = await fingerprint();

    // Press F — should open ambient menu
    await page.keyboard.press('f');

    // Menu MUST have changed — if the items match, F didn't switch menus
    await expect.poll(fingerprint, {
      timeout: 10000,
      message: 'F should replace the health menu with the ambient menu',
    }).not.toBe(stateAfterE);
    const stateAfterF = await fingerprint();
    expect(stateAfterF, 'a menu overlay should still be open after F').not.toBeNull();
  });
});
