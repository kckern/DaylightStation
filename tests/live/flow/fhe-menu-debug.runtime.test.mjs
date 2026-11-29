import { test, expect } from '@playwright/test';
import { FRONTEND_URL } from '#fixtures/runtime/urls.mjs';

const BASE = FRONTEND_URL;

/** Index of the highlighted `.menu-item`, or -1. */
async function getActiveIndex(page) {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll('.menu-item')];
    return items.findIndex(el => el.classList.contains('active'));
  });
}

async function openFheMenu(page) {
  await page.goto(`${BASE}/tv?list=menu:fhe`, { waitUntil: 'networkidle' });
  await expect(page.locator('.menu-item').first(), 'FHE menu did not render').toBeVisible({ timeout: 15000 });
  await expect.poll(() => getActiveIndex(page), { timeout: 5000, message: 'FHE menu did not open on its first item' }).toBe(0);
}

test('FHE menu - Spotlight item via keyboard', async ({ page }) => {
  const errors = [];
  const pageErrors = [];
  page.on('pageerror', (err) => { errors.push(err.message); pageErrors.push(err.message); });
  const consoleLogs = [];
  page.on('console', (msg) => {
    consoleLogs.push(`[${msg.type()}] ${msg.text()}`);
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await openFheMenu(page);

  // Screenshot before navigation
  await page.screenshot({ path: '/tmp/fhe-before.png', fullPage: true });

  // Navigate to Spotlight (index 1) - press right arrow once from Opening Hymn
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => getActiveIndex(page), { timeout: 2000 }).toBe(1);
  await page.screenshot({ path: '/tmp/fhe-spotlight-selected.png', fullPage: true });

  // Press Enter to select
  await page.keyboard.press('Enter');
  // deliberate: observation window for errors while Spotlight opens; what it renders varies by item
  await page.waitForTimeout(3000);
  await page.screenshot({ path: '/tmp/fhe-spotlight-opened.png', fullPage: true });

  console.log('Errors after Spotlight:', JSON.stringify(errors));
  console.log('Console logs:', consoleLogs.filter(l => !l.includes('PHASE 4') && !l.includes('VERSION')).join('\n'));
  expect(pageErrors, `Uncaught page errors opening Spotlight:\n${pageErrors.join('\n')}`).toEqual([]);
});

test('FHE menu - Gratitude item via keyboard', async ({ page }) => {
  const errors = [];
  const pageErrors = [];
  page.on('pageerror', (err) => { errors.push(err.message); pageErrors.push(err.message); });
  const consoleLogs = [];
  page.on('console', (msg) => {
    consoleLogs.push(`[${msg.type()}] ${msg.text()}`);
    if (msg.type() === 'error') errors.push(msg.text());
  });

  await openFheMenu(page);

  // Navigate to Gratitude (index 6) - it's in the second row
  // Row 1: Opening Hymn(0), Spotlight(1), User_2(2), User_3(3), User_4(4)
  // Row 2: User_5(5), Gratitude(6), Clip(7), Closing Hymn(8)
  // Press down to go to row 2, then right once to get to Gratitude
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => getActiveIndex(page), { timeout: 2000 }).toBe(5);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => getActiveIndex(page), { timeout: 2000 }).toBe(6);
  await page.screenshot({ path: '/tmp/fhe-gratitude-selected.png', fullPage: true });

  // Press Enter to select
  await page.keyboard.press('Enter');
  // deliberate: observation window for errors while Gratitude opens; what it renders varies by item
  await page.waitForTimeout(3000);
  await page.screenshot({ path: '/tmp/fhe-gratitude-opened.png', fullPage: true });

  console.log('Errors after Gratitude:', JSON.stringify(errors));
  console.log('Console logs:', consoleLogs.filter(l => !l.includes('PHASE 4') && !l.includes('VERSION')).join('\n'));
  expect(pageErrors, `Uncaught page errors opening Gratitude:\n${pageErrors.join('\n')}`).toEqual([]);
});
