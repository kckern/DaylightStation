/**
 * Immich Slideshow + Plex Audio Runtime Test
 *
 * Verifies:
 * 1. Query API can find Immich people with 20+ photos
 * 2. Query API can find Plex music playlists from "Music" library
 * 3. TV app can play composed presentation (visual + audio tracks)
 * 4. Slideshow advances and audio plays
 *
 * Prerequisites:
 * - Backend running at BACKEND_URL
 * - Immich adapter configured with people
 * - Plex adapter configured with music playlists
 *
 * Created: 2026-01-31
 */

import { test, expect } from '@playwright/test';
import { BACKEND_URL, FRONTEND_URL } from '#fixtures/runtime/urls.mjs';

const API_URL = BACKEND_URL;
const APP_URL = FRONTEND_URL;
const MIN_PHOTO_COUNT = 20;

let sharedPage;
let sharedContext;
let discoveredPersonId;
let discoveredPersonName;
let discoveredPlaylistId;
let discoveredPlaylistName;

test.describe.configure({ mode: 'serial' });

test.describe('Immich Slideshow + Plex Audio', () => {

  test.beforeAll(async ({ browser }) => {
    sharedContext = await browser.newContext({
      viewport: { width: 1920, height: 1080 }
    });
    sharedPage = await sharedContext.newPage();

    // Track network requests to see what URLs are being fetched
    const composeResponses = [];
    sharedPage.on('response', async response => {
      const url = response.url();
      if (url.includes('/compose')) {
        try {
          const body = await response.json();
          composeResponses.push(body);
          console.log(`Compose API returned ${body.visual?.items?.length || 0} visual items`);
          if (body.visual?.items?.[0]) {
            console.log(`First item URL: ${body.visual.items[0].url}`);
          }
        } catch (e) {
          // ignore
        }
      }
    });
    
    sharedPage.on('request', request => {
      const url = request.url();
      if (url.includes('/proxy/immich/')) {
        const path = url.substring(url.indexOf('/assets/'));
        console.log(`Image request: ${path}`);
      }
    });
    
    sharedPage.on('requestfailed', request => {
      const url = request.url();
      if (url.includes('/proxy/immich/')) {
        console.log(`Failed request: ${url.substring(url.indexOf('/api'))}`);
      }
    });

    // Enable autoplay for audio/video
    try {
      const cdp = await sharedContext.newCDPSession(sharedPage);
      await cdp.send('Emulation.setAutoplayPolicy', { autoplayPolicy: 'no-user-gesture-required' });
    } catch (e) {
      console.log('Could not set autoplay policy:', e.message);
    }

    // Track console errors
    sharedPage.on('console', msg => {
      if (msg.type() === 'error') {
        console.log(`Browser console error: ${msg.text()}`);
      }
    });
  });

  test.afterAll(async () => {
    if (sharedPage) await sharedPage.close();
    if (sharedContext) await sharedContext.close();
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 1: Discover Immich people with 20+ photos
  // ═══════════════════════════════════════════════════════════════════════════
  test('Discover Immich people with 20+ photos', async ({ request }) => {
    test.setTimeout(120000); // Immich people query can take 60+ seconds
    console.log(`\nSearching for Immich people via ${API_URL}/api/v1/content/query/list`);

    const response = await request.get(`${API_URL}/api/v1/content/query/list`, {
      params: {
        from: 'people',
        source: 'immich'
      }
    });

    // An unconfigured Immich adapter answers 404/501: that is a failure, not a skip.
    expect(
      response.status() === 404 || response.status() === 501,
      `Immich adapter is not configured (HTTP ${response.status()}): add an immich integration in data/household/config/integrations.yml`
    ).toBe(false);
    expect(response.ok(), `people query failed: HTTP ${response.status()}`).toBe(true);
    const data = await response.json();

    console.log(`Found ${data.items?.length || 0} people total`);

    // Filter to people with enough photos
    const eligiblePeople = (data.items || []).filter(p =>
      (p.childCount || 0) >= MIN_PHOTO_COUNT
    );

    console.log(`${eligiblePeople.length} people have ${MIN_PHOTO_COUNT}+ photos`);

    expect(eligiblePeople.length, `No Immich people with ${MIN_PHOTO_COUNT}+ photos`).toBeGreaterThan(0);

    // Pick random person
    const randomIndex = Math.floor(Math.random() * eligiblePeople.length);
    const person = eligiblePeople[randomIndex];

    discoveredPersonId = person.id;
    discoveredPersonName = person.title || person.name || 'Unknown';

    console.log(`Selected person: ${discoveredPersonName} (${person.childCount} photos)`);
    console.log(`   ID: ${discoveredPersonId}`);

    expect(discoveredPersonId).toMatch(/^immich:/);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 2: Discover Plex music playlist
  // ═══════════════════════════════════════════════════════════════════════════
  test('Discover Plex music playlist', async ({ request }) => {
    test.setTimeout(60000); // Plex playlist query may take time
    console.log(`\nSearching for Plex music playlists via ${API_URL}/api/v1/content/query/list`);

    // Query all playlists - they're typically music playlists in Plex
    const response = await request.get(`${API_URL}/api/v1/content/query/list`, {
      params: {
        from: 'playlists',
        source: 'plex'
      }
    });

    // An unconfigured Plex adapter answers 404/501: that is a failure, not a skip.
    expect(
      response.status() === 404 || response.status() === 501,
      `Plex adapter is not configured (HTTP ${response.status()}): add a plex integration in data/household/config/integrations.yml`
    ).toBe(false);
    expect(response.ok(), `playlist query failed: HTTP ${response.status()}`).toBe(true);
    const data = await response.json();

    console.log(`Found ${data.items?.length || 0} music playlists`);

    expect(data.items?.length, 'No playlists found in Plex').toBeGreaterThan(0);

    // Pick random playlist
    const randomIndex = Math.floor(Math.random() * data.items.length);
    const playlist = data.items[randomIndex];

    discoveredPlaylistId = playlist.id;
    discoveredPlaylistName = playlist.title || 'Unknown Playlist';

    console.log(`Selected playlist: ${discoveredPlaylistName}`);
    console.log(`   ID: ${discoveredPlaylistId}`);
    console.log(`   Tracks: ${playlist.childCount || 'unknown'}`);

    expect(discoveredPlaylistId).toMatch(/^plex:/);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 3: TV app loads composed presentation
  // ═══════════════════════════════════════════════════════════════════════════
  test('TV app loads composed presentation', async () => {
    test.setTimeout(30000);

    expect(discoveredPersonId, 'No person discovered in previous test').toBeTruthy();
    expect(discoveredPlaylistId, 'No playlist discovered in previous test').toBeTruthy();

    // Build the composed URL
    // Visual: immich person photos, Audio: plex playlist
    // discoveredPersonId is already in format "immich:person:uuid"
    const visualSource = `visual:${discoveredPersonId}`;
    const audioSource = `audio:${discoveredPlaylistId}`;
    const playParam = `${visualSource},${audioSource}`;

    const tvUrl = `${APP_URL}/tv?play=${encodeURIComponent(playParam)}`;
    console.log(`\nOpening TV app: ${tvUrl}`);
    console.log(`   Visual: ${discoveredPersonName}'s photos`);
    console.log(`   Audio: ${discoveredPlaylistName}`);

    await sharedPage.goto(tvUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 20000
    });

    console.log('Page loaded');

    // Wait for the compose API to complete and the visual track to appear
    // (the compose API fetches many items and can take several seconds)
    console.log('Waiting for visual track...');
    await sharedPage.waitForSelector('[data-track="visual"]', { timeout: 18000 });
    console.log('Visual track found');

    // Wait for image to load (spinner should disappear and img element should appear)
    console.log('Waiting for image to load...');
    await expect(
      sharedPage.locator('[data-track="visual"] img.image-carousel__image').first(),
      'composed presentation shows no slideshow image'
    ).toBeVisible({ timeout: 5000 });

    const visualTrack = sharedPage.locator('[data-track="visual"]');
    const visualCount = await visualTrack.count();
    console.log(`\nVisual track elements found: ${visualCount}`);

    // Check for audio element
    const audioElement = sharedPage.locator('audio');
    const audioCount = await audioElement.count();
    console.log(`Audio elements found: ${audioCount}`);

    // Also check for data-track="audio"
    const audioTrack = sharedPage.locator('[data-track="audio"]');
    const audioTrackCount = await audioTrack.count();
    console.log(`Audio track containers found: ${audioTrackCount}`);

    expect(visualCount + audioTrackCount).toBeGreaterThan(0);
    console.log('Composite player rendered');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 4: Slideshow advances and audio plays
  // ═══════════════════════════════════════════════════════════════════════════
  test('Slideshow advances and audio plays', async () => {
    test.setTimeout(30000);

    expect(discoveredPersonId && discoveredPlaylistId, 'Discovery failed in previous tests').toBeTruthy();

    // Wait for image to be visible (in case it wasn't loaded yet)
    console.log('\nWaiting for image to be visible...');
    const imageElement = sharedPage.locator('[data-track="visual"] img.image-carousel__image').first();
    
    await expect(imageElement, 'slideshow image failed to load').toBeVisible({ timeout: 10000 });

    // Check audio state
    const audioElement = sharedPage.locator('audio').first();
    await expect(audioElement, 'composed presentation has no audio element').toBeAttached({ timeout: 10000 });

    {
      const audioState = await audioElement.evaluate(el => ({
        paused: el.paused,
        currentTime: el.currentTime,
        src: el.src || el.currentSrc,
        error: el.error ? { code: el.error.code } : null
      }));

      console.log(`Initial audio state:`);
      console.log(`   - Paused: ${audioState.paused}`);
      console.log(`   - Time: ${audioState.currentTime?.toFixed(2)}s`);
      console.log(`   - Source: ${audioState.src?.substring(0, 60)}...`);
      console.log(`   - Error: ${audioState.error ? `code ${audioState.error.code}` : 'none'}`);
    }

    // Get initial image src
    const initialImageSrc = await imageElement.getAttribute('src');

    expect(initialImageSrc, 'slideshow image has no src').toBeTruthy();

    // Wait for slideshow to advance (10 seconds should be enough for 1-2 slides)
    console.log('\nWaiting up to 12 seconds for slideshow to advance...');
    await expect
      .poll(() => imageElement.getAttribute('src'), { timeout: 12000, message: 'slideshow did not advance' })
      .not.toBe(initialImageSrc);

    // Check final audio state
    {
      const finalAudioState = await audioElement.evaluate(el => ({
        paused: el.paused,
        currentTime: el.currentTime,
        error: el.error ? { code: el.error.code } : null
      }));

      console.log(`\nFinal audio state after 10s:`);
      console.log(`   - Paused: ${finalAudioState.paused}`);
      console.log(`   - Time: ${finalAudioState.currentTime?.toFixed(2)}s`);
      console.log(`   - Error: ${finalAudioState.error ? `code ${finalAudioState.error.code}` : 'none'}`);

      // Verify no audio error
      expect(finalAudioState.error).toBeNull();

      // Audio should be playing and have progressed
      expect(finalAudioState.paused, 'audio is paused').toBe(false);
      await expect.poll(() => audioElement.evaluate(el => el.currentTime), { timeout: 10000 }).toBeGreaterThan(3);
    }

    console.log('\nComposed presentation test completed');
  });

});
