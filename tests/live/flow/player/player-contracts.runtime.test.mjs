import { test, expect } from '@playwright/test';

// The contracts below only exist while a Player is mounted, so the tests play a
// known item (same default as single-player-video) instead of opening the bare
// TV landing page, where no player mounts and nothing could be asserted.
const PLEX_ID = process.env.PLEX_ID || '663034';

test.describe('Player Contract Tests', () => {
  test.beforeEach(async ({ page }) => {
    // Enable test hooks before navigation
    await page.addInitScript(() => {
      window.__TEST_CAPTURE_METRICS__ = true;
    });
  });

  test('VideoPlayer reports playback metrics to parent', async ({ page }) => {
    await page.goto(`/tv?play=${PLEX_ID}`);
    await page.waitForLoadState('domcontentloaded');

    // Wait for the Player to report metrics (Player.jsx sets __TEST_LAST_METRICS__)
    await expect
      .poll(() => page.evaluate(() => !!window.__TEST_LAST_METRICS__), {
        timeout: 20000,
        message: `Player never reported playback metrics for plex:${PLEX_ID} (set PLEX_ID to a playable item)`
      })
      .toBe(true);

    const metrics = await page.evaluate(() => window.__TEST_LAST_METRICS__);
    expect(metrics).toHaveProperty('seconds');
    expect(metrics).toHaveProperty('isPaused');
    expect(typeof metrics.seconds).toBe('number');
    expect(typeof metrics.isPaused).toBe('boolean');
  });

  test('Parent can access media element via test hook', async ({ page }) => {
    await page.goto(`/tv?play=${PLEX_ID}`);
    await page.waitForLoadState('domcontentloaded');

    const readAccess = () => page.evaluate(() => {
      const access = window.__TEST_MEDIA_ACCESS__;
      if (!access || typeof access.getMediaEl !== 'function') {
        return { hasAccess: false };
      }
      const el = access.getMediaEl();
      return {
        hasAccess: true,
        hasElement: !!el,
        tagName: el?.tagName || null
      };
    });

    // Wait for media access to be registered with a media element
    await expect
      .poll(async () => {
        const a = await readAccess();
        return a.hasAccess && a.hasElement;
      }, {
        timeout: 20000,
        message: `Player never registered __TEST_MEDIA_ACCESS__ with a media element for plex:${PLEX_ID} (set PLEX_ID to a playable item)`
      })
      .toBe(true);

    const hasMediaAccess = await readAccess();
    expect(['VIDEO', 'AUDIO', 'DASH-VIDEO']).toContain(hasMediaAccess.tagName);
  });
});
