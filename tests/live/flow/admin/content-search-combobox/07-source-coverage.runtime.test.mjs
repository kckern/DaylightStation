// tests/live/flow/admin/content-search-combobox/07-source-coverage.runtime.test.mjs
/**
 * Source coverage tests for ContentSearchCombobox
 * Tests real content from discovered sources (varied each run)
 */
import { test, expect } from '@playwright/test';
import { ComboboxTestHarness, ComboboxLocators, ComboboxActions } from '#testlib/comboboxTestHarness.mjs';
import { loadDynamicFixtures } from '#fixtures/combobox/dynamicFixtureLoader.mjs';

const TEST_URL = '/admin/test/combobox';

// Load dynamic fixtures once
let fixtures;

test.describe('ContentSearchCombobox - Source Coverage', () => {
  let harness;

  test.beforeAll(async () => {
    fixtures = await loadDynamicFixtures();
    console.log(`Loaded sources: ${Object.keys(fixtures.sourceFixtures).join(', ')}`);
  });

  test.beforeEach(async ({ page }) => {
    harness = new ComboboxTestHarness(page);
    await harness.setup();
    await page.goto(TEST_URL);
  });

  test.afterEach(async () => {
    const apiCheck = harness.assertAllApiValid();
    expect(apiCheck.passed).toBe(true);

    const backendCheck = harness.assertNoBackendErrors();
    expect(backendCheck.errors).toEqual([]);

    await harness.teardown();
  });

  // Test each dynamically discovered source
  test('search works for each discovered source', async ({ page }) => {
    for (const [sourceKey, source] of Object.entries(fixtures.sourceFixtures)) {
      console.log(`Testing source: ${source.name}`);

      for (const term of source.searchTerms.slice(0, 2)) {
        harness.reset();

        await ComboboxActions.open(page);
        await ComboboxActions.search(page, term);
        await ComboboxActions.waitForStreamComplete(page, 30000);

        // API should be called
        const apiCheck = harness.assertApiCalled(/content\/query\/search/);
        expect(apiCheck.passed).toBe(true);

        // Should show dropdown (results or empty state)
        const dropdown = ComboboxLocators.dropdown(page);
        await expect(dropdown).toBeVisible();

        await ComboboxActions.pressKey(page, 'Escape');
        await expect(dropdown).not.toBeVisible();
      }
    }
  });

  // Test drilling into real containers
  test('can drill into discovered containers', async ({ page }) => {
    // Unified combobox loads the sibling window via /api/v1/siblings/ on open
    // (the harness does not record those, so watch the requests directly).
    let siblingsRequests = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/siblings/')) siblingsRequests.push(req.url());
    });

    const containers = fixtures.containers.slice(0, 3);
    expect(containers.length, 'dynamic fixtures discovered no containers').toBeGreaterThan(0);

    for (const container of containers) {
      console.log(`Testing container: ${container.title} (${container.id})`);
      siblingsRequests = [];

      // Initialize with container ID
      await page.goto(`${TEST_URL}?value=${encodeURIComponent(container.id)}`);

      await ComboboxActions.open(page);

      // Should have loaded siblings
      await expect.poll(() => siblingsRequests.length, {
        message: `opening with ${container.id} must request its sibling window`,
        timeout: 15000,
      }).toBeGreaterThan(0);

      harness.reset();
    }
  });

  // Test selecting real leaf items
  test('can select discovered leaf items', async ({ page }) => {
    for (const leaf of fixtures.leaves.slice(0, 3)) {
      console.log(`Testing leaf: ${leaf.title} (${leaf.id})`);

      // Initialize with leaf ID
      await page.goto(`${TEST_URL}?value=${encodeURIComponent(leaf.id)}`);

      const input = ComboboxLocators.input(page);
      const value = await input.inputValue();

      expect(value).toBe(leaf.id);

      // Verify it displays correctly
      const currentValue = page.locator('[data-testid="current-value"]');
      await expect(currentValue).toContainText(leaf.id);
    }
  });

  test('mixed source results display correctly', async ({ page }) => {
    // Search term that might return results from multiple sources
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'test');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();

    if (count > 0) {
      // Collect unique sources from results
      const sources = new Set();

      for (let i = 0; i < Math.min(count, 10); i++) {
        const option = options.nth(i);
        const badge = ComboboxLocators.optionBadge(option);
        const badgeText = await badge.first().textContent().catch(() => '');
        if (badgeText) sources.add(badgeText);
      }

      console.log(`Found sources in results: ${Array.from(sources).join(', ')}`);
    }
  });

  test('browsing Plex hierarchy works', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    // Find a Plex show and drill into it
    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Search should return results').toBeGreaterThan(0);

    const backButton = ComboboxLocators.backButton(page);
    const dropdown = ComboboxLocators.dropdown(page);
    // After a click: either drilled in (back button) or selected a leaf (dropdown closed)
    const settledAfterClick = async (what) => {
      await expect.poll(async () =>
        (await backButton.isVisible()) || !(await dropdown.isVisible()),
      { message: `clicking ${what} neither drilled in nor selected`, timeout: 15000 }).toBe(true);
    };

    let foundPlex = false;
    for (let i = 0; i < count; i++) {
      const option = options.nth(i);
      const badge = ComboboxLocators.optionBadge(option).first();
      const badgeText = (await badge.textContent({ timeout: 1000 }).catch(() => '')) || '';

      if (badgeText.toLowerCase() === 'plex') {
        foundPlex = true;
        await option.click();
        await settledAfterClick('a Plex result');

        if (await backButton.isVisible()) {
          console.log('Drilled into Plex container');

          // Let the drilled level's listing arrive (rows or the empty-container note)
          const innerOptions = ComboboxLocators.options(page);
          await expect.poll(async () =>
            (await innerOptions.count()) > 0
            || (await ComboboxLocators.emptyState(page).first().isVisible()),
          { message: 'drilled Plex level never loaded', timeout: 15000 }).toBe(true);

          // Drill one more level (season -> episodes)
          if (await innerOptions.count() > 0) {
            await innerOptions.first().click();
            await settledAfterClick('the first child of the Plex container');
          }
        }
        break;
      }
    }
    expect(foundPlex, 'search "Office" returned no Plex-badged result to browse').toBe(true);
  });

  test('browsing folder hierarchy works', async ({ page }) => {
    // Start with a folder path
    // The harness does not record /api/v1/siblings/, so watch requests directly.
    const siblingsRequests = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/siblings/media/')) siblingsRequests.push(req.url());
    });

    await page.goto(`${TEST_URL}?value=media:workouts/hiit.mp4`);

    await ComboboxActions.open(page);

    // Should load siblings from parent folder
    await expect.poll(() => siblingsRequests.length, {
      message: 'opening with a media: value must request its folder siblings',
      timeout: 15000,
    }).toBeGreaterThan(0);

    const backButton = ComboboxLocators.backButton(page);
    const hasBreadcrumbs = await backButton.isVisible();
    console.log(`Has breadcrumbs: ${hasBreadcrumbs}`);
  });
});
