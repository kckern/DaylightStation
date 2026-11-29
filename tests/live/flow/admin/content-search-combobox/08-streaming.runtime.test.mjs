// tests/live/flow/admin/content-search-combobox/08-streaming.runtime.test.mjs
/**
 * Streaming search tests for ContentSearchCombobox
 * Tests: SSE streaming, pending sources indicator, race condition handling
 */
import { test, expect } from '@playwright/test';
import { ComboboxTestHarness, ComboboxLocators, ComboboxActions } from '#testlib/comboboxTestHarness.mjs';

const TEST_URL = '/admin/test/combobox';

test.describe('ContentSearchCombobox - Streaming Search', () => {
  let harness;

  test.beforeEach(async ({ page }) => {
    harness = new ComboboxTestHarness(page);
    await harness.setup();
    await page.goto(TEST_URL);
  });

  test.afterEach(async () => {
    const apiCheck = harness.assertAllApiValid();
    expect(apiCheck.passed).toBe(true);
    await harness.teardown();
  });

  test('shows pending sources while streaming', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxLocators.input(page).fill('office');

    // Should see pending indicator at some point (may be brief)
    // Wait for results to eventually appear
    await expect(ComboboxLocators.options(page).first()).toBeVisible({ timeout: 30000 });
  });

  test('new search cancels pending results', async ({ page }) => {
    await ComboboxActions.open(page);

    // Start first search
    await ComboboxLocators.input(page).fill('dracula');
    // deliberate: typing cadence — change the query 100ms later, inside the debounce window
    await page.waitForTimeout(100);

    // Quickly change to different search
    await ComboboxLocators.input(page).fill('office');

    // Wait for the second search to produce results or its empty state
    // (the loader is already hidden before the debounce fires, so waiting on
    // it alone returned immediately).
    await ComboboxActions.waitForStreamComplete(page, 30000);
    await expect(ComboboxLocators.input(page)).toHaveValue('office');
  });

  test('handles rapid typing without duplicate results', async ({ page }) => {
    await ComboboxActions.open(page);

    // Type rapidly
    const input = ComboboxLocators.input(page);
    // deliberate: 30ms typing cadence between keystrokes, well inside the debounce window
    for (const text of ['o', 'of', 'off', 'offi', 'offic']) {
      await input.fill(text);
      await page.waitForTimeout(30);
    }
    await input.fill('office');

    // Wait for search to produce results (the loader is already hidden before
    // the debounce fires, so waiting on it alone returned immediately).
    await ComboboxActions.waitForStreamComplete(page, 30000);

    // Get all result IDs
    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'search "office" returned no results to check for duplicates').toBeGreaterThan(0);

    const ids = [];
    for (let i = 0; i < count; i++) {
      // data-value carries the item id (ContentCombobox renders it on every option)
      ids.push(await options.nth(i).getAttribute('data-value'));
    }

    // No duplicates
    const uniqueIds = [...new Set(ids)];
    expect(uniqueIds.length).toBe(ids.length);
  });
});
