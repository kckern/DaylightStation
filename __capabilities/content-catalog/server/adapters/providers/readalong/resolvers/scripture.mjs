// __backend/src/1_adapters/content/readalong/resolvers/scripture.mjs
import { lookupReference, generateReference } from 'scripture-guide';
import { listDirs, dirExists, listYamlFiles, loadContainedYaml, fileSignature, loadYamlFromPathAsync } from '#system/utils/FileIO.mjs';
import path from 'path';
import { foldWords, nameMatches } from '../../../../domain/text/nameMatch.mjs';

/**
 * Volume to verse_id range mapping
 * Used to determine which volume a verse_id belongs to
 */
const VOLUME_RANGES = {
  ot: { start: 1, end: 23145 },
  nt: { start: 23146, end: 31102 },
  bom: { start: 31103, end: 37706 },
  dc: { start: 37707, end: 41360 },
  pgp: { start: 41361, end: 42663 }
};

/** Minimum progress percentage to consider a version "watched" */
const WATCHED_THRESHOLD = 90;

/**
 * Get volume name from verse_id
 * @param {string|number} verseId - The verse_id to look up
 * @returns {string|null} Volume name (ot, nt, bom, dc, pgp) or null
 */
function getVolumeFromVerseId(verseId) {
  const id = parseInt(verseId, 10);
  for (const [volume, range] of Object.entries(VOLUME_RANGES)) {
    if (id >= range.start && id <= range.end) {
      return volume;
    }
  }
  return null;
}

/**
 * Get first directory in a path (for default version/recording)
 * @param {string} basePath - Base path to search
 * @returns {string|null} First directory name or null
 */
function getFirstDir(basePath) {
  try {
    const dirs = listDirs(basePath);
    return dirs[0] || null;
  } catch {
    return null;
  }
}

/**
 * Try to resolve a segment as a scripture reference
 * @param {string} segment - Path segment to test
 * @param {Object} [options] - Resolution options
 * @param {boolean} [options.allowVolumeAsContainer] - If true, volumes return as container (no verseId)
 * @returns {{ volume: string, verseId?: string, isContainer?: boolean }|null} Resolved reference or null
 */
function tryResolveReference(segment, options = {}) {
  const { allowVolumeAsContainer = false } = options;

  // Fast path: a bare all-digits segment is a global verse_id in our VOLUME_RANGES
  // addressing. Resolve it directly and skip lookupReference — scripture-guide returns
  // no match for a numeric string anyway, but the call costs ~150ms and was previously
  // made for every child (×2 per getItem) during a watchlist resolve, dominating the
  // queue-resolve time. Strict /^\d+$/ so compound refs like "1-nephi-1" still fall
  // through to lookupReference below. The lenient parseInt fallback further down is
  // retained unchanged for any non-pure-numeric edge cases.
  if (/^\d+$/.test(segment)) {
    const numericId = parseInt(segment, 10);
    const volume = getVolumeFromVerseId(numericId);
    if (volume) return { volume, verseId: String(numericId) };
  }

  // Try as reference string (e.g., "alma-32", "1-nephi-1", "john-1")
  try {
    const ref = lookupReference(segment);
    const verseId = ref?.verse_ids?.[0];
    if (verseId) {
      const volume = getVolumeFromVerseId(verseId);
      if (volume) return { volume, verseId: String(verseId) };
    }
  } catch {
    // Not a valid reference
  }

  // Try as numeric verse_id
  const asNumber = parseInt(segment, 10);
  if (!isNaN(asNumber) && asNumber > 0) {
    const volume = getVolumeFromVerseId(asNumber);
    if (volume) return { volume, verseId: String(asNumber) };
  }

  // Try as volume name
  if (VOLUME_RANGES[segment]) {
    if (allowVolumeAsContainer) {
      // Return as container without resolving to first verse
      return { volume: segment, isContainer: true };
    }
    // Legacy behavior: resolve to first verse
    return { volume: segment, verseId: String(VOLUME_RANGES[segment].start) };
  }

  return null;
}

/**
 * Resolve an audio alias, supporting both flat strings and per-volume objects
 * @param {Object} audioDefaults - Map of edition → audio slug or { volume: slug }
 * @param {string} key - The audio key to resolve
 * @param {string} volume - The volume context (ot, nt, bom, dc, pgp)
 * @returns {string} Resolved audio slug
 */
function resolveAudioAlias(audioDefaults, key, volume) {
  const alias = audioDefaults[key];
  if (!alias) return key;
  if (typeof alias === 'string') return alias;
  // Per-volume object: { nt: 'niv-maxmclean' }
  // If volume not listed, return key unchanged (e.g., ot/niv stays as 'niv')
  return alias[volume] || key;
}

/**
 * Check if a slug is a text edition directory for a given volume
 * @param {string} dataPath - Base data path (e.g., .../scripture)
 * @param {string} volume - Volume name (ot, nt, bom, dc, pgp)
 * @param {string} slug - Directory slug to check
 * @returns {boolean}
 */
function isTextDir(dataPath, volume, slug) {
  return dirExists(path.join(dataPath, volume, slug));
}

/**
 * Check if a slug is an audio recording directory for a given volume
 * @param {string} mediaPath - Base media path (e.g., .../scripture)
 * @param {string} volume - Volume name (ot, nt, bom, dc, pgp)
 * @param {string} slug - Directory slug to check
 * @returns {boolean}
 */
function isAudioDir(mediaPath, volume, slug) {
  if (!mediaPath) return false;
  return dirExists(path.join(mediaPath, volume, slug));
}

/**
 * Derive a text edition slug from an audio recording slug.
 * Convention: strip common audio suffixes (-music, -dramatized) and check
 * if the base slug has a matching text directory.
 * @param {string} audioSlug - Audio recording slug (e.g., 'esv-music')
 * @param {string} dataPath - Base data path
 * @param {string} volume - Volume name (ot, nt, etc.)
 * @returns {string|null} Matching text slug, or null if no match found
 */
function deriveTextFromAudio(audioSlug, dataPath, volume) {
  const base = audioSlug.replace(/-(music|dramatized)$/, '');
  if (base !== audioSlug && isTextDir(dataPath, volume, base)) {
    return base;
  }
  return null;
}

/**
 * Select the next version to play based on watch history.
 * @param {string[]} versionPrefs - Ordered preference list
 * @param {string[]} watchedVersions - Versions already watched (>=90%)
 * @returns {{ version: string|null, watchState: 'unwatched'|'partial'|'complete' }}
 */
function selectVersion(versionPrefs, watchedVersions) {
  if (!versionPrefs?.length) {
    return { version: null, watchState: 'unwatched' };
  }

  const watchedSet = new Set(watchedVersions || []);

  if (watchedSet.size === 0) {
    return { version: versionPrefs[0], watchState: 'unwatched' };
  }

  const nextVersion = versionPrefs.find(v => !watchedSet.has(v));
  if (nextVersion) {
    return { version: nextVersion, watchState: 'partial' };
  }

  return { version: versionPrefs[0], watchState: 'complete' };
}

/**
 * Build the media progress storage key for a versioned scripture chapter.
 * @param {string} verseId - Bare verse ID
 * @param {string} volume - Volume name (ot, pgp, etc.)
 * @param {string} version - Audio/text version slug
 * @returns {string} Storage key like 'readalong:scripture/ot/esv-music/1'
 */
function buildVersionedStorageKey(verseId, volume, version) {
  return `readalong:scripture/${volume}/${version}/${verseId}`;
}

/**
 * The text version a search reads for one volume: the requested version when
 * this volume has it, else the manifest default, else the first directory.
 * A version that only some volumes carry (nirv is Bible-only) must not hide
 * the volumes that lack it.
 * @param {string} dataPath - Base scripture data path
 * @param {string} volume - Volume name
 * @param {string} [version] - Requested version
 * @param {Object} [defaults] - Per-volume manifest defaults
 * @returns {string|null}
 */
function pickSearchVersion(dataPath, volume, version, defaults = {}) {
  const candidates = [version, defaults[volume]?.text].filter(Boolean);
  for (const slug of candidates) {
    if (isTextDir(dataPath, volume, slug)) return slug;
  }
  return getFirstDir(path.join(dataPath, volume));
}

/**
 * Fold text for book-name matching: lowercase, "&" as "and", punctuation and
 * spaces to single hyphens (the chapter file slug form, e.g. "1-nephi").
 * @param {string} text
 * @returns {string}
 */
function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Longest text sent to the reference parser. */
const REFERENCE_MAX_CHARS = 40;

/**
 * A reference's shape: an optional book number, up to five book words, a chapter, an
 * optional verse (":", "." or a space before it) and an optional range ("1 ne 3 7",
 * "john 3:16–18", "doctrine and covenants 4", "genesis 1-3").
 */
const REFERENCE_SHAPE = /^(?:[1-4]\s*)?[\p{L}&][\p{L}&.'’\p{Pd}]*(?:\s+[\p{L}&][\p{L}&.'’\p{Pd}]*){0,4}\s*\d{1,3}(?:\s*[:.\s]\s*\d{1,3})?(?:\s*\p{Pd}\s*\d{1,3}(?:\s*:\s*\d{1,3})?)?$/u;

/** Whether text may be a scripture reference (the parser is asked about nothing else). */
function looksLikeReference(text) {
  const t = String(text || '').trim();
  return t.length > 0 && t.length <= REFERENCE_MAX_CHARS && REFERENCE_SHAPE.test(t);
}

/** Short forms people type for a book whose slug spells it out. */
const BOOK_ALIASES = {
  'd-and-c': 'doctrine-and-covenants',
  'dc': 'doctrine-and-covenants',
  'dandc': 'doctrine-and-covenants',
  'js-h': 'joseph-smith-history',
  'jsh': 'joseph-smith-history',
  'js-m': 'joseph-smith-matthew',
  'jsm': 'joseph-smith-matthew',
  'aof': 'articles-of-faith',
  'wom': 'words-of-mormon'
};

/**
 * Index every chapter file of every volume, in canonical (verse id) order.
 * File names are `<firstVerseId>-<book-slug>-<chapter>.yml`.
 * @returns {Array<{volume, textVersion, verseId, book, chapter, file, versionDir, localId}>}
 */
function buildChapterIndex(dataPath, version, defaults) {
  const index = [];
  for (const volume of Object.keys(VOLUME_RANGES)) {
    const textVersion = pickSearchVersion(dataPath, volume, version, defaults);
    if (!textVersion) continue;
    const versionDir = path.join(dataPath, volume, textVersion);
    let files = [];
    try { files = listYamlFiles(versionDir); } catch { continue; }
    for (const file of files) {
      if (file === 'manifest.yml') continue;
      const m = file.replace(/\.ya?ml$/, '').match(/^(\d+)-(.+?)(?:-(\d+))?$/);
      if (!m) continue;
      const verseId = parseInt(m[1], 10);
      if (isNaN(verseId)) continue;
      index.push({
        volume,
        textVersion,
        verseId,
        book: m[2],
        chapter: m[3] ? parseInt(m[3], 10) : null,
        file,
        versionDir,
        localId: `scripture/${volume}/${textVersion}/${verseId}`
      });
    }
  }
  index.sort((a, b) => a.verseId - b.verseId);
  return index;
}

/** The chapter whose range holds this verse id (last chapter starting at or before it, same volume). */
function chapterContaining(index, verseId) {
  const volume = getVolumeFromVerseId(verseId);
  if (!volume) return null;
  let found = null;
  for (const chapter of index) {
    if (chapter.volume !== volume) continue;
    if (chapter.verseId > verseId) break;
    found = chapter;
  }
  return found;
}

function toResult(chapter) {
  return {
    localId: chapter.localId,
    title: generateReference(chapter.verseId) || chapter.file.replace(/\.ya?ml$/, ''),
    volume: chapter.volume
  };
}

/**
 * Match the query against book slugs. "nephi" matches 1-nephi … 4-nephi
 * (whole word), "mos" matches mosiah and moses (word prefix, 3+ letters),
 * "alma 32" narrows to that chapter.
 */
function searchByBookName(index, text) {
  let slug = slugify(text);
  let chapterNo = null;
  const withChapter = slug.match(/^(.*[a-z].*?)-(\d+)$/);
  if (withChapter) {
    slug = withChapter[1];
    chapterNo = parseInt(withChapter[2], 10);
  }
  if (!slug || !/[a-z]/.test(slug)) return [];
  slug = BOOK_ALIASES[slug] || slug;

  const rank = (book) => {
    if (book === slug) return 3;
    const padded = `-${book}-`;
    if (padded.includes(`-${slug}-`)) return 2;
    if (slug.replace(/[^a-z]/g, '').length >= 3 && padded.includes(`-${slug}`)) return 1;
    return 0;
  };

  const books = new Map();
  for (const chapter of index) {
    if (!books.has(chapter.book)) books.set(chapter.book, rank(chapter.book));
  }
  const best = Math.max(0, ...books.values());
  if (!best) return [];
  const matched = new Set([...books].filter(([, r]) => r === best).map(([b]) => b));

  const chapters = index.filter(c => matched.has(c.book)
    && (chapterNo == null || c.chapter === chapterNo));
  if (matched.size < 2 || chapterNo != null) return chapters;

  const leads = [];
  const rest = [];
  const led = new Set();
  for (const c of chapters) {
    if (led.has(c.book)) { rest.push(c); continue; }
    led.add(c.book);
    leads.push(c);
  }
  return [...leads, ...rest];
}

/**
 * How long a search reuses its chapter list and headings before looking at the
 * disk again. Every keystroke of every scope that includes readalong used to
 * list each volume's chapter directory and stat that directory once per
 * chapter (~1,600 synchronous stats) before it could say "no match", holding
 * the event loop on the data mount while every other source of an everything
 * search waited (2026-12-02). A chapter added or rewritten on disk is found
 * within this window.
 */
const SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;

/** The chapter index per (data path, version, defaults), with when it was built. */
const chapterIndexCache = new Map();

function cachedChapterIndex(dataPath, version, defaults) {
  const key = JSON.stringify([dataPath, version ?? null, defaults ?? {}]);
  const hit = chapterIndexCache.get(key);
  if (hit && Date.now() - hit.builtAt < SEARCH_CACHE_TTL_MS) return hit.index;
  const index = buildChapterIndex(dataPath, version, defaults);
  chapterIndexCache.set(key, { index, builtAt: Date.now() });
  return index;
}

/**
 * Chapter headings per version directory, kept across searches. Every search
 * that no book name matches falls through to the headings, and reading ~1,600
 * chapter files on the data mount costs seconds. The directory's signature
 * says whether the cache is current (an atomic rewrite renames a file into
 * place, which changes the directory's mtime); it is checked once per
 * SEARCH_CACHE_TTL_MS per directory, not once per chapter. When it changed,
 * the directory is re-read in the background (asynchronously, at most
 * HEADING_READ_LIMIT files at once) while the headings already known keep
 * answering; the new map replaces them when it is complete.
 */
const headingCache = new Map();
const HEADING_READ_LIMIT = 16;

/** Run `fn` over `items`, at most `limit` at a time. */
async function eachLimited(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

async function readHeadingAsync(versionDir, file) {
  // Index names carry no extension (listYamlFiles).
  const base = path.join(versionDir, file.replace(/\.ya?ml$/, ''));
  const data = (await loadYamlFromPathAsync(`${base}.yml`)) ?? (await loadYamlFromPathAsync(`${base}.yaml`));
  return headingEntry(data);
}

/** Re-read a changed directory's headings, then swap them in. */
function refreshHeadingDir(versionDir, dirCache, signature) {
  const files = listYamlFiles(versionDir).filter((file) => file !== 'manifest');
  const fresh = new Map();
  dirCache.refreshing = eachLimited(files, HEADING_READ_LIMIT, async (file) => {
    fresh.set(file, await readHeadingAsync(versionDir, file));
  }).then(() => {
    headingCache.set(versionDir, { signature, files: fresh, checkedAt: Date.now(), refreshing: null });
  }, () => {
    dirCache.refreshing = null;
  });
}

function headingDirCache(versionDir) {
  let dirCache = headingCache.get(versionDir);
  if (dirCache && Date.now() - dirCache.checkedAt < SEARCH_CACHE_TTL_MS) return dirCache;
  const signature = fileSignature(versionDir);
  if (!dirCache || !signature) {
    dirCache = { signature, files: new Map(), checkedAt: Date.now(), refreshing: null };
    if (signature) headingCache.set(versionDir, dirCache);
    return dirCache;
  }
  dirCache.checkedAt = Date.now();
  if (dirCache.signature !== signature && !dirCache.refreshing) {
    try { refreshHeadingDir(versionDir, dirCache, signature); } catch { /* unreadable now: keep what is known */ }
  }
  return dirCache;
}

function headingEntry(data) {
  const firstVerse = Array.isArray(data) ? data[0] : data;
  return {
    titleWords: foldWords(firstVerse?.headings?.title),
    headingWords: foldWords(firstVerse?.headings?.heading)
  };
}

function chapterHeadings(chapter, dirCache = headingDirCache(chapter.versionDir)) {
  const cached = dirCache.files.get(chapter.file);
  if (cached) return cached;
  const entry = headingEntry(loadContainedYaml(chapter.versionDir, chapter.file.replace(/\.ya?ml$/, '')));
  dirCache.files.set(chapter.file, entry);
  return entry;
}

/**
 * Last resort: chapters whose heading title or heading holds the query's words (whole
 * words, the last perhaps typed in part: "in" is not the letters inside "Cain").
 */
function searchHeadings(index, text, take) {
  const tokens = foldWords(text);
  if (!tokens.length) return [];
  const results = [];
  const dirCaches = new Map();
  for (const chapter of index) {
    if (!dirCaches.has(chapter.versionDir)) dirCaches.set(chapter.versionDir, headingDirCache(chapter.versionDir));
    const { titleWords, headingWords } = chapterHeadings(chapter, dirCaches.get(chapter.versionDir));
    if (nameMatches(titleWords, tokens) || nameMatches(headingWords, tokens)) {
      results.push(toResult(chapter));
      if (results.length >= take) break;
    }
  }
  return results;
}

/**
 * ScriptureResolver - Resolves scripture references to normalized paths
 *
 * Flexible segment interpretation:
 * - scripture/john-1 → 1 segment: all defaults from manifest
 * - scripture/niv/john-1 → 2 segments: smart detection (audio-only? text? both?)
 * - scripture/kjvf/kjv-maxmclean/john-1 → 3 segments: explicit version/audio/reference
 *
 * 2-segment smart detection:
 * - If slug is audio-only dir (not a text dir): audio override, text from defaults
 * - If slug is text dir (not audio-only): version override, audio from audioDefaults
 * - If slug is both: treat as version (text), audio from audioDefaults
 *
 * Resolution cascade:
 * 1. Explicit in path
 * 2. Manifest defaults (per volume)
 * 3. First directory found
 */
export const ScriptureResolver = {
  /**
   * Resolve scripture input to normalized paths for text and audio
   * @param {string} input - Scripture path (e.g., "john-1", "niv/john-1", "kjvf/kjv-maxmclean/john-1", "nt")
   * @param {string} dataPath - Base path to scripture data
   * @param {Object} [options] - Resolution options
   * @param {string} [options.mediaPath] - Base path to scripture audio
   * @param {Object} [options.defaults] - Per-volume defaults { nt: { text: 'kjvf', audio: 'nirv' } }
   * @param {Object} [options.audioDefaults] - Map text editions to audio directories { kjvf: 'kjv' }
   * @param {boolean} [options.allowVolumeAsContainer] - If true, volume-only input returns container indicator
   * @returns {{ textPath: string, audioPath: string, volume: string, verseId: string, isContainer?: boolean }|null}
   */
  resolve(input, dataPath, options = {}) {
    const { mediaPath, defaults = {}, audioDefaults = {}, allowVolumeAsContainer = false } = options;

    // Full path passthrough (volume/version/verseId format)
    // Only triggers when first segment is a known volume AND last is numeric
    if (input.includes('/') && input.split('/').length === 3) {
      const [first, version, last] = input.split('/');
      const isVolumeFirst = !!VOLUME_RANGES[first];
      const isNumericLast = /^\d+$/.test(last);
      if (isVolumeFirst && isNumericLast) {
        const resolvedAudio = resolveAudioAlias(audioDefaults, version, first);
        return {
          textPath: input,
          audioPath: `${first}/${resolvedAudio}/${last}`,
          volume: first,
          textVersion: version,
          audioRecording: resolvedAudio,
          verseId: last
        };
      }
    }

    const segments = input.split('/');

    // Parse from RIGHT to find the reference
    let reference = null;
    let refIndex = -1;

    for (let i = segments.length - 1; i >= 0; i--) {
      reference = tryResolveReference(segments[i], { allowVolumeAsContainer });
      if (reference) {
        refIndex = i;
        break;
      }
    }

    if (!reference) return null;

    const { volume, verseId, isContainer } = reference;

    // If this is a container (volume-only), return early with container indicator
    if (isContainer) {
      const volumeDefaults = defaults[volume] || {};
      const rawAudio = volumeDefaults.audio || (mediaPath ? getFirstDir(path.join(mediaPath, volume)) : null);
      return {
        volume,
        isContainer: true,
        textVersion: volumeDefaults.text || getFirstDir(path.join(dataPath, volume)) || 'default',
        audioRecording: resolveAudioAlias(audioDefaults, rawAudio, volume)
      };
    }

    const prefixSegments = segments.slice(0, refIndex);

    // Get defaults for this volume
    const volumeDefaults = defaults[volume] || {};

    let textVersion;
    let audioRecording;

    if (prefixSegments.length >= 2) {
      // 3+ segments: explicit version/audio/reference
      textVersion = prefixSegments[0];
      audioRecording = prefixSegments[1];
    } else if (prefixSegments.length === 1) {
      // 2 segments: smart detection — is the prefix a text dir, audio dir, or both?
      const slug = prefixSegments[0];
      const slugIsText = isTextDir(dataPath, volume, slug);
      const slugIsAudio = isAudioDir(mediaPath, volume, slug);

      if (slugIsAudio && !slugIsText) {
        // Audio-only dir (e.g., "kjv-maxmclean/john-1") → audio override, derive text or fall back to defaults
        const derivedText = deriveTextFromAudio(slug, dataPath, volume);
        textVersion = derivedText || volumeDefaults.text || getFirstDir(path.join(dataPath, volume)) || 'default';
        audioRecording = slug;
      } else {
        // Text dir (or both text+audio, or unknown) → version override, audio from audioDefaults
        textVersion = slug;
        audioRecording = slug;
      }
    } else {
      // 1 segment: just a reference → all defaults
      textVersion = volumeDefaults.text || getFirstDir(path.join(dataPath, volume)) || 'default';
      audioRecording = volumeDefaults.audio || (mediaPath ? getFirstDir(path.join(mediaPath, volume)) : textVersion);
    }

    // Apply audio alias (e.g., kjvf → kjv-maxmclean, lds → per-volume mapping)
    const resolvedAudio = resolveAudioAlias(audioDefaults, audioRecording, volume);

    return {
      textPath: `${volume}/${textVersion}/${verseId}`,
      audioPath: `${volume}/${resolvedAudio}/${verseId}`,
      volume,
      textVersion,
      audioRecording: resolvedAudio,
      verseId
    };
  },

  /**
   * Get reference from verse_id
   * Used for subtitle generation
   * @param {string|number} verseId - The verse_id to look up
   * @returns {string|null} Reference string (e.g., "John 3:16")
   */
  getReference(verseId) {
    try {
      return generateReference(verseId);
    } catch {
      return null;
    }
  },

  /**
   * Search scripture by reference or book name, across every volume.
   *
   * - A full reference ("Genesis 1", "D&C 4", "Alma 32:21") resolves through
   *   scripture-guide to the chapter(s) holding those verses.
   * - A book name with or without a chapter ("Nephi", "1 Nephi", "Alma",
   *   "Doctrine and Covenants", "Moses 1") matches the book slugs in each
   *   volume's chapter files, whole word or word prefix. When several books
   *   match ("Nephi" -> 1, 2, 3, 4 Nephi) each book's first chapter leads,
   *   then the remaining chapters in canonical order.
   * - Otherwise chapter headings are searched.
   *
   * A requested text version applies only to volumes that have it; any
   * other volume falls back to its manifest default, then its first
   * directory (see pickSearchVersion). A version never drops a volume.
   *
   * @param {string} query - Search text
   * @param {string} dataPath - Base scripture data path
   * @param {Object} [options]
   * @param {string} [options.version] - Preferred text version (e.g., 'nirv')
   * @param {Object} [options.defaults] - Per-volume defaults from manifest
   * @param {number} [options.take=20] - Max results
   * @param {boolean} [options.headingsOnly] - Search the chapter headings only
   * @returns {Array<{localId: string, title: string, volume: string,
   *   matchKind: 'reference'|'book'|'heading', verseId?: number}>} `verseId` only on the
   *   first chapter of a reference that names a verse.
   */
  search(query, dataPath, options = {}) {
    const { version, defaults = {}, take = 20, headingsOnly = false } = options;
    const text = String(query || '').trim();
    if (!text) return [];

    const index = cachedChapterIndex(dataPath, version, defaults);
    // The chapter headings alone (they follow the book rows of a book-name match).
    if (headingsOnly) return searchHeadings(index, text, take).map(r => ({ ...r, matchKind: 'heading' }));

    // 1. A full reference. scripture-guide only answers when a chapter is given and
    // costs ~30 ms of CPU per keystroke, so text without a reference's shape skips it.
    let ref = null;
    // Any dash between a word and a number is read as a space ("alma-32", "1-nephi-3",
    // "d&c—4"); ranges ("3:16–18") are digit-dash-digit and stay. Then the parser is
    // asked only about text shaped like a reference: scripture-guide backtracks for
    // seconds on other text ("abraham-1 heading" took 6.6 s, the event loop held).
    // "JS-H" / "JS—M" are the parser's "jsh" / "jsm" (it knows no dashed form).
    const refText = text
      .replace(/(?<![\p{L}\p{N}])js\s*\p{Pd}\s*([hm])(?![\p{L}\p{N}])/giu, 'js$1')
      .replace(/(\p{L})\p{Pd}(\d)/gu, '$1 $2').replace(/(\d)\p{Pd}(\p{L})/gu, '$1 $2');
    if (looksLikeReference(refText)) {
      try { ref = lookupReference(refText); } catch { ref = null; }
    }
    if (ref?.verse_ids?.length > 0) {
      // A reference that names a verse ("John 3:16", "1 Nephi 3:7"): scripture-guide's
      // canonical form carries a colon only then. The first chapter carries the verse id
      // so the adapter can say which verse (and which text block) the result opens at.
      const namesVerse = String(ref.ref || '').includes(':');
      const firstVerseId = Number(ref.verse_ids[0]);
      const seen = new Set();
      const results = [];
      for (const verseId of ref.verse_ids) {
        const chapter = chapterContaining(index, Number(verseId));
        if (!chapter || seen.has(chapter.localId)) continue;
        seen.add(chapter.localId);
        const result = { ...toResult(chapter), matchKind: 'reference' };
        if (namesVerse && results.length === 0 && Number(verseId) === firstVerseId) result.verseId = firstVerseId;
        results.push(result);
        if (results.length >= take) break;
      }
      if (results.length > 0) return results;
    }

    // 2. Book name, optionally followed by a chapter number ("alma 32" when the
    //    reference parser did not answer counts as a reference too).
    const byBook = searchByBookName(index, text);
    if (byBook.length > 0) {
      const kind = /\d\s*$/.test(text) ? 'reference' : 'book';
      return byBook.slice(0, take).map(c => ({ ...toResult(c), matchKind: kind }));
    }

    // 3. Fallback: chapter headings (handles non-standard references).
    return searchHeadings(index, text, take).map(r => ({ ...r, matchKind: 'heading' }));
  },

  /**
   * The books a bare book name matches ("alma", "nephi"), one entry per book in canon
   * order, with its chapter count in the searched version (spec 10.2 book row). Empty
   * when the text names a chapter or no book.
   * @param {string} query
   * @param {string} dataPath
   * @param {{version?: string, defaults?: Object}} [options]
   * @returns {Array<{volume: string, book: string, textVersion: string, firstVerseId: number, chapters: number}>}
   */
  searchBooks(query, dataPath, options = {}) {
    const { version, defaults = {} } = options;
    const text = String(query || '').trim();
    if (!text || /\d\s*$/.test(text)) return [];
    const index = cachedChapterIndex(dataPath, version, defaults);
    const books = new Map();
    for (const ch of searchByBookName(index, text)) {
      const key = `${ch.volume}/${ch.book}`;
      const kept = books.get(key);
      if (kept) {
        kept.chapters += 1;
        kept.firstVerseId = Math.min(kept.firstVerseId, ch.verseId);
      } else {
        books.set(key, { volume: ch.volume, book: ch.book, textVersion: ch.textVersion, firstVerseId: ch.verseId, chapters: 1 });
      }
    }
    return [...books.values()].sort((a, b) => a.firstVerseId - b.firstVerseId);
  },

  /**
   * Reads every chapter heading of the searched versions into the heading cache ahead of
   * the first heading search (the text: source's boot warm-up), one chapter at a time,
   * yielding after each: a cold heading search otherwise reads ~1,600 chapter files in
   * one go on the request path.
   * @param {string} dataPath
   * @param {{version?: string, defaults?: Object, yieldToLoop?: () => Promise<void>}} [options]
   * @returns {Promise<number>} chapters read
   */
  async warmHeadings(dataPath, options = {}) {
    const { version, defaults = {}, yieldToLoop = () => new Promise(resolve => setImmediate(resolve)) } = options;
    const index = cachedChapterIndex(dataPath, version, defaults);
    for (const chapter of index) {
      try { chapterHeadings(chapter); } catch { /* an unreadable chapter is skipped */ }
      await yieldToLoop();
    }
    return index.length;
  },

  /**
   * Read the chapter list and every chapter's headings ahead of the first
   * search (called once at boot). The chapter files are read asynchronously,
   * so this never holds the event loop the way a first search would.
   * @param {string} dataPath - Base scripture data path
   * @param {Object} [options] - Same `version` and `defaults` as search
   * @returns {Promise<{chapters: number}>}
   */
  async prepareSearch(dataPath, options = {}) {
    const { version, defaults = {} } = options;
    const index = cachedChapterIndex(dataPath, version, defaults);
    const dirCaches = new Map();
    for (const chapter of index) {
      if (!dirCaches.has(chapter.versionDir)) dirCaches.set(chapter.versionDir, headingDirCache(chapter.versionDir));
    }
    // A directory being re-read finishes first; then what is still unknown.
    await Promise.all([...dirCaches.values()].map((dirCache) => dirCache.refreshing));
    const missing = index.filter((chapter) => !headingCache.get(chapter.versionDir)?.files.has(chapter.file));
    await eachLimited(missing, HEADING_READ_LIMIT, async (chapter) => {
      const entry = await readHeadingAsync(chapter.versionDir, chapter.file);
      (headingCache.get(chapter.versionDir) ?? dirCaches.get(chapter.versionDir)).files.set(chapter.file, entry);
    });
    return { chapters: index.length };
  },

  VOLUME_RANGES,
  WATCHED_THRESHOLD,
  buildChapterIndex,
  getVolumeFromVerseId,
  selectVersion,
  buildVersionedStorageKey
};

export default ScriptureResolver;