import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from '../../../../../tests/_lib/memory-http/request.mjs';
import { createProxyRouter } from './proxy.mjs';
import { ProxyMediaService } from '../../../../../__capabilities/content-catalog/server/application/proxy/ProxyMediaService.mjs';
import { TalkAudioRendition } from '../../../../../__capabilities/content-catalog/server/adapters/text/TalkAudioRendition.mjs';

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
  const a = express();
  a.use('/proxy', createProxyRouter({ proxyMediaService, logger: { warn() {}, info() {} } }));
  return { a, proxyMediaService };
}

describe('GET /proxy/local-content/stream/talk/*?stream=audio', () => {
  it('serves the m4a with ranges as audio/mp4, never the mp4', async () => {
    const file = tempFile();
    const { a, proxyMediaService } = wired(async () => file);
    const res = await request(a).get('/proxy/local-content/stream/talk/a/b/12?stream=audio').set('Range', 'bytes=0-3').expect(206);
    expect(res.headers['content-type']).toMatch(/^audio\/mp4/);
    expect(res.headers['content-range']).toBe('bytes 0-3/10');
    expect(res.text).toBe('0123');
    expect(proxyMediaService.getLocalContentAudio).toHaveBeenCalledWith({ type: 'talk', mediaRef: 'a/b/12' });
    expect(proxyMediaService.getLocalContentMedia).not.toHaveBeenCalled();
    const whole = await request(a).get('/proxy/local-content/stream/talk/a/b/12?stream=audio').expect(200);
    expect(whole.text).toBe('0123456789');
  });

  it('422 for a type with no rendition, 404 for a talk with no video, 400 for a bad id, 503 when it cannot be made', async () => {
    const file = tempFile();
    const hymn = wired(async () => file);
    await request(hymn.a).get('/proxy/local-content/stream/hymn/12?stream=audio').expect(422, { error: 'no_audio_rendition' });
    expect(hymn.proxyMediaService.getLocalContentAudio).not.toHaveBeenCalled();
    await request(wired(async () => null).a).get('/proxy/local-content/stream/talk/a/b/99?stream=audio').expect(404);
    await request(wired(async () => { throw new TypeError('talk id must be plain path segments'); }).a)
      .get('/proxy/local-content/stream/talk/a/b.c/12?stream=audio').expect(400);
    await request(wired(async () => { throw new Error('ffmpeg 1'); }).a)
      .get('/proxy/local-content/stream/talk/a/b/12?stream=audio').expect(503, { error: 'rendition_failed' });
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
