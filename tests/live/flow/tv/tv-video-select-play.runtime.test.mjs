/**
 * TV App - Video Selection and Playback Test
 *
 * Verifies:
 * 1. TV page loads
 * 2. User can select a video from the menu
 * 3. Video player starts playing
 * 4. No critical errors occur
 *
 * Created: 2026-01-22
 */

import { test, expect } from '@playwright/test';
import { BACKEND_URL } from '#fixtures/runtime/urls.mjs';

const BASE_URL = BACKEND_URL;

let sharedPage;
let sharedContext;
const pageErrors = [];

async function getActiveMenuIndex(page) {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll('.menu-item')];
    return items.findIndex(el => el.classList.contains('active'));
  });
}

async function getMenuTitle(page) {
  return page.evaluate(() => document.querySelector('.menu-header h2')?.textContent?.trim() || null);
}

/** After Enter, wait until media appears or the menu header changes (a submenu opened). */
async function waitForSelectionResult(page, titleBefore) {
  await expect.poll(async () => {
    const media = await page.locator('video, audio').count();
    if (media > 0) return true;
    const title = await getMenuTitle(page);
    return title !== titleBefore;
  }, { timeout: 15000, message: `Enter did nothing: no media and the menu stayed on "${titleBefore}"` }).toBe(true);
}

test.describe.configure({ mode: 'serial' });

test.describe('TV Video Selection and Playback', () => {

  test.beforeAll(async ({ browser }) => {
    sharedContext = await browser.newContext({
      viewport: { width: 1920, height: 1080 }
    });
    sharedPage = await sharedContext.newPage();

    // Enable autoplay for audio/video (the playback assertions below depend on it)
    const cdp = await sharedContext.newCDPSession(sharedPage);
    await cdp.send('Emulation.setAutoplayPolicy', { autoplayPolicy: 'no-user-gesture-required' });

    // Track console errors
    sharedPage.on('console', msg => {
      if (msg.type() === 'error') {
        console.log(`❌ Browser console error: ${msg.text()}`);
      }
    });

    // Track page errors
    sharedPage.on('pageerror', error => {
      pageErrors.push(error.message);
      console.log(`❌ Page error: ${error.message}`);
    });

    // Network failures are informational (media range requests abort routinely)
    sharedPage.on('requestfailed', request => {
      console.log(`⚠️  Request failed: ${request.method()} ${request.url()} - ${request.failure()?.errorText}`);
    });
  });

  test.afterAll(async () => {
    if (sharedPage) await sharedPage.close();
    if (sharedContext) await sharedContext.close();
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 1: TV page loads
  // ═══════════════════════════════════════════════════════════════════════════
  test('TV page loads successfully', async () => {
    console.log(`\n🔗 Opening ${BASE_URL}/tv`);
    
    await sharedPage.goto(`${BASE_URL}/tv`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000
    });

    console.log('✅ Page loaded');

    // /tv redirects to the living-room screen; wait for its loaded root
    await expect(sharedPage.locator('.screen-root--living-room')).toBeVisible({ timeout: 15000 });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 2: Menu items are visible
  // ═══════════════════════════════════════════════════════════════════════════
  test('Menu items load and are visible', async () => {
    console.log('\n📋 Checking for menu items...');

    // Wait for menu items to appear (try multiple selectors)
    await sharedPage.waitForSelector(
      '[class*="menu-item"], [class*="MenuItem"], .menu-row, .folder-item, [class*="item"]',
      { timeout: 10000 }
    );

    const menuItems = await sharedPage.locator(
      '[class*="menu-item"], [class*="MenuItem"], .menu-row, .folder-item, [class*="item"]'
    ).count();

    console.log(`✅ Found ${menuItems} menu items`);
    expect(menuItems).toBeGreaterThan(0);

    // Get first few item titles
    const items = await sharedPage.locator('[class*="menu-item"], [class*="MenuItem"], .menu-row, .folder-item').all();
    const titles = [];
    for (let i = 0; i < Math.min(5, items.length); i++) {
      const text = await items[i].textContent();
      if (text) titles.push(text.trim());
    }
    console.log(`First items: ${titles.join(', ')}`);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 3: Navigate to and play "Bible Project"
  // ═══════════════════════════════════════════════════════════════════════════
  test('Navigate to and play "Bible Project"', async () => {
    console.log('\n▶️  Navigating to "Bible Project"...');

    // Find all menu items
    const menuItems = await sharedPage.locator('.menu-item').all();
    expect(menuItems.length).toBeGreaterThan(0);

    // List first 25 items to see what's available
    console.log('\nFirst 25 menu items:');
    for (let i = 0; i < Math.min(25, menuItems.length); i++) {
      const label = await menuItems[i].locator('h3').textContent();
      console.log(`  ${i}: "${label?.trim()}"`);
    }

    // Find "Bible Project" by navigating with arrow keys
    let targetIndex = -1;
    
    for (let i = 0; i < menuItems.length && i < 50; i++) {
      const item = menuItems[i];
      const label = await item.locator('h3').textContent();
      const trimmedLabel = label?.trim();
      
      if (trimmedLabel === 'Bible Project') {
        targetIndex = i;
        console.log(`\n✅ Found "Bible Project" at index ${i}`);
        break;
      }
    }

    expect(targetIndex, '"Bible Project" is not among the first 50 TV menu items: check the living-room menu config').not.toBe(-1);
    
    // Navigate to the target using ArrowRight (5 columns)
    const columns = 5;
    const row = Math.floor(targetIndex / columns);
    const col = targetIndex % columns;
    
    console.log(`\nNavigating to row ${row}, col ${col}...`);
    
    // The grid math below starts from the first item
    expect(await getActiveMenuIndex(sharedPage), 'TV menu did not open on its first item').toBe(0);

    // Move down to the right row
    for (let i = 0; i < row; i++) {
      await sharedPage.keyboard.press('ArrowDown');
      await expect.poll(() => getActiveMenuIndex(sharedPage), { timeout: 2000 }).toBe((i + 1) * columns);
    }
    
    // Move right to the right column
    for (let i = 0; i < col; i++) {
      await sharedPage.keyboard.press('ArrowRight');
      await expect.poll(() => getActiveMenuIndex(sharedPage), { timeout: 2000 }).toBe(row * columns + i + 1);
    }
    
    // The highlighted item must be the one we navigated to
    await expect(sharedPage.locator('.menu-item.active h3')).toHaveText('Bible Project');
    
    // Press Enter to select the item
    console.log('\nPressing Enter to select...');
    const rootTitle = await getMenuTitle(sharedPage);
    await sharedPage.keyboard.press('Enter');
    console.log('✅ Enter pressed');

    // Wait for navigation/player to start loading
    await waitForSelectionResult(sharedPage, rootTitle);

    // Navigate through submenus until we find playable content (max 3 levels deep)
    let attempts = 0;
    const maxAttempts = 3;
    
    while (attempts < maxAttempts) {
      attempts++;
      
      // Check what's on screen now
      const hasSubMenu = await sharedPage.locator('.menu-items .menu-item').count() > 0;
      const hasPlayer = await sharedPage.locator('[class*="player"]').count() > 0;
      const hasVideo = await sharedPage.locator('video').count() > 0;
      const hasAudio = await sharedPage.locator('audio').count() > 0;
      
      console.log(`\nLevel ${attempts} - After selection:`);
      console.log(`  - Has submenu: ${hasSubMenu}`);
      console.log(`  - Has player: ${hasPlayer}`);
      console.log(`  - Has video: ${hasVideo}`);
      console.log(`  - Has audio: ${hasAudio}`);
      
      // If we have actual media, break out
      if (hasVideo || hasAudio) {
        console.log('✅ Found playable media!');
        break;
      }
      
      // If we're in a submenu (folder), select the first item
      if (hasSubMenu) {
        console.log(`📂 Level ${attempts}: In submenu, selecting first item...`);
        const firstMenuItem = await sharedPage.locator('.menu-items .menu-item').first();
        const firstLabel = await firstMenuItem.locator('h3').textContent();
        console.log(`  - First item: "${firstLabel?.trim()}"`);
        
        // deliberate: a freshly opened submenu attaches its key handler after mount, with no DOM signal
        await sharedPage.waitForTimeout(500);
        const levelTitle = await getMenuTitle(sharedPage);
        await sharedPage.keyboard.press('Enter');
        console.log('✅ Selected first item');
        await waitForSelectionResult(sharedPage, levelTitle);
      } 
      // If player exists but no video/audio, check if it's a folder (shows JSON debug)
      else if (hasPlayer) {
        const playerDebug = await sharedPage.locator('[class*="player"] pre').count();
        if (playerDebug > 0) {
          console.log('⚠️  Player showing debug JSON (folder, not media) - this should not happen');
          const jsonText = await sharedPage.locator('[class*="player"] pre').first().textContent();
          console.log('JSON:', jsonText.substring(0, 200));
          throw new Error('Player received folder data instead of playable media');
        }
        break;
      }
    }
    

    // Check for loading spinner
    const spinnerExists = await sharedPage.locator('[class*="loading"], [class*="spinner"], .loading-overlay').count();
    console.log(`\nLoading indicators: ${spinnerExists}`);

    // Wait for player to initialize: a media element must appear
    await expect(sharedPage.locator('video, audio').first(),
      `No playable media within ${maxAttempts} menu levels of "Bible Project"`).toBeAttached({ timeout: 20000 });

    // Debug: Check what the player component has
    const playerHTML = await sharedPage.locator('[class*="player"]').first().evaluate(el => {
      // Find the <pre> tag with JSON data if it exists
      const preElement = el.querySelector('pre');
      let jsonData = null;
      if (preElement) {
        try {
          jsonData = JSON.parse(preElement.textContent);
        } catch (e) {
          jsonData = preElement.textContent.substring(0, 200);
        }
      }
      
      return {
        className: el.className,
        childCount: el.children.length,
        hasVideo: !!el.querySelector('video'),
        hasAudio: !!el.querySelector('audio'),
        hasPreDebug: !!preElement,
        jsonData: jsonData
      };
    });
    console.log(`\nPlayer component debug:`, JSON.stringify(playerHTML, null, 2));

    // Check if video/audio player appeared
    const videoExists = await sharedPage.locator('video').count();
    const audioExists = await sharedPage.locator('audio').count();
    const playerExists = await sharedPage.locator('[class*="player"], [class*="Player"]').count();

    console.log(`\nMedia elements:`);
    console.log(`  - Video: ${videoExists}`);
    console.log(`  - Audio: ${audioExists}`);
    console.log(`  - Player components: ${playerExists}`);

    // Verify that media element exists
    expect(videoExists > 0 || audioExists > 0).toBe(true);

    // Check if still stuck on loading spinner
    const stillLoadingVisible = await sharedPage.locator('[class*="loading"][class*="visible"], [class*="spinner"][class*="visible"]').count();
    console.log(`  - Still showing visible loading spinner: ${stillLoadingVisible > 0}`);

    // If video element exists, verify it's actually playing
    if (videoExists > 0) {
      const video = sharedPage.locator('video').first();
      
      // Get video source to verify it's loading
      const videoSrc = await video.evaluate(el => el.src || el.currentSrc);
      console.log(`\nVideo source: ${videoSrc}`);

      // Wait for video to have current data (HAVE_CURRENT_DATA or better)
      await expect.poll(() => video.evaluate(el => el.readyState), { timeout: 20000 }).toBeGreaterThanOrEqual(2);

      const isPaused = await video.evaluate(el => el.paused);
      const currentTime = await video.evaluate(el => el.currentTime);
      const duration = await video.evaluate(el => el.duration);
      const readyState = await video.evaluate(el => el.readyState);
      const networkState = await video.evaluate(el => el.networkState);
      const error = await video.evaluate(el => el.error);

      console.log(`\nVideo state:`);
      console.log(`  - Paused: ${isPaused}`);
      console.log(`  - Time: ${currentTime.toFixed(2)}s`);
      console.log(`  - Duration: ${isNaN(duration) ? 'unknown' : duration.toFixed(2) + 's'}`);
      console.log(`  - ReadyState: ${readyState} (0=NOTHING, 1=METADATA, 2=CURRENT_DATA, 3=FUTURE_DATA, 4=ENOUGH_DATA)`);
      console.log(`  - NetworkState: ${networkState} (0=EMPTY, 1=IDLE, 2=LOADING, 3=NO_SOURCE)`);
      console.log(`  - Error: ${error ? `${error.code} - ${error.message}` : 'none'}`);

      // Verify video has loaded enough data
      expect(readyState).toBeGreaterThanOrEqual(2); // HAVE_CURRENT_DATA or better
      expect(error).toBeNull();
      
      // Verify video is progressing (not stuck at 0)
      await expect.poll(() => video.evaluate(el => el.currentTime),
        { timeout: 10000, message: 'Video never advanced past 0s' }).toBeGreaterThan(0);
    }

    console.log('\n✅ Video playback test completed - player loaded successfully');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 4: No critical JavaScript errors
  // ═══════════════════════════════════════════════════════════════════════════
  test('No critical errors during playback', async () => {
    console.log('\n🔍 Checking for errors...');
    
    // deliberate: a short window to catch delayed uncaught errors from playback
    await sharedPage.waitForTimeout(2000);

    // Uncaught page errors (since the page opened) are critical
    expect(pageErrors, `Uncaught page errors during the run:\n${pageErrors.join('\n')}`).toEqual([]);
  });

});
