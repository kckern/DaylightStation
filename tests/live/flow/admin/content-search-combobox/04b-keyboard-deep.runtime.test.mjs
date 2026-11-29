// tests/live/flow/admin/content-search-combobox/04b-keyboard-deep.runtime.test.mjs
/**
 * Deep keyboard navigation tests for ContentSearchCombobox
 * Tests: Long sequences, wrap-around, container vs leaf behavior, drill-down navigation
 *
 * Navigation model:
 * - ArrowUp/ArrowDown: Move selection within current list
 * - ArrowRight: Drill into container (like Enter on container)
 * - ArrowLeft: Go back one level (like clicking back button)
 * - Enter: Select leaf OR drill into container
 * - Escape: Close dropdown
 */
import { test, expect } from '@playwright/test';
import { ComboboxTestHarness, ComboboxLocators, ComboboxActions } from '#testlib/comboboxTestHarness.mjs';
import { loadDynamicFixtures } from '#fixtures/combobox/dynamicFixtureLoader.mjs';

const TEST_URL = '/admin/test/combobox';

// Load fresh fixtures for each test run
let fixtures;

/**
 * Helper to get the currently highlighted option index.
 * Unified combobox owns the highlight (machine state) and exposes it as
 * data-highlighted — NOT Mantine's data-combobox-selected.
 */
async function getSelectedIndex(page) {
  const options = ComboboxLocators.options(page);
  const count = await options.count();
  for (let i = 0; i < count; i++) {
    const isSelected = await options.nth(i).getAttribute('data-highlighted');
    if (isSelected === 'true') return i;
  }
  return -1; // None selected
}

/**
 * Helper to check if an option is a container. Unified combobox rows expose
 * data-container — svg-sniffing (optionChevron) misreads unified rows, where
 * every row carries a small type-icon svg in its subtitle.
 */
async function isContainer(option) {
  const attr = await option.getAttribute('data-container').catch(() => null);
  return attr === 'true';
}

/**
 * Helper to get option type (container or leaf)
 */
async function getOptionType(option) {
  return await isContainer(option) ? 'container' : 'leaf';
}

/** Index of the first option matching `wantContainer`, or -1. */
async function findOptionIndex(options, wantContainer, limit = Infinity) {
  const count = Math.min(await options.count(), limit);
  for (let i = 0; i < count; i++) {
    if ((await isContainer(options.nth(i))) === wantContainer) return i;
  }
  return -1;
}

// Breadcrumb depth of the open dropdown (0 = not drilled)
const crumbs = (page) => ComboboxLocators.dropdown(page).locator('[data-testid^="combobox-crumb-"]');

/** Wait until the current level's listing has arrived: rows or the empty note. */
async function waitForListing(page, label) {
  await expect.poll(async () =>
    (await ComboboxLocators.options(page).count()) > 0
    || (await ComboboxLocators.emptyState(page).first().isVisible()),
  { message: `${label}: listing never loaded`, timeout: 15000 }).toBe(true);
}

/**
 * Click the first container row of the current results and assert the drill
 * happened (breadcrumb back button) and the children listing loaded.
 */
async function drillIntoFirstContainer(page, term) {
  const container = page.locator('[data-combobox-option][data-container="true"]').first();
  await expect(container, `search "${term}" returned no container to drill into`).toBeVisible({ timeout: 15000 });
  await container.click();
  await expect(ComboboxLocators.backButton(page), 'clicking a container did not drill in').toBeVisible({ timeout: 15000 });
  await waitForListing(page, 'drilled container');
}

/** Poll until a row is keyboard-highlighted; returns its index. */
async function expectHighlighted(page, message) {
  await expect.poll(() => getSelectedIndex(page), { message, timeout: 5000 }).toBeGreaterThanOrEqual(0);
  return getSelectedIndex(page);
}

test.describe('ContentSearchCombobox - Deep Keyboard Navigation', () => {
  let harness;

  test.beforeAll(async () => {
    // Load fresh dynamic fixtures for varied test data
    fixtures = await loadDynamicFixtures();
    console.log(`Loaded ${fixtures.searchTerms.length} search terms, ${fixtures.containers.length} containers, ${fixtures.leaves.length} leaves`);
  });

  test.beforeEach(async ({ page }) => {
    harness = new ComboboxTestHarness(page);
    await harness.setup();
    await page.goto(TEST_URL);
  });

  test.afterEach(async () => {
    const backendCheck = harness.assertNoBackendErrors();
    expect(backendCheck.errors).toEqual([]);
    await harness.teardown();
  });

  // ===========================================================================
  // Long Arrow Key Sequences
  // ===========================================================================

  test('navigate through all results with ArrowDown', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'the'); // Common word for many results
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have multiple results').toBeGreaterThan(3);

    const visitedIndices = [];

    // Navigate through all items
    for (let i = 0; i < count; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
      const selectedIndex = await getSelectedIndex(page);
      visitedIndices.push(selectedIndex);
    }

    // Verify we visited indices 0 through count-1 (or wrapped)
    console.log(`Navigated through ${visitedIndices.length} items: ${visitedIndices.join(' -> ')}`);
    // Every press must land on a row (the old length check was the loop count)
    expect(visitedIndices, 'an ArrowDown left no row highlighted').not.toContain(-1);
  });

  test('navigate through all results with ArrowUp from bottom', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'the');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have multiple results').toBeGreaterThan(3);

    // First, navigate to the last item
    for (let i = 0; i < count; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }

    const visitedIndices = [];

    // Navigate back up through all items
    for (let i = 0; i < count; i++) {
      await ComboboxActions.pressKey(page, 'ArrowUp');
      const selectedIndex = await getSelectedIndex(page);
      visitedIndices.push(selectedIndex);
    }

    console.log(`Navigated up through ${visitedIndices.length} items: ${visitedIndices.join(' -> ')}`);
    // Every press must land on a row (the old length check was the loop count)
    expect(visitedIndices, 'an ArrowUp left no row highlighted').not.toContain(-1);
  });

  test('mixed up/down navigation sequence', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have results').toBeGreaterThan(2);

    // Complex sequence: down, down, up, down, up, up, down, down, down
    const sequence = ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowDown'];
    const positions = [];

    for (const key of sequence) {
      await ComboboxActions.pressKey(page, key);
      const idx = await getSelectedIndex(page);
      positions.push(idx);
    }

    console.log(`Mixed navigation: ${sequence.map((k, i) => `${k.replace('Arrow', '')}→${positions[i]}`).join(', ')}`);

    // Verify we ended up at a valid position
    const finalIndex = positions[positions.length - 1];
    expect(finalIndex).toBeGreaterThanOrEqual(0);
    expect(finalIndex).toBeLessThan(count);
  });

  // ===========================================================================
  // Wrap-Around Behavior
  // ===========================================================================

  test('ArrowDown at last item wraps or stops', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have results').toBeGreaterThan(0);

    // Navigate to last item
    for (let i = 0; i < count; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }

    const lastIndex = await getSelectedIndex(page);

    // Press down one more time
    await ComboboxActions.pressKey(page, 'ArrowDown');
    const afterLastIndex = await getSelectedIndex(page);

    // Either wrapped to 0, stayed at last, or went to some valid index.
    // Validate against the LIVE count — results stream in per-source, so the
    // list may have grown since `count` was captured.
    const liveCount = await options.count();
    const wrapped = afterLastIndex === 0;
    const stayed = afterLastIndex === lastIndex;
    const validIndex = afterLastIndex >= 0 && afterLastIndex < liveCount;

    console.log(`At last item (${lastIndex}), ArrowDown went to ${afterLastIndex} of ${liveCount} - ${wrapped ? 'WRAPPED' : stayed ? 'STAYED' : 'MOVED'}`);
    expect(validIndex, 'Should be at a valid index').toBe(true);
  });

  test('ArrowUp at first item wraps or stops', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have results').toBeGreaterThan(0);

    // Navigate to first item
    await ComboboxActions.pressKey(page, 'ArrowDown');
    const firstIndex = await getSelectedIndex(page);
    expect(firstIndex).toBe(0);

    // Press up
    await ComboboxActions.pressKey(page, 'ArrowUp');
    const beforeFirstIndex = await getSelectedIndex(page);

    // Either wrapped to last or stayed at first or went to -1 (none)
    const wrapped = beforeFirstIndex === count - 1;
    const stayed = beforeFirstIndex === 0;
    const none = beforeFirstIndex === -1;

    console.log(`At first item, ArrowUp went to ${beforeFirstIndex} - ${wrapped ? 'WRAPPED' : stayed ? 'STAYED' : 'NONE'}`);
    expect(wrapped || stayed || none, 'Should wrap, stay, or deselect').toBe(true);
  });

  // ===========================================================================
  // Container vs Leaf Behavior
  // ===========================================================================

  test('identify and log container vs leaf items in results', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have results').toBeGreaterThan(0);

    const itemTypes = [];
    for (let i = 0; i < Math.min(count, 10); i++) {
      const option = options.nth(i);
      const type = await getOptionType(option);
      const title = await ComboboxLocators.optionTitle(option).textContent().catch(() => 'unknown');
      itemTypes.push({ index: i, type, title: title.substring(0, 30) });
    }

    console.log('Item types in results:');
    itemTypes.forEach(({ index, type, title }) => {
      console.log(`  [${index}] ${type.toUpperCase().padEnd(10)} "${title}"`);
    });

    // Log counts
    const containers = itemTypes.filter(i => i.type === 'container').length;
    const leaves = itemTypes.filter(i => i.type === 'leaf').length;
    console.log(`Summary: ${containers} containers, ${leaves} leaves`);
  });

  test('Enter on container drills down and shows children', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have results').toBeGreaterThan(0);

    // Find a container
    let containerIndex = -1;
    for (let i = 0; i < count; i++) {
      const option = options.nth(i);
      if (await isContainer(option)) {
        containerIndex = i;
        break;
      }
    }

    expect(containerIndex, 'search "Office" returned no container to drill into').toBeGreaterThanOrEqual(0);

    // Navigate to container
    for (let i = 0; i <= containerIndex; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }

    const selectedBefore = await getSelectedIndex(page);
    expect(selectedBefore).toBe(containerIndex);

    // Press Enter to drill in
    await ComboboxActions.pressKey(page, 'Enter');

    // Verify we drilled in (back button visible)
    await expect(ComboboxLocators.backButton(page), `Enter on container ${containerIndex} did not drill in`)
      .toBeVisible({ timeout: 15000 });
    console.log(`Drilled into container at index ${containerIndex}`);

    // Verify the children listing is displayed (rows, or the empty-container note)
    await waitForListing(page, 'drilled container');
    console.log(`Container has ${await ComboboxLocators.options(page).count()} children`);
  });

  test('Enter on leaf selects and closes dropdown', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Pilot'); // Episodes are leaves
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have results').toBeGreaterThan(0);

    // Find a leaf
    let leafIndex = -1;
    for (let i = 0; i < count; i++) {
      const option = options.nth(i);
      if (!(await isContainer(option))) {
        leafIndex = i;
        break;
      }
    }

    expect(leafIndex, 'search "Pilot" returned only containers - no leaf to select').toBeGreaterThanOrEqual(0);

    // Navigate to leaf
    for (let i = 0; i <= leafIndex; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }

    // Get value before selection
    const valueBefore = await page.locator('[data-testid="current-value"]').textContent();

    // Press Enter to select
    await ComboboxActions.pressKey(page, 'Enter');

    // Dropdown should close
    const dropdown = ComboboxLocators.dropdown(page);
    await expect(dropdown).not.toBeVisible();

    // Value should be updated
    await expect(page.locator('[data-testid="current-value"]')).not.toHaveText(valueBefore);
    const valueAfter = await page.locator('[data-testid="current-value"]').textContent();
    console.log(`Selected leaf at index ${leafIndex}: "${valueBefore}" -> "${valueAfter}"`);
  });

  // ===========================================================================
  // Navigation After Drilling Into Container
  // ===========================================================================

  test('arrow navigation works within drilled-down children', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have results').toBeGreaterThan(0);

    // Find and click a container to drill in
    await drillIntoFirstContainer(page, 'Office');

    // Now test arrow navigation within children
    const childOptions = ComboboxLocators.options(page);
    await expect.poll(() => childOptions.count(), {
      message: 'drilled container needs at least 2 children for the navigation test',
      timeout: 15000,
    }).toBeGreaterThanOrEqual(2);
    const childCount = await childOptions.count();

    // Navigate down through children. The unified highlight wraps (pac-man),
    // so with a small child list the second ArrowDown may wrap to 0.
    await ComboboxActions.pressKey(page, 'ArrowDown');
    const firstChildIndex = await getSelectedIndex(page);

    await ComboboxActions.pressKey(page, 'ArrowDown');
    const secondChildIndex = await getSelectedIndex(page);

    console.log(`Child navigation: first=${firstChildIndex}, second=${secondChildIndex} (of ${childCount})`);
    expect(secondChildIndex).toBe((firstChildIndex + 1) % childCount);

    // Navigate back up (wrap-aware inverse)
    await ComboboxActions.pressKey(page, 'ArrowUp');
    const backToFirst = await getSelectedIndex(page);
    expect(backToFirst).toBe(firstChildIndex);
  });

  test('Escape after drilling returns to search results', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    // Find and drill into a container
    await drillIntoFirstContainer(page, 'Office');

    // Press Escape
    await ComboboxActions.pressKey(page, 'Escape');

    // Dropdown should close (Escape while editing closes the picker from any level)
    await expect(ComboboxLocators.dropdown(page), 'Escape in a drilled level did not close the dropdown').toBeHidden();
  });

  // ===========================================================================
  // Selection at Different Positions
  // ===========================================================================

  test('select item at middle position', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'the');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have multiple results').toBeGreaterThan(4);

    // Navigate to middle
    const middleIndex = Math.floor(count / 2);
    for (let i = 0; i <= middleIndex; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }

    const selectedIndex = await getSelectedIndex(page);
    expect(selectedIndex).toBe(middleIndex);

    // Get info about selected item
    const selectedOption = options.nth(middleIndex);
    const isLeaf = !(await isContainer(selectedOption));

    if (isLeaf) {
      // Select it
      await ComboboxActions.pressKey(page, 'Enter');

      const dropdown = ComboboxLocators.dropdown(page);
      await expect(dropdown).not.toBeVisible();
      console.log(`Selected leaf at middle position (index ${middleIndex})`);
    } else {
      console.log(`Middle item (index ${middleIndex}) is a container`);
    }
  });

  test('select last item in list', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'the');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have multiple results').toBeGreaterThan(2);

    // Navigate to last
    for (let i = 0; i < count; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }

    const selectedIndex = await expectHighlighted(page, `no row highlighted after ${count} ArrowDown`);
    console.log(`At position ${selectedIndex} of ${count} items`);

    // Check if it's a leaf and select
    const lastOption = options.nth(selectedIndex);
    const isLeaf = !(await isContainer(lastOption));

    if (isLeaf) {
      await ComboboxActions.pressKey(page, 'Enter');

      const dropdown = ComboboxLocators.dropdown(page);
      await expect(dropdown).not.toBeVisible();
      console.log(`Selected last item (leaf at index ${selectedIndex})`);
    } else {
      console.log(`Last item is a container - drilling in`);
      await ComboboxActions.pressKey(page, 'Enter');
      await expect(ComboboxLocators.backButton(page), 'Enter on the last (container) item did not drill in')
        .toBeVisible({ timeout: 15000 });
    }
  });

  // ===========================================================================
  // Edge Cases
  // ===========================================================================

  test('arrow keys with single result', async ({ page }) => {
    await ComboboxActions.open(page);
    // Search for something specific that might return few results
    await ComboboxActions.search(page, 'xyzspecificterm123');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();

    if (count === 0) {
      console.log('No results - arrow keys must be harmless');
      // Arrow keys on an empty list: nothing highlighted, list still open
      await ComboboxActions.pressKey(page, 'ArrowDown');
      await ComboboxActions.pressKey(page, 'ArrowUp');
      expect(await getSelectedIndex(page)).toBe(-1);
      await expect(ComboboxLocators.dropdown(page)).toBeVisible();
    } else if (count === 1) {
      console.log('Single result - testing arrow behavior');

      await ComboboxActions.pressKey(page, 'ArrowDown');
      const idx1 = await getSelectedIndex(page);
      expect(idx1).toBe(0);

      await ComboboxActions.pressKey(page, 'ArrowDown');
      const idx2 = await getSelectedIndex(page);
      // Should stay at 0 or wrap to 0
      expect(idx2).toBe(0);

      await ComboboxActions.pressKey(page, 'ArrowUp');
      const idx3 = await getSelectedIndex(page);
      // Should stay at 0 or go to -1 (none)
      expect(idx3 === 0 || idx3 === -1).toBe(true);
    }
  });

  test('arrow keys while results are loading', async ({ page }) => {
    await ComboboxActions.open(page);

    // Start search but don't wait
    await ComboboxLocators.input(page).fill('Office');

    // Immediately try arrow keys while streaming
    await ComboboxActions.pressKey(page, 'ArrowDown');
    await ComboboxActions.pressKey(page, 'ArrowDown');
    await ComboboxActions.pressKey(page, 'ArrowUp');

    // Now wait for results
    await ComboboxActions.waitForStreamComplete(page, 30000);

    // Should be in a valid state
    const options = ComboboxLocators.options(page);
    const count = await options.count();
    const selectedIndex = await getSelectedIndex(page);

    console.log(`After arrow keys during load: ${count} results, selected=${selectedIndex}`);

    // Should not crash, selection should be valid
    expect(selectedIndex).toBeGreaterThanOrEqual(-1);
    expect(selectedIndex).toBeLessThan(count);
  });

  test('rapid arrow key presses', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'the');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'Should have results').toBeGreaterThan(5);

    // Rapid fire arrow keys (no wait between)
    const input = ComboboxLocators.input(page);
    await input.focus();

    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('ArrowDown');
    }

    const selectedIndex = await expectHighlighted(page, 'no row highlighted after 10 rapid ArrowDowns');
    console.log(`After 10 rapid ArrowDowns: selected index = ${selectedIndex}`);

    // Should be at a valid position
    expect(selectedIndex).toBeGreaterThanOrEqual(0);
    expect(selectedIndex).toBeLessThan(count);
  });

  // ===========================================================================
  // Full Keyboard Flow Scenarios
  // ===========================================================================

  test('full keyboard flow: search, navigate, select leaf', async ({ page }) => {
    await ComboboxActions.open(page);

    // Type search - use common term for reliable results
    await ComboboxLocators.input(page).fill('the');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'search "the" returned no results').toBeGreaterThan(0);

    // Navigate down to the first leaf
    const leafIndex = await findOptionIndex(options, false);
    expect(leafIndex, 'search "the" returned only containers - no leaf to select').toBeGreaterThanOrEqual(0);
    for (let i = 0; i <= leafIndex; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }
    expect(await getSelectedIndex(page)).toBe(leafIndex);

    // Select it
    await ComboboxActions.pressKey(page, 'Enter');

    // Verify selection
    await expect(ComboboxLocators.dropdown(page)).not.toBeVisible();
    await expect(page.locator('[data-testid="current-value"]')).not.toHaveText('(empty)');
    const value = await page.locator('[data-testid="current-value"]').textContent();
    console.log(`Full keyboard flow completed. Selected: ${value}`);
  });

  test('full keyboard flow: search, drill into container, navigate children, select', async ({ page }) => {
    await ComboboxActions.open(page);

    // Type search - use common term for reliable results
    await ComboboxLocators.input(page).fill('the');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'search "the" returned no results').toBeGreaterThan(0);

    // Find and drill into a container with the keyboard
    const containerIndex = await findOptionIndex(options, true);
    expect(containerIndex, 'search "the" returned no container to drill into').toBeGreaterThanOrEqual(0);
    for (let i = 0; i <= containerIndex; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }
    await ComboboxActions.pressKey(page, 'Enter');
    await expect(ComboboxLocators.backButton(page), `Enter on container ${containerIndex} did not drill in`)
      .toBeVisible({ timeout: 15000 });
    console.log(`Drilled into container at index ${containerIndex}`);
    await waitForListing(page, 'drilled container');

    // Navigate within children
    const childOptions = ComboboxLocators.options(page);
    const childCount = await childOptions.count();
    console.log(`Container has ${childCount} children`);

    if (childCount > 0) {
      // Navigate to second child if available
      await ComboboxActions.pressKey(page, 'ArrowDown');
      if (childCount > 1) {
        await ComboboxActions.pressKey(page, 'ArrowDown');
      }

      const childIdx = await expectHighlighted(page, 'no child row highlighted after ArrowDown');
      const childOption = childOptions.nth(childIdx);

      // Check if child is leaf or container
      if (!(await isContainer(childOption))) {
        // Select it
        await ComboboxActions.pressKey(page, 'Enter');

        await expect(ComboboxLocators.dropdown(page)).not.toBeVisible();
        const value = await page.locator('[data-testid="current-value"]').textContent();
        console.log(`Selected child at index ${childIdx}: ${value}`);
      } else {
        console.log(`Child at index ${childIdx} is also a container`);
      }
    }
  });

  // ===========================================================================
  // ArrowLeft / ArrowRight Navigation (Drill Down / Back Up)
  // ===========================================================================

  test('ArrowRight drills into highlighted container', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'search "Office" returned no results').toBeGreaterThan(0);

    // Find a container
    const containerIndex = await findOptionIndex(options, true, 10);
    expect(containerIndex, 'no container among the first 10 "Office" results').toBeGreaterThanOrEqual(0);

    // Navigate to container
    for (let i = 0; i <= containerIndex; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }

    console.log(`At container index ${containerIndex}, pressing ArrowRight to drill in`);

    // Press ArrowRight to drill in
    await ComboboxActions.pressKey(page, 'ArrowRight');

    // Check we drilled in
    await expect(ComboboxLocators.backButton(page), 'ArrowRight on a highlighted container did not drill in')
      .toBeVisible({ timeout: 15000 });
    await waitForListing(page, 'drilled container');
    console.log(`Container has ${await ComboboxLocators.options(page).count()} children`);
  });

  test('ArrowLeft goes back one level', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'search "Office" returned no results').toBeGreaterThan(0);

    // First, drill into a container using click
    await drillIntoFirstContainer(page, 'Office');

    console.log('Drilled in, now pressing ArrowLeft to go back');

    // Press ArrowLeft to go back: one level deep, that is the search results
    await ComboboxActions.pressKey(page, 'ArrowLeft');

    await expect(ComboboxLocators.backButton(page), 'ArrowLeft did not leave the drilled level').not.toBeVisible();
    await expect(ComboboxLocators.dropdown(page)).toBeVisible();
  });

  test('multiple ArrowLeft goes back to root', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'search "Office" returned no results').toBeGreaterThan(0);

    // Drill in multiple levels (the first is required)
    await drillIntoFirstContainer(page, 'Office');
    let drillDepth = 1;
    console.log(`Drilled to level ${drillDepth}`);
    while (drillDepth < 3) {
      const next = page.locator('[data-combobox-option][data-container="true"]').first();
      if (await next.count() === 0) break; // only leaves at this level
      await next.click();
      await expect(crumbs(page), `drilling to level ${drillDepth + 1} did not extend the breadcrumbs`)
        .toHaveCount(drillDepth + 1, { timeout: 15000 });
      drillDepth++;
      console.log(`Drilled to level ${drillDepth}`);
      await waitForListing(page, `level ${drillDepth}`);
    }

    console.log(`Reached depth ${drillDepth}, now going back with ArrowLeft`);

    // Press ArrowLeft multiple times to return to root (one extra press at the
    // root just moves the caret in the search text)
    for (let i = 0; i < drillDepth + 1; i++) {
      await ComboboxActions.pressKey(page, 'ArrowLeft');
      await expect(crumbs(page)).toHaveCount(Math.max(drillDepth - i - 1, 0), { timeout: 15000 });
    }

    await expect(ComboboxLocators.backButton(page), 'still drilled after backing out of every level').not.toBeVisible();
    await expect(ComboboxLocators.dropdown(page)).toBeVisible();
  });

  test('ArrowRight on leaf does nothing or selects', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Pilot');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    expect(count, 'search "Pilot" returned no results').toBeGreaterThan(0);

    // Find a leaf
    const leafIndex = await findOptionIndex(options, false, 10);
    expect(leafIndex, 'no leaf among the first 10 "Pilot" results').toBeGreaterThanOrEqual(0);

    // Navigate to leaf
    for (let i = 0; i <= leafIndex; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }

    const selectedBefore = await getSelectedIndex(page);
    console.log(`At leaf index ${leafIndex}, pressing ArrowRight`);

    // Press ArrowRight on leaf
    await ComboboxActions.pressKey(page, 'ArrowRight');
    // deliberate: negative check — give a wrong drill/selection time to land
    await page.waitForTimeout(300);

    // Should either do nothing or select the leaf
    const dropdown = ComboboxLocators.dropdown(page);
    const isOpen = await dropdown.isVisible().catch(() => false);

    if (isOpen) {
      const selectedAfter = await getSelectedIndex(page);
      console.log(`ArrowRight on leaf: dropdown still open, selection: ${selectedBefore} -> ${selectedAfter}`);
      // "Nothing": not drilled, highlight unchanged
      await expect(ComboboxLocators.backButton(page), 'ArrowRight on a leaf drilled in').not.toBeVisible();
      expect(selectedAfter, 'ArrowRight on a leaf moved the highlight').toBe(selectedBefore);
    } else {
      console.log('ArrowRight on leaf selected and closed dropdown');
      await expect(page.locator('[data-testid="current-value"]')).not.toHaveText('(empty)');
    }
  });

  // ===========================================================================
  // Scroll/Infinite Scroll Behavior
  // ===========================================================================

  test('scrolls to keep selected item visible', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'the'); // Get many results
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    await expect.poll(() => options.count(), {
      message: 'search "the" needs at least 10 results to test scrolling',
      timeout: 30000,
    }).toBeGreaterThanOrEqual(10);
    const count = await options.count();

    // Navigate far down the list
    const targetIndex = Math.min(20, count - 1);
    for (let i = 0; i <= targetIndex; i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
    }

    // The highlighted item must be scrolled into the dropdown's viewport.
    // (isVisible() is true for any rendered row, scrolled away or not.)
    expect(await getSelectedIndex(page)).toBe(targetIndex);
    const selectedOption = options.nth(targetIndex);
    await expect(selectedOption, 'Selected item should be scrolled into view').toBeInViewport();
  });

  test('navigate to bottom and back to top', async ({ page }) => {
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'the');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    await expect.poll(() => options.count(), {
      message: 'search "the" needs at least 5 results',
      timeout: 30000,
    }).toBeGreaterThanOrEqual(5);
    const count = await options.count();

    // Go to bottom
    console.log(`Navigating to bottom (${count} items)...`);
    for (let i = 0; i < count; i++) {
      await page.keyboard.press('ArrowDown');
    }

    const bottomIndex = await expectHighlighted(page, 'no row highlighted at the bottom');
    console.log(`At bottom: index ${bottomIndex}`);

    // Go back to top
    console.log('Navigating back to top...');
    for (let i = 0; i < count; i++) {
      await page.keyboard.press('ArrowUp');
    }

    // Should be at a valid position (wrap behavior varies), never "none"
    const topIndex = await expectHighlighted(page, 'no row highlighted after navigating back to the top');
    console.log(`At top: index ${topIndex}`);
    expect(topIndex).toBeLessThan(await options.count());
  });

  // ===========================================================================
  // Dynamic Fixture Navigation
  // ===========================================================================

  test('navigate with dynamically loaded search terms', async ({ page }) => {
    expect(fixtures?.searchTerms?.length,
      'loadDynamicFixtures found no search terms (searching "the" in plex/files/immich returned no titles)').toBeGreaterThan(0);

    // Use a random search term from fixtures
    const searchTerm = fixtures.searchTerms[Math.floor(Math.random() * fixtures.searchTerms.length)];
    console.log(`Testing navigation with dynamic search term: "${searchTerm}"`);

    await ComboboxActions.open(page);
    await ComboboxActions.search(page, searchTerm);
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    const count = await options.count();
    console.log(`Search returned ${count} results`);
    // Fixture terms are words from real titles: the search must find them
    expect(count, `search for fixture term "${searchTerm}" returned no results`).toBeGreaterThan(0);

    // Navigate through first few items
    for (let i = 0; i < Math.min(count, 5); i++) {
      await ComboboxActions.pressKey(page, 'ArrowDown');
      const idx = await expectHighlighted(page, `no row highlighted after ArrowDown ${i + 1}`);
      const option = options.nth(idx);
      const type = await getOptionType(option);
      const title = await ComboboxLocators.optionTitle(option).textContent().catch(() => '?');
      console.log(`  [${idx}] ${type}: ${title.substring(0, 40)}`);
    }
  });

  test('drill into dynamically discovered container', async ({ page }) => {
    expect(fixtures?.containers?.length,
      'loadDynamicFixtures found no plex containers (searches office/christmas/star)').toBeGreaterThan(0);

    // Use a container from fixtures
    const container = fixtures.containers[Math.floor(Math.random() * fixtures.containers.length)];
    console.log(`Testing drill-in with container: "${container.title}" (${container.id})`);

    // Navigate to this container via URL
    await page.goto(`${TEST_URL}?value=${encodeURIComponent(container.id)}`);

    await ComboboxActions.open(page);

    // Siblings load after open; the committed container must be among them
    const options = ComboboxLocators.options(page);
    await expect.poll(() => options.count(), {
      message: `opening with ${container.id} loaded no sibling items`,
      timeout: 15000,
    }).toBeGreaterThan(0);
    const count = await options.count();
    console.log(`Container context shows ${count} items`);

    // Try keyboard navigation
    await ComboboxActions.pressKey(page, 'ArrowDown');
    await ComboboxActions.pressKey(page, 'ArrowDown');
    const idx = await expectHighlighted(page, 'no row highlighted after 2 ArrowDowns');
    console.log(`Selected index after 2 ArrowDowns: ${idx}`);
  });
});
