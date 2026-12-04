// Drives the real Bank in Chromium against the harness (real market API).
// node tests/manual-harnesses/shoot-bank.mjs   (BASE_URL defaults to the harness)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5301';
const OUT = 'tests/manual-harnesses/out/bank';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1810, height: 1040 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
const shot = async (name) => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, `${name}.png`) }); console.log('shot', name); };
const touch = (who) => page.evaluate((w) => window.__touch(w), who);
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n')[0]); errors.push(`${name}: ${e.message.split('\n')[0]}`); await shot(`fail-${name}`); } };

await page.goto(BASE);
await step('door', async () => { await page.getByText('Touch the reader to open your bank').waitFor({ timeout: 15000 }); await shot('01-door'); });
await step('open by finger', async () => { await touch('kid-one'); await page.getByText(/Robin/).first().waitFor(); await shot('02-home'); });
await step('balances whole', async () => {
  const gold = await page.getByTestId('balance-gold').innerText();
  if (!gold.includes('262') || gold.includes('262.2')) throw new Error(`gold shows ${gold}`);
});
await step('buy time', async () => {
  await page.getByRole('button', { name: 'Buy time' }).click();
  await shot('03-buy');
  // The first card (15 minutes): its silver price button.
  const card = page.locator('div').filter({ hasText: /^15 minutes/ }).first();
  await card.getByRole('button').first().click();
  await shot('04-confirm');
  await page.getByRole('button', { name: /^Yes/ }).click();
  await page.getByText(/touch the reader/i).first().waitFor();
  await shot('05-touch');
  await touch('kid-one');
  await page.getByText(/done|bought|got/i).first().waitFor({ timeout: 8000 });
  await shot('06-done');
});
await step('time shows on home', async () => {
  await page.getByRole('button', { name: 'OK' }).click();
  await page.getByRole('button', { name: /Back/ }).first().click();
  await page.getByTestId('time-game-time').waitFor({ timeout: 8000 });
  const t = await page.getByTestId('time-game-time').innerText();
  console.log('     ', t);
  if (!/[1-9]/.test(t)) throw new Error(`no time after buying: ${t}`);
  await shot('07-home-with-time');
});
await step('this week', async () => { await page.getByText('This week').waitFor(); await page.getByText(/Spent:/).waitFor(); });
await step('print my week', async () => {
  await page.getByRole('button', { name: 'Print my week' }).click();
  await page.getByText('Your week is printing.').waitFor();
});
await step('cash out prints a certificate', async () => {
  await page.getByRole('button', { name: 'Cash out' }).click();
  await shot('08-cashout');
  await shot('08b-cashout-form');
  const go = page.getByRole('button', { name: /cash out|print|get/i }).last();
  await go.click();
  await page.getByRole('button', { name: /^Yes/ }).click();
  await page.getByText(/touch the reader/i).first().waitFor();
  await touch('kid-one');
  await page.getByText(/printing|certificate/i).first().waitFor({ timeout: 8000 });
  await shot('09-cashout-done');
  const printed = await (await fetch(`${BASE}/__printed`)).json();
  if (!printed.some((j) => j.items.some((i) => i.type === 'qrcode'))) throw new Error('no certificate printed');
});
await step('idle back to the door / grown-up panel', async () => {
  await page.goto(BASE);
  await page.getByText('Touch the reader to open your bank').waitFor();
  await page.getByRole('button', { name: /grown-up/i }).click();
  await shot('10-grownup-ask');
  await touch('grown-up');
  await page.waitForTimeout(600);
  await touch('grown-up');
  await page.getByText(/certificate|approvals|reserve/i).first().waitFor({ timeout: 8000 });
  await shot('11-grownup-panel');
});
await browser.close();
fs.writeFileSync(path.join(OUT, 'errors.json'), JSON.stringify(errors, null, 2));
console.log(errors.length ? `ERRORS ${errors.length}\n${errors.join('\n')}` : 'no errors');
process.exit(errors.length ? 1 : 0);
