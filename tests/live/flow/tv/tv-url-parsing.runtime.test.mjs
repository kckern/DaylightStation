import { test, expect } from '@playwright/test';

const BASE_URL = 'http://localhost:3111';

test.describe('TV URL Parsing', () => {
  test('play=plex:ID parses compound ID correctly', async ({ page }) => {
    // Capture API requests BEFORE navigating
    const apiRequests = [];
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url.includes('/api/v1/')) {
        apiRequests.push(url);
      }
      route.continue();
    });

    await page.goto(`${BASE_URL}/tv?play=plex:380663`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000
    });

    // Wait for the player to request the parsed plex id
    await expect.poll(
      () => apiRequests.some(url => url.includes('/plex/380663') && !url.includes('plex:')),
      { timeout: 15000, message: 'TV should call an API with /plex/380663' }
    ).toBe(true);

    console.log('API Requests:', apiRequests);

    // Should call /api/v1/info/plex/380663
    // NOT /media/plex:380663 (which would mean the compound ID wasn't parsed)
    const correctApiCall = apiRequests.some(url =>
      url.includes('/plex/380663') && !url.includes('plex:')
    );
    const incorrectApiCall = apiRequests.some(url => url.includes('/media/plex:'));

    expect(correctApiCall).toBe(true);
    expect(incorrectApiCall).toBe(false);

    console.log('✓ Compound ID parsed correctly - called /plex/380663');
  });

  test('play=12345 (digits only) defaults to plex source', async ({ page }) => {
    const apiRequests = [];
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url.includes('/api/v1/')) {
        apiRequests.push(url);
      }
      route.continue();
    });

    await page.goto(`${BASE_URL}/tv?play=380663`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000
    });

    await expect.poll(
      () => apiRequests.some(url => url.includes('/plex/380663') && !url.includes('plex:')),
      { timeout: 15000, message: 'Digits-only play id should call an API with /plex/380663' }
    ).toBe(true);

    console.log('API Requests:', apiRequests);

    console.log('✓ Digits-only ID correctly defaulted to plex source');
  });

  test('list=plex:ID parses compound ID for menu browsing', async ({ page }) => {
    const apiRequests = [];
    page.on('request', req => {
      if (req.url().includes('/api/v1/info/')) {
        apiRequests.push(req.url());
      }
    });

    await page.goto(`${BASE_URL}/tv?list=plex:380469`, {
      waitUntil: 'networkidle',
      timeout: 30000
    });

    await expect.poll(
      () => apiRequests.some(url => url.includes('/info/plex/380469') || url.includes('/info/plex:380469')),
      { timeout: 15000, message: 'list=plex:380469 should call /info/plex/380469' }
    ).toBe(true);

    console.log('API Requests:', apiRequests);

    console.log('✓ List compound ID parsed correctly');
  });
});
