// @vitest-environment node
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { YouTubeContentSource } from './YouTubeContentSource.mjs';
import { encodeStreamUrl } from "../../../../../../__capabilities/playback/server/domain/streamUrlCodec.mjs";
import { validateAdapter } from "../../../../../../__capabilities/content-catalog/server/application/ports/IContentSource.mjs";

const VID = 'F1sMvm6D-0Y';

function capturingLogger() {
  const events = [];
  const rec = (level) => (event, data) => events.push({ level, event, data });
  return { events, debug: rec('debug'), info: rec('info'), warn: rec('warn'), error: rec('error') };
}

// Fake Piped adapter: getStreamInfo(videoId, opts) -> info | null
function fakePiped(info) {
  return { getStreamInfo: async () => info };
}

// Fake stream adapter: getItem(compoundId) -> Item-ish | null, records calls
function fakeStream(item) {
  const calls = [];
  return {
    calls,
    getItem: async (id) => { calls.push(id); return item; },
  };
}

test('source + prefixes', () => {
  const a = new YouTubeContentSource({});
  assert.equal(a.source, 'youtube');
  assert.deepEqual(a.prefixes, [{ prefix: 'youtube' }]);
});

test('passes validateAdapter', () => {
  const a = new YouTubeContentSource({});
  assert.doesNotThrow(() => validateAdapter(a));
});

test('tier 1: Piped combined stream -> proxied video item, re-ided as youtube:<id>', async () => {
  const logger = capturingLogger();
  const piped = fakePiped({
    url: 'https://rr3.googlevideo.com/videoplayback?id=abc',
    mimeType: 'video/mp4',
    duration: 212,
    title: 'Big Match',
    thumbnailUrl: 'https://i.ytimg.com/vi/F1sMvm6D-0Y/hq.jpg',
  });
  const a = new YouTubeContentSource({ pipedAdapter: piped, streamAdapter: fakeStream(null), logger });

  const item = await a.getItem(`youtube:${VID}`);

  assert.equal(item.id, `youtube:${VID}`);
  assert.equal(item.mediaType, 'video');
  assert.equal(item.metadata.contentFormat, 'video');
  assert.equal(item.title, 'Big Match');
  assert.equal(item.duration, 212);
  // A stream-proxy descriptor; the proxied URL is minted later, not here.
  assert.deepEqual(item.mediaUrl, {
    kind: 'stream-proxy',
    sourceUrl: 'https://rr3.googlevideo.com/videoplayback?id=abc',
    profile: null,
  });
  // logs which strategy won
  assert.ok(logger.events.some(e => e.event === 'stream.resolve.selected' && e.data?.strategy === 'piped'));
});

test('tier 2: Piped unavailable -> delegates to stream adapter with base64url token, re-ided', async () => {
  const logger = capturingLogger();
  const streamItem = {
    id: 'stream:zzz',
    title: 'From Stream',
    thumbnail: null,
    mediaUrl: '/api/v1/proxy/stream?src=https%3A%2F%2Fx%2Fv.m3u8',
    mediaType: 'hls_video',
    duration: 99,
    metadata: { contentFormat: 'hls_video' },
  };
  const stream = fakeStream(streamItem);
  const a = new YouTubeContentSource({ pipedAdapter: null, streamAdapter: stream, logger });

  const item = await a.getItem(`youtube:${VID}`);

  // delegated with canonical watch URL, base64url-encoded
  assert.equal(stream.calls.length, 1);
  assert.equal(stream.calls[0], `stream:${encodeStreamUrl('https://www.youtube.com/watch?v=' + VID)}`);
  // re-ided to youtube identity but carries stream's playable fields
  assert.equal(item.id, `youtube:${VID}`);
  assert.equal(item.mediaType, 'hls_video');
  assert.equal(item.mediaUrl, streamItem.mediaUrl);
  assert.equal(item.duration, 99);
  assert.ok(logger.events.some(e => e.event === 'stream.resolve.selected' && e.data?.strategy === 'stream'));
});

test('tier 2 runs when Piped returns null', async () => {
  const stream = fakeStream({
    id: 'stream:zzz', title: 't', mediaUrl: '/api/v1/proxy/stream?src=x', mediaType: 'video', duration: null, metadata: {},
  });
  const a = new YouTubeContentSource({ pipedAdapter: fakePiped(null), streamAdapter: stream });
  const item = await a.getItem(`youtube:${VID}`);
  assert.equal(stream.calls.length, 1);
  assert.equal(item.mediaType, 'video');
});

test('tier 3: both fail -> iframe embed webview item', async () => {
  const logger = capturingLogger();
  const a = new YouTubeContentSource({ pipedAdapter: fakePiped(null), streamAdapter: fakeStream(null), logger });

  const item = await a.getItem(`youtube:${VID}`);

  assert.equal(item.id, `youtube:${VID}`);
  assert.equal(item.mediaType, 'webview');
  assert.equal(item.metadata.contentFormat, 'webview');
  assert.equal(item.mediaUrl, `https://www.youtube.com/embed/${VID}?autoplay=1`);
  assert.ok(logger.events.some(e => e.event === 'stream.resolve.selected' && e.data?.strategy === 'iframe'));
});

test('accepts a bare id without the youtube: prefix', async () => {
  const a = new YouTubeContentSource({ pipedAdapter: fakePiped(null), streamAdapter: fakeStream(null) });
  const item = await a.getItem(VID);
  assert.equal(item.id, `youtube:${VID}`);
});

test('invalid id -> null (logged, not thrown)', async () => {
  const logger = capturingLogger();
  const a = new YouTubeContentSource({ logger });
  const item = await a.getItem('youtube:not-a-valid-id!');
  assert.equal(item, null);
  assert.ok(logger.events.some(e => e.event === 'youtube.id.invalid'));
});

test('resolvePlayables returns single-item array, empty on null', async () => {
  const ok = new YouTubeContentSource({ pipedAdapter: fakePiped(null), streamAdapter: fakeStream(null) });
  assert.equal((await ok.resolvePlayables(`youtube:${VID}`)).length, 1);

  const bad = new YouTubeContentSource({});
  assert.deepEqual(await bad.resolvePlayables('youtube:bad!'), []);
});

test('getList empty, resolveSiblings null', async () => {
  const a = new YouTubeContentSource({});
  assert.deepEqual(await a.getList(), []);
  assert.equal(await a.resolveSiblings(), null);
});

// 2026-11-27: Media's Video › YouTube scope searched a source with no search,
// so it answered nothing for every word. Search goes through Piped, and only
// for a search scoped to YouTube.
test('search: Piped results become playable youtube:<id> video leaves', async () => {
  const piped = {
    calls: [],
    async search(text, opts) {
      this.calls.push({ text, opts });
      return [{ videoId: 'RHUauMcYlX0', title: 'Bluey Episodes', thumbnail: 'https://t/x.jpg', uploader: 'Bluey - Official Channel', duration: 3600 }];
    },
  };
  const a = new YouTubeContentSource({ pipedAdapter: piped });
  const { items, total } = await a.search({ text: 'bluey', take: 5, mediaType: 'video' });
  assert.equal(total, 1);
  assert.deepEqual(piped.calls, [{ text: 'bluey', opts: { take: 5 } }]);
  const [item] = items;
  assert.equal(item.id, 'youtube:RHUauMcYlX0');
  assert.equal(item.title, 'Bluey Episodes');
  assert.equal(item.subtitle, 'Bluey - Official Channel');
  assert.equal(item.mediaType, 'video');
  assert.equal(item.itemType, 'leaf');
  assert.equal(item.duration, 3600);
});

test('search: explicit only, and nothing for another media type or without Piped', async () => {
  const a = new YouTubeContentSource({});
  assert.equal(a.getSearchCapabilities().explicitOnly, true);
  assert.ok(a.getSearchCapabilities().canonical.includes('text'));
  assert.deepEqual(await a.search({ text: 'bluey' }), { items: [], total: 0 });
  const withPiped = new YouTubeContentSource({ pipedAdapter: { search: async () => { throw new Error('not called'); } } });
  assert.deepEqual(await withPiped.search({ text: 'bluey', mediaType: 'audio' }), { items: [], total: 0 });
});

// ── Shares play the video's own id: the local-file rung and the list container ──

const LIST = 'PLr7z7yWqxWRDOwwLppQfiQBjc9k7h9utW';
const IDS = ['aaaaaaaaaa1', 'aaaaaaaaaa2', 'aaaaaaaaaa3'];
function fakeLists(calls = []) {
  return {
    calls,
    read: async (listId, options) => {
      calls.push({ listId, options });
      return { title: 'A list', channel: 'Ch', thumbnail: 'https://i.ytimg.com/vi/x/hq.jpg', count: 68, items: IDS.map((id, i) => ({ sourceId: id, title: `T${i}`, durationSec: 100 + i, thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` })) };
    },
  };
}

test('tier 0: a fetched file on disk plays instead of the stream (Piped is never asked)', async () => {
  let pipedAsked = false;
  const piped = { getStreamInfo: async () => { pipedAsked = true; return { url: 'https://x' }; } };
  const a = new YouTubeContentSource({ pipedAdapter: piped, localFiles: { find: async (id) => (id === VID ? { mediaUrl: '/api/v1/share/jobs/s000000000001/media', height: 1080, title: 'Kept', duration: 61 } : null) } });
  const item = await a.getItem(`youtube:${VID}`);
  assert.equal(item.id, `youtube:${VID}`);
  assert.equal(item.mediaUrl, '/api/v1/share/jobs/s000000000001/media');
  assert.equal(item.mediaType, 'video');
  assert.equal(item.metadata.localFile, true);
  assert.equal(item.metadata.fileHeight, 1080);
  assert.equal(item.title, 'Kept');
  assert.equal(pipedAsked, false);
});

test('tier 0 misses (no file, or the lookup throws): the stream cascade as before', async () => {
  const piped = fakePiped({ url: 'https://rr3.googlevideo.com/videoplayback?id=abc', title: 'S' });
  const none = new YouTubeContentSource({ pipedAdapter: piped, localFiles: { find: async () => null } });
  assert.equal((await none.getItem(`youtube:${VID}`)).mediaUrl.kind, 'stream-proxy');
  const broken = new YouTubeContentSource({ pipedAdapter: piped, localFiles: { find: async () => { throw new Error('disk'); } }, logger: capturingLogger() });
  assert.equal((await broken.getItem(`youtube:${VID}`)).mediaUrl.kind, 'stream-proxy');
});

test('attachShare wires the lookup after construction (the share is composed later in boot)', async () => {
  const a = new YouTubeContentSource({ pipedAdapter: fakePiped(null), streamAdapter: fakeStream(null) });
  assert.equal((await a.getItem(`youtube:${VID}`)).mediaType, 'webview');
  a.attachShare({ localFiles: { find: async () => ({ mediaUrl: '/f' }) } });
  assert.equal((await a.getItem(`youtube:${VID}`)).mediaUrl, '/f');
});

test('youtube:list/<id> is a container; its playables are youtube:<videoId>, the first one resolved', async () => {
  const calls = [];
  const a = new YouTubeContentSource({ pipedAdapter: fakePiped({ url: 'https://rr3.googlevideo.com/x', title: 'First' }), lists: fakeLists(calls) });
  const container = await a.getItem(`youtube:list/${LIST}`);
  assert.equal(container.id, `youtube:list/${LIST}`);
  assert.equal(container.itemType, 'container');
  assert.equal(container.childCount, 3);
  assert.deepEqual(a.getCapabilities(container), ['listable', 'queueable']);
  const items = await a.resolvePlayables(`list/${LIST}`);   // the gateway hands the local id
  assert.deepEqual(items.map((i) => i.id), IDS.map((id) => `youtube:${id}`));
  assert.equal(items[0].mediaUrl.kind, 'stream-proxy');     // /play on the list plays this one
  assert.equal(items[1].mediaUrl, null);                     // the rest resolve when the queue reaches them
  assert.equal(items[1].duration, 101);
  assert.equal(calls[0].options.limit, 50);
  assert.equal(items.preserveOrder, true);                   // the list's own order, never watched-last
  assert.equal(items[1].resumable, false);                   // a list item starts at its beginning
});

test('youtube:list/<id>/<videoId> is the list from that video on; a video past the read plays alone', async () => {
  const a = new YouTubeContentSource({ lists: fakeLists() });
  assert.deepEqual((await a.getList(`youtube:list/${LIST}/${IDS[1]}`)).map((i) => i.id), [`youtube:${IDS[1]}`, `youtube:${IDS[2]}`]);
  assert.deepEqual((await a.getList(`youtube:list/${LIST}/zzzzzzzzzzz`)).map((i) => i.id), ['youtube:zzzzzzzzzzz']);
});

test('a list nobody can read, a mix, or no reader: no item and nothing to play', async () => {
  const unread = new YouTubeContentSource({ lists: { read: async () => null } });
  assert.equal(await unread.getItem(`youtube:list/${LIST}`), null);
  assert.deepEqual(await unread.resolvePlayables(`youtube:list/${LIST}`), []);
  const noReader = new YouTubeContentSource({});
  assert.equal(await noReader.getItem(`youtube:list/${LIST}`), null);
  const mix = new YouTubeContentSource({ lists: fakeLists() });
  assert.equal(await mix.getItem('youtube:list/RDaaaaaaaaaaaa'), null);
});
