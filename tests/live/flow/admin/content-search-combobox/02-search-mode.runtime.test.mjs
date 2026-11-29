// tests/live/flow/admin/content-search-combobox/02-search-mode.runtime.test.mjs
/**
 * Search mode tests for ContentSearchCombobox
 * Tests: keyword search, debounce, results display, source filtering
 */
import { test, expect } from '@playwright/test';
import { ComboboxTestHarness, ComboboxLocators, ComboboxActions } from '#testlib/comboboxTestHarness.mjs';
import { loadDynamicFixtures } from '#fixtures/combobox/dynamicFixtureLoader.mjs';

const TEST_URL = '/admin/test/combobox';

// Load dynamic fixtures once for the test file
let fixtures;

test.describe('ContentSearchCombobox - Search Mode', () => {
  let harness;

  test.beforeAll(async () => {
    // Load varied test data from API
    fixtures = await loadDynamicFixtures();
    console.log(`Loaded ${fixtures.searchTerms.length} search terms, ${fixtures.containers.length} containers`);
  });

  test.beforeEach(async ({ page }) => {
    harness = new ComboboxTestHarness(page);
    await harness.setup();
    await page.goto(TEST_URL);
  });

  test.afterEach(async () => {
    // Validate all API responses
    const apiCheck = harness.assertAllApiValid();
    if (!apiCheck.passed) {
      console.error('API validation failures:', apiCheck.failures);
    }
    expect(apiCheck.passed).toBe(true);

    // Assert no backend errors
    const backendCheck = harness.assertNoBackendErrors();
    expect(backendCheck.errors).toEqual([]);

    await harness.teardown();
  });

  test('search triggers API call after debounce', async ({ page }) => {
    await ComboboxActions.open(page);

    // Set up response listener BEFORE typing to catch the API call
    const responsePromise = page.waitForResponse(
      resp => resp.url().includes('/api/v1/content/query/search'),
      { timeout: 30000 }
    );

    // Type search text
    await ComboboxLocators.input(page).fill('Office');

    // Wait for the API response
    const response = await responsePromise;
    expect(response.status()).toBe(200);
  });

  test('search does not trigger for single character', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'a', 500);

    const apiCheck = harness.assertApiCalled(/content\/query\/search/);
    expect(apiCheck.actual).toBe(0);

    await expect(ComboboxLocators.emptyState(page)).toContainText('Type to search');
  });

  test('search results display with correct structure', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Search "Office" returned no results to check the structure of').toBeGreaterThan(0);

    const firstOption = options.first();

    // Check avatar exists
    await expect(ComboboxLocators.optionAvatar(firstOption)).toBeVisible();

    // Check title exists
    await expect(ComboboxLocators.optionTitle(firstOption)).toBeVisible();

    // Check badge exists
    await expect(ComboboxLocators.optionBadge(firstOption)).toBeVisible();
  });

  test('debounce prevents duplicate API calls', async ({ page }) => {
    await ComboboxActions.open(page);

    // Type rapidly. deliberate: the 50ms gaps simulate keystrokes landing
    // inside the debounce window; they are the input, not a wait for state.
    const input = ComboboxLocators.input(page);
    await input.fill('O');
    await page.waitForTimeout(50);
    await input.fill('Of');
    await page.waitForTimeout(50);
    await input.fill('Off');
    await page.waitForTimeout(50);
    await input.fill('Offi');
    await page.waitForTimeout(50);
    await input.fill('Offic');
    await page.waitForTimeout(50);
    await input.fill('Office');

    // The debounced search must actually fire (otherwise "no duplicates" is vacuous)
    const call = await harness.waitForApiCall(/content\/query\/search/, 10000);
    expect(call, 'Search API was never called after typing "Office"').not.toBeNull();
    // deliberate: a duplicate would follow the first call within the 100ms
    // window checked below; give it that long to show up.
    await page.waitForTimeout(300);

    const duplicateCheck = harness.assertNoDuplicateCalls(100);
    expect(duplicateCheck.passed).toBe(true);
  });

  test('shows "No results found" for unmatched search', async ({ page }) => {
    await ComboboxActions.open(page);
    // Use a truly nonsense search that no adapter should match
    // Include numbers to avoid Immich returning random photos
    await ComboboxActions.search(page, 'qqqqzzzzwwww9999');

    // Wait for ALL adapters to finish (no pending sources)
    // This is necessary because "No results" only shows when ALL adapters return empty
    await ComboboxActions.waitForAllAdaptersComplete(page, 60000);

    // After all adapters complete there must be zero results and the empty state
    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, `${count} results returned for a nonsense search - an adapter is matching garbage`).toBe(0);
    await expect(ComboboxLocators.emptyState(page)).toContainText('No results');
  });

  test('clearing search clears results', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');

    // Wait for streaming search to complete
    await ComboboxActions.waitForStreamComplete(page, 30000);

    // Verify results appeared
    const options = ComboboxLocators.options(page);
    const initialCount = await options.count();
    expect(initialCount, 'Should have search results before clearing').toBeGreaterThan(0);

    // Clear search
    await ComboboxLocators.input(page).fill('');

    // Should show "Type to search" again
    await expect(ComboboxLocators.emptyState(page)).toContainText('Type to search');
  });

  // Test dynamically loaded search terms (varied each run)
  test('search with dynamic fixture terms', async ({ page }) => {
    // Use dynamically loaded search terms - different each run
    for (const term of fixtures.searchTerms.slice(0, 3)) {
      harness.reset(); // Clear API call tracking

      await ComboboxActions.open(page);
      await ComboboxActions.search(page, term);

      // Wait for API call to be recorded
      const apiCall = await harness.waitForApiCall(/content\/query\/search/, 10000);
      expect(apiCall, `Search API should have been called for term "${term}"`).not.toBeNull();

      await ComboboxActions.waitForLoad(page);

      const options = ComboboxLocators.options(page);
      const count = await options.count();

      console.log(`Dynamic search "${term}": ${count} results`);

      // Close and reopen for next term
      await ComboboxActions.pressKey(page, 'Escape');
      await expect(ComboboxLocators.dropdown(page), 'Escape did not close the dropdown').toBeHidden();
    }
  });
});
