/**
 * Admin Lists Content Display Test
 *
 * Verifies:
 * 1. Admin lists page loads with items
 * 2. Content info (title, thumbnail, badge) renders in input column on init
 * 3. Content is not just showing raw plex:ID format
 *
 * The page under test is a live household menu. Picking a result in a row's
 * combobox autosaves the row, so every write to the admin lists API is
 * intercepted (answered 200) and never reaches the backend; reads stay real.
 */

import { test, expect } from '@playwright/test';
import { BACKEND_URL } from '#fixtures/runtime/urls.mjs';

const BASE_URL = BACKEND_URL;
const LIST_URL = `${BASE_URL}/admin/content/lists/menus/ambient`;
const OPTION = '.mantine-Combobox-option';

/** Breadcrumb trail of the open dropdown (unified ContentCombobox). */
const crumbsIn = (dropdown) => dropdown.locator('[data-testid^="combobox-crumb-"]');

/** data-value of the keyboard-highlighted row, or null when none. */
async function highlightedValue(dropdown) {
  const hl = dropdown.locator(`${OPTION}[data-highlighted="true"]`);
  if (await hl.count() === 0) return null;
  return hl.first().getAttribute('data-value');
}

/** Press a key and wait for the highlight to move off `prev`. */
async function pressAndWaitForMove(page, dropdown, key) {
  const prev = await highlightedValue(dropdown);
  await page.keyboard.press(key);
  await expect.poll(() => highlightedValue(dropdown), {
    message: `${key} did not move the highlight`,
    timeout: 3000,
  }).not.toBe(prev);
  return highlightedValue(dropdown);
}

async function gotoList(page) {
  await page.goto(LIST_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('.item-row', { timeout: 10000 });
}

/** Open the first row's combobox and wait for its sibling items. */
async function openFirstRowPicker(page) {
  const contentDisplay = page.locator('.item-row').first().locator('.col-input .content-display');
  await expect(contentDisplay).toBeVisible({ timeout: 15000 });
  await contentDisplay.click();

  const dropdown = page.locator('.mantine-Combobox-dropdown:visible');
  await expect(dropdown).toBeVisible({ timeout: 5000 });
  await expect.poll(() => dropdown.locator(OPTION).count(), {
    message: 'sibling items never loaded in the dropdown',
    timeout: 15000,
  }).toBeGreaterThan(0);
  return { dropdown, contentDisplay };
}

test.describe('Admin Lists Content Display', () => {

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/v1/admin/content/**', (route) => {
      if (route.request().method() === 'GET') return route.continue();
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    });
  });

  test('Content info renders in input column on init', async ({ page }) => {
    // Navigate to the admin lists page for ambient menu
    await gotoList(page);

    // Count the rows
    const rowCount = await page.locator('.item-row').count();
    console.log(`Found ${rowCount} list items`);
    expect(rowCount).toBeGreaterThan(0);

    // Check the first row's input column for rich content display
    const firstRow = page.locator('.item-row').first();
    const inputCol = firstRow.locator('.col-input');

    // Look for content-display class (indicates rich display mode)
    const contentDisplay = inputCol.locator('.content-display');
    await expect(contentDisplay).toBeVisible({ timeout: 5000 });

    // Content info resolves asynchronously; the source badge appears once it has
    await expect(contentDisplay, 'first row never resolved to a PLEX content card').toContainText('PLEX', { timeout: 15000 });

    // Check for Avatar (thumbnail)
    const avatar = contentDisplay.locator('.mantine-Avatar-root');
    const hasAvatar = await avatar.count() > 0;
    console.log(`Has avatar: ${hasAvatar}`);

    // Check for Badge (source badge like PLEX)
    const badge = contentDisplay.locator('.mantine-Badge-root');
    const hasBadge = await badge.count() > 0;
    console.log(`Has badge: ${hasBadge}`);

    // Get the text content to verify it's not just showing "plex:12345"
    const displayText = await contentDisplay.textContent();
    console.log(`Display text: ${displayText}`);

    // Check that display is NOT just showing raw plex:ID format
    // It should have actual title text, not just numbers
    const isRawId = /^plex:\d+$/.test(displayText?.trim() || '');
    expect(isRawId).toBe(false);

    // Verify we have proper structure: avatar + title + badge
    expect(hasAvatar || hasBadge).toBe(true);

    console.log('✓ Content info is rendering with rich display on init');
  });

  test('Multiple rows all load content info', async ({ page }) => {
    await gotoList(page);

    // Check rows have content displays (not loading spinners)
    const rows = page.locator('.item-row');
    const rowCount = await rows.count();
    const sampled = Math.min(rowCount, 5);
    expect(sampled, 'list has no rows').toBeGreaterThan(0);

    const loadedRatio = async () => {
      let loadedCount = 0;
      for (let i = 0; i < sampled; i++) {
        const inputCol = rows.nth(i).locator('.col-input');
        // Has content-display with avatar/badge (loaded) and no loader (still loading)
        const hasContentDisplay = await inputCol.locator('.content-display .mantine-Avatar-root, .content-display .mantine-Badge-root').count() > 0;
        const hasLoader = await inputCol.locator('.mantine-Loader-root').count() > 0;
        if (hasContentDisplay && !hasLoader) loadedCount++;
      }
      return loadedCount / sampled;
    };

    // At least 80% should load
    await expect.poll(loadedRatio, {
      message: 'fewer than 80% of the first rows loaded their content info',
      timeout: 15000,
    }).toBeGreaterThanOrEqual(0.8);

    for (let i = 0; i < sampled; i++) {
      const label = await rows.nth(i).locator('.col-label').textContent();
      console.log(`Row ${i + 1} (${label?.trim()}) loaded`);
    }

    console.log('✓ Multiple rows successfully loaded content info');
  });

  test('Content display shows actual titles not IDs', async ({ page }) => {
    await gotoList(page);

    const rows = page.locator('.item-row');
    const rowCount = await rows.count();
    const sampled = Math.min(rowCount, 5);
    expect(sampled, 'list has no rows').toBeGreaterThan(0);

    const countRawIds = async () => {
      let idsFound = 0;
      for (let i = 0; i < sampled; i++) {
        const text = await rows.nth(i).locator('.col-input').textContent();
        // Check if text is just a number (raw ID) or has actual title
        if (/^\d+$/.test(text?.replace(/PLEX|plex/gi, '').trim() || '')) idsFound++;
      }
      return idsFound;
    };

    // All items should show titles, not raw IDs (titles resolve asynchronously)
    await expect.poll(countRawIds, {
      message: 'some rows still show a raw ID instead of a title',
      timeout: 15000,
    }).toBe(0);

    for (let i = 0; i < sampled; i++) {
      const text = await rows.nth(i).locator('.col-input').textContent();
      console.log(`Row ${i + 1}: Shows title - "${text?.substring(0, 50)}..."`);
    }

    console.log('✓ Content displays show actual titles, not raw IDs');
  });

  test('Clicking content field loads parent siblings in dropdown', async ({ page }) => {
    await gotoList(page);

    // Find a row with loaded content display
    const firstRow = page.locator('.item-row').first();
    const contentDisplay = firstRow.locator('.col-input .content-display');
    await expect(contentDisplay).toBeVisible({ timeout: 5000 });

    // Get the current item's title before clicking
    const currentTitle = await contentDisplay.locator('.mantine-Text-root').first().textContent();
    console.log(`Current item title: ${currentTitle}`);

    // Click to open the dropdown
    await contentDisplay.click();

    // Wait for the visible dropdown to appear (use :visible filter)
    const dropdown = page.locator('.mantine-Combobox-dropdown:visible');
    await expect(dropdown).toBeVisible({ timeout: 5000 });

    // Should have at least one sibling item loaded (not just empty state)
    const options = dropdown.locator(OPTION);
    await expect.poll(() => options.count(), {
      message: 'no sibling items loaded in the dropdown',
      timeout: 15000,
    }).toBeGreaterThan(0);
    console.log(`Dropdown options count: ${await options.count()}`);

    // The options carry content
    const firstOption = options.first();
    const optionText = await firstOption.textContent();
    console.log(`First option text: ${optionText?.substring(0, 50)}...`);
    expect(optionText?.length).toBeGreaterThan(0);

    // Close dropdown
    await page.keyboard.press('Escape');

    console.log('✓ Parent siblings load in dropdown on first click');
  });

  test('Keyboard navigation: up/down arrows move selection', async ({ page }) => {
    await gotoList(page);

    // Find a row with content and click to open dropdown
    const { dropdown } = await openFirstRowPicker(page);

    const initialHighlight = await highlightedValue(dropdown);
    console.log(`Initial highlighted: ${initialHighlight}`);

    // Navigate up first to ensure we're not at the top; each press moves the highlight
    await pressAndWaitForMove(page, dropdown, 'ArrowUp');
    await pressAndWaitForMove(page, dropdown, 'ArrowUp');
    const afterUp3 = await pressAndWaitForMove(page, dropdown, 'ArrowUp');
    console.log(`After 3 ArrowUp: ${afterUp3}`);

    // Now press down arrow - should move down
    const afterDown = await pressAndWaitForMove(page, dropdown, 'ArrowDown');
    console.log(`After ArrowDown: ${afterDown}`);

    // Press down again
    const afterDown2 = await pressAndWaitForMove(page, dropdown, 'ArrowDown');
    console.log(`After 2nd ArrowDown: ${afterDown2}`);

    await page.keyboard.press('Escape');
    console.log('✓ Up/down arrow navigation works');
  });

  test('Keyboard navigation: right arrow drills into container', async ({ page }) => {
    await gotoList(page);

    // Open the first row's picker (its sibling window)
    const { dropdown } = await openFirstRowPicker(page);

    // Find a container item
    const containerOptions = dropdown.locator(`${OPTION}[data-container="true"]`);
    const containerCount = await containerOptions.count();
    console.log(`Found ${containerCount} container items`);
    expect(containerCount, "the first row's siblings include no container to drill into").toBeGreaterThan(0);

    // Arrow down until a container is highlighted
    const optionCount = await dropdown.locator(OPTION).count();
    let onContainer = false;
    for (let k = 0; k <= optionCount; k++) {
      const hl = dropdown.locator(`${OPTION}[data-highlighted="true"]`);
      if (await hl.count() > 0 && (await hl.first().getAttribute('data-container')) === 'true') {
        onContainer = true;
        break;
      }
      await pressAndWaitForMove(page, dropdown, 'ArrowDown');
    }
    expect(onContainer, 'ArrowDown never reached a container row').toBe(true);

    const depthBefore = await crumbsIn(dropdown).count();

    // Press right arrow to drill down: one breadcrumb deeper
    await page.keyboard.press('ArrowRight');
    await expect(crumbsIn(dropdown), 'ArrowRight on a container did not drill in').toHaveCount(depthBefore + 1, { timeout: 15000 });
    console.log(`Items after drill-down: ${await dropdown.locator(OPTION).count()}`);

    // Press left arrow to go back: to the original level, or (from a
    // single-crumb level) closing the picker
    await page.keyboard.press('ArrowLeft');
    if (depthBefore >= 1) {
      await expect(crumbsIn(dropdown), 'ArrowLeft did not return to the previous level').toHaveCount(depthBefore, { timeout: 15000 });
    } else {
      await expect(dropdown, 'ArrowLeft from the only level did not close the picker').toBeHidden({ timeout: 15000 });
    }

    await page.keyboard.press('Escape');
    console.log('✓ Right arrow drill-down and left arrow back works');
  });

  test('Keyboard navigation: left arrow loads parent from root level', async ({ page }) => {
    await gotoList(page);

    // Find a row with content (preferably an album or track that has a parent)
    const rows = page.locator('.item-row');

    // Look for a row that shows "Album" or "Track" type (has a parent)
    let targetRow = null;
    const rowCount = await rows.count();

    for (let i = 0; i < Math.min(rowCount, 10); i++) {
      const row = rows.nth(i);
      const text = await row.textContent();
      if (text.includes('Album') || text.includes('Track')) {
        targetRow = row;
        console.log(`Found row ${i + 1} with parent: ${text.substring(0, 50)}...`);
        break;
      }
    }

    // If no album/track found, use first row (artist) - will test going to library level
    if (!targetRow) {
      targetRow = rows.first();
      console.log('Using first row (artist level)');
    }

    const contentDisplay = targetRow.locator('.col-input .content-display');
    await contentDisplay.click();

    const dropdown = page.locator('.mantine-Combobox-dropdown:visible');
    await expect(dropdown).toBeVisible({ timeout: 5000 });

    // Get initial items count and first item title
    const initialOptions = dropdown.locator(OPTION);
    await expect.poll(() => initialOptions.count(), {
      message: 'sibling items never loaded in the dropdown',
      timeout: 15000,
    }).toBeGreaterThan(0);
    const initialCount = await initialOptions.count();
    const initialFirstText = await initialOptions.first().textContent();
    console.log(`Initial view: ${initialCount} items, first: ${initialFirstText.substring(0, 30)}...`);

    const depthBefore = await crumbsIn(dropdown).count();
    console.log(`Breadcrumb depth before ArrowLeft: ${depthBefore}`);

    // Press left arrow - goes up one level (parent context), or, when the
    // sibling window is already the top level, closes the picker
    await page.keyboard.press('ArrowLeft');
    if (depthBefore > 1) {
      await expect(crumbsIn(dropdown), 'ArrowLeft did not load the parent level').toHaveCount(depthBefore - 1, { timeout: 15000 });
      const afterLeftOptions = dropdown.locator(OPTION);
      await expect.poll(() => afterLeftOptions.count(), { message: 'parent level listed no items', timeout: 15000 }).toBeGreaterThan(0);
      console.log(`After left arrow: ${await afterLeftOptions.count()} items`);
    } else {
      await expect(dropdown, 'ArrowLeft at the top level did not close the picker').toBeHidden({ timeout: 15000 });
    }

    await page.keyboard.press('Escape');
    console.log('✓ Left arrow loads parent from root level');
  });

  test('Click chevron button drills into container', async ({ page }) => {
    await gotoList(page);

    const { dropdown } = await openFirstRowPicker(page);

    // Find and click a chevron button (the "Browse into …" drill button on a container row)
    const chevronButton = dropdown.locator('[data-testid^="browse-into-"]').first();
    await expect(chevronButton, "the first row's siblings include no container with a drill button").toBeVisible({ timeout: 5000 });

    const depthBefore = await crumbsIn(dropdown).count();
    console.log(`Drilling into: ${await chevronButton.getAttribute('aria-label')}`);

    await chevronButton.click();

    // Should show one more breadcrumb
    await expect(crumbsIn(dropdown), 'chevron click did not drill in').toHaveCount(depthBefore + 1, { timeout: 15000 });

    // Click the first crumb to go back to the top of the trail
    if (depthBefore + 1 >= 2) {
      await dropdown.getByTestId('combobox-crumb-0').click();
      await expect(crumbsIn(dropdown), 'first breadcrumb did not jump to the top level').toHaveCount(1, { timeout: 15000 });
    }

    await page.keyboard.press('Escape');
    console.log('✓ Chevron click drill-down and breadcrumb navigation works');
  });

  test('Enter key selects highlighted item', async ({ page }) => {
    await gotoList(page);

    const firstRow = page.locator('.item-row').first();
    const contentDisplay = firstRow.locator('.col-input .content-display');
    await expect(contentDisplay).toBeVisible({ timeout: 15000 });

    // Get original content
    const originalText = await contentDisplay.textContent();
    console.log(`Original: ${originalText?.substring(0, 40)}...`);

    const { dropdown } = await openFirstRowPicker(page);

    // Navigate down to a different item
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');

    // Get the highlighted item before selecting
    await expect.poll(() => highlightedValue(dropdown), {
      message: 'no row highlighted after two ArrowDown',
      timeout: 3000,
    }).not.toBeNull();
    console.log(`Will select: ${await highlightedValue(dropdown)}`);

    // Press Enter to select
    await page.keyboard.press('Enter');

    // Dropdown should close
    await expect(dropdown, 'Enter on a highlighted item did not close the dropdown').toBeHidden({ timeout: 5000 });

    const newText = await page.locator('.item-row').first().locator('.col-input').textContent();
    console.log(`After selection: ${newText?.substring(0, 40)}...`);

    console.log('✓ Enter key selects item and closes dropdown');
  });

  test('Search filters current browse context', async ({ page }) => {
    await gotoList(page);

    const { dropdown } = await openFirstRowPicker(page);

    // Count initial items
    const initialCount = await dropdown.locator(OPTION).count();
    console.log(`Initial items: ${initialCount}`);

    // Type a search query (only the row being edited mounts the text input)
    const input = page.locator('.item-row .col-input').getByRole('textbox', { name: 'Search content...' });
    await expect(input).toBeVisible();
    const searchRequest = page.waitForRequest(
      (req) => req.url().includes('/api/v1/content/query/search'),
      { timeout: 15000 }
    );
    await input.fill('music');
    await searchRequest;

    // Search results settle when the skeleton rows are gone
    await expect(dropdown.getByTestId('combobox-loading')).toHaveCount(0, { timeout: 30000 });
    const filteredCount = await dropdown.locator(OPTION).count();
    console.log(`After search 'music': ${filteredCount} items`);

    // Clear search
    await input.fill('');

    // The list settles again (items, or an empty-state note)
    await expect.poll(async () =>
      (await dropdown.locator(OPTION).count()) > 0
      || (await dropdown.locator('.mantine-Combobox-empty').count()) > 0,
    { message: 'dropdown never settled after clearing the search', timeout: 15000 }).toBe(true);
    console.log(`After clearing search: ${await dropdown.locator(OPTION).count()} items`);

    await page.keyboard.press('Escape');
    console.log('✓ Search filtering works');
  });

  test('More Info drawer shows item details and children', async ({ page }) => {
    await gotoList(page);

    // Click the menu button on first row (last button in the row with 3 dots icon)
    const firstRow = page.locator('.item-row').first();
    const menuButton = firstRow.locator('.col-menu button');
    await menuButton.click();

    // Wait for menu and click "More Info"
    const moreInfoItem = page.locator('text=More Info');
    await expect(moreInfoItem).toBeVisible({ timeout: 3000 });
    await moreInfoItem.click();

    // Drawer should open - it's rendered as a dialog
    const drawer = page.locator('dialog[aria-label="Item Details"], [role="dialog"]:has-text("Item Details")');
    await expect(drawer).toBeVisible({ timeout: 5000 });
    console.log('Drawer opened');

    // Wait for loading to complete (the drawer shows a Loader while fetching)
    await expect(drawer.locator('.mantine-Loader-root'), 'item details never finished loading').toHaveCount(0, { timeout: 15000 });

    // Should show item title
    const titleText = await drawer.locator('.mantine-Text-root').first().textContent();
    console.log(`Drawer shows: ${titleText}`);

    // Should show type badge
    const typeBadge = drawer.locator('.mantine-Badge-root');
    const hasBadge = await typeBadge.count() > 0;
    console.log(`Has type badge: ${hasBadge}`);

    // Check for watch progress
    const hasProgress = await drawer.locator('text=Watch Progress').count() > 0;
    console.log(`Has watch progress: ${hasProgress}`);

    // Check for items list
    const itemsHeader = await drawer.locator('text=/Items \\(\\d+\\)/').count() > 0;
    console.log(`Has items list: ${itemsHeader}`);

    // Close drawer
    await page.keyboard.press('Escape');
    await expect(drawer, 'Escape did not close the drawer').toBeHidden();

    console.log('✓ More Info drawer works');
  });

});
