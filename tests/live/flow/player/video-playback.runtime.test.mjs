import { test, expect } from '@playwright/test';

test.describe('Video Player', () => {
  test('TV app renders', async ({ page }) => {
    // Navigate to the TV app (it redirects to the living-room screen)
    await page.goto('/tv');
    await page.waitForLoadState('domcontentloaded');

    // The React root must render something: an empty #root means the app crashed
    // or never mounted. (Actual playback is covered by single-player-video and
    // player-contracts, which play a known item.)
    await expect(page.locator('#root > *').first(), 'TV app did not mount into #root').toBeAttached({ timeout: 15000 });
  });

  test('page loads without JavaScript errors', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await page.goto('/tv');
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator('#root > *').first()).toBeAttached({ timeout: 15000 });

    // An uncaught page error is a failure, not a warning.
    expect(errors, `uncaught page errors: ${errors.join(' | ')}`).toEqual([]);
  });
});
