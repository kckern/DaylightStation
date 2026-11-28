/**
 * YouTubeOEmbed — YouTube's public oEmbed answer for one video: title, channel
 * and thumbnail in one small, fast call (no key, no Piped, no yt-dlp). The URL is
 * built from the validated 11-character video id only, never from a client's
 * link; the host is fixed and a redirect is an error.
 *
 * 401 (private or embedding off) and 404 (removed) answer null, so the caller
 * falls back to the slower sources.
 *
 * Reference: __docs/reference/core/share.md
 */
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MAX_BODY_CHARS = 64 * 1024;
export const OEMBED_TIMEOUT_MS = 1500;

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * @param {string} videoId - 11 characters, validated here again
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ title: string, author: string|null, thumbnail: string|null }|null>}
 */
export async function fetchYouTubeOEmbed(videoId, { timeoutMs = OEMBED_TIMEOUT_MS, signal } = {}) {
  if (!VIDEO_ID.test(String(videoId ?? ''))) return null;
  const url = new URL('https://www.youtube.com/oembed');
  url.searchParams.set('url', `https://www.youtube.com/watch?v=${videoId}`);
  url.searchParams.set('format', 'json');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  const onAbort = () => controller.abort();
  signal?.addEventListener?.('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) return null;
    const res = await fetch(url, { redirect: 'error', signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res?.ok) return null;
    const text = await res.text();
    if (text.length > MAX_BODY_CHARS) return null;
    const data = JSON.parse(text);
    const title = clean(data?.title);
    return title ? { title, author: clean(data.author_name), thumbnail: clean(data.thumbnail_url) } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

export default fetchYouTubeOEmbed;
