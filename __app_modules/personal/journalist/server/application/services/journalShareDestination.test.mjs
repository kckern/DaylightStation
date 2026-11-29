import { describe, it, expect, vi } from 'vitest';
import { QuickInputIntake, QuickInputLedger, QuickInputEndpoint } from '../../../../../../__capabilities/quick-input/server/public.mjs';
import { createJournalShareDestination, journalInputId, clipUtf8 } from './journalShareDestination.mjs';

const logger = () => ({ info: vi.fn(), warn: vi.fn() });
const fakeEndpoint = (over = {}) => ({
  available: () => true,
  conversationFor: (u) => (u === 'user_1' ? 'telegram:b1_c2' : null),
  submit: vi.fn(async () => ({ kind: 'accepted', inputId: 'x' })),
  ...over,
});

describe('the Journalist as a share destination', () => {
  it('hands the shared text, verbatim and with its link, to the text intake as the user\'s conversation', async () => {
    const ep = fakeEndpoint();
    const log = logger();
    const d = createJournalShareDestination({ endpoint: () => ep, logger: log });
    const text = 'Worth reading https://example.com/a?utm_source=x&id=7';
    expect(await d.deliver({ text, url: 'https://example.com/a?utm_source=x&id=7' }, { username: 'user_1', inputId: 'in_1' })).toEqual({ ok: true });
    const cmd = ep.submit.mock.calls[0][0];
    expect(cmd).toMatchObject({ conversationId: 'telegram:b1_c2', username: 'user_1', inputId: 'sh_in_1', mimeType: 'text/plain' });
    expect(cmd.body.toString('utf8')).toBe(text);
    expect(log.info).toHaveBeenCalledWith('share.journal.saved', { bytes: Buffer.byteLength(text), duplicate: false });
    expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls])).not.toContain('example.com');
  });

  it('accepts any non-empty text, and nothing else', () => {
    const d = createJournalShareDestination({ endpoint: () => null });
    expect(d.accepts({ text: 'a note', url: null })).toBe(true);
    expect(d.accepts({ text: '   ', url: null })).toBe(false);
    expect(d.accepts({})).toBe(false);
  });

  it('a duplicate or resumed intake is still ok; the same share is one entry (same input id)', async () => {
    const ep = fakeEndpoint({ submit: vi.fn(async () => ({ kind: 'duplicate' })) });
    const d = createJournalShareDestination({ endpoint: () => ep, logger: logger() });
    expect(await d.deliver({ text: 'x' }, { username: 'user_1', inputId: 'in_1' })).toEqual({ ok: true });
  });

  it('not set up, no conversation, allowance used or a throw: a reason, never a throw', async () => {
    const d = (ep) => createJournalShareDestination({ endpoint: () => ep, logger: logger() });
    expect(await d(null).deliver({ text: 'x' }, { username: 'user_1' })).toEqual({ ok: false, reason: 'unavailable' });
    expect(await d(fakeEndpoint({ available: () => false })).deliver({ text: 'x' }, { username: 'user_1' })).toEqual({ ok: false, reason: 'unavailable' });
    expect(await d(fakeEndpoint()).deliver({ text: 'x' }, { username: 'stranger' })).toEqual({ ok: false, reason: 'unknown_user' });
    expect(await d(fakeEndpoint({ submit: async () => { throw new Error('boom'); } })).deliver({ text: 'x' }, { username: 'user_1' })).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('keeps a long text inside the intake\'s size limit IN BYTES, never ending inside a character', async () => {
    const ep = fakeEndpoint();
    const d = createJournalShareDestination({ endpoint: () => ep, logger: logger() });
    await d.deliver({ text: 'é'.repeat(20000) }, { username: 'user_1', inputId: 'i' });   // 2 bytes each
    const body = ep.submit.mock.calls[0][0].body;
    expect(body.length).toBeLessThanOrEqual(16 * 1024);
    expect(body.toString('utf8')).not.toContain('\uFFFD');
    expect(clipUtf8('abc', 2).toString()).toBe('ab');
    expect(clipUtf8('aé', 2).toString()).toBe('a');
  });

  it('an input id too long for the intake is HASHED, so two long ids stay two entries', async () => {
    expect(await journalInputId('in_1')).toBe('sh_in_1');
    const a = await journalInputId('x'.repeat(80) + 'a');
    const b = await journalInputId('x'.repeat(80) + 'b');
    expect(a).not.toBe(b);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(a).toMatch(/^sh_[A-Za-z0-9_-]+$/);
    expect(await journalInputId('bad id!')).toMatch(/^sh_[0-9a-f]{40}$/);
  });

  it('passes the moment the phone captured it as the recorded time', async () => {
    const ep = fakeEndpoint();
    const at = new Date('2026-11-28T10:00:00Z');
    await createJournalShareDestination({ endpoint: () => ep, logger: logger() }).deliver({ text: 'x' }, { username: 'user_1', inputId: 'i', capturedAt: at });
    expect(ep.submit.mock.calls[0][0].recordedAt).toBe(at.getTime());
    await createJournalShareDestination({ endpoint: () => ep, logger: logger() }).deliver({ text: 'x' }, { username: 'user_1', inputId: 'i2' });
    expect(ep.submit.mock.calls[1][0].recordedAt).toBeNull();
  });

  it('the Journalist\'s own device binding decides, in the destination\'s own words', () => {
    const ep = fakeEndpoint({ deviceAllowed: (id, user) => id === 'fleet:phone' && user === 'user_1' });
    const d = createJournalShareDestination({ endpoint: () => ep });
    expect(d.allows('phone', 'user_1')).toBe(true);
    expect(d.allows('phone', 'other')).toBe(false);
    expect(d.allows('tablet', 'user_1')).toBe(false);
    // Not built yet (early boot): not known, so the answer is a retryable 503, not a 403.
    expect(createJournalShareDestination({ endpoint: () => null }).allows('phone', 'user_1')).toBeNull();
    expect(d.maxAgeMs).toBeUndefined();
  });

  it('its daily allowance is reported with when it ends', async () => {
    const ep = fakeEndpoint({ submit: async () => ({ kind: 'daily_limit', retryAfterSeconds: 4200 }) });
    const d = createJournalShareDestination({ endpoint: () => ep, logger: logger() });
    expect(await d.deliver({ text: 'x' }, { username: 'user_1' })).toEqual({ ok: false, reason: 'daily_limit', retryAfterSeconds: 4200 });
  });
});

describe('end to end: the destination in front of a REAL intake, ledger and endpoint', () => {
  const buildReal = ({ limits } = {}) => {
    const files = new Map();
    const store = { read: (u) => (files.has(u) ? structuredClone(files.get(u)) : null), write: (u, d) => { files.set(u, structuredClone(d)); return true; } };
    const ledger = new QuickInputLedger({ store, clock: () => Date.UTC(2026, 10, 28, 20), limits });
    const entries = [];
    const intake = new QuickInputIntake({
      bot: 'journalist', kind: 'text', ledger, clock: () => Date.UTC(2026, 10, 28, 20),
      handler: { process: async (input) => { entries.push(input.body.toString('utf8')); return { state: {} }; } },
    });
    const endpoint = new QuickInputEndpoint({
      intake, deviceUsers: (key) => (key === 'phone' ? ['user_1'] : []), resolveConversationId: (u) => (u === 'user_1' ? 'telegram:b1_c2' : null),
    });
    return { destination: createJournalShareDestination({ endpoint: () => endpoint, logger: logger() }), entries };
  };

  it('the same share twice is one journal entry; a second distinct share is another', async () => {
    const { destination, entries } = buildReal();
    expect(await destination.deliver({ text: 'first' }, { username: 'user_1', inputId: 'in_1' })).toEqual({ ok: true });
    expect(await destination.deliver({ text: 'first' }, { username: 'user_1', inputId: 'in_1' })).toEqual({ ok: true });
    expect(entries).toEqual(['first']);
    await destination.deliver({ text: 'second' }, { username: 'user_1', inputId: 'in_2' });
    expect(entries).toEqual(['first', 'second']);
  });

  it('the Journalist\'s daily allowance ends it: daily_limit with a retry time', async () => {
    const { destination, entries } = buildReal({ limits: { inputs: 1 } });
    await destination.deliver({ text: 'one' }, { username: 'user_1', inputId: 'in_1' });
    const second = await destination.deliver({ text: 'two' }, { username: 'user_1', inputId: 'in_2' });
    expect(second).toMatchObject({ ok: false, reason: 'daily_limit' });
    expect(second.retryAfterSeconds).toBeGreaterThan(0);
    expect(entries).toEqual(['one']);
  });

  it('binds by the Journalist\'s own list', () => {
    const { destination } = buildReal();
    expect(destination.allows('phone', 'user_1')).toBe(true);
    expect(destination.allows('tablet', 'user_1')).toBe(false);
  });
});
