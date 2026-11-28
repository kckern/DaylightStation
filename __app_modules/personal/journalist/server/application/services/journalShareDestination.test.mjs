import { describe, it, expect, vi } from 'vitest';
import { createJournalShareDestination } from './journalShareDestination.mjs';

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
    expect(await d(fakeEndpoint({ submit: async () => ({ kind: 'daily_limit' }) })).deliver({ text: 'x' }, { username: 'user_1' })).toEqual({ ok: false, reason: 'unavailable' });
    expect(await d(fakeEndpoint({ submit: async () => { throw new Error('boom'); } })).deliver({ text: 'x' }, { username: 'user_1' })).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('keeps a long text inside the intake\'s size limit', async () => {
    const ep = fakeEndpoint();
    await createJournalShareDestination({ endpoint: () => ep, logger: logger() }).deliver({ text: 'a'.repeat(40000) }, { username: 'user_1', inputId: 'i' });
    expect(ep.submit.mock.calls[0][0].body.length).toBeLessThanOrEqual(16 * 1024);
  });
});
