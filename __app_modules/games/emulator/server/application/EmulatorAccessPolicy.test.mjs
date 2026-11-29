// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { EmulatorAccessPolicy, createPlayerVerification, SCAN_WINDOW_MS, PLAY_WINDOW_MS } from './EmulatorAccessPolicy.mjs';
import { createHmac } from 'node:crypto';
import { createRomTickets as makeTickets, TICKET_TTL_MS } from './romTickets.mjs';

const createRomTickets = ({ secret, ...rest }) => makeTickets({ sign: (t) => createHmac('sha256', secret).update(t).digest('base64url'), ...rest });

describe('createPlayerVerification', () => {
  it('a scan opens a short window to start; playing keeps a longer one open', () => {
    let t = 1_000_000;
    const v = createPlayerVerification({ now: () => t });
    v.recordScan('User_5');
    expect(v.isVerified('user_5')).toBe(true);
    t += SCAN_WINDOW_MS + 1;
    expect(v.isVerified('user_5')).toBe(false);
    v.recordScan('user_5');
    v.recordPlay('user_5');
    t += PLAY_WINDOW_MS - 1;
    expect(v.isVerified('user_5')).toBe(true);
    t += 2;
    expect(v.isVerified('user_5')).toBe(false);
  });

  it('a player never scanned is not verified', () => {
    expect(createPlayerVerification().isVerified('someone')).toBe(false);
  });
});

describe('EmulatorAccessPolicy', () => {
  const policy = (verified = () => true) => new EmulatorAccessPolicy({
    verification: { isVerified: verified, recordPlay() {} },
    effectScreens: () => ['garage-tv'],
    identityScreens: () => ['garage-tv'],
  });

  it('a signed-in person wins over a screen header on the same request', () => {
    expect(policy().callerOf({ user: { sub: 'u1' }, screen: { id: 'garage-tv' } })).toEqual({ userId: 'u1', screenId: null });
  });

  it('a config read that throws closes the door rather than opening it', () => {
    const p = new EmulatorAccessPolicy({
      verification: { isVerified: () => true },
      effectScreens: () => { throw new Error('unreadable'); },
      identityScreens: () => { throw new Error('unreadable'); },
    });
    expect(p.effects({ screenId: 'garage-tv' }).ok).toBe(false);
    expect(p.saveUser({ screenId: 'garage-tv' }, 'u1').ok).toBe(false);
  });

  it('a screen must name the player; a person need not', () => {
    expect(policy().saveUser({ screenId: 'garage-tv' }, null)).toMatchObject({ ok: false, code: 'player_required' });
    expect(policy().saveUser({ userId: 'U1' }, null)).toEqual({ ok: true, user: 'u1' });
  });
});

describe('createRomTickets', () => {
  it('a ticket names one game, survives a restart with the same secret, and expires', () => {
    let t = Date.UTC(2026, 10, 28, 12);
    const a = createRomTickets({ secret: 's', now: () => t });
    const ticket = a.issue('gb', 'g1');
    expect(createRomTickets({ secret: 's', now: () => t }).verify('gb', 'g1', ticket)).toBe(true);
    expect(createRomTickets({ secret: 'other', now: () => t }).verify('gb', 'g1', ticket)).toBe(false);
    expect(a.verify('gb', 'g2', ticket)).toBe(false);
    expect(a.verify('gb', 'g1', 'nonsense')).toBe(false);
    t += TICKET_TTL_MS + 2 * 24 * 3600 * 1000;
    expect(a.verify('gb', 'g1', ticket)).toBe(false);
  });

  it('repeats the same URL within a day so the browser cache holds', () => {
    let t = Date.UTC(2026, 10, 28, 1);
    const a = createRomTickets({ secret: 's', now: () => t });
    const first = a.issue('gb', 'g1');
    t += 60 * 60 * 1000;
    expect(a.issue('gb', 'g1')).toBe(first);
  });
});

describe('createPlayerVerification across a restart', () => {
  it('a verified player is still verified after the backend restarts', () => {
    let t = 5_000_000;
    let file = {};
    const store = { read: () => file, write: (s) => { file = JSON.parse(JSON.stringify(s)); } };
    const before = createPlayerVerification({ now: () => t, store });
    before.recordScan('user_5');
    before.recordPlay('user_5');
    t += 30 * 60 * 1000;
    const after = createPlayerVerification({ now: () => t, store });
    expect(after.isVerified('user_5')).toBe(true);
    expect(after.isVerified('user_4')).toBe(false);
  });

  it('an unreadable store starts empty instead of failing', () => {
    const v = createPlayerVerification({ store: { read: () => { throw new Error('bad'); }, write() {} } });
    expect(v.isVerified('user_5')).toBe(false);
  });
});
