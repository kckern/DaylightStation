// @vitest-environment daylight-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useNoteLauncher } from './useNoteLauncher.js';
import { buildLauncherSlots } from './launcherNotes.js';

vi.mock('../../../../../../frontend/src/lib/logging/Logger.js', () => ({
  default: () => ({ child: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }),
}));

const { slots } = buildLauncherSlots([
  { id: 'invaders', label: 'Invaders', icon: 'i', status: 'released' },
  { id: 'tetris', label: 'Tetris', icon: 't', status: 'released' },
]);

/** Build an activeNotes Map. All notes share a timestamp so combos read as held. */
const notes = (...nums) => new Map(nums.map(n => [n, { velocity: 100, timestamp: Date.now() }]));

function setup() {
  return renderHook(
    ({ activeNotes }) => useNoteLauncher({ activeNotes, slots }),
    { initialProps: { activeNotes: new Map() } }
  );
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

describe('useNoteLauncher', () => {
  it('starts closed with no game', () => {
    const { result } = setup();
    expect(result.current.isOpen).toBe(false);
    expect(result.current.activeGameId).toBeNull();
  });

  it('opens when the lowest and highest keys are struck together', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    expect(result.current.isOpen).toBe(true);
  });

  it('does not re-toggle while the combo keys stay down', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: notes(21, 108, 64) });   // still held, extra note
    expect(result.current.isOpen).toBe(true);
  });

  it('treats re-striking one combo key as the same gesture, not a new press', () => {
    // The latch clears only when BOTH keys are up. Let go of the top key and
    // re-strike it while the bottom one stays down and it is still one press --
    // otherwise a slightly ragged two-hand chord toggles twice and the launcher
    // flickers shut the moment it opens.
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    expect(result.current.isOpen).toBe(true);
    rerender({ activeNotes: notes(21) });             // top key up, bottom still down
    rerender({ activeNotes: notes(21, 108) });        // re-struck
    expect(result.current.isOpen).toBe(true);
  });

  it('closes when the combo is released and pressed again', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(21, 108) });
    expect(result.current.isOpen).toBe(false);
  });

  it('launches the game bound to a struck key', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(62) });            // D4 -> tetris
    expect(result.current.activeGameId).toBe('tetris');
    expect(result.current.isOpen).toBe(false);
  });

  it('ignores notes no key is bound to, so you can noodle over the menu', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(61) });            // C#4 - unbound
    rerender({ activeNotes: notes(64) });            // E4  - in range, but only 2 slots
    expect(result.current.isOpen).toBe(true);
    expect(result.current.activeGameId).toBeNull();
  });

  it('picks the lowest note when several are struck at once', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(62, 60) });
    expect(result.current.activeGameId).toBe('invaders');   // C4 wins
  });

  it('does not select a slot note that was already down when it opened', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(60) });                   // C4 held first
    rerender({ activeNotes: notes(60, 21, 108) });          // then the combo
    expect(result.current.isOpen).toBe(true);
    expect(result.current.activeGameId).toBeNull();
  });

  it('ignores slot notes struck while the launcher is closed', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(60) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(62) });
    expect(result.current.activeGameId).toBeNull();
    expect(result.current.isOpen).toBe(false);
  });

  it('closes on the 30s timeout and leaves the running game alone', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(60) });                   // start invaders
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(21, 108) });              // reopen over the game
    rerender({ activeNotes: new Map() });
    expect(result.current.isOpen).toBe(true);

    act(() => { vi.advanceTimersByTime(30000); });
    expect(result.current.isOpen).toBe(false);
    expect(result.current.activeGameId).toBe('invaders');   // game survives
  });

  it('does not reset the timeout when you play unbound notes', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });

    act(() => { vi.advanceTimersByTime(20000); });
    rerender({ activeNotes: notes(61) });                   // noodle
    rerender({ activeNotes: new Map() });
    act(() => { vi.advanceTimersByTime(10000); });

    expect(result.current.isOpen).toBe(false);
  });

  it('does not reset the timeout when the caller re-renders with a fresh options object', () => {
    // The caller will almost certainly pass `options={{}}` inline, minting a new
    // object every render. If the timeout effect keys off anything derived from
    // that identity, an idle re-render silently buys the launcher another 30s.
    const { result, rerender } = renderHook(
      ({ activeNotes }) => useNoteLauncher({ activeNotes, slots, options: {} }),
      { initialProps: { activeNotes: new Map() } }
    );
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });

    act(() => { vi.advanceTimersByTime(29000); });
    for (let i = 0; i < 5; i += 1) rerender({ activeNotes: new Map() });
    act(() => { vi.advanceTimersByTime(1000); });

    expect(result.current.isOpen).toBe(false);
  });

  it('holding the combo for 2s quits to free-play', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(60) });                   // start invaders
    expect(result.current.activeGameId).toBe('invaders');

    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(21, 108) });              // press and hold
    expect(result.current.isHolding).toBe(true);

    act(() => { vi.advanceTimersByTime(2000); });
    expect(result.current.activeGameId).toBeNull();
    expect(result.current.isOpen).toBe(false);
  });

  // A game that owns the edge-key hold (Sheet Music: it opens its own menu there)
  // gets the combo to itself; every other game keeps the launcher's gesture.
  const owning = () => renderHook(
    ({ activeNotes }) => useNoteLauncher({ activeNotes, slots, options: { gameOwnsCombo: (id) => id === 'tetris' } }),
    { initialProps: { activeNotes: new Map() } },
  );
  const launch = (rerender, note) => {
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(note) });
    rerender({ activeNotes: new Map() });
  };

  it('holding the edge keys in Sheet Music does not leave it', () => {
    const { result, rerender } = owning();
    launch(rerender, 62); // tetris, standing in for the owning entry
    expect(result.current.activeGameId).toBe('tetris');
    rerender({ activeNotes: notes(21, 108) });
    expect(result.current.isOpen).toBe(false); // the tap does not open the launcher over it
    expect(result.current.isHolding).toBe(false); // and no quit ring counts
    act(() => { vi.advanceTimersByTime(3000); });
    expect(result.current.activeGameId).toBe('tetris');
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(21, 108) });
    act(() => { vi.advanceTimersByTime(3000); });
    expect(result.current.activeGameId).toBe('tetris');
    expect(result.current.isOpen).toBe(false);
  });

  it('holding them in any other game still leaves, as before', () => {
    const { result, rerender } = owning();
    launch(rerender, 60); // invaders does not own the hold
    expect(result.current.activeGameId).toBe('invaders');
    rerender({ activeNotes: notes(21, 108) });
    expect(result.current.isHolding).toBe(true);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(result.current.activeGameId).toBeNull();
  });

  it('cancels the quit when the combo is released raggedly, one key at a time', () => {
    // Two hands come off a piano unevenly. Letting the top key go at 1.2s
    // while a finger still rests on A0 has BROKEN the combo — the spec says
    // held continuously — so the running game must survive.
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(60) });                   // start invaders
    rerender({ activeNotes: new Map() });

    rerender({ activeNotes: notes(21, 108) });              // press and hold
    expect(result.current.isHolding).toBe(true);
    act(() => { vi.advanceTimersByTime(1200); });

    rerender({ activeNotes: notes(21) });                   // top key up, A0 still down
    expect(result.current.isHolding).toBe(false);

    act(() => { vi.advanceTimersByTime(3000); });
    expect(result.current.activeGameId).toBe('invaders');   // NOT force-quit
  });

  it('keeps the running game when the combo taps the launcher shut', () => {
    // The headline case for "dismissing preserves the game": an accidental
    // combo mid-Tetris opens the launcher, a second combo shuts it, and
    // Tetris is still there.
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(60) });                   // start invaders
    rerender({ activeNotes: new Map() });

    rerender({ activeNotes: notes(21, 108) });              // reopen over the game
    rerender({ activeNotes: new Map() });
    expect(result.current.isOpen).toBe(true);

    rerender({ activeNotes: notes(21, 108) });              // tap again -> close
    expect(result.current.isOpen).toBe(false);
    expect(result.current.activeGameId).toBe('invaders');
  });

  it('arms the quit even on the press that closed the launcher', () => {
    // "Held for 2s quits" is true from ANY state, including the press whose
    // tap-half shut the launcher.
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(60) });                   // start invaders
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(21, 108) });              // reopen
    rerender({ activeNotes: new Map() });

    rerender({ activeNotes: notes(21, 108) });              // this press CLOSES it...
    expect(result.current.isOpen).toBe(false);
    act(() => { vi.advanceTimersByTime(2000); });           // ...and keeps holding
    expect(result.current.activeGameId).toBeNull();
  });

  it('honours every timing override passed in options', () => {
    const { result, rerender } = renderHook(
      ({ activeNotes }) => useNoteLauncher({
        activeNotes,
        slots,
        options: { comboNotes: [36, 96], comboWindowMs: 50, timeoutMs: 5000, holdExitMs: 500 },
      }),
      { initialProps: { activeNotes: new Map() } }
    );

    rerender({ activeNotes: notes(21, 108) });              // the DEFAULT combo
    expect(result.current.isOpen).toBe(false);              // ...is not this board's

    rerender({ activeNotes: notes(36, 96) });               // the override combo
    expect(result.current.isOpen).toBe(true);
    expect(result.current.timeoutMs).toBe(5000);

    act(() => { vi.advanceTimersByTime(500); });            // shorter hold window
    expect(result.current.activeGameId).toBeNull();
    expect(result.current.isOpen).toBe(false);
  });

  it('a released combo is a tap, not a hold', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    act(() => { vi.advanceTimersByTime(500); });
    rerender({ activeNotes: new Map() });
    expect(result.current.isHolding).toBe(false);

    act(() => { vi.advanceTimersByTime(3000); });
    expect(result.current.isOpen).toBe(true);               // still open, not quit
  });

  it('re-opens normally after a hold-to-quit', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    act(() => { vi.advanceTimersByTime(2000); });           // quit to free-play
    expect(result.current.isOpen).toBe(false);
    expect(result.current.isHolding).toBe(false);

    rerender({ activeNotes: new Map() });                   // release
    rerender({ activeNotes: notes(21, 108) });              // press again
    expect(result.current.isOpen).toBe(true);
  });

  it('dismiss() closes without disturbing the running game', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(60) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });

    act(() => { result.current.dismiss('escape'); });
    expect(result.current.isOpen).toBe(false);
    expect(result.current.activeGameId).toBe('invaders');
  });

  it('exitGame() quits the running game and closes the launcher', () => {
    // What a game's own quit button and the crash boundary call. Unlike
    // dismiss(), this one is meant to cost you the game.
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(60) });                   // start invaders
    expect(result.current.activeGameId).toBe('invaders');

    act(() => { result.current.exitGame('quit-button'); });
    expect(result.current.activeGameId).toBeNull();
    expect(result.current.isOpen).toBe(false);
  });

  it('exitGame() closes an open launcher too', () => {
    const { result, rerender } = setup();
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(60) });
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(21, 108) });              // launcher open over the game
    rerender({ activeNotes: new Map() });
    expect(result.current.isOpen).toBe(true);

    act(() => { result.current.exitGame('crash'); });
    expect(result.current.isOpen).toBe(false);
    expect(result.current.activeGameId).toBeNull();
  });

  it('honours an initialGame for URL deep-links', () => {
    const { result } = renderHook(() =>
      useNoteLauncher({ activeNotes: new Map(), slots, initialGame: 'tetris' })
    );
    expect(result.current.activeGameId).toBe('tetris');
    expect(result.current.isOpen).toBe(false);
  });

  it('survives a caller with no MIDI map yet', () => {
    // useMidiSubscription always hands back a Map, but Task 6 wires this hook
    // above that hook's own readiness -- rendering before MIDI exists must not
    // throw, it must just sit there closed.
    const { result } = renderHook(() => useNoteLauncher({ activeNotes: undefined, slots }));
    expect(result.current.isOpen).toBe(false);
    expect(result.current.activeGameId).toBeNull();
  });

  it('leaves no timers behind on unmount', () => {
    const { rerender, unmount } = setup();
    rerender({ activeNotes: notes(21, 108) });   // launcher open AND combo held:
    expect(vi.getTimerCount()).toBeGreaterThan(0); // both timers armed
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

// Re-picking the game already on screen used to be a no-op setState, so the
// component never remounted. If that game was FINISHED, the completed board
// stayed up and swallowed every note — reported 2026-08-18 as checkers being
// "stuck, can't make a move", with nothing logged because the games' own
// gameOver guards return before any telemetry.
describe('useNoteLauncher launch identity', () => {
  const openAndPick = (result, rerender, note) => {
    rerender({ activeNotes: notes(21, 108) });   // open the launcher
    rerender({ activeNotes: new Map() });        // release the combo
    rerender({ activeNotes: notes(note) });      // strike the slot key
    rerender({ activeNotes: new Map() });
  };

  it('bumps the launch nonce every time a game is picked, same id or not', () => {
    const { result, rerender } = setup();
    expect(result.current.launchNonce).toBe(0);

    openAndPick(result, rerender, 60);
    const first = result.current.launchNonce;
    expect(result.current.activeGameId).toBe('invaders');
    expect(first).toBeGreaterThan(0);

    // Same game again — the id does not change, so only the nonce can tell the
    // renderer that this is a NEW game and the old one must be torn down.
    openAndPick(result, rerender, 60);
    expect(result.current.activeGameId).toBe('invaders');
    expect(result.current.launchNonce).toBeGreaterThan(first);
  });

  it('does not bump the nonce on exit — that unmounts on its own', () => {
    const { result, rerender } = setup();
    openAndPick(result, rerender, 60);
    const afterLaunch = result.current.launchNonce;
    act(() => { result.current.exitGame('test'); });
    expect(result.current.activeGameId).toBeNull();
    expect(result.current.launchNonce).toBe(afterLaunch);
  });
});

// A game was picked while the roster had never been shown, so it ran as a guest
// and chess filed the record under nobody. The first level of the pick has to be
// able to hold the floor.
describe('useNoteLauncher selectionPaused', () => {
  const open = (rerender) => {
    rerender({ activeNotes: notes(21, 108) });
    rerender({ activeNotes: new Map() });
  };

  it('does not start a game while the roster still owes an answer', () => {
    const { result, rerender } = renderHook(
      ({ activeNotes, selectionPaused }) => useNoteLauncher({ activeNotes, slots, selectionPaused }),
      { initialProps: { activeNotes: new Map(), selectionPaused: true } },
    );
    open((p) => rerender({ ...p, selectionPaused: true }));
    rerender({ activeNotes: notes(60), selectionPaused: true });
    expect(result.current.activeGameId).toBeNull();
  });

  it('starts one again once the roster has been answered', () => {
    const { result, rerender } = renderHook(
      ({ activeNotes, selectionPaused }) => useNoteLauncher({ activeNotes, slots, selectionPaused }),
      { initialProps: { activeNotes: new Map(), selectionPaused: false } },
    );
    rerender({ activeNotes: notes(21, 108), selectionPaused: false });
    rerender({ activeNotes: new Map(), selectionPaused: false });
    rerender({ activeNotes: notes(60), selectionPaused: false });
    expect(result.current.activeGameId).toBe('invaders');
  });
});

// The top key is BOTH half the opening combo and the "change player" key. Two
// keys struck together almost never land in one event, so if the TOP one
// registers first it looks exactly like a lone press — and the combo demanded a
// new player every other time. Logged in production as launcher.dismissed
// {combo} and launcher.user-requested {103} in the same second.
describe('useNoteLauncher top key vs. combo', () => {
  it('does not ask for a player when the combo arrives TOP KEY FIRST', () => {
    const onRequestUser = vi.fn();
    const { rerender } = renderHook(
      ({ activeNotes }) => useNoteLauncher({ activeNotes, slots, onRequestUser }),
      { initialProps: { activeNotes: new Map() } },
    );
    rerender({ activeNotes: notes(108) });        // top key lands first
    rerender({ activeNotes: notes(108, 21) });    // its partner a beat later
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onRequestUser).not.toHaveBeenCalled();
  });

  it('still asks when the top key really is played alone', () => {
    const onRequestUser = vi.fn();
    const { rerender } = renderHook(
      ({ activeNotes }) => useNoteLauncher({ activeNotes, slots, onRequestUser }),
      { initialProps: { activeNotes: new Map() } },
    );
    rerender({ activeNotes: notes(21, 108) });    // open it
    rerender({ activeNotes: new Map() });
    rerender({ activeNotes: notes(108) });        // top key, on its own
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onRequestUser).toHaveBeenCalledTimes(1);
  });

  it('does not ask when the combo arrives bottom-first either', () => {
    const onRequestUser = vi.fn();
    const { rerender } = renderHook(
      ({ activeNotes }) => useNoteLauncher({ activeNotes, slots, onRequestUser }),
      { initialProps: { activeNotes: new Map() } },
    );
    rerender({ activeNotes: notes(21) });
    rerender({ activeNotes: notes(21, 108) });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onRequestUser).not.toHaveBeenCalled();
  });
});

// A schoolwork denial must never trap the remembered player.
it('allows changing player while game selection is paused', () => {
  const onRequestUser = vi.fn();
  const { result, rerender } = renderHook(
    ({ activeNotes }) => useNoteLauncher({ activeNotes, slots, selectionPaused: true, onRequestUser }),
    { initialProps: { activeNotes: new Map() } },
  );
  rerender({ activeNotes: notes(21, 108) });
  rerender({ activeNotes: new Map() });
  rerender({ activeNotes: notes(60) });
  expect(result.current.activeGameId).toBeNull();
  rerender({ activeNotes: new Map() });
  rerender({ activeNotes: notes(108) });
  act(() => vi.advanceTimersByTime(301));
  expect(onRequestUser).toHaveBeenCalledTimes(1);
  expect(result.current.activeGameId).toBeNull();
});
