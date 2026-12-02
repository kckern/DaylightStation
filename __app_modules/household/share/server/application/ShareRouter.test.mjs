import { describe, it, expect, vi } from 'vitest';
import { ShareRouter } from './ShareRouter.mjs';
import { ShareGateway } from './ShareGateway.mjs';

const quiet = { info() {}, warn() {}, debug() {} };
const handler = (preview) => ({ kind: 'media', matches: (url) => url.startsWith('https://x.example/'), accept: () => ({}), preview });

describe('ShareRouter.preview', () => {
  it('answers what the handler describes', async () => {
    const router = new ShareRouter({ handlers: [handler(async () => ({ kind: 'video', title: 'T' }))], logger: quiet });
    expect(await router.preview('https://x.example/a')).toEqual({ kind: 'video', title: 'T' });
  });

  it('a handler that throws: castable, and never the handler kind', async () => {
    const router = new ShareRouter({ handlers: [handler(async () => { throw new Error('boom'); })], logger: quiet });
    expect(await router.preview('https://x.example/a')).toEqual({ castable: true });
  });

  it('a handler that describes nothing: castable, and never the handler kind', async () => {
    const router = new ShareRouter({ handlers: [handler(async () => null)], logger: quiet });
    expect(await router.preview('https://x.example/a')).toEqual({ castable: true });
  });

  it('no handler takes the link: null', async () => {
    const router = new ShareRouter({ handlers: [handler(async () => null)], logger: quiet });
    expect(await router.preview('https://other.example/a')).toBeNull();
  });
});

describe('ShareRouter.route: a declined share goes to the fallback destination', () => {
  const LINK = 'Listen https://books.example/title/1?utm_source=x';
  const DECLINED = { declined: 'not-loaned', kind: 'audio', provider: 'libby' };
  const capturedAt = new Date(1_000_000);
  const declining = (answer = DECLINED) => ({ kind: 'media', matches: (url) => url.startsWith('https://books.example/'), accept: vi.fn(async () => answer) });
  const fakeGateway = ({ fallback = 'journal', delivered = { ok: true, entry: 'e1' }, allows = true } = {}) => ({
    has: (id) => id === 'journal',
    maxAgeMs: () => null,
    defaultFor: vi.fn(() => (fallback ? { id: fallback, label: 'Journal' } : null)),
    allows: vi.fn(() => allows),
    deliver: vi.fn(async () => delivered),
  });
  const logs = () => { const l = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() }; return l; };
  const input = { text: LINK, target: 'livingroom-tv', username: 'user_1', inputId: 'in_1', capturedAt, deviceKey: 'phone' };

  it('delivers the tracking-stripped text to the journal as the destination branch would, and answers kind journal', async () => {
    const gateway = fakeGateway();
    const logger = logs();
    const router = new ShareRouter({ handlers: [declining()], gateway, logger, clock: () => 1_000_000 });
    const out = await router.route(input);
    expect(out).toEqual({ routed: true, summary: { kind: 'journal', ok: true, declined: 'not-loaned', entry: 'e1' } });
    expect(gateway.deliver).toHaveBeenCalledWith('journal',
      { text: 'Listen https://books.example/title/1', url: 'https://books.example/title/1' },
      { username: 'user_1', inputId: 'in_1', capturedAt });
    expect(gateway.allows).toHaveBeenCalledWith('journal', 'phone', 'user_1');
    expect(logger.info).toHaveBeenCalledWith('share.declined', { kind: 'audio', provider: 'libby', reason: 'not-loaned', fallback: 'journal', outcome: 'saved' });
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('books.example');
  });

  it('no gateway, no fallback, or no username (a site link): not castable, nothing delivered', async () => {
    expect(await new ShareRouter({ handlers: [declining()], logger: quiet, clock: () => 1_000_000 }).route(input)).toEqual({ routed: false, reason: 'not_castable', declined: 'not-loaned' });
    const none = fakeGateway({ fallback: null });
    expect(await new ShareRouter({ handlers: [declining()], gateway: none, logger: quiet, clock: () => 1_000_000 }).route(input)).toEqual({ routed: false, reason: 'not_castable', declined: 'not-loaned' });
    const g = fakeGateway();
    expect(await new ShareRouter({ handlers: [declining()], gateway: g, logger: quiet, clock: () => 1_000_000 }).route({ ...input, username: null, inputId: null, deviceKey: null }))
      .toEqual({ routed: false, reason: 'not_castable', declined: 'not-loaned' });
    expect(g.deliver).not.toHaveBeenCalled();
  });

  it('a device the journal does not admit: not castable; one it cannot tell about yet: unavailable (retry later)', async () => {
    const refused = fakeGateway({ allows: false });
    expect(await new ShareRouter({ handlers: [declining()], gateway: refused, logger: quiet, clock: () => 1_000_000 }).route(input)).toEqual({ routed: false, reason: 'not_castable', declined: 'not-loaned' });
    const early = fakeGateway({ allows: null });
    expect(await new ShareRouter({ handlers: [declining()], gateway: early, logger: quiet, clock: () => 1_000_000 }).route(input)).toEqual({ routed: false, reason: 'unavailable' });
    expect(refused.deliver).not.toHaveBeenCalled();
    expect(early.deliver).not.toHaveBeenCalled();
  });

  it('a source that could not answer (declined unavailable) is never saved: unavailable, so the phone tries again', async () => {
    const gateway = fakeGateway();
    const logger = logs();
    const router = new ShareRouter({ handlers: [declining({ declined: 'unavailable', kind: 'audio', provider: 'libby' })], gateway, logger, clock: () => 1_000_000 });
    expect(await router.route(input)).toEqual({ routed: false, reason: 'unavailable', declined: 'unavailable' });
    expect(gateway.deliver).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('share.declined', { kind: 'audio', provider: 'libby', reason: 'unavailable', fallback: null, outcome: 'retry' });
  });

  it('logs the outcome: refused for a device the journal does not admit, retry when it cannot tell yet', async () => {
    for (const [allows, outcome] of [[false, 'refused'], [null, 'retry']]) {
      const logger = logs();
      await new ShareRouter({ handlers: [declining()], gateway: fakeGateway({ allows }), logger, clock: () => 1_000_000 }).route(input);
      expect(logger.info).toHaveBeenCalledWith('share.declined', { kind: 'audio', provider: 'libby', reason: 'not-loaned', fallback: 'journal', outcome });
    }
  });

  it('the destination is chosen for the stripped text and link', async () => {
    const gateway = fakeGateway();
    await new ShareRouter({ handlers: [declining()], gateway, logger: quiet, clock: () => 1_000_000 }).route(input);
    expect(gateway.defaultFor).toHaveBeenCalledWith({ text: 'Listen https://books.example/title/1', url: 'https://books.example/title/1' });
  });

  it('a delivery that fails answers the delivery\'s own reason', async () => {
    const limited = fakeGateway({ delivered: { ok: false, reason: 'daily_limit', retryAfterSeconds: 60 } });
    expect(await new ShareRouter({ handlers: [declining()], gateway: limited, logger: quiet, clock: () => 1_000_000 }).route(input)).toEqual({ routed: false, reason: 'daily_limit', retryAfterSeconds: 60 });
  });

  it('with the real ShareGateway: the configured fallback takes it, its device binding honoured', async () => {
    const delivered = [];
    const journal = { id: 'journal', label: 'Journalist', accepts: (s) => s.text.trim().length > 0,
      allows: (key, user) => key === 'phone' && user === 'user_1',
      deliver: async (shared, sharer) => { delivered.push({ shared, sharer }); return { ok: true }; } };
    const gateway = new ShareGateway({ destinations: [journal], fallback: 'journal', logger: quiet });
    const router = new ShareRouter({ handlers: [declining()], gateway, logger: quiet, clock: () => 1_000_000 });
    expect(await router.route(input)).toEqual({ routed: true, summary: { kind: 'journal', ok: true, declined: 'not-loaned' } });
    expect(delivered[0].shared.text).toBe('Listen https://books.example/title/1');
    expect((await router.route({ ...input, deviceKey: 'tablet' })).reason).toBe('not_castable');
  });

  it('an accepted share is unchanged (no fallback)', async () => {
    const gateway = fakeGateway();
    const router = new ShareRouter({ handlers: [declining({ kind: 'audio', jobId: 's000000000001' })], gateway, logger: quiet, clock: () => 1_000_000 });
    expect(await router.route(input)).toEqual({ routed: true, summary: { kind: 'audio', jobId: 's000000000001' } });
    expect(gateway.deliver).not.toHaveBeenCalled();
  });
});
