/**
 * Canvas Immich Display Test
 *
 * Verifies:
 * 1. Query API can find Immich people with photos
 * 2. Content API returns child items (photos) for a person
 * 3. TV app displays Immich photo via ?display=immich:asset:uuid
 * 4. Image loads from Immich proxy
 *
 * Prerequisites:
 * - Backend running at BACKEND_URL
 * - Immich adapter configured with people
 *
 * Created: 2026-01-31
 */

import { test, expect } from '@playwright/test';
import { BACKEND_URL } from '#fixtures/runtime/urls.mjs';

const BASE_URL = BACKEND_URL;
const MIN_PHOTO_COUNT = 5;

let sharedPage;
let sharedContext;
let discoveredPersonId;
let discoveredPersonName;
let discoveredPhotoId;
let discoveredPhotoTitle;

test.describe.configure({ mode: 'serial' });

test.describe('Canvas Immich Display', () => {

  test.beforeAll(async ({ browser }) => {
    sharedContext = await browser.newContext({
      viewport: { width: 1920, height: 1080 }
    });
    sharedPage = await sharedContext.newPage();

    sharedPage.on('console', msg => {
      if (msg.type() === 'error') {
        console.log(`❌ Browser console error: ${msg.text()}`);
      }
    });
  });

  test.afterAll(async () => {
    if (sharedPage) await sharedPage.close();
    if (sharedContext) await sharedContext.close();
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 1: Discover Immich person with photos
  // ═══════════════════════════════════════════════════════════════════════════
  test('Discover Immich person with photos', async ({ request }) => {
    test.setTimeout(120000); // Immich people query can take 60+ seconds
    console.log(`\n🔍 Searching for Immich people via ${BASE_URL}/api/v1/content/query/list`);

    const response = await request.get(`${BASE_URL}/api/v1/content/query/list`, {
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

    console.log(`✅ Selected person: ${discoveredPersonName} (${person.childCount} photos)`);
    console.log(`   ID: ${discoveredPersonId}`);

    expect(discoveredPersonId).toMatch(/^immich:/);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 2: Get a photo from the person
  // ═══════════════════════════════════════════════════════════════════════════
  test('Get photo from discovered person', async ({ request }) => {
    expect(discoveredPersonId, 'No person discovered in previous test').toBeTruthy();

    test.setTimeout(60000);

    // Get photos for the person using the list endpoint
    // discoveredPersonId is "immich:person:uuid", we need just "person:uuid" for the path
    const localId = discoveredPersonId.replace('immich:', '');
    const url = `${BASE_URL}/api/v1/item/immich/${localId}`;

    console.log(`\n🔍 Fetching photos for ${discoveredPersonName}`);
    console.log(`   URL: ${url}`);

    const response = await request.get(url);

    expect(response.ok(), `Could not fetch person photos: HTTP ${response.status()} - ${response.ok() ? '' : await response.text()}`).toBe(true);

    const data = await response.json();
    const photos = data.items || data;

    console.log(`Found ${Array.isArray(photos) ? photos.length : 0} photos`);

    expect(Array.isArray(photos) && photos.length > 0, `No photos found for ${discoveredPersonName}`).toBe(true);

    // Pick random photo
    const randomIndex = Math.floor(Math.random() * photos.length);
    const photo = photos[randomIndex];

    discoveredPhotoId = photo.id;
    discoveredPhotoTitle = photo.title || 'Untitled';

    console.log(`✅ Selected photo: ${discoveredPhotoTitle}`);
    console.log(`   ID: ${discoveredPhotoId}`);
    console.log(`   ImageUrl: ${photo.imageUrl || 'N/A'}`);

    expect(discoveredPhotoId).toMatch(/^immich:/);
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 3: TV app displays Immich photo via display= param
  // ═══════════════════════════════════════════════════════════════════════════
  test('TV app displays Immich photo via display= param', async () => {
    expect(discoveredPhotoId, 'No photo discovered in previous test').toBeTruthy();

    const displayUrl = `${BASE_URL}/tv?display=${encodeURIComponent(discoveredPhotoId)}`;
    console.log(`\n🖼️  Opening TV app: ${displayUrl}`);

    await sharedPage.goto(displayUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30000
    });

    // Wait for displayer component to mount
    await expect(sharedPage.locator('.displayer').first(), 'displayer did not mount').toBeVisible({ timeout: 15000 });

    // Check for image element
    const img = sharedPage.locator('.displayer img').first();
    await expect(img).toHaveAttribute('src', /.+/, { timeout: 15000 });
    const imgSrc = await img.getAttribute('src');
    console.log(`   Image src: ${imgSrc}`);

    // Should use immich proxy
    expect(imgSrc).toContain('/proxy/immich/');
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // TEST 4: Image loads from Immich proxy
  // ═══════════════════════════════════════════════════════════════════════════
  test('Image loads from Immich proxy', async () => {
    expect(discoveredPhotoId, 'No photo discovered in previous test').toBeTruthy();

    const img = sharedPage.locator('.displayer img').first();

    // Wait for image to load
    await expect.poll(() => img.evaluate(el => el.complete && el.naturalWidth), { timeout: 15000 }).toBeGreaterThan(0);

    const naturalWidth = await img.evaluate(el => el.naturalWidth);
    const naturalHeight = await img.evaluate(el => el.naturalHeight);

    console.log(`\n📐 Image dimensions: ${naturalWidth}x${naturalHeight}`);

    expect(naturalWidth).toBeGreaterThan(0);
    expect(naturalHeight).toBeGreaterThan(0);

    console.log('\n✅ Canvas Immich display test completed successfully');
  });

});
