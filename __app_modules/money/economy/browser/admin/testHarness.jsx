/** Shared render wrapper for the economy Admin page tests. */
import { render } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

export function renderPage(element, { path = '/', at = '/' } = {}) {
  return render(
    <MantineProvider env="test">
      <MemoryRouter initialEntries={[at]}>
        <Routes><Route path={path} element={element} /></Routes>
      </MemoryRouter>
    </MantineProvider>,
  );
}

/** A fresh economyAdminApi mock: every function a vi.fn(). */
export function apiMock(vi) {
  return {
    overview: vi.fn(), kid: vi.fn(), ledger: vi.fn(), transaction: vi.fn(), checkIntegrity: vi.fn(), why: vi.fn(), rollout: vi.fn(),
    settings: { get: vi.fn(), draft: vi.fn(), discard: vi.fn(), save: vi.fn(), history: vi.fn(), rollback: vi.fn() },
    earnRules: { get: vi.fn(), replace: vi.fn(), history: vi.fn(), whatIf: vi.fn() },
    corrections: { plan: vi.fn(), apply: vi.fn(), undo: vi.fn(), list: vi.fn(), get: vi.fn() },
    migration: { get: vi.fn(), apply: vi.fn() },
    waiting: { decide: vi.fn(), redeem: vi.fn(), cashIn: vi.fn(), freeGrant: vi.fn(), familyTime: vi.fn(), switches: vi.fn() },
  };
}

/** A GET settings answer around `market` (no draft, valid, nothing on default unless given). */
export function settingsValue(market, { defaultsUsed = [], config = market, errors = [], draft = null } = {}) {
  return { ok: true, value: { revision: 'r1', market, resolved: { valid: errors.length === 0, errors, defaultsUsed, config }, draft } };
}

/** A draft answer: valid, no preview tables unless given. */
export function draftValue({ changed = [], errors = [], preview = { rates: [], prices: [] }, live = { prices: [] } } = {}) {
  const valid = errors.length === 0;
  return { ok: true, value: { valid, errors, preview: valid ? preview : null, live: valid ? live : null, changed } };
}
