// Drives the real Economy Admin pages in Chromium against the harness (real admin API).
// node tests/manual-harnesses/shoot-economy-admin.mjs   (BASE_URL defaults to the harness)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5301';
const OUT = 'tests/manual-harnesses/out/economy-admin';
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
page.on('response', (r) => { if (r.status() >= 500) errors.push(`HTTP ${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`); });
const shot = async (name) => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true }); console.log('shot', name); };
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n')[0]); errors.push(`${name}: ${e.message.split('\n')[0]}`); await shot(`fail-${name}`); } };
const api = async (p, init) => (await fetch(`${BASE}${p}`, init)).json();

const pages = process.env.ONLY ? process.env.ONLY.split(',') : null;
if (!pages || pages.includes('tour')) {
  for (const [name, url] of [['01-overview', '/admin/economy'], ['02-kids', '/admin/economy/kids'], ['03-kid', '/admin/economy/kids/kid-one'], ['04-waiting', '/admin/economy/waiting'], ['05-ledger', '/admin/economy/ledger'], ['06-settings-store', '/admin/economy/settings/store'], ['07-settings-rules', '/admin/economy/settings/rules'], ['08-earning', '/admin/economy/settings/earning'], ['09-corrections', '/admin/economy/corrections'], ['10-why', '/admin/economy/why'], ['11-rollout', '/admin/economy/rollout']]) {
    await step(name, async () => { await page.goto(`${BASE}${url}`); await page.waitForLoadState('networkidle'); await shot(name); });
  }
}

const bank = async (person) => api(`/api/v1/economy/market/people/${person}/bank`);
const priceOf = (b, offer, cur) => b.catalogue.find((o) => o.offer === offer)?.quotes.find((q) => q.currency === cur)?.amount;
const pick = async (label, option) => { await page.getByRole('textbox', { name: label, exact: true }).click(); await page.getByRole('option', { name: option, exact: true }).click(); };

if (!pages || pages.includes('price')) {
  await step('price edit reaches the Bank', async () => {
    const before = priceOf(await bank('kid-one'), 'game-time-block', 'silver');
    await page.goto(`${BASE}/admin/economy/settings/store`); await page.waitForLoadState('networkidle');
    const factor = page.getByRole('textbox', { name: 'Factor' }).nth(2); // offers: daily silver, daily gold, block silver
    await factor.fill('2');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await page.getByText(/changed|Changes/i).first().waitFor({ timeout: 10000 });
    await shot('20-store-preview');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForTimeout(1500); await shot('21-store-saved');
    const after = priceOf(await bank('kid-one'), 'game-time-block', 'silver');
    console.log(`     Hour of play silver: ${before} -> ${after}`);
    if (!(after > before * 1.8)) throw new Error(`Bank price did not follow the save (${before} -> ${after})`);
    const hist = await api('/api/v1/admin/economy/settings/history');
    console.log(`     history entries: ${(hist.history || hist || []).length}`);
  });
}

if (!pages || pages.includes('correct')) {
  await step('correction apply and undo', async () => {
    const silver = async () => (await bank('kid-two')).balances.silver;
    const start = await silver();
    await page.goto(`${BASE}/admin/economy/corrections?kind=adjust`); await page.waitForLoadState('networkidle');
    await pick('Child', 'Sam');
    await pick('Coin', 'silver');
    await page.getByRole('textbox', { name: /Amount/ }).fill('5');
    await page.getByRole('textbox', { name: 'Reason' }).fill('Harness: chores counted late');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await page.getByRole('table', { name: 'Correction preview' }).waitFor({ timeout: 10000 });
    await shot('30-correction-preview');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.waitForTimeout(1500); await shot('31-correction-applied');
    const applied = await silver();
    if (applied !== start + 5) throw new Error(`apply: silver ${start} -> ${applied}, wanted +5`);
    await page.getByRole('table', { name: 'Correction batches' }).getByRole('button', { name: 'Undo', exact: true }).first().click();
    await page.getByRole('button', { name: 'Undo batch' }).click();
    await page.waitForTimeout(1500); await shot('32-correction-undone');
    const undone = await silver();
    console.log(`     Sam silver: ${start} -> ${applied} -> ${undone}`);
    if (undone !== start) throw new Error(`undo: silver ${applied} -> ${undone}, wanted ${start}`);
  });
}

if (!pages || pages.includes('why')) {
  await step('why table and trace', async () => {
    await page.goto(`${BASE}/admin/economy/why`); await page.waitForLoadState('networkidle');
    await pick('Child', 'Robin');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    const offers = page.getByRole('table', { name: 'Offers' });
    await offers.waitFor({ timeout: 10000 });
    const rows = await offers.locator('tbody tr').count();
    await page.getByRole('button', { name: /^Trace for / }).first().click();
    await page.getByRole('table', { name: 'Trace' }).first().waitFor({ timeout: 5000 });
    await shot('40-why');
    console.log(`     offer rows: ${rows}`);
    if (rows < 3) throw new Error(`only ${rows} offer rows`);
  });
}

await browser.close();
fs.writeFileSync(path.join(OUT, 'errors.json'), JSON.stringify(errors, null, 2));
console.log(errors.length ? `ERRORS ${errors.length}\n${errors.join('\n')}` : 'no errors');
process.exit(errors.length ? 1 : 0);
