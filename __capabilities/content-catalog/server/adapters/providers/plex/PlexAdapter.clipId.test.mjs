import { describe, expect, it, vi } from 'vitest';
import { PlexAdapter } from "./PlexAdapter.mjs";

/**
 * A surround clip's id is its recording's rating key plus the queue's `#n`
 * (`plex:349220#11`, surroundSegments.mjs). It used to fall through to the
 * container branch, where `/349220#11?...` lost everything after the `#`,
 * Plex answered with no title, and the title became the raw local id: the
 * play ledger stored "349220#11" and Played earlier showed it (2026-11-27).
 */
function adapter() {
  const plex = new PlexAdapter(
    { host: 'http://plex.test:32400', token: 't', logger: { error: vi.fn(), warn: vi.fn() } },
    { httpClient: { get: vi.fn(), post: vi.fn() }, logger: { error: vi.fn(), warn: vi.fn() } },
  );
  plex.client.getMetadata = vi.fn().mockResolvedValue({ MediaContainer: { Metadata: [{
    ratingKey: '349220', type: 'movie', title: 'Brahms: Symphony No. 4', thumb: '/library/metadata/349220/thumb/1', duration: 1691000,
  }] } });
  plex.client.getContainer = vi.fn().mockResolvedValue({ MediaContainer: {} });
  return plex;
}

describe('Plex clip ids (recording#n)', () => {
  it('describes a clip by its recording, never by the raw id', async () => {
    const plex = adapter();
    const item = await plex.getItem('plex:349220#11');
    expect(plex.client.getMetadata).toHaveBeenCalledWith('349220');
    expect(plex.client.getContainer).not.toHaveBeenCalled();
    expect(item.title).toBe('Brahms: Symphony No. 4');
    expect(item.thumbnail).toContain('/library/metadata/349220/thumb/1');
  });

  it('leaves real container paths alone', async () => {
    const plex = adapter();
    await plex.getItem('plex:library/sections/1/all');
    expect(plex.client.getContainer).toHaveBeenCalled();
  });
});
