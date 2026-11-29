import { describe, it, expect, vi } from 'vitest';
import { ShareGateway } from './ShareGateway.mjs';

const quiet = { info() {}, warn() {}, debug() {} };
const dest = (id, { accepts = () => true, label = id.toUpperCase(), preview, deliver } = {}) => ({
  id, label, accepts: vi.fn(accepts), deliver: deliver ?? vi.fn(async () => ({ ok: true })), ...(preview ? { preview } : {}),
});
const text = { text: 'hello', url: null };

describe('ShareGateway', () => {
  it('lists the destinations that accept, in priority order', () => {
    const g = new ShareGateway({ destinations: [dest('notebook', { accepts: (s) => !!s.url }), dest('journal')], logger: quiet });
    expect(g.destinationsFor(text).map((d) => d.id)).toEqual(['journal']);
    expect(g.destinationsFor({ text: 'x', url: 'https://a.example' }).map((d) => d.id)).toEqual(['notebook', 'journal']);
  });

  it('the default is the configured fallback when it accepts, else the first that does', () => {
    const ds = () => [dest('journal'), dest('notebook')];
    expect(new ShareGateway({ destinations: ds(), fallback: 'notebook', logger: quiet }).defaultFor(text)).toEqual({ id: 'notebook', label: 'NOTEBOOK' });
    expect(new ShareGateway({ destinations: ds(), fallback: 'gone', logger: quiet }).defaultFor(text).id).toBe('journal');
    expect(new ShareGateway({ destinations: [dest('journal', { accepts: () => false })], fallback: 'journal', logger: quiet }).defaultFor(text)).toBeNull();
  });

  it('config labels win over an adapter\'s own', () => {
    const g = new ShareGateway({ destinations: [dest('journal', { label: 'Journalist' })], labels: { journal: 'Journal' }, fallback: 'journal', logger: quiet });
    expect(g.defaultFor(text)).toEqual({ id: 'journal', label: 'Journal' });
  });

  it('previews the non-castable shape, with a title when the destination has one', async () => {
    const g = new ShareGateway({ destinations: [dest('journal', { preview: async () => ({ title: ' A page ' }) })], fallback: 'journal', logger: quiet });
    expect(await g.preview(text)).toEqual({ kind: 'text', castable: false, title: 'A page', destination: { id: 'journal', label: 'JOURNAL' }, destinations: [{ id: 'journal', label: 'JOURNAL' }] });
    const bare = new ShareGateway({ destinations: [dest('journal')], fallback: 'journal', logger: quiet });
    expect((await bare.preview(text)).title).toBeNull();
    const none = new ShareGateway({ destinations: [], logger: quiet });
    expect(await none.preview(text)).toEqual({ kind: 'text', castable: false, title: null, destination: null, destinations: [] });
  });

  it('a preview that throws never fails the answer', async () => {
    const g = new ShareGateway({ destinations: [dest('journal', { preview: async () => { throw new Error('x'); } })], fallback: 'journal', logger: quiet });
    expect((await g.preview(text)).destination.id).toBe('journal');
  });

  it('delivers to the chosen id; an unknown id is null; a throwing destination is unavailable', async () => {
    const journal = dest('journal');
    const g = new ShareGateway({ destinations: [journal, dest('bad', { deliver: async () => { throw new Error('boom'); } })], logger: quiet });
    expect(await g.deliver('journal', text, { username: 'u', inputId: 'i' })).toEqual({ ok: true });
    expect(journal.deliver).toHaveBeenCalledWith(text, { username: 'u', inputId: 'i' });
    expect(await g.deliver('nowhere', text, {})).toBeNull();
    expect(await g.deliver('bad', text, {})).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('refuses a destination that is not one', () => {
    expect(() => new ShareGateway({ destinations: [{ id: 'x' }] })).toThrow();
  });

  it('a destination\'s own binding: true, false, or unknown (null) when it cannot tell yet', () => {
    const g = new ShareGateway({ destinations: [dest('a'), { ...dest('b'), allows: () => false }, { ...dest('c'), allows: () => null }, { ...dest('d'), allows: () => true }], logger: quiet });
    expect(g.allows('a', 'k', 'u')).toBe(true);
    expect(g.allows('b', 'k', 'u')).toBe(false);
    expect(g.allows('c', 'k', 'u')).toBeNull();
    expect(g.allows('d', 'k', 'u')).toBe(true);
    expect(g.allows('none', 'k', 'u')).toBe(false);
  });
});
