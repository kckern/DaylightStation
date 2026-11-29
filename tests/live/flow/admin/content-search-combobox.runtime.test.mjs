// @ts-check
import { test, expect } from '@playwright/test';

/**
 * Runtime tests for ContentSearchCombobox in Admin UI
 * Tests search, browse, and sibling loading functionality
 *
 * The ContentSearchCombobox is inline in item rows - click the content display to open dropdown.
 */

const LIST_URL = '/admin/content/lists/programs/morning-program';

// Content result rows in the open dropdown. The freeform "Use as raw value"
// row is a Combobox.Option too, but not a content result.
const OPTION_SELECTOR = '.mantine-Combobox-option:not([data-testid="freeform-commit-option"])';

/** Open the list page and return the first row's content display (asserted visible). */
async function openListAndFindDisplay(page) {
  await page.goto(LIST_URL);
  await page.waitForLoadState('networkidle');
  // The ContentSearchCombobox shows a content-display div when not editing
  const contentDisplay = page.locator('.item-row .col-input .content-display').first();
  await expect(
    contentDisplay,
    `No item row with a content display rendered on ${LIST_URL} (list missing or empty?)`
  ).toBeVisible({ timeout: 15000 });
  return contentDisplay;
}

/** The combobox text input of the row being edited (only that row mounts it). */
function editingInput(page) {
  return page.locator('.item-row .col-input').getByRole('textbox', { name: 'Search content...' });
}

test.describe('ContentSearchCombobox', () => {
  test('existing item shows siblings on dropdown open', async ({ page }) => {
    const contentDisplay = await openListAndFindDisplay(page);
    await page.screenshot({ path: 'test-results/admin-page-state.png' });

    // Click on the content display to open the combobox dropdown
    await contentDisplay.click();

    const dropdown = page.locator('.mantine-Combobox-dropdown');
    await expect(dropdown, 'Combobox dropdown did not open after clicking the content display').toBeVisible({ timeout: 5000 });

    // Siblings load asynchronously after open
    const options = dropdown.locator(OPTION_SELECTOR);
    await expect.poll(() => options.count(), {
      message: 'Dropdown opened but no sibling items loaded',
      timeout: 15000,
    }).toBeGreaterThan(0);

    await page.screenshot({ path: 'test-results/dropdown-siblings.png' });
  });

  test('search returns results from local adapters', async ({ page }) => {
    const contentDisplay = await openListAndFindDisplay(page);
    await contentDisplay.click();

    // The search input appears when editing
    const searchInput = editingInput(page);
    await expect(searchInput, 'Combobox search input did not appear after clicking the content display').toBeVisible({ timeout: 5000 });

    await searchInput.fill('Good Morning');

    const dropdown = page.locator('.mantine-Combobox-dropdown');
    await expect(dropdown).toBeVisible({ timeout: 5000 });
    // Results arrive after the debounce + streamed search
    await expect.poll(() => dropdown.locator(OPTION_SELECTOR).count(), {
      message: 'Search "Good Morning" returned no results',
      timeout: 30000,
    }).toBeGreaterThan(0);
    await page.screenshot({ path: 'test-results/search-results.png' });
  });

  test('clicking container drills into it', async ({ page }) => {
    const contentDisplay = await openListAndFindDisplay(page);
    await contentDisplay.click();

    const searchInput = editingInput(page);
    await expect(searchInput, 'Combobox search input did not appear after clicking the content display').toBeVisible({ timeout: 5000 });

    // Search for a show (container)
    await searchInput.fill('Office');

    const dropdown = page.locator('.mantine-Combobox-dropdown');
    await expect(dropdown).toBeVisible({ timeout: 5000 });

    // A container row (selectContainers mode) carries a "Browse into …" drill button
    const chevronButton = dropdown.locator('[data-testid^="browse-into-"]').first();
    await expect(
      chevronButton,
      'Search "Office" returned no container with a drill-down button'
    ).toBeVisible({ timeout: 30000 });
    await chevronButton.click();

    // After drilling down: breadcrumb Back button and the container's children
    await expect(dropdown.getByRole('button', { name: 'Back' }), 'Drill-in did not enter browse mode').toBeVisible({ timeout: 10000 });
    await expect.poll(() => dropdown.locator(OPTION_SELECTOR).count(), {
      message: 'Drilled-into container shows no children',
      timeout: 15000,
    }).toBeGreaterThan(0);
    await page.screenshot({ path: 'test-results/container-drilldown.png' });
  });

  test('clicking leaf item selects it', async ({ page }) => {
    // Selecting an option autosaves the row. This list is live household
    // data, so writes are intercepted (answered 200) instead of reaching the
    // backend; the GET reads stay real.
    await page.route('**/api/v1/admin/content/lists/**', (route) => {
      if (route.request().method() === 'GET') return route.continue();
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });

    const contentDisplay = await openListAndFindDisplay(page);
    await contentDisplay.click();

    const searchInput = editingInput(page);
    await expect(searchInput, 'Combobox search input did not appear after clicking the content display').toBeVisible({ timeout: 5000 });

    // Search for a track (leaf item)
    await searchInput.fill('intro');

    const dropdown = page.locator('.mantine-Combobox-dropdown');
    await expect(dropdown).toBeVisible({ timeout: 5000 });

    const firstOption = dropdown.locator(OPTION_SELECTOR).first();
    await expect(firstOption, 'Search "intro" returned no results to select').toBeVisible({ timeout: 30000 });
    await firstOption.click();

    // After selection, dropdown should close
    await expect(dropdown, 'Dropdown did not close after selecting an option').toBeHidden({ timeout: 5000 });
    await page.screenshot({ path: 'test-results/after-selection.png' });
  });
});
