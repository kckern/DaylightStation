import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import Invest, { groupAssets } from './Invest.jsx';

const asset = (id, group) => ({ id, name: `Asset ${id}`, blurb: null, group, currency: 'gold', price: 10, stale: false });

describe('groupAssets', () => {
  it('keeps config order, gathers by group, ungrouped first', () => {
    const g = groupAssets([asset('a', 'Funds'), asset('b', 'Companies'), asset('c', null), asset('d', 'Funds')]);
    expect(g.map((x) => [x.name, x.assets.map((a) => a.id)])).toEqual([
      [null, ['c']], ['Funds', ['a', 'd']], ['Companies', ['b']],
    ]);
  });
});

describe('Invest', () => {
  it('shows each group under its heading', () => {
    const bank = { balances: { gold: 20 }, currencies: { gold: { name: 'Gold' } }, positions: [], assets: [asset('sp500', 'Lots of companies at once'), asset('apple', 'Companies')] };
    render(<Invest bank={bank} person="kid" confirm={() => {}} onBack={() => {}} />);
    const funds = screen.getByTestId('asset-group-Lots of companies at once');
    expect(within(funds).getByRole('heading', { name: 'Lots of companies at once' })).toBeTruthy();
    expect(within(funds).getByTestId('asset-tile-sp500')).toBeTruthy();
    expect(within(screen.getByTestId('asset-group-Companies')).getByTestId('asset-tile-apple')).toBeTruthy();
  });
});
