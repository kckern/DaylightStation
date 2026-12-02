import { describe, it, expect, vi } from 'vitest';
import { LibbySharedMediaSource, SYNC_MEMO_MS } from './LibbySharedMediaSource.mjs';
import { isDirectSource, isSharedMediaSource } from '../../../../../../__app_modules/media/media/server/application/share/ports/ISharedMediaSource.mjs';

const loan = (over = {}) => ({
  id: '265565', cardId: '111', websiteId: 77, type: { id: 'audiobook' }, title: 'The Hobbit', firstCreatorName: 'J. R. R. Tolkien',
  covers: { cover510Wide: { href: 'https://img1.od-cdn.com/510.jpg' }, cover300Wide: { href: 'https://img1.od-cdn.com/300.jpg' } },
  expireDate: '2999-01-01T00:00:00Z', ...over,
});

const NOW = Date.parse('2026-12-01T12:00:00Z');

function make(loans = [loan()], { now = () => NOW } = {}) {
  const client = { sync: vi.fn(async () => ({ loans })) };
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { source: new LibbySharedMediaSource({ client, logger, now }), client, logger };
}

describe('LibbySharedMediaSource', () => {
  it('is a direct shared media source', () => {
    const { source } = make();
    expect(isSharedMediaSource(source)).toBe(true);
    expect(isDirectSource(source)).toBe(true);
    expect(source.label).toBe('Libby audiobook');
    expect(source.imageHosts).toEqual(['od-cdn.com']);
  });

  describe('recognize', () => {
    const { source } = make();
    it.each([
      ['https://share.libbyapp.com/title/265565', '265565'],
      ['https://share.libbyapp.com/title/265565/', '265565'],
      ['https://share.libbyapp.com/title/265565?utm=x#frag', '265565'],
      ['https://SHARE.LIBBYAPP.COM/title/265565', '265565'],
      ['https://libbyapp.com/open/loan/111/265565', '111/265565'],
      ['https://libbyapp.com/open/loan/111/265565?x=1', '111/265565'],
      // Accepted leniency: the WHATWG URL parser normalises these to the same path before the ids are read.
      ['https://share.libbyapp.com\\title\\265565', '265565'],
      ['https://share.libbyapp.com//title//265565', '265565'],
      ['https://share.libbyapp.com/x/../title/./265565', '265565'],
      ['https://libbyapp.com//open/loan/111//265565', '111/265565'],
      ['https://share.libbyapp.com:443/title/265565', '265565'],
    ])('%s -> %s', (url, sourceId) => {
      expect(source.recognize(url)).toEqual({ provider: 'libby', sourceId });
    });

    it.each([
      'http://share.libbyapp.com/title/265565',
      'http://libbyapp.com/open/loan/111/265565',
      'https://share.libbyapp.com.evil.com/title/265565',
      'https://evil.com/share.libbyapp.com/title/265565',
      'https://libbyapp.com.evil.com/open/loan/111/265565',
      'https://evil-libbyapp.com/open/loan/111/265565',
      'https://user:pw@share.libbyapp.com/title/265565',
      'https://user@libbyapp.com/open/loan/111/265565',
      'https://share.libbyapp.com:8443/title/265565',
      'https://share.libbyapp.com/title/abc',
      'https://share.libbyapp.com/title/26a565',
      'https://share.libbyapp.com/title/',
      'https://share.libbyapp.com/title/265565/extra',
      'https://share.libbyapp.com/book/265565',
      'https://libbyapp.com/title/265565',
      'https://libbyapp.com/open/loan/abc/265565',
      'https://libbyapp.com/open/loan/111/x',
      'https://libbyapp.com/open/loan/111',
      'https://libbyapp.com/library/lapl/everything/page-1/265565',
      'https://www.libbyapp.com/open/loan/111/265565',
      'ftp://share.libbyapp.com/title/265565',
      'not a url', '', null, undefined,
    ])('rejects %s', (url) => {
      expect(source.recognize(url)).toBeNull();
    });
  });

  describe('resolve', () => {
    it('plays the active audiobook loan', async () => {
      const { source, client, logger } = make();
      const signal = new AbortController().signal;
      await expect(source.resolve('265565', { signal })).resolves.toEqual({
        contentId: 'libby:loan/111/265565', load: 'queue', mediaKind: 'audio', title: 'The Hobbit',
        channel: 'J. R. R. Tolkien', thumbnail: 'https://img1.od-cdn.com/510.jpg', durationSec: null,
      });
      expect(client.sync).toHaveBeenCalledWith({ signal });
      expect(logger.info).toHaveBeenCalledWith('libby.share.resolved', { titleId: '265565', outcome: 'played' });
    });

    it('matches numeric ids from the loan list', async () => {
      const { source } = make([loan({ id: 265565, cardId: 111 })]);
      expect((await source.resolve('111/265565')).contentId).toBe('libby:loan/111/265565');
    });

    it('takes the named card when two cards hold the title, else the first', async () => {
      const loans = [loan({ cardId: '111', title: 'A' }), loan({ cardId: '222', title: 'B' })];
      const { source } = make(loans);
      expect(await source.resolve('222/265565')).toMatchObject({ contentId: 'libby:loan/222/265565', title: 'B' });
      expect(await source.resolve('265565')).toMatchObject({ contentId: 'libby:loan/111/265565', title: 'A' });
    });

    it('declines a title not on loan, or on loan on another card', async () => {
      const { source, logger } = make();
      expect(await source.resolve('999')).toEqual({ declined: 'not-loaned' });
      expect(await source.resolve('222/265565')).toEqual({ declined: 'not-loaned' });
      expect(logger.info).toHaveBeenCalledWith('libby.share.resolved', { titleId: '999', outcome: 'not-loaned' });
    });

    it('declines an ebook', async () => {
      const { source } = make([loan({ type: { id: 'ebook' } })]);
      expect(await source.resolve('265565')).toEqual({ declined: 'not-audiobook' });
    });

    it('declines a loan with no type', async () => {
      const { source } = make([loan({ type: undefined })]);
      expect(await source.resolve('265565')).toEqual({ declined: 'not-audiobook' });
    });

    it('declines a loan expiring at or before now (expireDate or expires), on the injected clock', async () => {
      const at = new Date(NOW).toISOString();
      const after = new Date(NOW + 1).toISOString();
      expect(await make([loan({ expireDate: at })]).source.resolve('265565')).toEqual({ declined: 'not-loaned' });
      expect(await make([loan({ expireDate: undefined, expires: at })]).source.resolve('265565')).toEqual({ declined: 'not-loaned' });
      expect((await make([loan({ expireDate: after })]).source.resolve('265565')).contentId).toBe('libby:loan/111/265565');
      // A date in the real past is still active when the injected clock is earlier.
      const early = make([loan({ expireDate: '2000-01-01T00:00:00Z' })], { now: () => Date.parse('1999-01-01T00:00:00Z') });
      expect((await early.source.resolve('265565')).contentId).toBe('libby:loan/111/265565');
    });

    it('declines a loan missing its website identity as not-playable, at warn', async () => {
      const { source, logger } = make([loan({ websiteId: undefined })]);
      expect(await source.resolve('265565')).toEqual({ declined: 'not-playable' });
      expect(await make([loan({ websiteId: '  ' })]).source.resolve('265565')).toEqual({ declined: 'not-playable' });
      expect(logger.warn).toHaveBeenCalledWith('libby.share.resolved', { titleId: '265565', outcome: 'not-playable', reason: 'no-website-id' });
      expect(logger.info).not.toHaveBeenCalled();
    });

    it('falls back to the small cover, then null; creator null when absent', async () => {
      const a = await make([loan({ covers: { cover300Wide: { href: 'https://img1.od-cdn.com/300.jpg' } } })]).source.resolve('265565');
      expect(a.thumbnail).toBe('https://img1.od-cdn.com/300.jpg');
      const b = await make([loan({ covers: undefined, firstCreatorName: undefined, title: undefined })]).source.resolve('265565');
      expect(b).toMatchObject({ thumbnail: null, channel: null, title: null });
    });

    it('lets sync errors propagate', async () => {
      const { source, client } = make();
      client.sync.mockRejectedValueOnce(new Error('boom'));
      await expect(source.resolve('265565')).rejects.toThrow('boom');
    });

    it('lets a provider failure propagate (retried as unavailable)', async () => {
      const { source, client } = make();
      client.sync.mockRejectedValueOnce(Object.assign(new Error('Libby provider returned 503'), { code: 'LIBRARY_MEDIA_PROVIDER_FAILED' }));
      await expect(source.resolve('265565')).rejects.toThrow('503');
    });

    it.each(['LIBRARY_MEDIA_CREDENTIAL_REJECTED', 'LIBRARY_MEDIA_CREDENTIAL_UNAVAILABLE'])(
      'declines not-playable when the credential is refused (%s), at warn', async (code) => {
        const { source, client, logger } = make();
        client.sync.mockRejectedValueOnce(Object.assign(new Error('no credential'), { code }));
        expect(await source.resolve('111/265565')).toEqual({ declined: 'not-playable' });
        expect(logger.warn).toHaveBeenCalledWith('libby.share.resolved', { titleId: '265565', outcome: 'not-playable', reason: 'credential' });
        expect(logger.info).not.toHaveBeenCalled();
      });

    it('declines not-playable when the credential is refused on the re-read of a remembered miss', async () => {
      const { source, client, logger } = make([]);
      await source.resolve('265565');
      client.sync.mockRejectedValueOnce(Object.assign(new Error('401'), { code: 'LIBRARY_MEDIA_CREDENTIAL_REJECTED' }));
      expect(await source.resolve('265565')).toEqual({ declined: 'not-playable' });
      expect(logger.warn).toHaveBeenCalledWith('libby.share.resolved', { titleId: '265565', outcome: 'not-playable', reason: 'credential' });
    });

    it('rejects a malformed source id without a network call', async () => {
      const { source, client } = make();
      expect(await source.resolve('abc')).toEqual({ declined: 'not-loaned' });
      expect(await source.resolve('1/2/3')).toEqual({ declined: 'not-loaned' });
      expect(client.sync).not.toHaveBeenCalled();
    });

    it('reuses a sync for a short while (preview then send), then asks again', async () => {
      let t = 0;
      const { source, client } = make([loan()], { now: () => t });
      await source.resolve('265565');
      t = SYNC_MEMO_MS - 1;
      await source.resolve('111/265565');
      expect(client.sync).toHaveBeenCalledTimes(1);
      t = SYNC_MEMO_MS + 1;
      await source.resolve('265565');
      expect(client.sync).toHaveBeenCalledTimes(2);
    });

    it('reads again before declining a title missing from a remembered list (a loan just taken out)', async () => {
      let t = 0;
      const { source, client } = make([], { now: () => t });
      client.sync.mockResolvedValueOnce({ loans: [] });
      expect(await source.resolve('265565')).toEqual({ declined: 'not-loaned' });
      client.sync.mockResolvedValueOnce({ loans: [loan()] });
      t = 5_000;
      expect((await source.resolve('265565')).contentId).toBe('libby:loan/111/265565');
      expect(client.sync).toHaveBeenCalledTimes(2);
      // The fresh read is remembered: a hit within the window does not ask again.
      await source.resolve('265565');
      expect(client.sync).toHaveBeenCalledTimes(2);
    });

    it('a remembered miss re-read once still declines when Libby agrees', async () => {
      const { source, client } = make([]);
      expect(await source.resolve('265565')).toEqual({ declined: 'not-loaned' });
      expect(await source.resolve('265565')).toEqual({ declined: 'not-loaned' });
      expect(client.sync).toHaveBeenCalledTimes(2);
    });

    it('passes the signal to the new sync when the memo has expired', async () => {
      let t = 0;
      const { source, client } = make([loan()], { now: () => t });
      await source.resolve('265565');
      t = SYNC_MEMO_MS + 1;
      const signal = new AbortController().signal;
      await source.resolve('265565', { signal });
      expect(client.sync).toHaveBeenLastCalledWith({ signal });
    });

    it('two concurrent resolves: one aborted, the other plays', async () => {
      const { source, client } = make();
      client.sync.mockImplementation(({ signal } = {}) => new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(new Error('aborted')); return; }
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        setTimeout(() => resolve({ loans: [loan()] }), 5);
      }));
      const a = new AbortController();
      const first = source.resolve('265565', { signal: a.signal });
      const second = source.resolve('265565', { signal: new AbortController().signal });
      a.abort();
      await expect(first).rejects.toThrow('aborted');
      expect((await second).contentId).toBe('libby:loan/111/265565');
    });

    it('does not remember a failed sync', async () => {
      const { source, client } = make();
      client.sync.mockRejectedValueOnce(new Error('boom'));
      await expect(source.resolve('265565')).rejects.toThrow('boom');
      expect((await source.resolve('265565')).contentId).toBe('libby:loan/111/265565');
      expect(client.sync).toHaveBeenCalledTimes(2);
    });
  });
});
