// tests/live/flow/tv/tv-format-dispatch.runtime.test.mjs
import { test, expect } from '@playwright/test';
import { BACKEND_URL } from '#fixtures/runtime/urls.mjs';

const BASE = BACKEND_URL;

test.describe.configure({ mode: 'serial' });

let sharedPage, sharedContext;

test.describe('Format-based dispatch', () => {
  test.beforeAll(async ({ browser }) => {
    sharedContext = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    sharedPage = await sharedContext.newPage();
    // Enable autoplay for audio/video. Emulation applies per page, so set it on
    // the page the tests use (it used to be set on a throwaway page and lost).
    const cdp = await sharedContext.newCDPSession(sharedPage);
    await cdp.send('Emulation.setAutoplayPolicy', { autoplayPolicy: 'no-user-gesture-required' });
  });

  test.afterAll(async () => {
    await sharedPage?.close();
    await sharedContext?.close();
  });

  test('singalong format renders SingalongScroller', async () => {
    await sharedPage.goto(`${BASE}/tv?play=singalong:hymn/166`, {
      waitUntil: 'domcontentloaded', timeout: 30000,
    });
    // SingalongScroller should be present (it has specific CSS classes)
    await expect(sharedPage.locator('[class*="singing"], [class*="singalong"], [class*="Scroller"]').first()).toBeAttached({ timeout: 15000 });
  });

  test('video format renders VideoPlayer', async () => {
    await sharedPage.goto(`${BASE}/tv?play=plex:457385`, {
      waitUntil: 'domcontentloaded', timeout: 30000,
    });
    await expect(sharedPage.locator('video').first()).toBeAttached({ timeout: 15000 });
  });

  test('legacy hymn prop still works', async () => {
    await sharedPage.goto(`${BASE}/tv?hymn=166`, {
      waitUntil: 'domcontentloaded', timeout: 30000,
    });
    await expect(sharedPage.locator('[class*="singing"], [class*="singalong"], [class*="Scroller"]').first()).toBeAttached({ timeout: 15000 });
  });

  test('legacy scripture prop still works', async () => {
    await sharedPage.goto(`${BASE}/tv?scripture=alma-32`, {
      waitUntil: 'domcontentloaded', timeout: 30000,
    });
    await expect(sharedPage.locator('[class*="narrated"], [class*="readalong"], [class*="Scroller"]').first()).toBeAttached({ timeout: 15000 });
  });

  test('readalong talk renders scroller', async () => {
    await sharedPage.goto(`${BASE}/tv?talk=ldsgc`, {
      waitUntil: 'domcontentloaded', timeout: 30000,
    });
    await expect(sharedPage.locator('[class*="narrated"], [class*="readalong"], [class*="Scroller"]').first()).toBeAttached({ timeout: 15000 });
  });

  test('hymn via alias play param works', async () => {
    await sharedPage.goto(`${BASE}/tv?play=hymn:166`, {
      waitUntil: 'domcontentloaded', timeout: 30000,
    });
    await expect(sharedPage.locator('[class*="singing"], [class*="singalong"], [class*="Scroller"]').first()).toBeAttached({ timeout: 15000 });
  });
});
