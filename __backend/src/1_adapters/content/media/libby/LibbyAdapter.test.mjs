import { describe, expect, it, vi } from 'vitest';
import { LibbyAdapter } from './LibbyAdapter.mjs';

const loan = Object.freeze({
  cardId: '123456789', titleId: '9999999', title: 'A Test Book', subtitle: 'A Subtitle', author: 'Author', narrator: 'Narrator',
  description: 'A book', thumbnail: null, expiresAt: Date.parse('2026-10-01T00:00:00Z'),
  parts: Object.freeze([
    Object.freeze({ key: 'part-a', index: 0, title: 'Part 1', duration: 61.5, contentLength: 1234, mimeType: 'audio/mpeg', upstreamUrl: 'https://od-cdn.com/a.mp3', headers: Object.freeze({}) }),
    Object.freeze({ key: 'part-b', index: 1, title: 'Part 2', duration: 42, contentLength: 900, mimeType: 'audio/mpeg', upstreamUrl: 'https://od-cdn.com/b.mp3', headers: Object.freeze({}) }),
  ]),
});

function adapter() {
  const issue = vi.fn(({ part }) => ({ handle: `handle-${part.key}` }));
  return {
    issue,
    value: new LibbyAdapter({
      client: { openLoan: vi.fn(async () => loan) },
      leases: { issue },
      proxyPath: '/api/v1/proxy/libby/stream',
    }),
  };
}

describe('LibbyAdapter', () => {
  it('exposes the explicit open-link identity as a queueable audiobook container', async () => {
    const { value } = adapter();
    const item = await value.getItem('loan/123456789/9999999');
    expect(item).toMatchObject({
      id: 'libby:loan/123456789/9999999', source: 'libby', title: 'A Test Book',
      itemType: 'container', childCount: 2, mediaType: 'audio',
    });
    expect(value.getCapabilities(item)).toEqual(['listable', 'queueable']);
  });

  it('resolves durable child IDs to opaque per-part lease URLs in spine order', async () => {
    const { value, issue } = adapter();
    const parts = await value.resolvePlayables('loan/123456789/9999999');
    expect(parts.map((part) => ({ id: part.id, mediaUrl: part.mediaUrl, duration: part.duration }))).toEqual([
      { id: 'libby:loan/123456789/9999999/part/part-a', mediaUrl: '/api/v1/proxy/libby/stream/handle-part-a', duration: 61.5 },
      { id: 'libby:loan/123456789/9999999/part/part-b', mediaUrl: '/api/v1/proxy/libby/stream/handle-part-b', duration: 42 },
    ]);
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it('publishes opaque artwork identity and fulfillment metadata on the book and parts', async () => {
    const { value } = adapter();
    const book = await value.getItem('loan/123456789/9999999');
    const parts = await value.resolvePlayables('loan/123456789/9999999');

    expect(book).toMatchObject({
      title: 'A Test Book',
      thumbnail: '/api/v1/proxy/libby/cover/123456789/9999999',
      metadata: { subtitle: 'A Subtitle', author: 'Author', narrator: 'Narrator' },
    });
    expect(parts[0]).toMatchObject({
      thumbnail: '/api/v1/proxy/libby/cover/123456789/9999999',
      metadata: { subtitle: 'A Subtitle', parentTitle: 'A Test Book', partIndex: 0 },
    });
    expect(JSON.stringify([book, ...parts])).not.toContain('od-cdn.com');
  });

  it('declares the book and every part an audiobook (an ordered work, resumed in its part)', async () => {
    const { value } = adapter();
    const book = await value.getItem('loan/123456789/9999999');
    const parts = await value.resolvePlayables('loan/123456789/9999999');
    const part = await value.getItem('loan/123456789/9999999/part/part-b');

    expect(book.metadata.libraryKind).toBe('books');
    expect(parts.length).toBeGreaterThan(0);
    for (const p of parts) expect(p.metadata.libraryKind).toBe('books');
    expect(part.metadata.libraryKind).toBe('books');
    // Continue listening folds a book's parts into one row by the book's id.
    for (const p of parts) expect(p.metadata.parentId).toBe(book.id.replace(/^libby:/, ''));
  });

  it('resolves a durable child ID without permitting a client-controlled upstream URL', async () => {
    const { value } = adapter();
    const part = await value.getItem('loan/123456789/9999999/part/part-b');
    expect(part).toMatchObject({
      id: 'libby:loan/123456789/9999999/part/part-b', mediaType: 'audio', resumable: true,
      mediaUrl: '/api/v1/proxy/libby/stream/handle-part-b',
    });
    expect(JSON.stringify(part)).not.toContain('listen.libbyapp.com');
  });

  it('fails closed for malformed IDs and unknown part keys', async () => {
    const { value, issue } = adapter();
    await expect(value.getItem('https://listen.libbyapp.com/a.mp3')).resolves.toBeNull();
    await expect(value.getItem('loan/123456789/9999999/part/missing')).resolves.toBeNull();
    expect(issue).not.toHaveBeenCalled();
  });

  it('reuses a recent authorized loan window across renderer re-resolution', async () => {
    let now = Date.parse('2026-09-22T16:00:00Z');
    const openLoan = vi.fn(async () => loan);
    const value = new LibbyAdapter({
      client: { openLoan },
      leases: { issue: ({ part }) => ({ handle: `handle-${part.key}` }) },
      now: () => now,
      loanReuseMs: 60_000,
    });

    await value.resolvePlayables('loan/123456789/9999999');
    await value.getItem('loan/123456789/9999999');
    await value.getItem('loan/123456789/9999999/part/part-a');
    expect(openLoan).toHaveBeenCalledTimes(1);

    now += 60_001;
    await value.resolvePlayables('loan/123456789/9999999');
    expect(openLoan).toHaveBeenCalledTimes(2);
  });

  it('never reuses a loan window at or beyond the provider loan expiry', async () => {
    let now = loan.expiresAt - 1;
    const openLoan = vi.fn(async () => loan);
    const value = new LibbyAdapter({
      client: { openLoan },
      leases: { issue: ({ part }) => ({ handle: `handle-${part.key}` }) },
      now: () => now,
      loanReuseMs: 60_000,
    });

    await value.resolvePlayables('loan/123456789/9999999');
    now = loan.expiresAt;
    await value.resolvePlayables('loan/123456789/9999999');
    expect(openLoan).toHaveBeenCalledTimes(2);
  });

  describe('stream leases are reused while they last (a re-list does not mint a new one per part)', () => {
    function leaseStore({ now = Date.now, lifeMs = 12 * 3_600_000 } = {}) {
      const live = new Map();
      let n = 0;
      const found = (handle) => (live.has(handle) ? { kind: 'found', lease: { absoluteExpiresAt: live.get(handle) } } : { kind: 'gone', reason: 'absent' });
      const leases = {
        issue: vi.fn(({ part }) => { n += 1; const handle = `h${n}-${part.key}`; live.set(handle, now() + lifeMs); return { handle }; }),
        peek: vi.fn(found),
        resolve: vi.fn(found),
        update: vi.fn((handle) => live.has(handle)),
      };
      return { leases, live };
    }

    it('getList twice issues one lease per part, not two; a gone lease is issued again', async () => {
      const { leases, live } = leaseStore();
      const value = new LibbyAdapter({ client: { openLoan: vi.fn(async () => loan) }, leases });
      const first = await value.getList('loan/123456789/9999999');
      const second = await value.getList('loan/123456789/9999999');
      expect(leases.issue).toHaveBeenCalledTimes(2);
      expect(second.map((p) => p.mediaUrl)).toEqual(first.map((p) => p.mediaUrl));

      live.delete('h1-part-a');
      const third = await value.getList('loan/123456789/9999999');
      expect(leases.issue).toHaveBeenCalledTimes(3);
      expect(third[0].mediaUrl).toBe('/api/v1/proxy/libby/stream/h3-part-a');
      expect(third[1].mediaUrl).toBe(first[1].mediaUrl);
    });

    it('a part item and the list share the part\'s lease', async () => {
      const { leases } = leaseStore();
      const value = new LibbyAdapter({ client: { openLoan: vi.fn(async () => loan) }, leases });
      const [a] = await value.getList('loan/123456789/9999999');
      const again = await value.getItem('loan/123456789/9999999/part/part-a');
      expect(again.mediaUrl).toBe(a.mediaUrl);
      expect(leases.issue).toHaveBeenCalledTimes(2);
    });

    it('a fresh fulfillment of the same borrow keeps the handles without touching the lease; a re-borrowed loan gets new ones', async () => {
      let now = Date.parse('2026-09-22T16:00:00Z');
      const { leases } = leaseStore({ now: () => now });
      let current = loan;
      const value = new LibbyAdapter({ client: { openLoan: vi.fn(async () => current) }, leases, now: () => now, loanReuseMs: 1000 });
      const first = await value.getList('loan/123456789/9999999');

      now += 2000;
      current = { ...loan, parts: loan.parts.map((p) => ({ ...p, upstreamUrl: `${p.upstreamUrl}?fresh` })) };
      const refetched = await value.getList('loan/123456789/9999999');
      expect(refetched.map((p) => p.mediaUrl)).toEqual(first.map((p) => p.mediaUrl));
      // Listing only peeks: the stream refreshes its own part, and a lease is kept alive by plays alone.
      expect(leases.resolve).not.toHaveBeenCalled();
      expect(leases.update).not.toHaveBeenCalled();

      now += 2000;
      current = { ...loan, expiresAt: loan.expiresAt + 14 * 86_400_000 };
      const reborrowed = await value.getList('loan/123456789/9999999');
      expect(leases.issue).toHaveBeenCalledTimes(4);
      expect(reborrowed[0].mediaUrl).not.toBe(first[0].mediaUrl);
    });

    it('a kept lease near its absolute end is not handed out again; one with hours left is', async () => {
      let now = Date.parse('2026-09-22T08:00:00Z');
      const { leases } = leaseStore({ now: () => now });
      const value = new LibbyAdapter({ client: { openLoan: vi.fn(async () => loan) }, leases, now: () => now, loanReuseMs: 0 });
      const first = await value.getList('loan/123456789/9999999');

      now += 2 * 3_600_000; // 10 h left: reused
      const later = await value.getList('loan/123456789/9999999');
      expect(later.map((p) => p.mediaUrl)).toEqual(first.map((p) => p.mediaUrl));
      expect(leases.issue).toHaveBeenCalledTimes(2);

      now += 9 * 3_600_000; // 1 h left: a play starting now would die mid-part
      const evening = await value.getList('loan/123456789/9999999');
      expect(leases.issue).toHaveBeenCalledTimes(4);
      expect(evening[0].mediaUrl).not.toBe(first[0].mediaUrl);
    });
  });

  it('two parts of one book on a cold cache open the loan once', async () => {
    let release;
    const openLoan = vi.fn(() => new Promise((resolve) => { release = () => resolve(loan); }));
    const value = new LibbyAdapter({ client: { openLoan }, leases: { issue: ({ part }) => ({ handle: part.key }) } });
    const both = Promise.all([
      value.getItem('loan/123456789/9999999/part/part-a'),
      value.getItem('loan/123456789/9999999/part/part-b'),
    ]);
    await Promise.resolve();
    release();
    const [a, b] = await both;
    expect(openLoan).toHaveBeenCalledTimes(1);
    expect([a.id, b.id]).toEqual(['libby:loan/123456789/9999999/part/part-a', 'libby:loan/123456789/9999999/part/part-b']);
  });

  it('a failed open is not kept: the next call opens again', async () => {
    const openLoan = vi.fn().mockRejectedValueOnce(new Error('sidecar down')).mockResolvedValue(loan);
    const value = new LibbyAdapter({ client: { openLoan }, leases: { issue: ({ part }) => ({ handle: part.key }) } });
    await expect(value.getItem('loan/123456789/9999999')).rejects.toThrow('sidecar down');
    await expect(value.getItem('loan/123456789/9999999')).resolves.toMatchObject({ title: 'A Test Book' });
    expect(openLoan).toHaveBeenCalledTimes(2);
  });
});
