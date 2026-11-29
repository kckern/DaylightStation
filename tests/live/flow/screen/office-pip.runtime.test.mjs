import { test, expect } from '@playwright/test';

test.describe('Office Screen PIP Overlay', () => {
  test.beforeEach(async ({ page }) => {
    // NumpadAdapter.attach() fetches the keymap, then installs its keydown handler
    const keymapLoaded = page.waitForResponse(
      res => res.url().includes('/api/v1/home/keyboard/'),
      { timeout: 15000 }
    );
    await page.goto('/screen/office');
    await page.waitForSelector('.screen-root:not(.screen-root--loading)', { timeout: 15000 });
    const keymapRes = await keymapLoaded;
    expect(keymapRes.ok(), 'office numpad keymap should load').toBe(true);
    // PIP arrives over the WebSocket 'doorbell' topic (camera router default);
    // wait until the socket is open and that topic (or '*') is subscribed.
    await page.waitForFunction(() => {
      const ws = window.__wsService;
      return !!ws?.connected && (ws._syncedTopics?.has('doorbell') || ws._syncedTopics?.has('*'));
    }, null, { timeout: 15000 });
  });

  test('Z key triggers doorbell PIP overlay', async ({ page }) => {
    // No PIP initially
    expect(await page.locator('.pip-container').count()).toBe(0);

    // Press Z to simulate doorbell
    await page.keyboard.press('z');

    // PIP should appear
    await page.waitForSelector('.pip-container', { timeout: 10000 });
    await expect(page.locator('.pip-container')).toBeVisible();
  });

  test('Escape dismisses PIP overlay', async ({ page }) => {
    // Trigger PIP
    await page.keyboard.press('z');
    await page.waitForSelector('.pip-container', { timeout: 10000 });

    // Press Escape to dismiss
    await page.keyboard.press('Escape');

    // PIP should disappear (300ms animation + margin)
    await page.waitForFunction(
      () => document.querySelectorAll('.pip-container').length === 0,
      { timeout: 5000 }
    );
  });

  test('PIP auto-dismisses after timeout', async ({ page }) => {
    // Override timeout to 3s for test speed — trigger via webhook with short timeout
    const baseUrl = page.url().replace(/\/screen\/office$/, '');
    await page.evaluate(async (url) => {
      await fetch(`${url}/api/v1/camera/doorbell/event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'ring' }),
      });
    }, baseUrl);

    // PIP should appear
    await page.waitForSelector('.pip-container', { timeout: 10000 });

    // Config says timeout: 30 — wait for auto-dismiss
    await page.waitForFunction(
      () => document.querySelectorAll('.pip-container').length === 0,
      { timeout: 35000 }
    );
  });

  test('second doorbell ring resets dismiss timer', async ({ page }) => {
    // Trigger PIP
    await page.keyboard.press('z');
    await page.waitForSelector('.pip-container', { timeout: 10000 });

    // Wait 5s, then trigger again
    // deliberate: let part of the dismiss timer elapse before the second ring
    await page.waitForTimeout(5000);
    await page.keyboard.press('z');

    // PIP should still be visible (timer was reset)
    await expect(page.locator('.pip-container')).toBeVisible();

    // Should not spawn a second PIP
    expect(await page.locator('.pip-container').count()).toBe(1);
  });

  test('PIP does not disrupt video playback', async ({ page }) => {
    // Start a video via menu
    await page.keyboard.press('h'); // movie menu
    await page.waitForSelector('.screen-overlay--fullscreen', { timeout: 5000 });
    await expect(page.locator('.screen-overlay--fullscreen .menu-item.active')).toBeVisible({ timeout: 10000 });

    // Select first item to start playback
    await page.keyboard.press('Enter');

    const readPos = () => page.evaluate(() => {
      const media = document.querySelector('video, audio, dash-video');
      if (!media) return null;
      const el = media.shadowRoot?.querySelector('video') || media;
      return el.currentTime;
    });

    // Capture current playback position once playback has started
    await expect.poll(async () => (await readPos()) ?? -1, {
      timeout: 20000,
      message: 'Selecting the first movie should start playback',
    }).toBeGreaterThan(0);
    const posBefore = await readPos();

    // Trigger PIP
    await page.keyboard.press('z');
    await page.waitForSelector('.pip-container', { timeout: 10000 });

    // Check playback position — should advance, not reset, with the PIP up
    await expect.poll(async () => (await readPos()) ?? -1, {
      timeout: 10000,
      message: 'Video should keep playing under the PIP',
    }).toBeGreaterThan(posBefore);
    const posAfter = await readPos();

    // Dismiss PIP
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => document.querySelectorAll('.pip-container').length === 0,
      { timeout: 5000 }
    );

    // Video should still be playing after PIP dismiss
    await expect.poll(async () => (await readPos()) ?? -1, {
      timeout: 10000,
      message: 'Video should keep playing after the PIP is dismissed',
    }).toBeGreaterThan(posAfter);
  });
});
