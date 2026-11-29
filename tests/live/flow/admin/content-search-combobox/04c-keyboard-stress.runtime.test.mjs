// tests/live/flow/admin/content-search-combobox/04c-keyboard-stress.runtime.test.mjs
/**
 * Keyboard Navigation Stress Tests
 * Runs 50+ iterations with random data combinations to ensure rock-solid browse behavior
 *
 * Tests randomized:
 * - Search terms
 * - Navigation sequences (up/down/left/right)
 * - Drill depths
 * - Selection positions
 */
import { test, expect } from '@playwright/test';
import { ComboboxTestHarness, ComboboxLocators, ComboboxActions } from '#testlib/comboboxTestHarness.mjs';
import { loadDynamicFixtures } from '#fixtures/combobox/dynamicFixtureLoader.mjs';

const TEST_URL = '/admin/test/combobox';

// Search terms pool for the alternation stress test (deliberately includes
// short/odd terms; the result-dependent tests draw from live fixture terms)
const SEARCH_TERMS = [
  'the', 'a', 'an', 'Office', 'Parks', 'show', 'movie', 'music', 'photo',
  'video', 'test', 'file', 'song', '2025', '2026', 'season', 'episode',
  'album', 'artist', 'folder', 'image', 'audio', 'media'
];

// Generate random navigation sequence
function randomNavSequence(length) {
  const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  return Array.from({ length }, () => keys[Math.floor(Math.random() * keys.length)]);
}

// Generate weighted navigation (more up/down than left/right)
function weightedNavSequence(length) {
  const keys = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  return Array.from({ length }, () => keys[Math.floor(Math.random() * keys.length)]);
}

// Helper to get the keyboard-highlighted index. The unified combobox owns its
// highlight (Mantine keyboard nav is off) and marks the row data-highlighted;
// Mantine's data-combobox-selected is never set, so reading it always gave -1.
async function getSelectedIndex(page) {
  const options = ComboboxLocators.options(page);
  const count = await options.count();
  for (let i = 0; i < count; i++) {
    const isSelected = await options.nth(i).getAttribute('data-highlighted');
    if (isSelected === 'true') return i;
  }
  return -1;
}

// Helper to check if in drilled state
async function isDrilledIn(page) {
  const backButton = ComboboxLocators.backButton(page);
  return await backButton.isVisible().catch(() => false);
}

// Breadcrumb depth of the open dropdown (0 = not drilled)
const crumbs = (page) => ComboboxLocators.dropdown(page).locator('[data-testid^="combobox-crumb-"]');

// Fixtures loaded once
let fixtures;

// A random live fixture term: a word taken from a real title, so a search
// for it is known to have something to find.
function randomFixtureTerm() {
  return fixtures.searchTerms[Math.floor(Math.random() * fixtures.searchTerms.length)];
}

// Wait until a search's results reach `min` rows (the stream adds adapters'
// results over time, so the first non-empty render can be short).
async function expectResultCount(page, term, min) {
  await expect.poll(() => ComboboxLocators.options(page).count(), {
    message: `search "${term}" must return at least ${min} result(s)`,
    timeout: 30000,
  }).toBeGreaterThanOrEqual(min);
  return ComboboxLocators.options(page).count();
}

// Wait until the current level's listing has arrived: rows or the empty note
async function waitForListing(page, label) {
  await expect.poll(async () =>
    (await ComboboxLocators.options(page).count()) > 0
    || (await ComboboxLocators.emptyState(page).first().isVisible()),
  { message: `${label}: listing never loaded`, timeout: 15000 }).toBe(true);
}

test.describe('ContentSearchCombobox - Keyboard Stress Tests', () => {
  let harness;
  let pageErrors;

  test.beforeAll(async () => {
    fixtures = await loadDynamicFixtures();
    console.log(`Stress test fixtures: ${fixtures.searchTerms.length} terms, ${fixtures.containers.length} containers`);
    if (!fixtures.searchTerms.length) {
      throw new Error('loadDynamicFixtures found no search terms (searching "the" in plex/files/immich returned no titles)');
    }
  });

  test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    harness = new ComboboxTestHarness(page);
    await harness.setup();
    await page.goto(TEST_URL);
  });

  test.afterEach(async () => {
    await harness.teardown();
  });

  // ===========================================================================
  // Iteration Tests - Run many times with different data
  // ===========================================================================

  // Generate 10 random navigation tests
  for (let iteration = 1; iteration <= 10; iteration++) {
    test(`random navigation iteration ${iteration}`, async ({ page }) => {
      const searchTerm = randomFixtureTerm();
      const navSequence = randomNavSequence(10 + Math.floor(Math.random() * 20));

      console.log(`[Iteration ${iteration}] Search: "${searchTerm}", Nav: ${navSequence.length} keys`);

      await ComboboxActions.open(page);
      await ComboboxLocators.input(page).fill(searchTerm);
      await ComboboxActions.waitForStreamComplete(page, 30000);

      const count = await expectResultCount(page, searchTerm, 1);

      console.log(`  ${count} results, executing ${navSequence.length} navigation keys`);

      for (let i = 0; i < navSequence.length; i++) {
        await page.keyboard.press(navSequence[i]);
        // deliberate: key cadence of the stress run (human-ish typing speed)
        await page.waitForTimeout(50);
      }

      // Verify we're still in a valid state
      const dropdown = ComboboxLocators.dropdown(page);
      const isOpen = await dropdown.isVisible().catch(() => false);
      const selectedIdx = await getSelectedIndex(page);
      const drilled = await isDrilledIn(page);

      console.log(`  Final state: dropdown=${isOpen ? 'open' : 'closed'}, selected=${selectedIdx}, drilled=${drilled}`);

      // No crash: no uncaught page errors and the combobox is still rendered
      expect(pageErrors, 'uncaught page errors during random navigation').toEqual([]);
      await expect(ComboboxLocators.input(page)).toBeVisible();
    });
  }

  // Generate 10 weighted navigation tests (more realistic patterns)
  for (let iteration = 1; iteration <= 10; iteration++) {
    test(`weighted navigation iteration ${iteration}`, async ({ page }) => {
      const searchTerm = randomFixtureTerm();
      const navSequence = weightedNavSequence(15 + Math.floor(Math.random() * 15));

      console.log(`[Weighted ${iteration}] Search: "${searchTerm}", Nav: ${navSequence.length} keys`);

      await ComboboxActions.open(page);
      await ComboboxLocators.input(page).fill(searchTerm);
      await ComboboxActions.waitForStreamComplete(page, 30000);

      await expectResultCount(page, searchTerm, 1);

      // Execute sequence
      for (const key of navSequence) {
        await page.keyboard.press(key);
        // deliberate: key cadence of the stress run
        await page.waitForTimeout(30);
      }

      // Verify valid state: no crash, combobox still rendered. (Left/Right may
      // drill or go up, so the highlight position is not predictable here.)
      expect(pageErrors, 'uncaught page errors during weighted navigation').toEqual([]);
      await expect(ComboboxLocators.input(page)).toBeVisible();
    });
  }

  // Generate 10 drill-and-back tests
  for (let iteration = 1; iteration <= 10; iteration++) {
    test(`drill and back iteration ${iteration}`, async ({ page }) => {
      console.log(`[Drill ${iteration}] Testing drill down and back navigation`);

      await ComboboxActions.open(page);
      await ComboboxActions.search(page, 'the');
      await ComboboxActions.waitForStreamComplete(page, 30000);

      await expectResultCount(page, 'the', 1);

      // Random depth to drill
      const targetDepth = 1 + Math.floor(Math.random() * 3);
      let actualDepth = 0;
      const dropdown = ComboboxLocators.dropdown(page);

      // Drill down
      for (let d = 0; d < targetDepth; d++) {
        if (d > 0) await waitForListing(page, `depth ${d}`);
        const currentOptions = ComboboxLocators.options(page);
        const currentCount = await currentOptions.count();

        if (currentCount === 0) break; // empty container: as deep as this goes

        // Navigate to random position
        const targetPos = Math.floor(Math.random() * Math.min(currentCount, 5));
        for (let i = 0; i <= targetPos; i++) {
          await page.keyboard.press('ArrowDown');
        }

        // Enter on the highlighted row: a container drills one level deeper,
        // a leaf commits and closes the dropdown. Nothing else is valid.
        await page.keyboard.press('Enter');
        await expect.poll(async () =>
          (await crumbs(page).count()) === actualDepth + 1 || !(await dropdown.isVisible()),
        { message: `Enter at depth ${actualDepth} neither drilled in nor committed a leaf`, timeout: 15000 }).toBe(true);

        if (!(await dropdown.isVisible())) {
          // Selected a leaf: the value must have been committed
          console.log(`  Selected leaf at depth ${actualDepth}`);
          await expect(page.getByTestId('current-value')).not.toHaveText('(empty)');
          return; // Test complete
        }
        actualDepth++;
        console.log(`  Drilled to depth ${actualDepth}`);
      }

      // Go back up with ArrowLeft; each press drops one breadcrumb
      console.log(`  At depth ${actualDepth}, going back`);
      for (let d = 0; d < actualDepth; d++) {
        await page.keyboard.press('ArrowLeft');
        await expect(crumbs(page), `ArrowLeft at depth ${actualDepth - d} did not go up a level`)
          .toHaveCount(actualDepth - d - 1, { timeout: 15000 });
      }

      // Backed all the way out: not drilled, dropdown still open
      await expect(ComboboxLocators.backButton(page)).not.toBeVisible();
      await expect(dropdown).toBeVisible();
    });
  }

  // Generate 10 rapid key press tests
  for (let iteration = 1; iteration <= 10; iteration++) {
    test(`rapid keys iteration ${iteration}`, async ({ page }) => {
      const keyCount = 20 + Math.floor(Math.random() * 30);
      console.log(`[Rapid ${iteration}] ${keyCount} rapid key presses`);

      await ComboboxActions.open(page);
      await ComboboxActions.search(page, 'the');
      await ComboboxActions.waitForStreamComplete(page, 30000);

      await expectResultCount(page, 'the', 1);

      // Rapid fire keys
      const input = ComboboxLocators.input(page);
      await input.focus();

      for (let i = 0; i < keyCount; i++) {
        const key = Math.random() > 0.5 ? 'ArrowDown' : 'ArrowUp';
        await page.keyboard.press(key);
        // No wait - as fast as possible
      }

      // Up/Down wrap within the list, so after any burst some row is highlighted
      await expect.poll(() => getSelectedIndex(page), {
        message: `no row highlighted after ${keyCount} rapid arrow keys`,
        timeout: 5000,
      }).toBeGreaterThanOrEqual(0);
      console.log(`  After ${keyCount} rapid keys: selected=${await getSelectedIndex(page)}`);
      expect(pageErrors, 'uncaught page errors during rapid keys').toEqual([]);
    });
  }

  // Generate 10 full journey tests (search -> navigate -> select)
  for (let iteration = 1; iteration <= 10; iteration++) {
    test(`full journey iteration ${iteration}`, async ({ page }) => {
      const searchTerm = randomFixtureTerm();
      console.log(`[Journey ${iteration}] Full user journey with "${searchTerm}"`);

      // 1. Open and search
      await ComboboxActions.open(page);
      await ComboboxLocators.input(page).fill(searchTerm);
      await ComboboxActions.waitForStreamComplete(page, 30000);

      const count = await expectResultCount(page, searchTerm, 1);

      // 2. Navigate to random position (at least one press: only a
      // user-navigated highlight counts as a pick for Enter)
      const navCount = 1 + Math.floor(Math.random() * Math.min(count, 10));
      for (let i = 0; i < navCount; i++) {
        await page.keyboard.press('ArrowDown');
      }

      await expect.poll(() => getSelectedIndex(page), {
        message: `no row highlighted after ${navCount} ArrowDown`,
        timeout: 5000,
      }).toBeGreaterThanOrEqual(0);
      console.log(`  Navigated to index ${await getSelectedIndex(page)}`);

      // 3. Enter on the picked row: a leaf commits and closes, a container drills
      await page.keyboard.press('Enter');
      const dropdown = ComboboxLocators.dropdown(page);
      await expect.poll(async () => (await crumbs(page).count()) === 1 || !(await dropdown.isVisible()), {
        message: 'Enter on a highlighted result neither selected it nor drilled in',
        timeout: 15000,
      }).toBe(true);

      if (!(await dropdown.isVisible())) {
        // Selected a leaf
        const value = await page.getByTestId('current-value').textContent();
        console.log(`  Selected leaf: ${value.substring(0, 50)}`);
        await expect(page.getByTestId('current-value')).not.toHaveText('(empty)');
      } else {
        // Drilled into container
        await waitForListing(page, 'drilled container');
        const childCount = await ComboboxLocators.options(page).count();
        console.log(`  Drilled in - ${childCount} children`);

        // Navigate children and select: commits a leaf or drills one deeper
        if (childCount > 0) {
          await page.keyboard.press('ArrowDown');
          await page.keyboard.press('Enter');
          await expect.poll(async () => (await crumbs(page).count()) === 2 || !(await dropdown.isVisible()), {
            message: 'Enter on a highlighted child neither selected it nor drilled in',
            timeout: 15000,
          }).toBe(true);
        }
      }

      // Journey complete - no crash along the way
      expect(pageErrors, 'uncaught page errors during the journey').toEqual([]);
    });
  }

  // ===========================================================================
  // Edge Case Stress Tests
  // ===========================================================================

  test('stress: empty results navigation', async ({ page }) => {
    console.log('Testing navigation with queries likely to return empty results');

    const emptyQueries = ['xyznonexistent123', 'qqqqzzzzwwww', 'notarealterm999'];

    for (const query of emptyQueries) {
      await ComboboxActions.open(page);
      await ComboboxLocators.input(page).fill(query);
      await ComboboxActions.waitForStreamComplete(page, 30000);

      // Try navigation on empty results
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('Enter');

      // Should not crash; Enter (literal commit) or Escape closes the dropdown
      await page.keyboard.press('Escape');
      await expect(ComboboxLocators.dropdown(page), `dropdown still open after "${query}" + Escape`).toBeHidden();
    }
    expect(pageErrors, 'uncaught page errors during empty-results navigation').toEqual([]);
  });

  test('stress: alternating search and navigate', async ({ page }) => {
    console.log('Testing rapid alternation between searching and navigating');

    for (let i = 0; i < 10; i++) {
      const term = SEARCH_TERMS[i % SEARCH_TERMS.length];

      await ComboboxActions.open(page);
      await ComboboxLocators.input(page).fill(term);

      // Don't wait for complete - start navigating immediately
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');

      // Change search
      await ComboboxLocators.input(page).fill(term + 'x');

      // Navigate more
      await page.keyboard.press('ArrowUp');

      // Close
      await page.keyboard.press('Escape');
      await expect(ComboboxLocators.dropdown(page), 'Escape did not close the dropdown').toBeHidden();
    }
    expect(pageErrors, 'uncaught page errors during search/navigate alternation').toEqual([]);
  });

  test('stress: Home and End keys (if supported)', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'the');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    await expectResultCount(page, 'the', 5);

    // Try Home key
    await page.keyboard.press('Home');
    const afterHome = await getSelectedIndex(page);
    console.log(`After Home: index ${afterHome}`);

    // Try End key
    await page.keyboard.press('End');
    const afterEnd = await getSelectedIndex(page);
    console.log(`After End: index ${afterEnd}`);

    // These may or may not be implemented - verify no crash and the list stays open
    expect(pageErrors, 'uncaught page errors after Home/End').toEqual([]);
    await expect(ComboboxLocators.dropdown(page)).toBeVisible();
  });

  test('stress: PageUp and PageDown keys (if supported)', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'the');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    await expectResultCount(page, 'the', 10);

    // Navigate to middle
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press('ArrowDown');
    }

    await expect.poll(() => getSelectedIndex(page), {
      message: 'five ArrowDown presses must highlight a row',
      timeout: 5000,
    }).toBeGreaterThanOrEqual(0);
    const middleIdx = await getSelectedIndex(page);

    // Try PageDown
    await page.keyboard.press('PageDown');
    const afterPageDown = await getSelectedIndex(page);
    console.log(`After PageDown: ${middleIdx} -> ${afterPageDown}`);

    // Try PageUp
    await page.keyboard.press('PageUp');
    const afterPageUp = await getSelectedIndex(page);
    console.log(`After PageUp: ${afterPageDown} -> ${afterPageUp}`);

    // May or may not be implemented - verify no crash and the list stays open
    expect(pageErrors, 'uncaught page errors after PageUp/PageDown').toEqual([]);
    await expect(ComboboxLocators.dropdown(page)).toBeVisible();
  });
});
