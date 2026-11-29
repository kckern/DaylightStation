import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const api = vi.fn();
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({ DaylightAPI: (...a) => api(...a), DaylightMediaPath: (p) => p, buildHeaders: () => ({}) }));
vi.mock("../../../../../frontend/src/lib/logging/Logger.js", () => ({ default: () => ({ child: () => ({ info(){}, debug(){}, warn(){}, error(){} }) }) }));
vi.mock("../../../../../frontend/src/services/WebSocketService.js", () => ({ wsService: { subscribe: vi.fn(() => () => {}) } }));
vi.mock("../../../../../frontend/src/lib/deviceIdentity.js", () => ({ getDeviceId: () => 'browser:abc123' }));
vi.mock("../../../../../frontend/src/modules/Auth/LoginScreen.jsx", () => ({ default: () => <div data-testid="login" /> }));
vi.mock('@/lib/kioskEnv.js', () => ({ isKioskEnv: () => false, isLocalDevHost: () => false }));
vi.mock("../core/saveClient.js", () => ({ createSaveClient: () => ({}) }));
vi.mock("../EmulatorConsole.jsx", () => ({
  EmulatorConsole: (props) => <div data-testid="console" data-effects={props.createEffects ? '1' : '0'} data-user={props.persistence?.userId || ''} />,
}));

import StandaloneGamePage, { meterDeviceFor } from "./StandaloneGamePage.jsx";

const lib = (viewer) => ({
  systems: { gb: { core: 'gb' } }, consoles: [],
  games: [{ id: 'example-quest', system: 'gb', title: 'Example Quest', saveMode: 'battery' }],
  input: {}, settings: {}, viewer,
});

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/games/play/:system/:game" element={<StandaloneGamePage />} /></Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => api.mockReset());

describe('StandaloneGamePage', () => {
  it('a signed-in person taps Play and plays into their own save, with no household effects', async () => {
    api.mockImplementation((p) => Promise.resolve(p === 'api/v1/emulator/library' ? lib({ userId: 'user_5', screen: null, admitted: true }) : { users: [] }));
    renderAt('/games/play/gb/example-quest');
    expect(await screen.findByText('Playing as user_5')).toBeTruthy();
    fireEvent.click(screen.getByText('Play'));
    const c = await screen.findByTestId('console');
    expect(c.dataset.user).toBe('user_5');
    expect(c.dataset.effects).toBe('0');
  });

  it('asks for sign-in when the server will not admit the page', async () => {
    api.mockImplementation(() => Promise.resolve(lib({ userId: null, screen: null, admitted: false })));
    renderAt('/games/play/gb/example-quest');
    expect(await screen.findByTestId('login')).toBeTruthy();
    expect(screen.queryByTestId('console')).toBeNull();
  });

  it('says so for a game that is not in the library', async () => {
    api.mockImplementation(() => Promise.resolve(lib({ userId: 'u', screen: null, admitted: true })));
    renderAt('/games/play/gb/nope');
    expect(await screen.findByRole('alert')).toHaveTextContent('No game');
  });

  it('meters by ?device= when named, else by this browser', () => {
    expect(meterDeviceFor({ search: '?device=office-tv' })).toBe('office-tv');
    expect(meterDeviceFor({ search: '' })).toBe('browser-abc123');
  });
});
