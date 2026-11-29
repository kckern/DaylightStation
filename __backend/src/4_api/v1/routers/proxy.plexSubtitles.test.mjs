import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from '../../../../../tests/_lib/memory-http/request.mjs';
import { createProxyRouter } from './proxy.mjs';
import { RegistrySubtitleStreamGateway } from '../../../1_adapters/proxy/RegistrySubtitleStreamGateway.mjs';
import { GetSubtitleSidecar } from '../../../../../__capabilities/content-catalog/server/application/proxy/GetSubtitleSidecar.mjs';

// Sidecar subtitles: GET /proxy/plex/subtitles/:ratingKey/:streamId.vtt serves
// one TEXT subtitle stream as WebVTT. Nothing is minted and nothing is burned.
const SRT = Buffer.from('1\r\n00:03:35,950 --> 00:03:37,349\r\nIs Godzilla your favorite?\r\n');

function wired(readResult) {
  const adapter = { getSubtitleStream: vi.fn(async () => readResult), getMediaUrl: vi.fn() };
  const getSubtitleSidecar = new GetSubtitleSidecar({
    gateway: new RegistrySubtitleStreamGateway({ registry: new Map([['plex', adapter]]) }),
  });
  const mint = vi.fn();
  const a = express();
  a.use('/proxy', createProxyRouter({ mintPlaybackStream: { execute: mint }, getSubtitleSidecar, logger: { warn() {}, info() {} } }));
  return { a, adapter, mint };
}

describe('GET /proxy/plex/subtitles/:ratingKey/:streamId', () => {
  it('serves WebVTT for a text stream, read once, never minting', async () => {
    const { a, adapter, mint } = wired({ kind: 'found', bytes: SRT, codec: 'srt', external: true, language: 'eng' });
    const res = await request(a).get('/proxy/plex/subtitles/655577/1444228.vtt').expect(200);
    expect(res.headers['content-type']).toMatch(/^text\/vtt/);
    expect(res.text).toBe('WEBVTT\n\n1\n00:03:35.950 --> 00:03:37.349\nIs Godzilla your favorite?\n');
    await request(a).get('/proxy/plex/subtitles/655577/1444228.vtt').expect(200);
    expect(adapter.getSubtitleStream).toHaveBeenCalledTimes(1);
    expect(adapter.getSubtitleStream).toHaveBeenCalledWith('655577', '1444228');
    expect(mint).not.toHaveBeenCalled();
    expect(adapter.getMediaUrl).not.toHaveBeenCalled();
  });

  it('answers 415 for an image subtitle, 503 when Plex did not answer, 400 for junk ids', async () => {
    await request(wired({ kind: 'unsupported', reason: 'image-subtitle' }).a).get('/proxy/plex/subtitles/655577/1444227.vtt').expect(415);
    await request(wired({ kind: 'transient', reason: 'stream-unavailable' }).a).get('/proxy/plex/subtitles/655577/1444228.vtt').expect(503);
    await request(wired({ kind: 'found', bytes: SRT, codec: 'srt' }).a).get('/proxy/plex/subtitles/655577/x.vtt').expect(400);
  });

  it('a stream with no cues is not found, not an empty track', async () => {
    await request(wired({ kind: 'found', bytes: Buffer.from('garbage'), codec: 'srt' }).a).get('/proxy/plex/subtitles/1/2.vtt').expect(404);
  });
});

describe('GetSubtitleSidecar', () => {
  it('shares one upstream read between concurrent requests and keeps a bounded cache', async () => {
    let release;
    const gateway = { read: vi.fn(() => new Promise((r) => { release = () => r({ kind: 'found', bytes: SRT, codec: 'srt' }); })) };
    const uc = new GetSubtitleSidecar({ gateway, maxEntries: 1 });
    const p1 = uc.execute({ ratingKey: '1', streamId: '2' });
    const p2 = uc.execute({ ratingKey: '1', streamId: '2' });
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.kind).toBe('found');
    expect(r2).toBe(r1);
    expect(gateway.read).toHaveBeenCalledTimes(1);
    gateway.read.mockImplementation(async () => ({ kind: 'found', bytes: SRT, codec: 'srt' }));
    await uc.execute({ ratingKey: '1', streamId: '3' }); // evicts 1:2
    await uc.execute({ ratingKey: '1', streamId: '2' });
    expect(gateway.read).toHaveBeenCalledTimes(3);
  });

  it('does not cache a failure', async () => {
    const gateway = { read: vi.fn(async () => ({ kind: 'transient' })) };
    const uc = new GetSubtitleSidecar({ gateway });
    await uc.execute({ ratingKey: '1', streamId: '2' });
    await uc.execute({ ratingKey: '1', streamId: '2' });
    expect(gateway.read).toHaveBeenCalledTimes(2);
  });
});
