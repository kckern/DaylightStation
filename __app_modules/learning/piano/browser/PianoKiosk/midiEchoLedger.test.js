import { describe, expect, it, vi } from 'vitest';
import { ECHO_MIN_DELAY_MS, ECHO_WINDOW_MS, createEchoLedger, withoutEchoes } from './midiEchoLedger.js';

// The piano echoes every note we send it back to MIDI in, ~0.5-0.7 s later (2026-12-02/03 logs): the echo of a
// Listen is not the child.
describe('the echo ledger', () => {
  it('the window is 1200 ms after the note is due; an echo comes at least 150 ms after it', () => {
    expect(ECHO_WINDOW_MS).toBe(1200);
    expect(ECHO_MIN_DELAY_MS).toBe(150);
  });

  it('playing along: a key 50 ms after the note is due is the child\'s, and the echo after it is still dropped', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(64, 1000); // due at 1000
    expect(ledger.takeEcho(64, 1050)).toBeNull();
    expect(ledger.takeEcho(64, 1500)).toEqual({ pitch: 64, msSinceSent: 500 });
  });

  it('a note handed over early is judged from its due time: due 400 ms after hand-over, echo 500 ms after due', () => {
    const ledger = createEchoLedger();
    const handedOverAt = 1000;
    ledger.noteSent(60, handedOverAt + 400);
    expect(ledger.takeEcho(60, handedOverAt + 900)).toEqual({ pitch: 60, msSinceSent: 500 });
  });

  it('drops the same pitch 500 ms after a send, keeps it at 1300 ms', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(60, 1000);
    expect(ledger.takeEcho(60, 1500)).toEqual({ pitch: 60, msSinceSent: 500 });
    ledger.noteSent(60, 5000);
    expect(ledger.takeEcho(60, 6300)).toBeNull();
  });

  it('never drops a different pitch', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(60, 1000);
    expect(ledger.takeEcho(62, 1500)).toBeNull();
    expect(ledger.takeEcho(60, 1500)).not.toBeNull();
  });

  it('one send absorbs one echo: two sends of 72 absorb two echoes and no third', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(72, 1000);
    ledger.noteSent(72, 1200);
    expect(ledger.takeEcho(72, 1500)).toEqual({ pitch: 72, msSinceSent: 500 });
    expect(ledger.takeEcho(72, 1600)).toEqual({ pitch: 72, msSinceSent: 400 });
    expect(ledger.takeEcho(72, 1700)).toBeNull();
  });

  it('a key struck before the send is not its echo', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(60, 1000);
    expect(ledger.takeEcho(60, 900)).toBeNull();
  });

  it('entries older than the window expire', () => {
    const ledger = createEchoLedger();
    ledger.noteSent(60, 1000);
    ledger.noteSent(64, 3000);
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
    const echo = note(1500);
    expect([...withoutEchoes(new Map([[60, echo]]), decided, { ledger, onDrop }).keys()]).toEqual([]);
    expect(onDrop).toHaveBeenCalledWith({ pitch: 60, msSinceSent: 500 });
    // Re-read while held: still dropped, decided once.
    const real = note(1550);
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
    const held = new Map([[60, note(900)]]);
    expect(withoutEchoes(held, decided, { ledger })).toBe(held);
    ledger.noteSent(60, 1000);
    expect(withoutEchoes(held, decided, { ledger })).toBe(held);
    // The send is still there for its own echo.
    expect(ledger.size()).toBe(1);
  });
});
