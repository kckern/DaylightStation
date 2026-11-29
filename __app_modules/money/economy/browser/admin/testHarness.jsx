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
    overview: vi.fn(), kid: vi.fn(), ledger: vi.fn(), transaction: vi.fn(),
    corrections: { plan: vi.fn(), apply: vi.fn() },
    waiting: { decide: vi.fn(), redeem: vi.fn(), cashIn: vi.fn(), freeGrant: vi.fn(), familyTime: vi.fn(), switches: vi.fn() },
  };
}
