// __backend/src/1_adapters/content/query/QueryAdapter.mjs

import path from 'path';
import { fileExists } from '#system/utils/FileIO.mjs';
import { ItemSelectionService } from "../../../domain/services/ItemSelectionService.mjs";
import { PlayableItem } from "../../../items.mjs";
import { segmentItems } from "../../../domain/services/surroundSegments.mjs";
import { listItemMatchesDay } from "../../../domain/services/ListPlaybackPolicy.mjs";

/** Percentage threshold above which a video is considered "watched". */
const WATCHED_THRESHOLD = 90;

/**
 * Content adapter for saved queries (query:dailynews, etc.).
 *
 * Reads query definitions via SavedQueryService and executes them
 * by delegating to the appropriate content adapter (e.g., files adapter
 * for freshvideo queries).
 *
 * Implements IContentSource interface.
 */
export class QueryAdapter {
  #savedQueryService;
  #fileAdapter;
  #mediaProgressMemory;
  #registry;
  #surroundSegments;
  #random;
  #now;

  /**
   * @param {Object} deps
   * @param {import('#apps/content/SavedQueryService.mjs').SavedQueryService} deps.savedQueryService
   * @param {Object} [deps.fileAdapter] - FileAdapter for freshvideo queries
   * @param {Object} [deps.mediaProgressMemory] - Progress memory for watch state
   * @param {Object} [deps.registry] - ContentSourceRegistry for adapter lookup
   * @param {{ read: (works: string) => Array }} [deps.surroundSegments] - Timed
   *   segment reader for surround-segments queries (YamlSurroundSegmentReader)
   * @param {() => number} [deps.random] - Uniform [0, 1) for query-owned shuffles
   * @param {() => Date} [deps.now] - Clock for per-entry `days:` filtering
   */
  constructor({ savedQueryService, fileAdapter, mediaProgressMemory, registry, surroundSegments, random, now } = {}) {
    this.#savedQueryService = savedQueryService;
    this.#fileAdapter = fileAdapter || null;
    this.#mediaProgressMemory = mediaProgressMemory || null;
    this.#registry = registry || null;
    this.#surroundSegments = surroundSegments || null;
    this.#random = typeof random === 'function' ? random : Math.random;
    this.#now = typeof now === 'function' ? now : () => new Date();
  }

  get source() { return 'query'; }
  get prefixes() { return [{ prefix: 'query' }]; }

  /** Resolve only collection art; menu tiles must not execute the full query. */
  async getThumbnailUrl(id) {
    const name = this.#stripPrefix(id);
    const query = this.#savedQueryService.getQuery(name);
    return this.#resolveCoverUrl(query?.cover);
  }

  /**
   * Strip query: prefix from an id.
   * @param {string} id
   * @returns {string}
   */
  #stripPrefix(id) {
    return id.replace(/^query:/, '');
  }

  /**
   * Get a query definition as a content item.
   * @param {string} id - e.g. "query:dailynews" or "dailynews"
   * @returns {Promise<Object|null>}
   */
  async getItem(id) {
    const name = this.#stripPrefix(id);
    const query = this.#savedQueryService.getQuery(name);
    if (!query) return null;

    // An explicit cover wins; otherwise the first playable's thumbnail (which
    // is null when the query opens with a title card).
    const playables = await this.resolvePlayables(id);
    const thumbnail = await this.getThumbnailUrl(name) || playables[0]?.thumbnail || null;

    // Derive query type from the first content entry (skip titlecards)
    const firstContent = (query.items || []).find(e => e.source && e.type !== 'titlecard');
    const querySource = firstContent?.source || null;
    const queryTypeLabel = querySource
      ? querySource.charAt(0).toUpperCase() + querySource.slice(1)
      : 'Query';

    return {
      id: `query:${name}`,
      title: query.title,
      source: 'query',
      itemType: 'container',
      thumbnail,
      metadata: {
        type: 'query',
        queryType: querySource,
        sources: firstContent?.filters?.sources || [],
        librarySectionTitle: queryTypeLabel,
        childCount: playables.length,
      },
    };
  }

  /**
   * Get query container (same as getItem for queries).
   * @param {string} id
   * @returns {Promise<Object|null>}
   */
  async getList(id) {
    return this.getItem(id);
  }

  /**
   * Resolve a saved query to playable items.
   * Iterates the query's items array and dispatches each entry by type.
   * @param {string} id - e.g. "query:dailynews"
   * @returns {Promise<Array>}
   */
  async resolvePlayables(id) {
    const name = this.#stripPrefix(id);
    const query = this.#savedQueryService.getQuery(name);
    if (!query) return [];

    const allItems = [];
    // An entry may carry its own `audio:` (the music that goes with it); the
    // first entry that plays today wins over the query's root `audio:`.
    let entryAudio = null;
    const today = this.#now().getDay();

    for (let i = 0; i < query.items.length; i++) {
      const entry = query.items[i];

      // `days:` (same spelling as program items: Sunday, M, T•Th, weekdays...)
      // keeps an entry out of every other day's queue.
      if (!listItemMatchesDay(entry, today)) continue;
      if (entry.audio && !entryAudio) entryAudio = entry.audio;

      if (entry.type === 'titlecard') {
        allItems.push(this.#buildTitleCardItem(entry, name, i));
        continue;
      }

      if (entry.query) {
        const subItems = await this.resolvePlayables(`query:${entry.query}`);
        allItems.push(...subItems);
        if (subItems.audio && !entryAudio) entryAudio = subItems.audio;
        // A sub-query that owns its order (surround-segments) keeps it here.
        if (subItems.preserveOrder) allItems.preserveOrder = true;
        continue;
      }

      // Content query — delegate to existing resolution
      const contentItems = await this.#resolveContentEntry(entry);
      allItems.push(...contentItems);
    }

    if (entryAudio || query.audio) allItems.audio = entryAudio || query.audio;
    // A surround-segments entry shuffles its own clips (and keeps two of the
    // same song apart); a second shuffle by the queue would undo that.
    if (query.items.some((entry) => (entry.source || entry.type) === 'surround-segments')) {
      allItems.preserveOrder = true;
    }
    // Queue resolution returns an Array with collection-level properties (the
    // existing audio contract uses the same mechanism). Preserve the explicit
    // cover here because a titlecard-first query has no item thumbnail from
    // which the queue API could reconstruct it.
    if (query.cover) allItems.thumbnail = this.#resolveCoverUrl(query.cover);

    return allItems;
  }

  /**
   * Build a synthetic PlayableItem for a title card entry.
   * @param {Object} entry - Title card entry from items array
   * @param {string} queryName - Parent query name (for ID generation)
   * @param {number} index - Index in the items array
   * @returns {PlayableItem}
   */
  #buildTitleCardItem(entry, queryName, index) {
    const imageUrl = entry.image ? this.#resolveImageUrl(entry.image) : null;

    const item = new PlayableItem({
      id: `titlecard:${queryName}:${index}`,
      source: 'titlecard',
      title: entry.text?.title || 'Title Card',
      mediaType: 'image',
      duration: entry.duration || 5,
      metadata: {
        contentFormat: 'titlecard',
      },
    });

    // Attach slideshow and titlecard as runtime properties
    // (same pattern as immich items — these are stamped post-construction)
    item.slideshow = {
      duration: entry.duration || 5,
      ...(entry.effect != null && { effect: entry.effect }),
      ...(entry.zoom != null && { zoom: entry.zoom }),
    };

    item.titlecard = {
      template: entry.template || 'centered',
      text: entry.text || {},
      ...(entry.theme != null && { theme: entry.theme }),
      ...(entry.css != null && { css: entry.css }),
      ...(imageUrl != null && { imageUrl }),
    };

    return item;
  }

  /**
   * Resolve a query's `cover` to a menu-tile URL: an Immich asset at preview
   * size, a site path as given, any other content id via /display. No absolute
   * URLs — /display rewrites their host onto this source's proxy.
   * @param {string|undefined} cover
   * @returns {string|null}
   */
  #resolveCoverUrl(cover) {
    if (typeof cover !== 'string' || !cover) return null;
    const immich = cover.match(/^immich:(.+)$/);
    if (immich) return `/api/v1/proxy/immich/assets/${immich[1]}/thumbnail?size=preview`;
    if (cover.startsWith('/')) return cover;
    return `/api/v1/display/${cover}`;
  }

  /**
   * Resolve an image content ID to a proxy URL.
   * @param {string} contentId - e.g. "immich:assetId"
   * @returns {string|null}
   */
  #resolveImageUrl(contentId) {
    const match = contentId.match(/^immich:(.+)$/);
    if (match) return `/api/v1/proxy/immich/assets/${match[1]}/original`;
    return null;
  }

  /**
   * Resolve a single content entry from the items array.
   * Dispatches by source type (freshvideo, immich, plex, surround-segments).
   * @param {Object} entry - Content entry with source, params, etc.
   * @returns {Promise<Array>}
   */
  async #resolveContentEntry(entry) {
    // Composite items use `type`, flat-normalized items use `source`
    const src = entry.source || entry.type;

    if (src === 'freshvideo') {
      return this.#resolveFreshVideo(entry);
    }

    if (src === 'immich') {
      return this.#resolveImmichQuery(entry);
    }

    if (src === 'surround-segments') {
      return this.#resolveSurroundSegments(entry);
    }

    if (src === 'plex') {
      return this.#resolvePlexEntry(entry);
    }

    console.warn(`[QueryAdapter] Unknown content source: ${src}`);
    return [];
  }

  /**
   * Resolve one named Plex item (episode, movie, playlist, show) to its
   * playables: `- type: plex, contentId: plex:663034`. Lets a saved list hold a
   * single known video, e.g. a fireplace with the root-level `audio:` playing
   * under it.
   * @param {Object} entry - `{ type: 'plex', contentId }`
   * @returns {Promise<Array>}
   */
  async #resolvePlexEntry(entry) {
    const contentId = entry.contentId;
    if (typeof contentId !== 'string' || !/^plex:.+/.test(contentId)) {
      console.warn(`[QueryAdapter] plex entry needs contentId "plex:<id>", got: ${contentId}`);
      return [];
    }
    try {
      const resolved = this.#registry?.resolve?.(contentId);
      if (!resolved?.adapter?.resolvePlayables) {
        console.warn(`[QueryAdapter] plex entry not resolvable: ${contentId}`);
        return [];
      }
      return await resolved.adapter.resolvePlayables(resolved.localId) || [];
    } catch (err) {
      console.warn(`[QueryAdapter] plex entry failed: ${contentId}`, err.message);
      return [];
    }
  }

  /**
   * Resolve a freshvideo query to a single playable item.
   * Lists videos from each source, adds sourcePriority and date,
   * enriches with watch state, then applies freshvideo strategy.
   * @param {Object} query - Normalized query definition
   * @returns {Promise<Array>}
   */
  async #resolveFreshVideo(query) {
    const sources = query.filters?.sources || [];
    if (sources.length === 0) return [];

    if (!this.#fileAdapter) {
      console.warn('[QueryAdapter] FileAdapter not available for freshvideo query');
      return [];
    }

    const allItems = [];

    for (let i = 0; i < sources.length; i++) {
      const sourcePath = sources[i];
      const videoPath = `video/${sourcePath}`;

      try {
        const items = await this.#fileAdapter.getList(videoPath);

        for (const item of items) {
          if (item.itemType === 'container') continue;

          // Extract date from filename (YYYYMMDD.mp4 -> YYYYMMDD)
          const filename = item.localId?.split('/').pop() || '';
          const dateMatch = filename.match(/^(\d{8})/);
          const date = dateMatch ? dateMatch[1] : '00000000';

          const fullItem = await this.#fileAdapter.getItem(item.localId);
          if (!fullItem) continue;

          allItems.push({
            ...fullItem,
            date,
            sourcePriority: i,
            metadata: {
              ...fullItem.metadata,
              querySource: sourcePath,
              date,
            },
          });
        }
      } catch (err) {
        console.warn(`[QueryAdapter] Failed to list freshvideo source ${sourcePath}:`, err.message);
      }
    }

    if (allItems.length === 0) return [];

    // Enrich with watch state
    let enrichedItems = allItems;
    if (this.#mediaProgressMemory) {
      enrichedItems = await Promise.all(allItems.map(async (item) => {
        const mediaKey = item.localId || item.id?.replace(/^(files|media):/, '');
        const state = await this.#mediaProgressMemory.findProgress(mediaKey, 'files');
        const percent = state?.percent || 0;
        return {
          ...item,
          percent,
          watched: percent >= WATCHED_THRESHOLD,
        };
      }));
    }

    // Apply freshvideo strategy
    const context = {
      containerType: 'freshvideo',
      now: new Date(),
    };

    const selected = ItemSelectionService.select(enrichedItems, context);

    // Use parent folder's show.jpg as thumbnail (channel branding > video frame)
    for (const item of selected) {
      const querySource = item.metadata?.querySource;
      if (!querySource || !this.#fileAdapter) continue;
      const folderPath = path.join(this.#fileAdapter.mediaBasePath, 'video', querySource);
      if (fileExists(path.join(folderPath, 'show.jpg'))) {
        item.thumbnail = `/api/v1/proxy/media/stream/${encodeURIComponent(`video/${querySource}/show.jpg`)}`;
      }
    }

    return selected;
  }

  /**
   * Resolve a surround-segments query: one clip per timed segment of the
   * sidecars in `params.works`, filtered and shuffled by segmentItems, each
   * played from the recording it was cut from with only its own window.
   *
   * The recording's own item supplies the transport (mediaUrl, mediaType,
   * thumbnail); the clip supplies identity (`<contentId>#<n>`), title and
   * window. `contentId` names the recording, so playback can find its
   * surround. A clip never resumes: the recording's saved position belongs to
   * the whole concert, not to any one piece of it.
   *
   * @param {Object} entry - Normalized query entry with params
   * @returns {Promise<Array>}
   */
  async #resolveSurroundSegments(entry) {
    if (!this.#surroundSegments) {
      console.warn('[QueryAdapter] Surround segment reader not available for surround-segments query');
      return [];
    }
    const params = entry.params || {};
    const sidecars = this.#surroundSegments.read(params.works);
    const clips = segmentItems({ sidecars, params, rng: this.#random });
    if (!clips.length) return [];

    const recordings = new Map();
    await Promise.all([...new Set(clips.map((clip) => clip.contentId))].map(async (contentId) => {
      try {
        const resolved = this.#registry?.resolve?.(contentId);
        const item = resolved?.adapter?.getItem ? await resolved.adapter.getItem(resolved.localId) : null;
        if (item) recordings.set(contentId, { item, contentTimeline: this.#recordingTimeline(resolved.adapter, item) });
        else console.warn(`[QueryAdapter] surround-segments recording not found: ${contentId}`);
      } catch (err) {
        console.warn(`[QueryAdapter] surround-segments recording failed: ${contentId}`, err.message);
      }
    }));

    return clips.flatMap((clip) => {
      const recording = recordings.get(clip.contentId);
      if (!recording) return [];
      return [{
        ...recording.item,
        ...clip,
        ...(recording.contentTimeline ? { contentTimeline: recording.contentTimeline } : {}),
        resumable: false,
        resumePosition: null,
      }];
    });
  }

  /**
   * The recording's playback timeline, as `/play` would describe it: the
   * source's renderer/content origins (Plex: both 0 for these streams) and the
   * catalog end. A clip's window is in the recording's clock, so without the
   * origins the player cannot map position to it and the clip never ends.
   * Null when the source describes none (the player then defaults a direct
   * clip's origins itself).
   */
  #recordingTimeline(adapter, item) {
    if (!['video', 'hls_video', 'dash_video'].includes(item?.mediaType)) return null;
    const described = adapter?.describePlayback?.(item)?.contentTimeline;
    if (!described) return null;
    const known = Number.isFinite(item.duration) && item.duration > 0;
    return {
      expectedEndSeconds: known ? item.duration : null,
      provenance: known ? 'catalog' : 'unknown',
      clipStartSeconds: null,
      clipEndSeconds: null,
      rendererStartSeconds: described.rendererStartSeconds ?? null,
      contentStartSeconds: described.contentStartSeconds ?? null,
    };
  }

  /**
   * Resolve an immich query.
   * Date mode loops from yearFrom to the current year, searching each year for the
   * given month/day. People mode (`params.personIds`) gathers every photo of the
   * listed people. `query.instance` picks the Immich server (default `immich`).
   * @param {Object} query - Normalized query definition with params
   * @returns {Promise<Array>}
   */
  async #resolveImmichQuery(query) {
    if (!this.#registry) {
      console.warn('[QueryAdapter] Registry not available for immich query');
      return [];
    }

    const instance = query.instance || 'immich';
    const adapter = this.#registry.get(instance);
    if (!adapter) {
      console.warn(`[QueryAdapter] Immich instance not registered: ${instance}`);
      return [];
    }

    const { mediaType, month, day, yearFrom, yearTo, includeTags = [], personIds = [] } = query.params || {};
    const timeFiltered = personIds.length
      ? await this.#searchImmichPeople(adapter, query.params)
      : await this.#searchImmichDates(adapter, query);
    if (!timeFiltered) return [];

    // Tags are explicit inclusions (OR), independent of every date/time filter.
    // Merge before sorting/segmentation so overlap never creates duplicate clips.
    if (includeTags.length) {
      const taggedResults = await Promise.all(includeTags.map(tag =>
        adapter.search({ tags: [tag], mediaType: mediaType || undefined })
      ));
      const includedIds = new Set(timeFiltered.map(item => item.id));
      for (const result of taggedResults) {
        for (const item of result.items || []) {
          if (includedIds.has(item.id)) continue;
          includedIds.add(item.id);
          timeFiltered.push(item);
        }
      }
    }

    // Filter by mediaType if specified
    let filtered = mediaType
      ? timeFiltered.filter(item => item.mediaType === mediaType)
      : timeFiltered;

    // Exclude specific asset IDs
    if (query.exclude?.length > 0) {
      const excludeSet = new Set(query.exclude);
      const prefix = `${instance}:`;
      filtered = filtered.filter(item => {
        const assetId = item.id?.startsWith(prefix) ? item.id.slice(prefix.length) : item.id;
        return !excludeSet.has(assetId);
      });
    }

    return this.#finishImmichItems(filtered, query);
  }

  /**
   * People mode: every photo of the listed Immich people (person ids, as in the
   * Immich people URL). `match: any` (default) unions one search per person;
   * Immich itself ANDs a personIds list, which is what `match: all` sends.
   * Optional `yearFrom`/`yearTo` bound the capture year.
   * @returns {Promise<Array>}
   */
  async #searchImmichPeople(adapter, params) {
    const { personIds, match = 'any', mediaType, yearFrom, yearTo } = params;
    const searches = match === 'all' ? [personIds] : personIds.map(id => [id]);
    const results = await Promise.all(searches.map(ids =>
      adapter.search({ personIds: ids, mediaType: mediaType || undefined }).catch(err => {
        console.warn(`[QueryAdapter] Immich people search failed for ${ids.join(',')}:`, err.message);
        return { items: [] };
      })
    ));
    const seen = new Set();
    return results.flatMap(r => r.items || []).filter(item => {
      if (item.itemType === 'container' || !item.mediaType) return false;
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      const year = Number((item.metadata?.localDateTime || item.metadata?.capturedAt || '').slice(0, 4));
      if (yearFrom && !(year >= yearFrom)) return false;
      if (yearTo && !(year <= yearTo)) return false;
      return true;
    });
  }

  /**
   * Date mode: assets captured on month/day in each year from yearFrom.
   * @returns {Promise<Array|null>} null when the query lacks its date params
   */
  async #searchImmichDates(adapter, query) {
    const { mediaType, month, day, yearFrom, yearTo } = query.params;
    if (!month || !day || !yearFrom) {
      console.warn('[QueryAdapter] Immich query missing required params (month, day, yearFrom) or personIds');
      return null;
    }

    const lastYear = yearTo || new Date().getFullYear();
    const paddedMonth = String(month).padStart(2, '0');
    const paddedDay = String(day).padStart(2, '0');
    const targetDate = `${paddedMonth}-${paddedDay}`;

    // Search each year with a ±1 day UTC window to cover all timezones,
    // then post-filter by the asset's local date (from filename)
    const yearPromises = [];
    for (let year = yearFrom; year <= lastYear; year++) {
      const dayBefore = new Date(Date.UTC(year, month - 1, day - 1));
      const dayAfter = new Date(Date.UTC(year, month - 1, day + 1, 23, 59, 59, 999));
      yearPromises.push(
        adapter.search({
          mediaType: mediaType || undefined,
          dateFrom: dayBefore.toISOString(),
          dateTo: dayAfter.toISOString(),
        }).catch(err => {
          console.warn(`[QueryAdapter] Immich search failed for ${year}:`, err.message);
          return { items: [] };
        })
      );
    }

    const results = await Promise.all(yearPromises);
    const allItems = results.flatMap(r => r.items || []);

    // Dedupe by ID
    const seen = new Set();
    const deduped = allItems.filter(item => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });

    // Post-filter by the capture-place calendar date, never by the UTC instant.
    // Immich's localDateTime is a wall clock serialized with a misleading Z;
    // normalized filenames are the fallback for older imports that lost timezone.
    const dateFiltered = deduped.filter(item => {
      const localDate = item.metadata?.localDateTime?.slice(0, 10);
      const filenameDate = (item.title || '').match(/(\d{4}-\d{2}-\d{2})/)?.[1];
      const captureDate = localDate || filenameDate;
      return captureDate?.slice(5) === targetDate;
    });

    // Apply date-specific time filters (e.g. timeFilter: { "2021-03-04": { from: "20:00" } })
    // Parses date and HH.MM from filename since immich search doesn't return EXIF capturedAt
    let timeFiltered = dateFiltered;
    if (query.timeFilter) {
      timeFiltered = dateFiltered.filter(item => {
        const titleMatch = (item.title || '').match(/(\d{4}-\d{2}-\d{2})[\s_](\d{2})[.](\d{2})/);
        if (!titleMatch) return true;
        const itemDate = titleMatch[1];
        const rule = query.timeFilter[itemDate];
        if (!rule) return true; // no rule for this date — keep it
        const hhmm = `${titleMatch[2]}:${titleMatch[3]}`;
        if (rule.from && hhmm < rule.from) return false;
        if (rule.to && hhmm > rule.to) return false;
        return true;
      });
    }

    return timeFiltered;
  }

  /**
   * Shared tail for every Immich entry: slideshow stamp, sort, video rules.
   * @returns {Array}
   */
  #finishImmichItems(filtered, query) {
    // Stamp slideshow config on all items (images and videos)
    if (query.slideshow) {
      for (const item of filtered) {
        item.slideshow = query.slideshow;
      }
    }

    // Sort if specified
    if (query.sort) {
      const getDate = (item) => item.metadata?.localDateTime
        || item.metadata?.capturedAt || item.title || '';
      const getDay = (item) => getDate(item).slice(0, 10);
      const getTime = (item) => getDate(item).slice(10);

      if (query.sort === 'date_desc') {
        filtered.sort((a, b) => getDate(b).localeCompare(getDate(a)));
      } else if (query.sort === 'date_asc') {
        filtered.sort((a, b) => getDate(a).localeCompare(getDate(b)));
      } else if (query.sort === 'day_desc_time_asc') {
        filtered.sort((a, b) => {
          const dayCmp = getDay(b).localeCompare(getDay(a));
          return dayCmp !== 0 ? dayCmp : getTime(a).localeCompare(getTime(b));
        });
      } else if (query.sort === 'day_asc_time_desc') {
        filtered.sort((a, b) => {
          const dayCmp = getDay(a).localeCompare(getDay(b));
          return dayCmp !== 0 ? dayCmp : getTime(b).localeCompare(getTime(a));
        });
      }
    }

    // Expand long videos into segments if videoRules specified
    if (query.videoRules) {
      const { maxDuration, segmentCount, segmentLength, shader } = query.videoRules;
      if (shader) {
        for (const item of filtered) {
          if (item.mediaType === 'video') item.shader = shader;
        }
      }
      if (maxDuration && segmentCount && segmentLength) {
        const expanded = [];
        for (const item of filtered) {
          if (item.mediaType !== 'video' || !item.duration || item.duration <= maxDuration * 1.1) {
            expanded.push(item);
            continue;
          }
          const zoneDuration = item.duration / segmentCount;
          for (let i = 0; i < segmentCount; i++) {
            const start = Math.floor(i * zoneDuration);
            const end = Math.min(start + segmentLength, item.duration);
            expanded.push({
              ...item,
              id: `${item.id}#seg${i}`,
              duration: end - start,
              segment: { start, end, index: i, total: segmentCount },
            });
          }
        }
        filtered = expanded;
      }
    }

    return filtered;
  }

  /**
   * Build a human-readable description from a query definition.
   * @param {Object} query - Normalized query from SavedQueryService
   * @param {string} name - Query filename
   * @returns {string}
   */
  #describeQuery(query, name) {
    if (!query) return name;
    const parts = [];
    const firstContent = (query.items || []).find(e => e.source && e.type !== 'titlecard');
    const src = firstContent?.source || 'query';
    parts.push(src.charAt(0).toUpperCase() + src.slice(1));

    if (src === 'freshvideo' && firstContent?.filters?.sources?.length) {
      parts.push(`· ${firstContent.filters.sources.join(', ')}`);
    } else if (src === 'immich' && firstContent?.params) {
      const { month, day, yearFrom } = firstContent.params;
      if (month && day) parts.push(`· ${month}/${day}`);
      if (yearFrom) parts.push(`since ${yearFrom}`);
    } else if (firstContent?.filters?.sources?.length) {
      parts.push(`· ${firstContent.filters.sources.join(', ')}`);
    }
    if (firstContent?.take) parts.push(`(limit ${firstContent.take})`);
    return parts.join(' ');
  }

  /**
   * Return all saved queries as siblings, grouped by origin (household vs user).
   * @param {string} compoundId
   * @returns {Promise<{parent: Object, items: Array}>}
   */
  async resolveSiblings(compoundId) {
    const detailed = this.#savedQueryService.listQueriesDetailed();

    // Build base items from YAML definitions (cheap)
    const baseItems = detailed.map(({ name, origin, username }) => {
      const query = this.#savedQueryService.getQuery(name);
      const firstContent = (query?.items || []).find(e => e.source && e.type !== 'titlecard');
      const queryType = firstContent?.source || 'query';
      const group = origin === 'user' ? `${username}'s Queries` : 'Shared Queries';
      const description = this.#describeQuery(query, name);
      const queryTypeLabel = queryType.charAt(0).toUpperCase() + queryType.slice(1);

      return {
        name,
        query,
        item: {
          id: `query:${name}`,
          title: query?.title || name,
          source: 'query',
          type: queryType,
          thumbnail: null,
          group,
          metadata: {
            type: queryType,
            queryType: firstContent?.source,
            parentTitle: description,
            librarySectionTitle: queryTypeLabel,
            childCount: null,
            origin,
            username: username || null,
          },
        },
      };
    });

    // Resolve thumbnails and childCounts in parallel (best effort)
    await Promise.all(baseItems.map(async ({ name, query, item }) => {
      try {
        // Try resolvePlayables first (handles freshvideo, immich)
        const playables = await this.resolvePlayables(`query:${name}`);
        if (playables.length > 0) {
          item.thumbnail = playables[0].thumbnail || null;
          item.metadata.childCount = playables.length;
          return;
        }

        // Fallback: ask the target adapter via registry for a thumbnail
        const firstContentEntry = (query?.items || []).find(e => e.source && e.type !== 'titlecard');
        if (!this.#registry || !firstContentEntry?.source) return;

        // Try registry lookup with common name variations
        const sourceType = firstContentEntry.source;
        const adapter = this.#registry.get(sourceType)
          || this.#registry.get(sourceType.split('-')[0]);  // abs-ebooks → abs
        if (!adapter) return;

        // If query has parentIds, try each until we get a thumbnail
        const parentIds = firstContentEntry?.params?.parentIds;
        if (parentIds?.length && adapter.getItem) {
          for (const entry of parentIds) {
            const pid = String(entry.id || entry);
            const parentItem = await adapter.getItem(pid).catch(() => null);
            if (parentItem?.thumbnail) {
              item.thumbnail = parentItem.thumbnail;
              return;
            }
          }
        }

        // If adapter supports search, try with query name then empty
        if (adapter.search) {
          const results = await adapter.search({ text: name, take: 1 }).catch(() => null);
          const first = results?.items?.[0];
          if (first?.thumbnail) {
            item.thumbnail = first.thumbnail;
            return;
          }
        }

        // Last resort: try listing root to grab any thumbnail
        if (adapter.getList) {
          const listItems = await adapter.getList('').catch(() => []);
          const withThumb = (Array.isArray(listItems) ? listItems : []).find(i => i.thumbnail);
          if (withThumb?.thumbnail) {
            item.thumbnail = withThumb.thumbnail;
          }
        }
      } catch {
        // Best effort — leave thumbnail/childCount as null
      }
    }));

    const items = baseItems.map(b => b.item);
    items.sort((a, b) => (a.title || '').localeCompare(b.title || ''));

    const parent = {
      id: 'query:*',
      title: 'Saved Queries',
      source: 'query',
      thumbnail: null,
      parentId: null,
      libraryId: null,
    };

    return { parent, items };
  }

  getSearchCapabilities() {
    return { canonical: ['text'], specific: [] };
  }

  /**
   * Search saved queries by name and title.
   * @param {Object} query
   * @param {string} [query.text] - Search text to match against name/title
   * @param {number} [query.take=50] - Max results
   * @returns {Promise<{items: Array, total: number}>}
   */
  async search(query) {
    const { text, take = 50 } = query;
    const searchText = (text || '').toLowerCase();
    const allNames = this.#savedQueryService.listQueries();
    const items = [];

    for (const name of allNames) {
      const def = this.#savedQueryService.getQuery(name);
      if (!def) continue;

      const nameMatch = name.toLowerCase().includes(searchText);
      const titleMatch = def.title?.toLowerCase().includes(searchText);

      if (nameMatch || titleMatch || !searchText) {
        const firstContent = (def.items || []).find(e => e.source && e.type !== 'titlecard');
        const defSource = firstContent?.source || 'query';
        items.push({
          id: `query:${name}`,
          title: def.title || name,
          source: 'query',
          type: defSource,
          metadata: {
            type: defSource,
            queryType: firstContent?.source,
          },
        });
        if (items.length >= take) break;
      }
    }

    return { items, total: items.length };
  }

  getCapabilities() {
    return ['playable'];
  }
}
