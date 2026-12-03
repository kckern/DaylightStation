import { describe, expect, it, vi } from 'vitest';
import { ECHO_EARLY_TOLERANCE_MS, ECHO_WINDOW_MS, createEchoLedger, withoutEchoes } from './midiEchoLedger.js';

// The piano echoes every note we send it back to MIDI in, +80 to +300 ms after the note is DUE (recorded 2026-12-02/03:
// first notes at due+81, due+94, due+130; later notes due+169 to due+293). The note is handed over up to ~400 ms
// before it is due. The echo of a Listen is not the child.
describe('the echo ledger', () => {
  it('an echo is a same-pitch note-on from 50 ms before to 1200 ms after the note is due', () => {
    expect(ECHO_WINDOW_MS).toBe(1200);
    expect(ECHO_EARLY_TOLERANCE_MS).toBe(50);
  });

  it('the recorded first-note echo: handed over at 19.454 s, due at 19.854 s, echoed at 19.935 s (due+81) is dropped', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(72, 19854);
    expect(ledger.takeEcho(72, 19935)).toEqual({ pitch: 72, msSinceSent: 81 });
  });

  it.each([94, 130, 169, 293])('the recorded echo at due+%i ms is dropped', (late) => {
    const ledger = createEchoLedger();
    ledger.noteSent(60, 10_000);
    expect(ledger.takeEcho(60, 10_000 + late)).toEqual({ pitch: 60, msSinceSent: late });
  });

  it('playing along early: a key 200 ms before the note is due is the child\'s, and the echo after it is still dropped', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(64, 1000);
    expect(ledger.takeEcho(64, 800)).toBeNull();
    expect(ledger.takeEcho(64, 1081)).toEqual({ pitch: 64, msSinceSent: 81 });
  });

  it('jitter: a same-pitch note-on 50 ms before the due time is taken as the echo; 51 ms before is not', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(64, 1000);
    expect(ledger.takeEcho(64, 949)).toBeNull();
    expect(ledger.takeEcho(64, 950)).toEqual({ pitch: 64, msSinceSent: -50 });
  });

  it('accepted cost: a key on the coach\'s note at its due time is taken as the echo, and the real echo counts as the key', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(64, 1000);
    expect(ledger.takeEcho(64, 1000)).not.toBeNull();
    expect(ledger.takeEcho(64, 1100)).toBeNull();
  });

  it('drops the same pitch at due+130, keeps it at due+1300', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(60, 1000);
    expect(ledger.takeEcho(60, 1130)).toEqual({ pitch: 60, msSinceSent: 130 });
    ledger.noteSent(60, 5000);
    expect(ledger.takeEcho(60, 6300)).toBeNull();
  });

  it('never drops a different pitch', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(60, 1000);
    expect(ledger.takeEcho(62, 1094)).toBeNull();
    expect(ledger.takeEcho(60, 1094)).not.toBeNull();
  });

  it('one send absorbs one echo: two sends of 72 absorb two echoes and no third', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(72, 1000);
    ledger.noteSent(72, 1200);
    expect(ledger.takeEcho(72, 1081)).toEqual({ pitch: 72, msSinceSent: 81 });
    expect(ledger.takeEcho(72, 1369)).toEqual({ pitch: 72, msSinceSent: 169 });
    expect(ledger.takeEcho(72, 1500)).toBeNull();
  });

  it('expiry is by due time, judged when a key arrives: a later send handed over ahead never shortens an earlier one\'s window', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(60, 1000);
    // A send due 1600 ms later is handed over before the first's echo arrives: the first send must survive it.
    ledger.noteSent(64, 2600);
    expect(ledger.size()).toBe(2);
    expect(ledger.takeEcho(60, 2150)).toEqual({ pitch: 60, msSinceSent: 1150 });
  });

  it('sends whose due time is more than the window before a key expire', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(60, 1000);
    ledger.noteSent(64, 3000);
    expect(ledger.takeEcho(67, 3100)).toBeNull();
    expect(ledger.size()).toBe(1);
  });
});

describe('withoutEchoes: the run\'s keys, the echoes taken out', () => {
  const note = (timestamp) => ({ velocity: 1, timestamp });

  it('drops an echoed note-on and keeps dropping it while it is down; its note-off follows it out', () => {
    const ledger = createEchoLedger();
    const decided = new Map();
    const onDrop = vi.fn();
    ledger.noteSent(60, 1000);
    const echo = note(1130);
    expect([...withoutEchoes(new Map([[60, echo]]), decided, { ledger, onDrop }).keys()]).toEqual([]);
    expect(onDrop).toHaveBeenCalledWith({ pitch: 60, msSinceSent: 130 });
    // Re-read while held: still dropped, decided once.
    const real = note(1180);
    expect([...withoutEchoes(new Map([[60, echo], [62, real]]), decided, { ledger, onDrop }).keys()]).toEqual([62]);
    expect(onDrop).toHaveBeenCalledTimes(1);
    // Up: forgotten; the next 60 is a new note-on, judged on its own (the ledger has no send left).
    const empty = new Map();
    expect(withoutEchoes(empty, decided, { ledger, onDrop })).toBe(empty);
    expect([...withoutEchoes(new Map([[60, note(1700)]]), decided, { ledger, onDrop }).keys()]).toEqual([60]);
  });

  it('a held real key is never re-judged against a later send', () => {
    const ledger = createEchoLedger();
    const decided = new Map();
    const held = new Map([[60, note(800)]]); // 200 ms before the next send is due: the child's
    expect(withoutEchoes(held, decided, { ledger })).toBe(held);
    ledger.noteSent(60, 1000);
    expect(withoutEchoes(held, decided, { ledger })).toBe(held);
    // The send is still there for its own echo.
    expect(ledger.size()).toBe(1);
  });
});
