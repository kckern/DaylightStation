// A pasted link in the search box (share-to-screen from Media's search).
//
// Cheap and conservative: the client only asks "could this be a link?" — an
// http(s) URL anywhere in the words, or the words being exactly one 11-character
// video id. Whether it IS a video (or a book), and which, is the server's answer
// (`GET /api/v1/share/preview`, ISharedMediaSource.recognize); ordinary words that
// happen to look like an id get a "no preview" answer and show nothing.
//
// Never log the link itself (share.md: logs never carry the shared link). `logFields`
// gives the host for a URL and the id for a bare id, nothing more.
//
// Reference: __docs/reference/core/share.md ("Played from Media's search")

const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/i;
const BARE_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * @param {string} text - the search box's words
 * @returns {{ url: string, logFields: { host?: string, videoId?: string } } | null}
 *   `url` is what to ask the server about (a bare id as `https://youtu.be/<id>`)
 */
export function linkCandidate(text) {
  const words = String(text ?? '').trim();
  if (!words) return null;
  const match = URL_IN_TEXT.exec(words);
  if (match) {
    const raw = match[0].replace(/[),.;!?\]]+$/, '');
    try {
      const parsed = new URL(raw);
      return { url: parsed.toString(), logFields: { host: parsed.hostname.slice(0, 100) } };
    } catch { return null; }
  }
  if (BARE_ID.test(words)) return { url: `https://youtu.be/${words}`, logFields: { videoId: words } };
  return null;
}

const CARD_KINDS = { video: 'Video', audio: 'Audio' };

/**
 * The preview's answer as a card, or null when there is nothing to show: a link
 * nothing handles (404), one the server declined (`castable: false`, e.g. a Libby
 * title not on loan), or one it could not describe (title, channel and length all
 * null — share.md's "no preview"). A video link or an audio one (a Libby book).
 */
export function previewCard(preview) {
  if (!preview || typeof preview !== 'object' || !Object.hasOwn(CARD_KINDS, preview.kind)) return null;
  if (preview.castable === false) return null;
  const title = typeof preview.title === 'string' && preview.title.trim() ? preview.title.trim() : null;
  const channel = typeof preview.channel === 'string' && preview.channel.trim() ? preview.channel.trim() : null;
  const durationSec = Number.isFinite(preview.durationSec) && preview.durationSec > 0 ? preview.durationSec : null;
  if (!title && !channel && !durationSec) return null;
  return {
    mediaKind: preview.kind,
    provider: typeof preview.provider === 'string' ? preview.provider : null,
    title: title ?? CARD_KINDS[preview.kind],
    channel,
    durationSec,
    thumbnail: typeof preview.thumbnail === 'string' && /^https:\/\//.test(preview.thumbnail) ? preview.thumbnail : null,
  };
}

/** "1:02:03" / "4:05" for the card's line. */
export function formatLength(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

/**
 * The screens a link can play on: the share targets that name a household device,
 * in the order the server lists them, named as Media names that device. A screen
 * with no share target is not offered; nor is a target whose device Media does not
 * know (a name could not be trusted). The phone is not a target from the site:
 * nothing on the site follows a `phone` job.
 *
 * @param {{ defaultTarget?: string, targets?: Array<{ id: string, label?: string, device?: string|null }> }|null} targets
 * @param {Array<{ id: string }>} devices - Media's fleet
 * @param {(device: object) => string} nameOf
 * @returns {Array<{ target: string, deviceId: string, name: string, isDefault: boolean }>}
 */
export function linkDestinations(targets, devices, nameOf) {
  const list = Array.isArray(targets?.targets) ? targets.targets : [];
  const out = [];
  for (const t of list) {
    if (!t || typeof t.id !== 'string' || typeof t.device !== 'string' || !t.device) continue;
    const device = (devices ?? []).find((d) => d?.id === t.device);
    if (!device) continue;
    out.push({ target: t.id, deviceId: t.device, name: nameOf(device), isDefault: t.id === targets.defaultTarget });
  }
  return out;
}

/**
 * Which destination the card's one ▶ names: the screen ▶ would use for a video
 * (aimed, then learned) when a share can reach it, else the share default.
 * @param {Array<{ deviceId: string, isDefault: boolean }>} destinations
 * @param {string[]} preferredIds - usePlayDestination's targetIds for a video
 */
export function primaryDestination(destinations, preferredIds = []) {
  if (!destinations.length) return null;
  const preferred = (preferredIds ?? []).length === 1 ? destinations.find((d) => d.deviceId === preferredIds[0]) : null;
  return preferred ?? destinations.find((d) => d.isDefault) ?? destinations[0];
}
