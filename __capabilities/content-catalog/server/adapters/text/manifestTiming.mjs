/**
 * Lead-in and tail per recording (spec B10, plan P7), read from each text
 * collection's manifest:
 *
 *   timing:
 *     <recording>: { leadIn: <seconds>, tail: <seconds> }
 *
 * Scripture: readalong/scripture/manifest.yml (keyed by recording slug); talks,
 * poems and hymns use `default`. Missing manifest, key or value → 0.
 * Read on every call (small files), so a data edit takes effect without a restart.
 *
 * Layer: ADAPTER (reads the content data tree).
 */
import { loadContainedYaml } from '#system/utils/FileIO.mjs';

const MANIFEST = Object.freeze({
  scripture: 'readalong/scripture/manifest',
  talk: 'readalong/talks/manifest',
  poem: 'readalong/poetry/manifest',
  hymn: 'singalong/hymn/manifest',
});

const toMs = (s) => {
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : 0;
};

/**
 * @param {string} contentDir the content data dir (`<data>/content`)
 * @returns {(kind:string, recording:string) => {leadInMs:number, tailMs:number}}
 */
export function createManifestTiming(contentDir) {
  return (kind, recording) => {
    const rel = MANIFEST[kind];
    const manifest = rel && contentDir ? loadContainedYaml(contentDir, rel) : null;
    const timing = manifest?.timing && typeof manifest.timing === 'object' ? manifest.timing : {};
    const t = timing[recording] ?? timing.default ?? {};
    return { leadInMs: toMs(t?.leadIn), tailMs: toMs(t?.tail) };
  };
}

export default createManifestTiming;
