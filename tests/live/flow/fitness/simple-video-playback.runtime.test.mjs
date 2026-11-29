/**
 * Simple Video Playback Test
 *
 * Tests that a non-governed video plays correctly without any simulation.
 * This isolates video playback from governance logic.
 */

import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { FRONTEND_URL } from '#fixtures/runtime/urls.mjs';

const DEV_LOG_PATH = path.join(process.cwd(), 'dev.log');
const BASE_URL = FRONTEND_URL;

let sharedPage;
let sharedContext;

function readDevLog() {
  try {
    return fs.readFileSync(DEV_LOG_PATH, 'utf-8');
  } catch {
    return '';
  }
}

test.describe.configure({ mode: 'serial' });

test.describe('Simple Video Playback Tests', () => {

  test.beforeAll(async ({ browser }) => {
    // Clear dev.log for clean test run
    try {
      fs.writeFileSync(DEV_LOG_PATH, '');
      console.log('\n   Cleared dev.log for fresh test run\n');
    } catch {
      console.log('\n   Could not clear dev.log\n');
    }

    // Create context
    sharedContext = await browser.newContext({
      viewport: { width: 1920, height: 1080 }
    });
    sharedPage = await sharedContext.newPage();

    // Set autoplay policy via CDP to bypass browser autoplay restrictions
    // Without it the video waits for a gesture and TEST 3 would fail for the wrong reason.
    const cdp = await sharedContext.newCDPSession(sharedPage);
    await cdp.send('Emulation.setAutoplayPolicy', { autoplayPolicy: 'no-user-gesture-required' });
    console.log('   Autoplay policy set to no-user-gesture-required\n');
  });

  test.afterAll(async () => {
    console.log('\nCleaning up...');

    const finalLog = readDevLog();
    const errors = finalLog.split('\n').filter(l => l.includes('"level":"error"'));

    console.log(`\nTest Summary:`);
    console.log(`   Errors in dev.log: ${errors.length}`);
    console.log(`   dev.log size: ${finalLog.length} bytes`);

    if (sharedPage) await sharedPage.close();
    if (sharedContext) await sharedContext.close();

    console.log('Cleanup complete');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 1: Load fitness page
  // ═══════════════════════════════════════════════════════════════════════════
  test('TEST 1: Fitness page loads', async () => {
    console.log('\nTEST 1: Loading fitness page...');

    await sharedPage.goto(`${BASE_URL}/fitness`, {
      waitUntil: 'networkidle',
      timeout: 30000
    });

    // Wait for fitness app to be ready
    await sharedPage.waitForSelector('.fitness-player, .fitness-app, [class*="fitness"]', {
      timeout: 10000
    });

    console.log('TEST 1 PASSED: Fitness page loaded\n');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 2: Navigate to video content and click Play
  // ═══════════════════════════════════════════════════════════════════════════
  test('TEST 2: Navigate and start video', async () => {
    console.log('\nTEST 2: Navigating to video content...');

    // Step 1: Click Cardio collection (using same selector as multiuser test)
    console.log('   Clicking Cardio collection...');
    const navButton = sharedPage.locator('.fitness-navbar button', { hasText: 'Cardio' });
    await navButton.click();

    // Step 2: Click first show card (a real tile, not a loading skeleton)
    console.log('   Looking for show card...');
    const showCard = sharedPage.locator('.show-card.show-tile').first();
    await expect(showCard, 'Cardio collection shows no show card').toBeVisible({ timeout: 10000 });
    const showTitle = await showCard.getAttribute('data-show-title');
    console.log(`   Clicking show: ${showTitle}`);
    await showCard.click();

    // Step 3: Play first episode using double-tap pattern (first scrolls, second plays)
    console.log('   Looking for episode thumbnail...');
    const episodeThumbnail = sharedPage.locator('.episode-card [data-testid="episode-thumbnail"]').first();
    await expect(episodeThumbnail, 'the show page lists no episode thumbnail').toBeVisible({ timeout: 10000 });
    const episodeTitle = await sharedPage.locator('.episode-card .episode-title').first().textContent();
    console.log(`   Double-tapping episode: ${(episodeTitle || 'Episode').substring(0, 40).trim()}`);

    // Double tap: first scrolls, second plays
    await episodeThumbnail.dispatchEvent('pointerdown');
    await sharedPage.waitForTimeout(800); // deliberate: two separate taps, not one; the first scroll settles between them
    await episodeThumbnail.dispatchEvent('pointerdown');

    // The second tap starts the player: a video element appears
    await expect.poll(() => sharedPage.locator('video').count(), {
      timeout: 15000, message: 'no video element after tapping the episode'
    }).toBeGreaterThan(0);
    const videoCount = await sharedPage.locator('video').count();
    console.log(`   Video elements found: ${videoCount}`);

    console.log('TEST 2 PASSED: Navigation complete\n');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 3: Video playback check
  // ═══════════════════════════════════════════════════════════════════════════
  test('TEST 3: Video plays correctly', async () => {
    console.log('\nTEST 3: Checking video playback...');

    // Wait for video element
    const video = sharedPage.locator('video').first();
    await expect(video).toBeVisible({ timeout: 10000 });

    // Get state of ALL video elements
    const getVideoState = async () => {
      return await sharedPage.evaluate(() => {
        const videos = document.querySelectorAll('video');
        if (videos.length === 0) return { exists: false };

        // Find the "main" video - the one that's visible and has a src
        let mainVideo = null;
        const allStates = [];

        videos.forEach((v, i) => {
          const state = {
            index: i,
            paused: v.paused,
            readyState: v.readyState,
            readyStateText: ['HAVE_NOTHING', 'HAVE_METADATA', 'HAVE_CURRENT_DATA', 'HAVE_FUTURE_DATA', 'HAVE_ENOUGH_DATA'][v.readyState],
            currentTime: v.currentTime,
            duration: v.duration,
            hasSrc: !!v.src,
            visible: v.offsetParent !== null,
            className: v.className
          };
          allStates.push(state);

          // Pick the video that has a src and is visible
          if (v.src && v.offsetParent !== null && !mainVideo) {
            mainVideo = v;
          }
        });

        const v = mainVideo || videos[0];
        return {
          exists: true,
          totalVideos: videos.length,
          allStates,
          paused: v.paused,
          readyState: v.readyState,
          readyStateText: ['HAVE_NOTHING', 'HAVE_METADATA', 'HAVE_CURRENT_DATA', 'HAVE_FUTURE_DATA', 'HAVE_ENOUGH_DATA'][v.readyState],
          currentTime: v.currentTime,
          duration: v.duration
        };
      });
    };

    let state = await getVideoState();
    console.log(`   Found ${state.totalVideos} video elements:`);
    state.allStates?.forEach(s => {
      console.log(`     [${s.index}] paused=${s.paused}, readyState=${s.readyStateText}, time=${s.currentTime?.toFixed(2)}s, hasSrc=${s.hasSrc}, visible=${s.visible}`);
    });
    console.log(`   Using main video: paused=${state.paused}, readyState=${state.readyStateText}, time=${state.currentTime?.toFixed(2)}s`);

    // Try to play if paused
    if (state.paused) {
      console.log('   Triggering play...');
      await sharedPage.evaluate(() => {
        const v = document.querySelector('video');
        if (v) v.play().catch(() => {});
      });
    }

    // Monitor for 10 seconds
    console.log('   Monitoring playback for 10 seconds...');
    let lastTime = state.currentTime || 0;
    let playingCount = 0;

    for (let i = 0; i < 10; i++) {
      await sharedPage.waitForTimeout(1000); // deliberate: one playback sample per second (currentTime must advance between samples)
      state = await getVideoState();

      const delta = (state.currentTime || 0) - lastTime;
      const isPlaying = !state.paused && delta > 0.3;
      if (isPlaying) playingCount++;

      console.log(`   [${i + 1}s] paused=${state.paused}, time=${state.currentTime?.toFixed(2)}s, delta=${delta.toFixed(2)}s, readyState=${state.readyStateText}${isPlaying ? ' ✓' : ''}`);

      lastTime = state.currentTime || 0;

      // If we've seen it playing for 3+ iterations, we're good
      if (playingCount >= 3) {
        console.log('   Video is playing consistently!');
        break;
      }
    }

    // Final state
    state = await getVideoState();
    console.log(`\n   Final state: paused=${state.paused}, readyState=${state.readyStateText}, time=${state.currentTime?.toFixed(2)}s`);

    expect(state.exists, 'Video element should exist').toBe(true);
    const playing = playingCount >= 3 || (state.readyState >= 3 && !state.paused);
    expect(playing, `video is not playing: ${playingCount} advancing samples, paused=${state.paused}, readyState=${state.readyStateText}`).toBe(true);
    console.log('TEST 3 PASSED: Video is playing\n');
  });

});
