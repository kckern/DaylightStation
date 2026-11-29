import { describe, it, expect } from 'vitest';
import { navSections, isNavItemActive } from './AdminNav.jsx';

describe('AdminNav sections', () => {
  it('puts ECONOMY between APPS and AGENTS', () => {
    const labels = navSections.map((s) => s.label);
    expect(labels.indexOf('ECONOMY')).toBe(labels.indexOf('APPS') + 1);
    expect(labels.indexOf('AGENTS')).toBe(labels.indexOf('ECONOMY') + 1);
    const economy = navSections.find((s) => s.label === 'ECONOMY');
    expect(economy.items.map((i) => i.to)).toEqual(['/admin/economy', '/admin/economy/kids', '/admin/economy/waiting', '/admin/economy/ledger', '/admin/economy/settings', '/admin/economy/corrections', '/admin/economy/why', '/admin/economy/rollout']);
  });

  it('lights the economy Overview only on its own path', () => {
    const overview = { to: '/admin/economy', exact: true };
    expect(isNavItemActive(overview, '/admin/economy')).toBe(true);
    expect(isNavItemActive(overview, '/admin/economy/kids')).toBe(false);
    expect(isNavItemActive({ to: '/admin/economy/kids' }, '/admin/economy/kids/kid-one')).toBe(true);
  });
});
