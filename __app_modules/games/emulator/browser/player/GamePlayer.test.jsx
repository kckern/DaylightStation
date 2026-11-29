import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';

const api = vi.fn();
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({ DaylightAPI: (...a) => api(...a), DaylightMediaPath: (p) => p }));
vi.mock("../../../../../frontend/src/lib/logging/Logger.js", () => ({ default: () => ({ child: () => ({ info(){}, debug(){}, warn(){}, error(){} }) }) }));
vi.mock("../../../../../frontend/src/services/WebSocketService.js", () => ({ wsService: { subscribe: vi.fn(() => () => {}) } }));
const devHost = { value: false };
vi.mock('@/lib/kioskEnv.js', () => ({ isKioskEnv: () => false, isLocalDevHost: () => devHost.value }));
vi.mock("../core/saveClient.js", () => ({ createSaveClient: () => ({ loadResume: vi.fn(), persistResume: vi.fn(), clearResume: vi.fn() }) }));

const consoleProps = vi.hoisted(() => ({ last: null }));
vi.mock("../EmulatorConsole.jsx", () => ({
  EmulatorConsole: (props) => {
    consoleProps.last = props;
    return (
      <>
        <div
          data-testid="console"
          data-game={props.game?.id}
          data-persist={props.persistence?.persist ? '1' : '0'}
          data-user={props.persistence?.userId || ''}
          data-gate={props.governanceGate?.mode}
          data-effects={props.createEffects ? '1' : '0'}
          data-bt={props.bluetooth ? props.bluetooth.name : ''}
        />
        {props.menuSection && <div data-testid="menu">{props.menuSection({ closeMenu: () => {} })}</div>}
      </>
    );
  },
}));

import GamePlayer from "./GamePlayer.jsx";

function library(saveMode, extra = {}) {
  return {
    systems: { gb: { core: 'gb' } },
    consoles: [{ system: 'gb', label: 'Game Boy' }],
    games: [{ id: 'example-quest', system: 'gb', title: 'Example Quest', saveMode, ...extra }],
    input: { keyboard: { up: 'ArrowUp' } },
  };
}

const shell = ({ library: lib, onSelectGame, inputEnabled }) => (
  <div data-testid="shell" data-input={inputEnabled ? '1' : '0'}>
    {lib.games.map((g) => <button key={g.id} onClick={() => onSelectGame(g)}>{g.title}</button>)}
  </div>
);

beforeEach(() => {
  api.mockReset();
  devHost.value = false;
  consoleProps.last = null;
});

describe('GamePlayer with the standalone host', () => {
  it('launches anonymous: no admin gate, no persistence, no effects, open gate, no reporter without a device', async () => {
    api.mockImplementation((path) => (path === 'api/v1/emulator/library' ? Promise.resolve(library('battery')) : Promise.resolve({})));
    render(<GamePlayer host={{ deviceId: null }} renderShell={shell} />);
    fireEvent.click(await screen.findByText('Example Quest'));
    const c = await screen.findByTestId('console');
    expect(c.dataset.persist).toBe('0');
    expect(c.dataset.user).toBe('');
    expect(c.dataset.effects).toBe('0');
    // No meter (no device), so the server-metered gate never hears a budget: free play.
    expect(c.dataset.gate).toBe('server-metered');
    expect(consoleProps.last.governanceGate.isPlayable()).toBe(true);
    // No save list fetch (nobody can be verified) and no play observations.
    expect(api.mock.calls.map(([p]) => p)).toEqual(['api/v1/emulator/library']);
  });

  it('a signed-in current user boots a save game into their own save', async () => {
    api.mockImplementation((path) => (path === 'api/v1/emulator/library' ? Promise.resolve(library('battery')) : Promise.resolve({})));
    render(<GamePlayer host={{ deviceId: null, identity: { current: () => 'user_5' } }} renderShell={shell} />);
    fireEvent.click(await screen.findByText('Example Quest'));
    const c = await screen.findByTestId('console');
    expect(c.dataset.persist).toBe('1');
    expect(c.dataset.user).toBe('user_5');
  });
});

describe('GamePlayer calls through the host', () => {
  function makeHost(overrides = {}) {
    return {
      deviceId: 'garage-tv',
      identity: {
        current: vi.fn(() => null),
        canVerify: vi.fn(() => true),
        verify: vi.fn(() => Promise.resolve({ matched: true, userId: 'user_5' })),
        cancel: vi.fn(),
        resolvePerson: vi.fn((id) => (id ? { userId: id, name: `Name ${id}` } : null)),
      },
      admission: { admit: vi.fn(() => Promise.resolve({ matched: true })) },
      createGate: vi.fn(() => ({ mode: 'test-gate', isPlayable: () => true, getStatus: () => ({ state: 'playing' }), onChange: () => () => {} })),
      useBluetooth: vi.fn(() => ({ name: 'host-bt' })),
      createEffects: vi.fn(),
      renderPrompt: vi.fn(({ view, onCancel }) => (view === 'admin' || view === 'identify'
        ? <button data-testid="prompt" onClick={onCancel}>{view}</button>
        : null)),
      chrome: { fullscreenClass: vi.fn(() => 'host-fullscreen'), onExit: vi.fn() },
      ...overrides,
    };
  }

  it('admits through the host, builds the gate, grants effects and Bluetooth, uses the host chrome', async () => {
    api.mockImplementation((path) => (path === 'api/v1/emulator/library' ? Promise.resolve(library('none')) : Promise.resolve({})));
    const host = makeHost();
    const { baseElement } = render(<GamePlayer host={host} renderShell={shell} />);
    fireEvent.click(await screen.findByText('Example Quest'));
    const c = await screen.findByTestId('console');
    expect(host.admission.admit).toHaveBeenCalledWith(expect.objectContaining({ id: 'example-quest' }), { settings: expect.any(Object) });
    expect(host.createGate).toHaveBeenCalledWith(expect.objectContaining({ id: 'example-quest' }), expect.objectContaining({ userId: null, subscribeBudget: expect.any(Function) }));
    expect(c.dataset.gate).toBe('test-gate');
    expect(c.dataset.effects).toBe('1');
    // The host's factory, called with the console's logger and the host-identified fetch.
    const playLogger = { info() {} };
    consoleProps.last.createEffects({ logger: playLogger });
    expect(host.createEffects).toHaveBeenCalledWith({ logger: playLogger, fetchImpl: expect.any(Function) });
    expect(c.dataset.bt).toBe('host-bt');
    expect(host.useBluetooth).toHaveBeenCalled();
    expect(baseElement.querySelector('.host-fullscreen')).toBeTruthy();
    // The admin prompt was the host's, shown while admission was pending.
    expect(host.renderPrompt.mock.calls.some(([a]) => a.view === 'admin' && a.pendingGame?.id === 'example-quest')).toBe(true);
  });

  // The deep link used to launch straight past the admin gate: an open door
  // to every game from any browser that typed the URL.
  it('a deep link goes through admission like a tap; refused means nothing boots', async () => {
    api.mockImplementation((path) => (path === 'api/v1/emulator/library' ? Promise.resolve(library('none')) : Promise.resolve({})));
    const host = makeHost({ admission: { admit: vi.fn(() => Promise.resolve({ matched: false })) } });
    render(<GamePlayer host={host} renderShell={shell} directLaunch={{ system: 'gb', game: 'example-quest' }} />);
    await waitFor(() => expect(host.admission.admit).toHaveBeenCalledWith(expect.objectContaining({ id: 'example-quest' }), { settings: expect.any(Object) }));
    await screen.findByTestId('shell');
    expect(screen.queryByTestId('console')).toBeNull();
  });

  it('asks the server as the host\'s screen, and hands the signed-in viewer to identity', async () => {
    api.mockImplementation((path) => (path === 'api/v1/emulator/library'
      ? Promise.resolve({ ...library('battery'), viewer: { userId: 'user_5', screen: null, admitted: true } })
      : Promise.resolve({ users: [] })));
    const current = vi.fn(({ viewer } = {}) => viewer?.userId ?? null);
    const host = makeHost({ requestDevice: 'fleet:garage-tv', admission: null, identity: { ...makeHost().identity, current } });
    render(<GamePlayer host={host} renderShell={shell} />);
    fireEvent.click(await screen.findByText('Example Quest'));
    const c = await screen.findByTestId('console');
    expect(api).toHaveBeenCalledWith('api/v1/emulator/library', {}, 'GET', { headers: { 'X-Daylight-Device': 'fleet:garage-tv' } });
    expect(current).toHaveBeenCalledWith({ viewer: { userId: 'user_5', screen: null, admitted: true } });
    expect(c.dataset.user).toBe('user_5');
  });

  it('a page the server does not admit never boots a console, and says why', async () => {
    api.mockImplementation((path) => (path === 'api/v1/emulator/library'
      ? Promise.resolve({ ...library('none'), viewer: { userId: null, screen: null, admitted: false } })
      : Promise.resolve({})));
    const host = makeHost({ admission: null });
    render(<GamePlayer host={host} renderShell={shell} />);
    fireEvent.click(await screen.findByText('Example Quest'));
    expect(await screen.findByRole('status')).toHaveTextContent(/Sign in to play/);
    expect(screen.queryByTestId('console')).toBeNull();
  });

  it('a refused admission returns to the shell with nothing mounted', async () => {
    api.mockImplementation((path) => (path === 'api/v1/emulator/library' ? Promise.resolve(library('none')) : Promise.resolve({})));
    const host = makeHost({ admission: { admit: vi.fn(() => Promise.resolve({ matched: false })) } });
    render(<GamePlayer host={host} renderShell={shell} />);
    fireEvent.click(await screen.findByText('Example Quest'));
    await waitFor(() => expect(host.admission.admit).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId('console')).toBeNull();
    expect(screen.getByTestId('shell').dataset.input).toBe('1');
  });

  it('claims through host identity: verify, then persist under the verified user', async () => {
    api.mockImplementation((path) => {
      if (path === 'api/v1/emulator/library') return Promise.resolve(library('battery'));
      if (path.startsWith('api/v1/emulator/saves/')) return Promise.resolve({ users: [] });
      return Promise.resolve({});
    });
    const host = makeHost();
    render(<GamePlayer host={host} renderShell={shell} />);
    fireEvent.click(await screen.findByText('Example Quest'));
    await screen.findByTestId('console');
    await waitFor(() => expect(api).toHaveBeenCalledWith('api/v1/emulator/saves/gb/example-quest', {}, 'GET', expect.anything()));
    fireEvent.click(await screen.findByRole('button', { name: /save as me/i }));
    await waitFor(() => expect(host.identity.verify).toHaveBeenCalledWith('Save my game'));
    await waitFor(() => expect(screen.getByTestId('console').dataset.user).toBe('user_5'));
    expect(screen.getByTestId('console').dataset.persist).toBe('1');
    expect(host.identity.resolvePerson).toHaveBeenCalledWith('user_5');
  });

  it('cancelling the host prompt asks the host to cancel', async () => {
    api.mockImplementation((path) => (path === 'api/v1/emulator/library' ? Promise.resolve(library('none')) : Promise.resolve({})));
    const host = makeHost({ admission: { admit: vi.fn(() => new Promise(() => {})) } });
    render(<GamePlayer host={host} renderShell={shell} />);
    fireEvent.click(await screen.findByText('Example Quest'));
    fireEvent.click(await screen.findByTestId('prompt'));
    expect(host.identity.cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('prompt')).toBeNull();
  });

  it('reports play for the host device', async () => {
    api.mockImplementation((path) => (path === 'api/v1/emulator/library' ? Promise.resolve(library('none')) : Promise.resolve({})));
    render(<GamePlayer host={makeHost()} renderShell={shell} />);
    fireEvent.click(await screen.findByText('Example Quest'));
    await screen.findByTestId('console');
    await waitFor(() => {
      const observation = api.mock.calls.find(([p]) => p === 'api/v1/arcade-game-sessions/observations');
      expect(observation?.[1]).toMatchObject({ deviceId: 'garage-tv', surface: 'browser-emulator', userId: null });
    });
  });
});
