import { expect, test } from '@playwright/test';

// Simulate a fine pointer with hover. Headless Firefox otherwise reports no pointer.
const firefoxDesktopPointer = 6;
test.use({
  viewport: { width: 1440, height: 850 },
  serviceWorkers: 'block',
  launchOptions: { firefoxUserPrefs: {
    'ui.primaryPointerCapabilities': firefoxDesktopPointer,
    'ui.allPointerCapabilities': firefoxDesktopPointer,
  } },
});

test('Media Home independently recovers delayed partial reads', async ({ page }) => {
  const suggestions = '/api/v1/media/suggestions';
  const carryOn = '/api/v1/media/household/carry-on';
  const picks = '/api/v1/media/picks';
  const reads = { [suggestions]: 0, [carryOn]: 0, [picks]: 0 };
  const releaseSuggestions = Promise.withResolvers();
  const releaseSuggestionRefresh = Promise.withResolvers();
  const item = (contentId, title) => ({ id: contentId, contentId, title, kind: 'item', type: 'movie' });
  const nowOn = (title) => [{ contentId: 'plex:200', title, type: 'movie', deviceId: 'fleet:family-screen' }];

  await page.addInitScript(() => localStorage.setItem('media-app.first-use-done', 'done'));
  await page.routeWebSocket('**/*', () => {});
  await page.clock.install();
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path in reads) reads[path]++;
    if (path === suggestions) {
      const first = reads[path] === 1;
      await (first ? releaseSuggestions : releaseSuggestionRefresh).promise;
      const movie = item('plex:100', first ? 'Partial suggestion' : 'Recovered suggestion');
      return route.fulfill({ json: { degraded: first, rows: [{ id: 'carry-on', title: 'Carry on', items: [movie] }] } });
    }
    if (path === carryOn) {
      const first = reads[path] === 1;
      return route.fulfill({ json: { degraded: true, items: [], nowOn: nowOn(first ? 'Partial playing result' : 'Updated playing result') } });
    }
    if (path === picks) return route.fulfill({ json: { date: '2026-12-01', items: [] } });
    return route.fulfill({ json: { enabled: false } });
  });

  try {
    await page.goto('/media');
    await expect(page.getByText('Partial playing result', { exact: true })).toBeVisible();
    await expect.poll(() => ({ ...reads })).toEqual({ [suggestions]: 1, [carryOn]: 1, [picks]: 1 });
    await page.clock.fastForward(10_500);
    await expect(page.getByText('Updated playing result', { exact: true })).toBeVisible();
    expect(reads).toEqual({ [suggestions]: 1, [carryOn]: 2, [picks]: 1 });

    releaseSuggestions.resolve();
    await expect(page.getByText('Partial suggestion', { exact: true })).toBeVisible();
    await page.clock.fastForward(10_500);
    await expect.poll(() => reads[suggestions]).toBe(2);
    const suggestionRegion = page.getByTestId('home-carry-on-region');
    await expect(suggestionRegion).toHaveAttribute('aria-busy', 'true');
    await expect(suggestionRegion.getByText('Partial suggestion', { exact: true })).toBeVisible();
    await expect(page.getByText('Updated playing result', { exact: true })).toBeVisible();
    releaseSuggestionRefresh.resolve();
    await expect(page.getByText('Recovered suggestion', { exact: true })).toBeVisible();
    await expect(suggestionRegion).not.toHaveAttribute('aria-busy', 'true');
    await page.clock.fastForward(20_000);
    expect(reads).toEqual({ [suggestions]: 2, [carryOn]: 2, [picks]: 1 });
  } finally {
    releaseSuggestions.resolve();
    releaseSuggestionRefresh.resolve();
  }
});

test('Media Home and Search use the same Continue episode after returning to Home', async ({ page }) => {
  const show = { id: 'plex:43', source: 'plex', title: 'Fixture series', itemType: 'container', metadata: { type: 'show' }, children: [], childCount: 1 };
  const episode = (itemIndex, title) => ({
    contentId: `plex:${430 + itemIndex}`, title, type: 'episode', grandparentId: 43,
    parentIndex: 1, itemIndex, duration: 240, playhead: 60,
  });
  let reads = 0;
  await page.addInitScript(() => localStorage.setItem('media-app.first-use-done', 'done'));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/media/household/carry-on') {
      reads++;
      const active = reads === 1 ? episode(1, 'First episode') : episode(2, 'Second episode');
      return route.fulfill({ json: { items: [active], nowOn: [{ ...active, deviceId: 'family-screen' }] } });
    }
    if (pathname === '/api/v1/content/query/search/stream') {
      return route.fulfill({ contentType: 'text/event-stream', body: [
        { event: 'results', source: 'plex', items: [show], pending: [] }, { event: 'complete' },
      ].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') });
    }
    return route.fulfill({ json: pathname.endsWith('/supervision/bootstrap') ? { enabled: false } : {} });
  });

  await page.goto('/media');
  const playing = page.getByTestId('home-row-now-on');
  await expect(playing).toContainText('First episode');
  const search = page.getByRole('textbox', { name: 'Search media…', exact: true });
  const play = page.getByTestId(`result-play-all-${show.id}`);
  await search.fill(show.title);
  await expect(play).toHaveText('Continue S1E1');
  expect(reads).toBe(1);

  await page.getByTestId('app-nav-browse').click();
  await expect(page).toHaveURL(/view=browse/);
  await page.getByTestId('app-nav-home').click();
  await expect(playing).toContainText('Second episode');
  await search.fill('');
  await search.fill(show.title);
  await expect(play).toHaveText('Continue S1E2');
  expect(reads).toBe(2);
});

for (const width of [390, 1440]) {
  test(`Media Home keeps the Carry on Retry local at ${width}px`, async ({ page }) => {
    const suggestions = '/api/v1/media/suggestions';
    const carryOn = '/api/v1/media/household/carry-on';
    const picks = '/api/v1/media/picks';
    const reads = { [suggestions]: [], [carryOn]: [], [picks]: [] };
    const payloads = {
      [suggestions]: { rows: [{ id: 'carry-on', title: 'Carry on', items: [{ contentId: 'plex:100', title: 'Suggested fixture', type: 'movie' }] }] },
      [carryOn]: { items: [], nowOn: [] },
      [picks]: { date: '2026-12-01', items: [{ id: 'plex:200', kind: 'item', title: 'Pick fixture', type: 'movie', reason: { code: 'unwatched', text: 'Not watched yet' } }] },
    };
    let recovery;
    await page.setViewportSize({ width, height: 850 });
    await page.addInitScript(() => localStorage.setItem('media-app.first-use-done', 'done'));
    await page.routeWebSocket('**/*', () => {});
    await page.route('**/api/**', route => {
      const request = route.request();
      const { pathname } = new URL(request.url());
      if (!(pathname in reads)) return route.fulfill({ json: { enabled: false } });
      reads[pathname].push({ url: request.url(), method: request.method() });
      if (pathname !== suggestions) return route.fulfill({ json: payloads[pathname] });
      if (reads[suggestions].length === 1) return route.fulfill({ status: 409, json: {} });
      recovery = route;
    });

    await page.goto('/media');
    const other = page.getByText('Pick fixture', { exact: true });
    await expect(other).toBeVisible();
    const retry = page.getByTestId('home-suggestions-error').getByRole('button', { name: 'Try again' });
    await retry.press('Enter');
    await expect.poll(() => recovery).toBeTruthy();
    expect(await page.evaluate(() => document.activeElement.tagName)).not.toBe('BODY');
    const region = page.getByTestId('home-carry-on-region');
    await expect(region).toBeFocused();
    await expect(region).toHaveAttribute('aria-busy', 'true');
    await expect(other).toBeVisible();
    expect(reads[suggestions]).toEqual([reads[suggestions][0], reads[suggestions][0]]);
    expect(reads[suggestions][0].method).toBe('GET');
    expect(reads[picks]).toHaveLength(1);
    expect(reads[carryOn]).toHaveLength(1);

    await recovery.fulfill({ json: payloads[suggestions] });
    await expect(region.getByText('Suggested fixture', { exact: true })).toBeVisible();
    await expect(region).not.toHaveAttribute('aria-busy', 'true');
    await expect(region).toBeFocused();
    await expect(other).toBeVisible();
  });
}

// The start page has no sideways rows (2026-12-01): a section is one line of
// whole tiles and See all opens the rest, so there are no step buttons to test.
test('Media Home never scrolls sideways: whole tiles on one line, then See all', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('media-app.first-use-done', 'done'));
  await page.routeWebSocket('**/*', () => {});
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/v1/media/suggestions') {
      const items = Array.from({ length: 12 }, (_, index) => ({
        id: `plex:${500 + index}`, kind: 'item', type: 'movie', title: `Film ${index + 1}`, reason: 'unfinished', percent: 20, playhead: 600, duration: 3000,
      }));
      return route.fulfill({ json: { rows: [{ id: 'carry-on', title: 'Carry on', items }] } });
    }
    if (pathname === '/api/v1/media/household/carry-on') return route.fulfill({ json: { items: [], nowOn: [] } });
    if (pathname === '/api/v1/media/picks') return route.fulfill({ json: { items: [] } });
    return route.fulfill({ json: { enabled: false } });
  });

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 850 });
    await page.goto('/media');
    const line = page.getByTestId('home-line-carry-on');
    await expect(line).toBeVisible();
    const fit = await line.evaluate(el => {
      const cells = [...el.children];
      const shown = cells.filter(c => !c.hidden);
      const right = el.getBoundingClientRect().right;
      return { shown: shown.length, hidden: cells.length - shown.length, inside: shown.every(c => c.getBoundingClientRect().right <= right + 1), scroll: el.scrollWidth - el.clientWidth };
    });
    expect(fit.inside).toBe(true);
    expect(fit.hidden).toBeGreaterThan(0);
    await expect(page.getByTestId('home-see-all-carry-on')).toHaveText(`See all (${fit.hidden})`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  }
  await page.getByTestId('home-see-all-carry-on').click();
  await expect(page.getByTestId('home-grid-carry-on').locator('.home-tile')).toHaveCount(12);
});
