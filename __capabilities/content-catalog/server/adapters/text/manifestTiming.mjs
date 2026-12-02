/**
 * Lead-in and tail per recording (spec B10, plan P7), read from each text
 * collection's manifest:
 *
 *   timing:
 *     <recording>: { leadIn: <seconds>, tail: <seconds> }
 *
 * Scripture: readalong/scripture/manifest.yml (keyed by recording slug); talks,
 * poems and hymns use `default`. Missing manifest, key or value → 0; a manifest that
 * does not parse → 0 with a warn. Read errors (EACCES, EIO) throw to the caller.
 * Read on every call (small files), so a data edit takes effect without a restart.
 *
 * Layer: ADAPTER (reads the content data tree).
 */
import { resolveContainedYaml, readYamlFromPath } from '#system/utils/FileIO.mjs';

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

function readManifest(contentDir, rel, kind, logger) {
  if (!rel || !contentDir) return null;
  const file = resolveContainedYaml(contentDir, rel);
  if (!file) return null;
  try {
    return readYamlFromPath(file);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    if (err?.name !== 'YAMLException') throw err; // IO errors: the caller (TextService) logs and falls back
    logger?.warn?.('text.timing.manifest-unreadable', { kind, error: String(err?.message ?? err) });
    return null;
  }
}

/**
 * @param {string} contentDir the content data dir (`<data>/content`)
 * @param {{logger?:object}} [opts] a manifest that does not parse is logged here and read as none
 * @returns {(kind:string, recording:string) => {leadInMs:number, tailMs:number}}
 */
export function createManifestTiming(contentDir, { logger = null } = {}) {
  return (kind, recording) => {
    const manifest = readManifest(contentDir, MANIFEST[kind], kind, logger);
    const timing = manifest?.timing && typeof manifest.timing === 'object' ? manifest.timing : {};
    const t = timing[recording] ?? timing.default ?? {};
    return { leadInMs: toMs(t?.leadIn), tailMs: toMs(t?.tail) };
  };
}

export default createManifestTiming;
