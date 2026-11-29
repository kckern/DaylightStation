import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() } }));
vi.mock('../economyAdminApi.js', () => ({ economyAdminApi: api }));
vi.mock('@/lib/logging/Logger.js', () => ({ default: () => ({ child: () => ({ info() {}, debug() {}, warn() {}, error() {} }) }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

import AreaForm from './AreaForm.jsx';
import StoreForm from './StoreForm.jsx';
import { renderPage, settingsValue, draftValue } from '../testHarness.jsx';

const MARKET = {
  mode: 'dry-run',
  currencies: { silver: { precision: 0 }, gold: { precision: 6 } },
  price_sources: { 'game-time': { kind: 'fixed', value: 1 } },
  policies: [{ id: 'hours' }, { id: 'caps' }],
  products: { 'game-time': { kind: 'metered', label: 'Game time', unit: 'minute', consumers: ['arcade'] } },
  offers: { quick: { product: 'game-time', label: 'Quick play', package: { minutes: 15 }, price: { silver: { source: 'game-time', factor: 1.3 } }, policies: ['hours'] } },
};
const page = () => renderPage(<AreaForm area="store" title="Store" keys={['products', 'offers']} Form={StoreForm} />);
const row = (id) => document.querySelector(`[data-row="${id}"]`);
const previewPatch = async () => {
  api.settings.draft.mockResolvedValue(draftValue());
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  await waitFor(() => expect(api.settings.draft).toHaveBeenCalled());
  return api.settings.draft.mock.calls.at(-1)[1];
};

beforeEach(() => {
  cleanup(); Object.values(api.settings).forEach((f) => f.mockReset());
  api.settings.get.mockResolvedValue(settingsValue(MARKET));
});

describe('StoreForm', () => {
  it('edits an offer: package, a fixed gold price, policies, and keeps the silver source price', async () => {
    page();
    await screen.findByDisplayValue('quick');
    const offer = row('quick');
    fireEvent.change(within(offer).getByLabelText('Package minutes'), { target: { value: '20' } });
    fireEvent.click(within(offer).getByRole('textbox', { name: 'gold price' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Fixed amount' }));
    fireEvent.change(within(offer).getByLabelText('Amount'), { target: { value: '2' } });
    fireEvent.click(within(offer).getByRole('textbox', { name: 'Policies' }));
    fireEvent.click(await screen.findByRole('option', { name: 'caps' }));
    const patch = await previewPatch();
    expect(patch.offers.quick).toEqual({
      product: 'game-time', label: 'Quick play', package: { minutes: 20 },
      price: { silver: { source: 'game-time', factor: 1.3 }, gold: { amount: 2 } },
      policies: ['hours', 'caps'],
    });
    expect(patch.products).toEqual(MARKET.products);
  });

  it('adds a voucher product with a printer and an expiry, and stops selling an offer in a currency', async () => {
    page();
    await screen.findByDisplayValue('quick');
    fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
    const p = row('new-product');
    fireEvent.click(within(p).getByRole('textbox', { name: 'Kind' }));
    fireEvent.click(await screen.findByRole('option', { name: 'voucher' }));
    fireEvent.change(within(row('new-product')).getByLabelText('Title'), { target: { value: 'One dessert' } });
    fireEvent.change(within(row('new-product')).getByLabelText('Printer'), { target: { value: 'kitchen' } });
    fireEvent.click(within(row('new-product')).getByRole('textbox', { name: 'Voucher expires' }));
    fireEvent.click(await screen.findByRole('option', { name: 'After…' }));
    fireEvent.change(within(row('new-product')).getByLabelText('Voucher expires: after'), { target: { value: '14d' } });
    fireEvent.click(within(row('quick')).getByRole('textbox', { name: 'silver price' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Not sold' }));
    const patch = await previewPatch();
    expect(patch.products['new-product']).toEqual({ kind: 'voucher', label: 'New product', voucher: { title: 'One dessert', printer: 'kitchen', expires: { after: '14d' } } });
    expect(patch.offers.quick.price).toBeUndefined();
  });
});
