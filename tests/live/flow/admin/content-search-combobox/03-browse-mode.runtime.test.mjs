// tests/live/flow/admin/content-search-combobox/03-browse-mode.runtime.test.mjs
/**
 * Browse mode tests for ContentSearchCombobox
 * Tests: drill-down, back navigation, breadcrumbs, sibling loading
 */
import { test, expect } from '@playwright/test';
import { ComboboxTestHarness, ComboboxLocators, ComboboxActions } from '#testlib/comboboxTestHarness.mjs';

const TEST_URL = '/admin/test/combobox';

const CONTAINER_TYPES = ['show', 'album', 'artist', 'playlist', 'series', 'channel', 'conference', 'watchlist', 'container'];
const isContainerLike = (item) =>
  item?.itemType === 'container' || item?.isContainer === true || CONTAINER_TYPES.includes(item?.type);

/**
 * Hunt live content for a committed value whose /siblings window paginates.
 *
 * @param {import('@playwright/test').Page} page - used for baseURL-relative API calls
 * @param {Object} opts
 * @param {'hasBefore'|'hasAfter'} opts.flag - required pagination flag on the initial window
 * @param {number|null} [opts.drillMinChildren] - when set, also require a container row
 *   inside the sibling window whose own listing has at least this many children
 *   (so the drilled listing overflows the dropdown viewport and can scroll)
 * @returns {{ value: string, pagination: Object, drillId?: string, drillChildren?: number }}
 * @throws when no fixture is found — fail fast, never skip (Test Discipline)
 */
async function huntSiblingPaginationFixture(page, { flag, drillMinChildren = null }) {
  const getJson = async (path) => {
    try {
      // Per-request timeout: a single slow/hung adapter (e.g. one busy Plex
      // library) must not stall the whole hunt — skip and try the next candidate.
      const res = await page.request.get(path, { timeout: 20000 });
      if (!res.ok()) return null;
      return await res.json();
    } catch {
      return null;
    }
  };

  const searchTerms = ['office', 'christmas', 'star', 'adventures', 'world'];
  const seen = new Set();
  for (const term of searchTerms) {
    const search = await getJson(`/api/v1/content/query/search?text=${encodeURIComponent(term)}&source=plex&take=30`);
    let checked = 0;
    for (const item of search?.items || []) {
      if (typeof item?.id !== 'string' || !item.id.startsWith('plex:') || seen.has(item.id)) continue;
      seen.add(item.id);
      if (checked++ >= 10) break;
      const siblings = await getJson(`/api/v1/siblings/plex/${encodeURIComponent(item.id.slice('plex:'.length))}`);
      const pagination = siblings?.pagination;
      if (!pagination || pagination[flag] !== true) continue;
      if (drillMinChildren == null) return { value: item.id, pagination };

      // Need a drillable container row in the returned window whose listing is
      // long enough to overflow the 300px dropdown viewport after drilling.
      let listCalls = 0;
      for (const candidate of (siblings.items || []).filter(isContainerLike)) {
        if (typeof candidate?.id !== 'string' || !candidate.id.startsWith('plex:')) continue;
        if (listCalls++ >= 12) break;
        const list = await getJson(`/api/v1/list/plex/${encodeURIComponent(candidate.id.slice('plex:'.length))}`);
        const childCount = (list?.items || []).length;
        if (childCount >= drillMinChildren) {
          return { value: item.id, pagination, drillId: candidate.id, drillChildren: childCount };
        }
      }
    }
  }
  throw new Error(
    `No live fixture found with pagination.${flag}=true` +
    (drillMinChildren != null ? ` and a drillable container with >=${drillMinChildren} children` : '') +
    ` — failing fast (no conditional skip).`
  );
}

// The dropdown carries the .mantine-Combobox-dropdown class (no data attribute
// in this Mantine version) and its scrollable element is .mantine-ScrollArea-viewport.
const DROPDOWN_SELECTOR = '[data-combobox-dropdown], .mantine-Combobox-dropdown';
const VIEWPORT_SELECTOR = '.mantine-ScrollArea-viewport';

// Breadcrumb back button, scoped to the dropdown (the shared
// ComboboxLocators.backButton is "first svg button on the page", which matches
// the input's clear button when a value is committed — too loose here).
const backButtonIn = (page) =>
  page.locator(DROPDOWN_SELECTOR).getByRole('button', { name: 'Back' });

/**
 * Hunt a live plex container that appears in search results for a known term,
 * so drill-down tests are deterministic instead of hoping the first "Office"
 * result happens to be a container (env-dependent result ordering).
 * @throws when nothing is found — fail fast, never skip (Test Discipline)
 */
async function huntSearchableContainer(page) {
  const terms = ['office', 'christmas', 'star', 'world', 'adventures'];
  for (const term of terms) {
    let data = null;
    try {
      const res = await page.request.get(
        `/api/v1/content/query/search?text=${encodeURIComponent(term)}&source=plex&take=20`,
        { timeout: 20000 }
      );
      if (!res.ok()) continue;
      data = await res.json();
    } catch {
      continue;
    }
    const container = (data?.items || []).find(
      (i) => isContainerLike(i) && typeof i.id === 'string' && i.id.startsWith('plex:')
    );
    if (container) return { term, container };
  }
  throw new Error('No searchable plex container found — failing fast (no conditional skip).');
}

/** Scroll the dropdown's ScrollArea viewport to top/bottom. */
async function scrollDropdownViewport(page, position) {
  await page.evaluate(({ pos, dropdownSel, viewportSel }) => {
    const dropdown = document.querySelector(dropdownSel);
    const viewport = dropdown?.querySelector(viewportSel);
    if (!viewport) throw new Error('dropdown ScrollArea viewport not found');
    viewport.scrollTop = pos === 'bottom' ? viewport.scrollHeight : 0;
  }, { pos: position, dropdownSel: DROPDOWN_SELECTOR, viewportSel: VIEWPORT_SELECTOR });
}

test.describe('ContentSearchCombobox - Browse Mode', () => {
  let harness;

  test.beforeEach(async ({ page }) => {
    harness = new ComboboxTestHarness(page);
    await harness.setup();
  });

  test.afterEach(async () => {
    const apiCheck = harness.assertAllApiValid();
    expect(apiCheck.passed).toBe(true);

    const backendCheck = harness.assertNoBackendErrors();
    expect(backendCheck.errors).toEqual([]);

    await harness.teardown();
  });

  test('loads siblings when opening with existing value', async ({ page }) => {
    // Env-portable fixture: any live plex item (the old hardcoded
    // media:workouts/... path only exists on one machine's media root).
    const res = await page.request.get(
      '/api/v1/content/query/search?text=office&source=plex&take=5',
      { timeout: 20000 }
    );
    expect(res.ok(), 'plex search must respond').toBe(true);
    const item = ((await res.json()).items || []).find(
      (i) => typeof i.id === 'string' && i.id.startsWith('plex:')
    );
    expect(item, 'plex search must return at least one item').toBeTruthy();

    // Unified combobox loads the sibling window via /api/v1/siblings/ on open.
    const siblingsRequests = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/siblings/')) siblingsRequests.push(req.url());
    });

    await page.goto(`${TEST_URL}?value=${encodeURIComponent(item.id)}`);
    await ComboboxActions.open(page);

    await expect.poll(() => siblingsRequests.length, {
      message: 'opening with a committed value must request its sibling window',
      timeout: 15000,
    }).toBeGreaterThan(0);
  });

  test('clicking container drills into it', async ({ page }) => {
    // Deterministic: drill a known container instead of hoping one of the
    // first "Office" results happens to be one (env-dependent ordering).
    const { term, container } = await huntSearchableContainer(page);

    await page.goto(TEST_URL);
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, term);
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    expect(await options.count(), 'Search should return results').toBeGreaterThan(0);

    const row = page.locator(`[data-combobox-option][data-value="${container.id}"]`).first();
    await expect(row, `search "${term}" must list container ${container.id}`).toBeVisible({ timeout: 15000 });
    await row.click();

    // Drilled in (not committed): breadcrumb back button, dropdown still open
    await expect(backButtonIn(page), `clicking container ${container.id} did not drill in`).toBeVisible({ timeout: 15000 });
    await expect(ComboboxLocators.dropdown(page)).toBeVisible();
  });

  test('back button returns to previous level', async ({ page }) => {
    // Deterministic: drill a known container instead of hoping the first
    // search result is one (result ordering is env-dependent).
    const { term, container } = await huntSearchableContainer(page);

    await page.goto(TEST_URL);
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, term);
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const row = page.locator(`[data-combobox-option][data-value="${container.id}"]`).first();
    await expect(row, `search "${term}" must list container ${container.id}`).toBeVisible({ timeout: 15000 });
    await row.click();

    // Drilled in: breadcrumb back button appears.
    const backButton = backButtonIn(page);
    await expect(backButton).toBeVisible({ timeout: 15000 });

    // Click back — at depth 1 the unified combobox exits browse back to the
    // search results level; the dropdown stays open.
    await backButton.click();
    await expect(backButton).not.toBeVisible();
    await expect(ComboboxLocators.dropdown(page)).toBeVisible();
  });

  test('breadcrumbs display navigation path', async ({ page }) => {
    // Deterministic: drill a known container (see huntSearchableContainer).
    const { term, container } = await huntSearchableContainer(page);

    await page.goto(TEST_URL);
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, term);
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const row = page.locator(`[data-combobox-option][data-value="${container.id}"]`).first();
    await expect(row, `search "${term}" must list container ${container.id}`).toBeVisible({ timeout: 15000 });
    await row.click();

    const backButton = backButtonIn(page);
    await expect(backButton).toBeVisible({ timeout: 15000 });

    // Unified breadcrumb bar renders crumb titles joined by ' / '; one level
    // deep that is just the drilled container's title (no separator — the old
    // 'text=/' assertion pinned the legacy multi-crumb rendering).
    const crumbBar = page
      .locator(`${DROPDOWN_SELECTOR} div:has(> button[aria-label="Back"])`)
      .first();
    await expect(crumbBar).toContainText(container.title);
  });

  test('deep navigation maintains breadcrumb trail', async ({ page }) => {
    // Start from a known container so at least one level is always drilled
    // (the old loop passed vacuously when the first result was a leaf).
    const { term, container } = await huntSearchableContainer(page);

    await page.goto(TEST_URL);
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, term);
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const crumbs = page.locator(`${DROPDOWN_SELECTOR} [data-testid^="combobox-crumb-"]`);
    const row = page.locator(`[data-combobox-option][data-value="${container.id}"]`).first();
    await expect(row, `search "${term}" must list container ${container.id}`).toBeVisible({ timeout: 15000 });
    await row.click();
    await expect(backButtonIn(page)).toBeVisible({ timeout: 15000 });
    await expect(crumbs).toHaveCount(1, { timeout: 15000 });

    let drillCount = 1;
    const maxDrills = 3;

    while (drillCount < maxDrills) {
      // Let the current level's listing arrive (rows or the empty-container note)
      await expect.poll(async () =>
        (await ComboboxLocators.options(page).count()) > 0
        || (await ComboboxLocators.emptyState(page).first().isVisible()),
      { message: `level ${drillCount} listing never loaded`, timeout: 15000 }).toBe(true);

      // Only containers drill; a level of leaves is as deep as this goes.
      const nextContainer = page.locator(`${DROPDOWN_SELECTOR} [data-combobox-option][data-container="true"]`).first();
      if (await nextContainer.count() === 0) break;

      await nextContainer.click();
      await expect(crumbs, `drilling to level ${drillCount + 1} did not extend the breadcrumb trail`)
        .toHaveCount(drillCount + 1, { timeout: 15000 });
      drillCount++;
    }

    // Navigate back through all levels; each Back drops one crumb
    for (let i = 0; i < drillCount; i++) {
      await backButtonIn(page).click();
      await expect(crumbs).toHaveCount(drillCount - i - 1, { timeout: 15000 });
    }

    // Back at search results: no back button, dropdown still open
    await expect(backButtonIn(page)).not.toBeVisible();
    await expect(ComboboxLocators.dropdown(page)).toBeVisible();
  });

  // The unified ContentCombobox renders the parent as plain subtitle text
  // (combobox-subtitle-<id>); there is no clickable-parent navigation to test.
  // The old body nested every assertion inside "if a clickable parent exists"
  // and so always passed without asserting anything.
  test.fixme('clicking parent title navigates to parent', async ({ page }) => {
    await page.goto(TEST_URL);
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Pilot'); // Search for an episode
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const options = ComboboxLocators.options(page);
    expect(await options.count(), 'Search "Pilot" returned no results').toBeGreaterThan(0);

    const parentText = ComboboxLocators.optionParent(options.first());
    await expect(parentText, 'first result shows no parent title').toBeVisible();
    await parentText.click();

    // Should have navigated into the parent
    await expect(backButtonIn(page)).toBeVisible({ timeout: 15000 });
  });

  test('with selectContainers, a chevron browses in while row-click commits the container id', async ({ page }) => {
    await page.goto(`${TEST_URL}?selectContainers=1`);
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);

    const containerRow = page.locator('[data-combobox-option]:has([data-testid^="browse-into-"])').first();
    await expect(containerRow, 'search must return at least one container to exercise dual affordance').toBeVisible();
    const chevron = containerRow.locator('[data-testid^="browse-into-"]');
    const id = (await chevron.getAttribute('data-testid')).replace('browse-into-', '');

    // The chevron drills into the container (breadcrumb back button appears).
    await chevron.click();
    await expect(ComboboxLocators.backButton(page)).toBeVisible();

    // Reset; row-click (on the row that has a chevron) commits the container id.
    await page.goto(`${TEST_URL}?selectContainers=1`);
    await ComboboxActions.open(page);
    await ComboboxActions.search(page, 'Office');
    await ComboboxActions.waitForStreamComplete(page, 30000);
    await page.locator('[data-combobox-option]:has([data-testid^="browse-into-"])').first().click();
    await expect(page.getByTestId('current-value')).toContainText(id);
  });

  test('drilling into a container resets sibling pagination — scroll in the drilled listing fetches no sibling pages (audit S1)', async ({ page }) => {
    test.setTimeout(180000);

    // Fixture: committed value whose sibling window has more pages after it,
    // plus a container row in that window big enough to overflow when drilled.
    const fixture = await huntSiblingPaginationFixture(page, { flag: 'hasAfter', drillMinChildren: 8 });
    console.log(`S1 fixture: value=${fixture.value} drill=${fixture.drillId} (${fixture.drillChildren} children), pagination=${JSON.stringify(fixture.pagination)}`);

    const siblingsRequests = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/siblings/')) {
        siblingsRequests.push({ url: req.url(), at: Date.now() });
      }
    });

    await page.goto(`${TEST_URL}?value=${encodeURIComponent(fixture.value)}&selectContainers=1`);
    await ComboboxActions.open(page);

    // Initial sibling window renders in browse mode (breadcrumb back button + rows).
    await expect(ComboboxLocators.backButton(page)).toBeVisible({ timeout: 30000 });
    await expect(ComboboxLocators.options(page).first()).toBeVisible({ timeout: 30000 });

    // Bring the drill chevron into view FIRST, then let any scroll-triggered
    // sibling page-loads from that positioning settle (they are pre-drill state,
    // not the behavior under test).
    const chevron = page.getByTestId(`browse-into-${fixture.drillId}`);
    await expect(chevron, `sibling window must contain drill target ${fixture.drillId}`).toBeVisible({ timeout: 15000 });
    await chevron.scrollIntoViewIfNeeded();
    // deliberate: scroll-triggered sibling page-loads from this positioning
    // have no completion signal; they are pre-drill state and must land
    // before drilledAt is stamped.
    await page.waitForTimeout(1000);

    // Drill into the container.
    const drilledAt = Date.now();
    await chevron.click();
    await expect(ComboboxLocators.options(page).first()).toBeVisible({ timeout: 30000 });

    // The drilled listing must overflow the viewport, or scrolling could not
    // fire events and this test would pass vacuously. Polled: the listing
    // grows to its full height as it settles.
    await expect.poll(() => page.evaluate(({ dropdownSel, viewportSel }) => {
      const dropdown = document.querySelector(dropdownSel);
      const viewport = dropdown?.querySelector(viewportSel);
      return viewport ? viewport.scrollHeight - viewport.clientHeight : -1;
    }, { dropdownSel: DROPDOWN_SELECTOR, viewportSel: VIEWPORT_SELECTOR }), {
      message: 'drilled listing must overflow the dropdown viewport (fixture geometry)',
      timeout: 10000,
    }).toBeGreaterThan(50);

    // Scroll to the bottom and top of the DRILLED listing. Stale sibling
    // pagination from the committed value's window must NOT trigger
    // loadMoreSiblings — those pages belong to a different listing.
    // deliberate: negative check — give a wrongly triggered loadMoreSiblings
    // time to fire after each scroll.
    await scrollDropdownViewport(page, 'bottom');
    await page.waitForTimeout(600);
    await scrollDropdownViewport(page, 'top');
    await page.waitForTimeout(800);

    const postDrill = siblingsRequests.filter((r) => r.at > drilledAt);
    expect(
      postDrill.map((r) => `${r.url} (+${r.at - drilledAt}ms after drill)`),
      'no /siblings requests may fire after drilling into a container'
    ).toEqual([]);
  });

  test('opening with a paginated value: the initial reference scroll fires no sibling page-loads (audit S2)', async ({ page }) => {
    test.setTimeout(180000);

    // Fixture: committed value sitting deep in a large container, so the initial
    // sibling window has pages before it (pagination.hasBefore=true).
    const fixture = await huntSiblingPaginationFixture(page, { flag: 'hasBefore' });
    console.log(`S2 fixture: value=${fixture.value}, pagination=${JSON.stringify(fixture.pagination)}`);

    const siblingsRequests = [];
    page.on('request', (req) => {
      if (req.url().includes('/api/v1/siblings/')) {
        siblingsRequests.push({ url: req.url(), at: Date.now() });
      }
    });

    await page.goto(`${TEST_URL}?value=${encodeURIComponent(fixture.value)}`);
    await ComboboxActions.open(page);

    // Sibling window renders and the committed item is scrolled into view.
    await expect(ComboboxLocators.backButton(page)).toBeVisible({ timeout: 30000 });
    await expect(ComboboxLocators.options(page).first()).toBeVisible({ timeout: 30000 });

    // Settle with NO user scroll. The programmatic scrollIntoView on open must
    // not be mistaken for user intent — no page-loads may fire from it.
    // deliberate: negative check window.
    await page.waitForTimeout(1500);

    const offsetRequests = siblingsRequests.filter((r) => /[?&]offset=/.test(r.url));
    expect(
      offsetRequests.map((r) => r.url),
      'the initial reference scroll must not trigger before/after sibling page-loads'
    ).toEqual([]);
    expect(siblingsRequests.length, 'exactly one initial /siblings request').toBe(1);
  });
});
