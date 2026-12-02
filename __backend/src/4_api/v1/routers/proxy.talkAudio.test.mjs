import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from '../../../../../tests/_lib/memory-http/request.mjs';
import { createProxyRouter } from './proxy.mjs';
import { ProxyMediaService } from '../../../../../__capabilities/content-catalog/server/application/proxy/ProxyMediaService.mjs';
import { TalkAudioRendition, InvalidTalkIdError } from '../../../../../__capabilities/content-catalog/server/adapters/text/TalkAudioRendition.mjs';

// The talk audio rendition (spec 7.6, B6):
// GET /proxy/local-content/stream/talk/<id>?stream=audio answers a cached .m4a
// with ranges; no other local-content type has one.
const tempFile = (bytes = '0123456789') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-audio-'));
  const file = path.join(dir, '12.m4a');
  fs.writeFileSync(file, bytes);
  return file;
};

function wired(getLocalContentAudio) {
  const proxyMediaService = {
    getLocalContentAudio: vi.fn(getLocalContentAudio),
    getLocalContentMedia: vi.fn(async () => ({ kind: 'not_found' })),
  };
  const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
  const a = express();
  a.use('/proxy', createProxyRouter({ proxyMediaService, logger }));
  return { a, proxyMediaService, logger };
}

describe('GET /proxy/local-content/stream/talk/*?stream=audio', () => {
  it('serves the m4a with ranges as audio/mp4, never the mp4', async () => {
    const file = tempFile();
    const { a, proxyMediaService } = wired(async () => file);
    const res = await request(a).get('/proxy/local-content/stream/talk/a/b/12?stream=audio').set('Range', 'bytes=0-3').expect(206);
    expect(res.headers['content-type']).toMatch(/^audio\/mp4/);
    expect(res.headers['content-range']).toBe('bytes 0-3/10');
    expect(res.headers['cache-control']).toBe('private, no-cache');
    expect(res.text).toBe('0123');
    expect(proxyMediaService.getLocalContentAudio).toHaveBeenCalledWith({ type: 'talk', mediaRef: 'a/b/12' });
    expect(proxyMediaService.getLocalContentMedia).not.toHaveBeenCalled();
    const whole = await request(a).get('/proxy/local-content/stream/talk/a/b/12?stream=audio').expect(200);
    expect(whole.text).toBe('0123456789');
  });

  it('the mp4 route (no ?stream=audio) keeps its long cache', async () => {
    const file = tempFile();
    const { a, proxyMediaService } = wired(async () => file);
    proxyMediaService.getLocalContentMedia.mockResolvedValue({
      kind: 'found', resource: { size: 10, mimeType: 'video/mp4', open: () => fs.createReadStream(file) },
    });
    const res = await request(a).get('/proxy/local-content/stream/talk/a/b/12').expect(200);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000');
    expect(proxyMediaService.getLocalContentAudio).not.toHaveBeenCalled();
  });

  it('422 for a type with no rendition, 404 for a talk with no video, 400 for a bad id, 503 when it cannot be made', async () => {
    const file = tempFile();
    const hymn = wired(async () => file);
    await request(hymn.a).get('/proxy/local-content/stream/hymn/12?stream=audio').expect(422, { error: 'no_audio_rendition' });
    expect(hymn.proxyMediaService.getLocalContentAudio).not.toHaveBeenCalled();
    await request(wired(async () => null).a).get('/proxy/local-content/stream/talk/a/b/99?stream=audio').expect(404);
    const invalid = wired(async () => { throw new InvalidTalkIdError(); });
    await request(invalid.a).get('/proxy/local-content/stream/talk/a/b.c/12?stream=audio').expect(400, { error: 'invalid_talk_id' });
    expect(invalid.logger.warn).not.toHaveBeenCalled();
    const failed = wired(async () => { throw new Error('ffmpeg 1'); });
    const res = await request(failed.a).get('/proxy/local-content/stream/talk/a/b/12?stream=audio').expect(503, { error: 'rendition_failed' });
    expect(res.headers['retry-after']).toBe('30');
    expect(failed.logger.warn).toHaveBeenCalledWith('proxy.talk-audio.failed', expect.objectContaining({ type: 'talk', path: 'a/b/12', error: 'ffmpeg 1' }));
  });

  it('a recently failed talk: Retry-After is the time left in the failure memory, logged at debug', async () => {
    const recent = (ms) => Object.assign(new Error('talk audio rendition failed recently'), { code: 'RENDITION_FAILED_RECENTLY', retryAfterMs: ms });
    const w = wired(async () => { throw recent(125_500); });
    const res = await request(w.a).get('/proxy/local-content/stream/talk/a/b/12?stream=audio').expect(503, { error: 'rendition_failed' });
    expect(res.headers['retry-after']).toBe('126');
    expect(w.logger.warn).not.toHaveBeenCalled();
    expect(w.logger.debug).toHaveBeenCalledWith('proxy.talk-audio.failed', expect.objectContaining({ code: 'RENDITION_FAILED_RECENTLY' }));
    const nearlyDone = wired(async () => { throw recent(10); });
    const soon = await request(nearlyDone.a).get('/proxy/local-content/stream/talk/a/b/12?stream=audio').expect(503);
    expect(soon.headers['retry-after']).toBe('1');
  });

  it('only the talk-id error is a 400: any other TypeError (a bug, an unconfigured service) is a logged 503', async () => {
    const other = wired(async () => { throw new TypeError('x is not a function'); });
    await request(other.a).get('/proxy/local-content/stream/talk/a/b/12?stream=audio').expect(503);
    expect(other.logger.warn).toHaveBeenCalledWith('proxy.talk-audio.failed', expect.objectContaining({ error: 'x is not a function' }));
    const denied = wired(async () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); });
    await request(denied.a).get('/proxy/local-content/stream/talk/a/b/12?stream=audio').expect(503);
    expect(denied.logger.warn).toHaveBeenCalledWith('proxy.talk-audio.failed', expect.objectContaining({ code: 'EACCES' }));
  });

  it('carries ETag and Last-Modified; a rebuilt file gets a new ETag; a matching If-None-Match is 304', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-audio-etag-'));
    fs.mkdirSync(path.join(base, 'video/readalong/talks/ldsgc/c'), { recursive: true });
    fs.writeFileSync(path.join(base, 'video/readalong/talks/ldsgc/c/12.mp4'), 'mp4');
    let bytes = 'first';
    const run = vi.fn(async (args) => { fs.writeFileSync(args[args.length - 1], bytes); });
    const proxyMediaService = new ProxyMediaService({
      repository: { findContentMedia() {}, findLocalContentMedia() {}, findMediaTreeResource() {} },
      talkAudio: new TalkAudioRendition({ mediaBasePath: base, run, logger: {} }),
    });
    const a = express();
    a.use('/proxy', createProxyRouter({ proxyMediaService, logger: { warn() {}, info() {} } }));
    const url = '/proxy/local-content/stream/talk/ldsgc/c/12?stream=audio';
    const one = await request(a).get(url).expect(200);
    expect(one.headers.etag).toMatch(/^W\/"/);
    expect(one.headers['last-modified']).toBeTruthy();
    await request(a).get(url).set('If-None-Match', one.headers.etag).expect(304);

    const m4a = path.join(base, '_derived/talk-audio/ldsgc/c/12.m4a');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(m4a, past, past); // older than its mp4: made again
    bytes = 'second, longer';
    const two = await request(a).get(url).expect(200);
    expect(run).toHaveBeenCalledTimes(2);
    expect(two.text).toBe('second, longer');
    expect(two.headers.etag).not.toBe(one.headers.etag);
  });

  it('through ProxyMediaService and the rendition: made once on first request, then served', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-audio-base-'));
    fs.mkdirSync(path.join(base, 'video/readalong/talks/ldsgc/ldsgc202510'), { recursive: true });
    fs.writeFileSync(path.join(base, 'video/readalong/talks/ldsgc/ldsgc202510/12.mp4'), 'mp4');
    const run = vi.fn(async (args) => { fs.writeFileSync(args[args.length - 1], 'm4a-bytes'); });
    const repository = { findContentMedia() {}, findLocalContentMedia() {}, findMediaTreeResource() {} };
    const proxyMediaService = new ProxyMediaService({
      repository,
      talkAudio: new TalkAudioRendition({ mediaBasePath: base, run, logger: {} }),
    });
    const a = express();
    a.use('/proxy', createProxyRouter({ proxyMediaService, logger: { warn() {}, info() {} } }));
    const url = '/proxy/local-content/stream/talk/ldsgc/ldsgc202510/12?stream=audio';
    const [one, two] = await Promise.all([request(a).get(url).expect(200), request(a).get(url).expect(200)]);
    expect(one.text).toBe('m4a-bytes');
    expect(two.text).toBe('m4a-bytes');
    expect(run).toHaveBeenCalledTimes(1);
    await request(a).get('/proxy/local-content/stream/talk/..%2F..%2Fetc/passwd?stream=audio').expect(400);
  });
});
