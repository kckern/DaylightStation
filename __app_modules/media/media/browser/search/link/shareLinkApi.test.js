import { describe, it, expect, vi } from 'vitest';
import { fetchLinkPreview, fetchShareTargets, playLinkOn } from './shareLinkApi.js';

const answer = (status, body) => vi.fn(async () => ({ ok: status < 400, status, json: async () => body }));

describe('shareLinkApi', () => {
  it('asks for the preview with the link encoded in the query, and reads a 404 as nothing', async () => {
    const fetcher = answer(404, { error: 'no_handler' });
    expect(await fetchLinkPreview('https://youtu.be/dQw4w9WgXcQ?si=x&t=3', { fetcher })).toBeNull();
    expect(fetcher.mock.calls[0][0]).toMatch(/\/api\/v1\/share\/preview\?url=https%3A%2F%2Fyoutu\.be%2FdQw4w9WgXcQ%3Fsi%3Dx%26t%3D3$/);
  });

  it('passes the abort signal through', async () => {
    const fetcher = answer(200, { kind: 'video' });
    const ctrl = new AbortController();
    await fetchLinkPreview('https://youtu.be/dQw4w9WgXcQ', { fetcher, signal: ctrl.signal });
    expect(fetcher.mock.calls[0][1].signal).toBe(ctrl.signal);
  });

  it('reads the targets', async () => {
    const fetcher = answer(200, { defaultTarget: 'office-tv', targets: [] });
    expect(await fetchShareTargets({ fetcher })).toEqual({ defaultTarget: 'office-tv', targets: [] });
    expect(fetcher.mock.calls[0][0]).toMatch(/\/api\/v1\/share\/targets$/);
  });

  it('plays by posting the link as JSON to the share link route for that target', async () => {
    const fetcher = answer(200, { kind: 'video', jobId: 's000000000001', target: 'office-tv' });
    expect(await playLinkOn('https://youtu.be/dQw4w9WgXcQ', 'office-tv', { from: 'Kitchen iPad', fetcher })).toEqual({ ok: true, jobId: 's000000000001' });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toMatch(/\/api\/v1\/share\/link$/);
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ url: 'https://youtu.be/dQw4w9WgXcQ', target: 'office-tv', from: 'Kitchen iPad' });
  });

  it('a refusal comes back as its status and error', async () => {
    expect(await playLinkOn('https://x.example/', 'office-tv', { fetcher: answer(422, { error: 'unusable_input' }) }))
      .toEqual({ ok: false, status: 422, error: 'unusable_input' });
  });
});
