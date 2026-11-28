// __backend/src/1_adapters/content/gallery/immich/ImmichAdapter.mjs

import { ListableItem } from "../../../../domain/capabilities/Listable.mjs";
import { PlayableItem } from "../../../../domain/capabilities/Playable.mjs";
import { DisplayableItem } from "../../../../domain/capabilities/Displayable.mjs";
import { ContentCategory } from "../../../../domain/value-objects/ContentCategory.mjs";
import { wholeMediaTimeline, wholeMediaContentTimeline } from "../../../../domain/services/wholeMediaTimeline.mjs";
import { ImmichClient } from "./ImmichClient.mjs";
import { immichDimensions } from "./immichDimensions.mjs";
import { InfrastructureError } from '#system/utils/errors/index.mjs';

/**
 * Immich content source adapter.
 * Implements IContentSource + IMediaSearchable for accessing Immich gallery.
 */
// How long search reuses the people, tags and albums lists (see #searchList).
const SEARCH_LISTS_TTL_MS = 10 * 60 * 1000;

export class ImmichAdapter {
  #client;
  #source;
  #proxyPath;
  #claimsBareIds;
  #peopleCache;
  #searchLists = new Map();
  #peopleCacheTime;

  /**
   * @param {Object} config
   * @param {string} config.host - Immich server URL
   * @param {string} config.apiKey - Immich API key
   * @param {string} [config.source] - Source name and content id prefix (default: 'immich').
   *   A second Immich server registers under its own name (e.g. 'familyphotos'), so its
   *   ids (`familyphotos:<asset>`) and proxy route never collide with the first.
   * @param {string} [config.proxyPath] - Proxy path for URLs (default: '/api/v1/proxy/<source>')
   * @param {boolean} [config.claimBareIds] - Whether a bare asset UUID resolves to this
   *   instance (default: only the default 'immich' instance; two servers cannot both claim them)
   * @param {number} [config.slideDuration] - Default slide duration in seconds (default: 10)
   * @param {Object} deps
   * @param {Object} deps.httpClient - HttpClient instance
   */
  constructor(config, deps = {}) {
    if (!config.host) {
      throw new InfrastructureError('ImmichAdapter requires host', {
        code: 'MISSING_DEPENDENCY',
        dependency: 'host'
      });
    }
    if (!config.apiKey) {
      throw new InfrastructureError('ImmichAdapter requires apiKey', {
        code: 'MISSING_DEPENDENCY',
        dependency: 'apiKey'
      });
    }

    this.#client = new ImmichClient(config, deps);
    this.#source = config.source || 'immich';
    this.#proxyPath = config.proxyPath || `/api/v1/proxy/${this.#source}`;
    this.#claimsBareIds = config.claimBareIds ?? (this.#source === 'immich');
    this.slideDuration = config.slideDuration || 10;
    this.#peopleCache = null;
    this.#peopleCacheTime = 0;
  }

  /** Timeline origins: a video asset plays whole, so its native time is content time. */
  describePlayback(item) { return wholeMediaTimeline(item); }

  /** @returns {string} */
  get source() {
    return this.#source;
  }

  /** @returns {Array<{prefix: string}>} */
  get prefixes() {
    return [{ prefix: this.#source }];
  }

  /**
   * A bare UUID is an Immich asset id (getItem resolves it directly).
   * @returns {Array<{pattern: RegExp, toId: function(RegExpMatchArray): string}>}
   */
  get directIdPatterns() {
    if (!this.#claimsBareIds) return [];
    return [{
      pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      toId: (m) => `${this.#source}:${m[0]}`,
    }];
  }

  /**
   * Strip source prefix from ID
   * @param {string} id
   * @returns {string}
   */
  #stripPrefix(id) {
    const id_ = String(id || '');
    const prefix = `${this.#source}:`;
    return id_.startsWith(prefix) ? id_.slice(prefix.length) : id_;
  }

  /**
   * Build thumbnail URL
   * @param {string} assetId
   * @returns {string}
   */
  #thumbnailUrl(assetId) {
    return `${this.#proxyPath}/assets/${assetId}/thumbnail`;
  }

  /**
   * Build video playback URL
   * @param {string} assetId
   * @returns {string}
   */
  #videoUrl(assetId) {
    return `${this.#proxyPath}/assets/${assetId}/video/playback`;
  }

  /**
   * Build the display image URL.
   *
   * Uses Immich's `?size=preview` rendition (a ~1440px-tall JPEG) rather than
   * `/original` or `?size=fullsize`:
   *  - `/original` is often HEIC (iPhone), which only Safari can decode → blank.
   *  - `?size=fullsize` falls back via a 302 to preview when full-size generation
   *    is disabled, and triggers on-demand transcoding that times out under burst
   *    load → blank placeholders.
   *  - `?size=preview` is pre-generated on import, served from cache in a few ms,
   *    and at 2557×1440 it exceeds our display surfaces (1080p WebView, 720p
   *    office), so it renders sharp with no on-demand work.
   * @param {string} assetId
   * @returns {string}
   */
  #displayImageUrl(assetId) {
    return `${this.#proxyPath}/assets/${assetId}/thumbnail?size=preview`;
  }

  /**
   * Fetch one asset with face bounding boxes on its people.
   *
   * Older Immich servers return `people[].faces` inside the asset; newer ones
   * return people without faces and serve the boxes from `GET /api/faces`.
   * When the asset has people but none carry faces, fetch the boxes and attach
   * each to its person. A failed face lookup keeps the asset (faces stay empty)
   * so the photo still shows; Ken Burns then falls back to a central point.
   * @param {string} assetId
   * @returns {Promise<Object|null>}
   */
  async #getAssetWithFaces(assetId) {
    const asset = await this.#client.getAsset(assetId);
    if (!asset?.people?.length || asset.people.some(p => p.faces?.length)) return asset;

    let faces;
    try {
      faces = await this.#client.getFaces(asset.id || assetId);
    } catch (err) {
      console.warn(`[ImmichAdapter:${this.#source}] face lookup failed for ${assetId}:`, err.message);
      return asset;
    }
    const byPerson = new Map();
    for (const face of faces) {
      const personId = face.person?.id;
      if (!personId) continue;
      if (!byPerson.has(personId)) byPerson.set(personId, []);
      byPerson.get(personId).push(face);
    }
    return {
      ...asset,
      people: asset.people.map(p => ({ ...p, faces: byPerson.get(p.id) || [] })),
    };
  }

  /**
   * Get single item by ID
   * @param {string} id - Compound ID (immich:abc-123, immich:person:abc-123, immich:album:abc-123)
   * @returns {Promise<ListableItem|PlayableItem|null>}
   */
  async getItem(id) {
    try {
      const localId = this.#stripPrefix(id);

      // Check if it's an album reference
      if (localId.startsWith('album:')) {
        const albumId = localId.replace('album:', '');
        const album = await this.#client.getAlbum(albumId);
        return this.#toAlbumListable(album);
      }

      // Check if it's a person reference
      if (localId.startsWith('person:')) {
        const personId = localId.replace('person:', '');
        const people = await this.#client.getPeople({ withStatistics: true });
        const person = people.find(p => p.id === personId);
        if (!person) return null;
        return this.#toPersonListable(person);
      }

      // Check if it's a tag reference
      if (localId.startsWith('tag:')) {
        const tagId = localId.replace('tag:', '');
        const tags = await this.#client.getTags();
        const tag = tags.find(t => t.id === tagId);
        if (!tag) return null;
        return this.#toTagListable(tag);
      }

      // Try as asset ID first
      try {
        const asset = await this.#getAssetWithFaces(localId);
        if (asset) {
          if (asset.type === 'VIDEO') {
            return this.#toPlayableItem(asset);
          }
          return this.#toListableItem(asset);
        }
      } catch {
        // Asset lookup failed - continue to try other lookups
      }

      // If asset lookup failed, try as person ID (for bare UUIDs without person: prefix)
      try {
        const people = await this.#client.getPeople({ withStatistics: true });
        const person = people.find(p => p.id === localId);
        if (person) {
          return this.#toPersonListable(person);
        }
      } catch {
        // Ignore person lookup errors
      }

      // Try as album ID
      try {
        const album = await this.#client.getAlbum(localId);
        if (album) {
          return this.#toAlbumListable(album);
        }
      } catch {
        // Ignore album lookup errors
      }

      return null;
    } catch (err) {
      console.error('[ImmichAdapter] getItem error:', err.message);
      return null;
    }
  }

  /**
   * Get list of items
   * @param {string|Object} input - ID string or query object with 'from' field
   * @returns {Promise<ListableItem[]>}
   */
  async getList(input) {
    try {
      // Normalize input - support both string ID and query object
      const localId = typeof input === 'string'
        ? this.#stripPrefix(input)
        : this.#stripPrefix(input?.from || '');

      // Empty = list all albums
      if (!localId) {
        const albums = await this.#client.getAlbums();
        return albums.map(album => this.#toAlbumListable(album));
      }

      // List all people (with statistics for photo counts)
      if (localId === 'person:') {
        const people = await this.#client.getPeople({ withStatistics: true });
        return people.map(person => this.#toPersonListable(person));
      }

      // List all tags
      if (localId === 'tag:' || localId === 'tags') {
        const tags = await this.#client.getTags();
        return tags.map(tag => this.#toTagListable(tag));
      }

      // Tag's photos
      if (localId.startsWith('tag:')) {
        const tagId = localId.replace('tag:', '');
        const tags = await this.#client.getTags();
        const tag = tags.find(t => t.id === tagId);
        const tagName = tag?.name || 'Unknown';

        const assets = await this.#client.getTagAssets(tagId);
        const context = {
          parentTitle: tagName,
          parentId: `${this.#source}:tag:${tagId}`
        };
        return assets.map(asset =>
          asset.type === 'VIDEO'
            ? this.#toPlayableItem(asset, false, context)
            : this.#toListableItem(asset, context)
        );
      }

      // Person's photos
      if (localId.startsWith('person:')) {
        const personId = localId.replace('person:', '');
        // Fetch person info for context
        const people = await this.#client.getPeople({ withStatistics: true });
        const person = people.find(p => p.id === personId);
        const personName = person?.name || 'Unknown';

        const assets = await this.#client.getPersonAssets(personId);
        const context = {
          parentTitle: personName,
          parentId: `${this.#source}:person:${personId}`
        };
        return assets.map(asset =>
          asset.type === 'VIDEO'
            ? this.#toPlayableItem(asset, false, context)
            : this.#toListableItem(asset, context)
        );
      }

      // Album contents
      if (localId.startsWith('album:')) {
        const albumId = localId.replace('album:', '');
        const album = await this.#client.getAlbum(albumId);
        const context = {
          parentTitle: album.albumName,
          parentId: `${this.#source}:album:${albumId}`
        };
        return (album.assets || []).map(asset =>
          asset.type === 'VIDEO'
            ? this.#toPlayableItem(asset, false, context)
            : this.#toListableItem(asset, context)
        );
      }

      return [];
    } catch (err) {
      console.error('[ImmichAdapter] getList error:', err.message);
      return [];
    }
  }

  /**
   * Resolve to playable items (for slideshows)
   * @param {string} id - Album, person, or asset ID
   * @returns {Promise<PlayableItem[]>}
   */
  async resolvePlayables(id) {
    try {
      const localId = this.#stripPrefix(id);

      // Person's photos as slideshow
      if (localId.startsWith('person:')) {
        const personId = localId.replace('person:', '');
        const people = await this.#client.getPeople({ withStatistics: true });
        const person = people.find(p => p.id === personId);
        const personName = person?.name || 'Unknown';

        const assets = await this.#client.getPersonAssets(personId);
        const context = {
          parentTitle: personName,
          parentId: `${this.#source}:person:${personId}`
        };
        return assets.map(asset => this.#toPlayableItem(asset, true, context));
      }

      // Album = all assets as slideshow
      if (localId.startsWith('album:')) {
        const albumId = localId.replace('album:', '');
        const album = await this.#client.getAlbum(albumId);
        const context = {
          parentTitle: album.albumName,
          parentId: `${this.#source}:album:${albumId}`
        };
        return (album.assets || []).map(asset => this.#toPlayableItem(asset, true, context));
      }

      // Single asset
      const asset = await this.#getAssetWithFaces(localId);
      if (!asset) return [];
      return [this.#toPlayableItem(asset, true)];
    } catch (err) {
      console.error('[ImmichAdapter] resolvePlayables error:', err.message);
      return [];
    }
  }

  /**
   * Get DisplayableItem for static display
   * @param {string} id
   * @returns {Promise<DisplayableItem|null>}
   */
  async getViewable(id) {
    try {
      const localId = this.#stripPrefix(id);
      const asset = await this.#getAssetWithFaces(localId);
      if (!asset) return null;

      const { width, height } = immichDimensions(asset);
      const capture = captureClock(asset);
      return new DisplayableItem({
        id: `${this.#source}:${asset.id}`,
        source: this.#source,
        title: asset.originalFileName,
        imageUrl: this.#displayImageUrl(asset.id),
        thumbnail: this.#thumbnailUrl(asset.id),
        width,
        height,
        mimeType: asset.originalMimeType,
        metadata: {
          exif: asset.exifInfo,
          people: asset.people?.map(p => ({
            name: p.name,
            id: p.id,
            faces: p.faces?.map(f => ({
              x1: f.boundingBoxX1, y1: f.boundingBoxY1,
              x2: f.boundingBoxX2, y2: f.boundingBoxY2,
              imageWidth: f.imageWidth, imageHeight: f.imageHeight,
            })) || [],
          })) || [],
          capturedAt: asset.exifInfo?.dateTimeOriginal,
          // Wall-clock at the place (serialized with a misleading `Z`); the display
          // label is built from this, not capturedAt (a true UTC instant). See the
          // TIMEZONE CONTRACT in shared/content/immich/photoLabels.mjs.
          localDateTime: capture.localDateTime,
          captureTimeZone: capture.captureTimeZone,
          favorite: asset.isFavorite
        }
      });
    } catch (err) {
      console.error('[ImmichAdapter] getViewable error:', err.message);
      return null;
    }
  }

  /**
   * Search for media items, people, tags, and albums
   * @param {Object} query - MediaSearchQuery
   * @returns {Promise<{items: Array, total: number}>}
   */
  async search(query) {
    try {
      // Use query.text or query.query (after translation)
      const searchText = query.text || query.query;

      // Check for special search patterns
      const mapMatch = searchText?.match(/^map#([\d.-]+)\/([\d.-]+)\/([\d.-]+)$/);
      if (mapMatch) {
        // Geo search: map#zoom/lat/lon
        return this.#searchByMap(parseFloat(mapMatch[2]), parseFloat(mapMatch[3]), parseFloat(mapMatch[1]));
      }

      // Run all searches in parallel
      const [assetResult, matchingPeople, matchingTags, matchingAlbums] = await Promise.all([
        this.#searchAssets(query),
        searchText ? this.#searchPeople(searchText) : Promise.resolve([]),
        searchText ? this.#searchTags(searchText) : Promise.resolve([]),
        searchText ? this.#searchAlbums(searchText) : Promise.resolve([])
      ]);

      // Combine results - containers first (people, tags, albums), then assets
      const items = [
        ...matchingPeople,
        ...matchingTags,
        ...matchingAlbums,
        ...assetResult.items
      ];
      const total = items.length;

      return { items, total };
    } catch (err) {
      console.error('[ImmichAdapter] search error:', err.message);
      return { items: [], total: 0 };
    }
  }

  /**
   * Search for assets by query
   * @param {Object} query
   * @returns {Promise<{items: Array}>}
   */
  async #searchAssets(query) {
    const immichQuery = await this.#buildImmichQuery(query);
    const result = await this.#client.searchMetadata(immichQuery);
    const assets = [...(result.items || [])];
    // Explicit tag and person inclusions must not silently stop at the first
    // search page.
    const fetchAllPages = Boolean(query.tags?.length || query.personIds?.length);
    let nextPage = result.nextPage;
    const visitedPages = new Set();
    while (fetchAllPages && nextPage && !visitedPages.has(nextPage)) {
      visitedPages.add(nextPage);
      const page = await this.#client.searchMetadata({ ...immichQuery, page: Number(nextPage) });
      assets.push(...(page.items || []));
      nextPage = page.nextPage;
    }

    const items = assets.map(asset =>
      this.#toPlayableItem(asset)
    );

    return { items };
  }

  /**
   * The people (with photo counts), tags or albums a text search matches
   * names against, reused for SEARCH_LISTS_TTL_MS; an older copy is served
   * while the next loads. Every search used to fetch all three, and the people
   * list with one statistics request per named person (~145 here): 1.6 s cold,
   * so the first search after a restart missed the 3 s budget.
   * @param {'people'|'tags'|'albums'} name
   * @returns {Promise<Array>}
   */
  #searchList(name) {
    const state = this.#searchLists.get(name) ?? {};
    if (state.list && Date.now() - state.at < SEARCH_LISTS_TTL_MS) return Promise.resolve(state.list);
    if (!state.loading) {
      const load = name === 'people' ? this.#client.getPeople({ withStatistics: true })
        : name === 'tags' ? this.#client.getTags()
        : this.#client.getAlbums();
      const loading = Promise.resolve(load).then((list) => {
        this.#searchLists.set(name, { list: list || [], at: Date.now(), loading: null });
        return list || [];
      }, (error) => {
        this.#searchLists.set(name, { ...this.#searchLists.get(name), loading: null });
        throw error;
      });
      this.#searchLists.set(name, { ...state, loading });
      if (state.list) { loading.catch(() => {}); return Promise.resolve(state.list); }
      return loading;
    }
    return state.list ? Promise.resolve(state.list) : state.loading;
  }

  /**
   * Load the name lists search matches against, ahead of the first search
   * (called at boot, not awaited).
   * @returns {Promise<{entries: number}>}
   */
  async prepareSearch() {
    const lists = await Promise.all(['people', 'tags', 'albums'].map((name) => this.#searchList(name)));
    return { entries: lists.reduce((n, list) => n + list.length, 0) };
  }

  /**
   * Search for people by name
   * @param {string} text - Search text
   * @returns {Promise<ListableItem[]>}
   */
  async #searchPeople(text) {
    try {
      const searchLower = text.toLowerCase();
      const people = await this.#searchList('people');

      // Find people whose names contain the search text
      const matching = people.filter(p =>
        p.name && p.name.toLowerCase().includes(searchLower)
      );

      // Sort by relevance - exact match first, then starts with, then contains
      matching.sort((a, b) => {
        const aName = a.name.toLowerCase();
        const bName = b.name.toLowerCase();
        const aExact = aName === searchLower;
        const bExact = bName === searchLower;
        const aStarts = aName.startsWith(searchLower);
        const bStarts = bName.startsWith(searchLower);

        if (aExact && !bExact) return -1;
        if (bExact && !aExact) return 1;
        if (aStarts && !bStarts) return -1;
        if (bStarts && !aStarts) return 1;
        // Secondary sort by asset count (more photos = higher)
        return (b.assetCount || 0) - (a.assetCount || 0);
      });

      return matching.map(person => this.#toPersonListable(person));
    } catch (err) {
      console.error('[ImmichAdapter] searchPeople error:', err.message);
      return [];
    }
  }

  /**
   * Search for tags by name
   * @param {string} text - Search text
   * @returns {Promise<ListableItem[]>}
   */
  async #searchTags(text) {
    try {
      const searchLower = text.toLowerCase();
      const tags = await this.#searchList('tags');

      // Find tags whose names contain the search text
      const matching = tags.filter(t =>
        t.name && t.name.toLowerCase().includes(searchLower)
      );

      // Sort by relevance
      matching.sort((a, b) => {
        const aName = a.name.toLowerCase();
        const bName = b.name.toLowerCase();
        if (aName === searchLower) return -1;
        if (bName === searchLower) return 1;
        if (aName.startsWith(searchLower)) return -1;
        if (bName.startsWith(searchLower)) return 1;
        return 0;
      });

      return matching.map(tag => this.#toTagListable(tag));
    } catch (err) {
      console.error('[ImmichAdapter] searchTags error:', err.message);
      return [];
    }
  }

  /**
   * Search for albums by name
   * @param {string} text - Search text
   * @returns {Promise<ListableItem[]>}
   */
  async #searchAlbums(text) {
    try {
      const searchLower = text.toLowerCase();
      const albums = await this.#searchList('albums');

      // Find albums whose names contain the search text
      const matching = albums.filter(a =>
        a.albumName && a.albumName.toLowerCase().includes(searchLower)
      );

      // Sort by relevance
      matching.sort((a, b) => {
        const aName = a.albumName.toLowerCase();
        const bName = b.albumName.toLowerCase();
        if (aName === searchLower) return -1;
        if (bName === searchLower) return 1;
        if (aName.startsWith(searchLower)) return -1;
        if (bName.startsWith(searchLower)) return 1;
        return (b.assetCount || 0) - (a.assetCount || 0);
      });

      return matching.map(album => this.#toAlbumListable(album));
    } catch (err) {
      console.error('[ImmichAdapter] searchAlbums error:', err.message);
      return [];
    }
  }

  /**
   * Search by map coordinates
   * @param {number} lat - Latitude
   * @param {number} lon - Longitude
   * @param {number} zoom - Zoom level (higher = smaller area)
   * @returns {Promise<{items: Array, total: number}>}
   */
  async #searchByMap(lat, lon, zoom) {
    try {
      // Convert zoom to approximate radius (higher zoom = smaller radius)
      const radius = Math.max(0.01, 10 / Math.pow(2, zoom - 10));

      const assets = await this.#client.searchByLocation({ lat, lon, radius });

      const items = assets.map(asset =>
        asset.type === 'VIDEO' ? this.#toPlayableItem(asset) : this.#toListableItem(asset)
      );

      return { items, total: items.length };
    } catch (err) {
      console.error('[ImmichAdapter] searchByMap error:', err.message);
      return { items: [], total: 0 };
    }
  }

  /**
   * Convert tag to ListableItem
   * @param {Object} tag
   * @returns {ListableItem}
   */
  #toTagListable(tag) {
    return new ListableItem({
      id: `${this.#source}:tag:${tag.id}`,
      source: this.#source,
      title: tag.name,
      itemType: 'container',
      childCount: tag.assetCount || 0,
      thumbnail: null, // Tags don't have thumbnails
      metadata: {
        type: 'tag',
        category: ContentCategory.CURATED,
        librarySectionTitle: 'Immich',
        parentTitle: 'Tag',
        childCount: tag.assetCount || 0,
        color: tag.color || null
      }
    });
  }

  /**
   * Get search capabilities for ContentQueryService.
   * Returns structured capability info for query orchestration.
   * @returns {{canonical: string[], specific: string[]}}
   */
  getSearchCapabilities() {
    return {
      canonical: ['text', 'person', 'time', 'mediaType', 'favorites'],
      specific: ['location', 'tags']
    };
  }

  /**
   * Get canonical → adapter-specific query key mappings.
   * Used by ContentQueryService to translate queries.
   * @returns {Object}
   */
  getQueryMappings() {
    return {
      person: 'personIds',
      time: { from: 'takenAfter', to: 'takenBefore' },
      text: 'query'
    };
  }

  /**
   * Get container alias → internal path mappings.
   * @returns {Object}
   */
  getContainerAliases() {
    return {
      playlists: 'album:',
      albums: 'album:',
      people: 'person:',
      tags: 'tag:',
      cameras: 'camera:'
    };
  }

  /**
   * Get list of root containers for browsing.
   * @returns {string[]}
   */
  getRootContainers() {
    return ['albums', 'people', 'cameras'];
  }

  /**
   * Get storage path for progress persistence
   * @returns {Promise<string>}
   */
  async getStoragePath() {
    return this.#source;
  }

  /**
   * Build Immich search query from MediaSearchQuery
   * @param {Object} query
   * @returns {Promise<Object>}
   */
  async #buildImmichQuery(query) {
    const immichQuery = {};
    if (query.tags?.length) {
      const tags = await this.#client.getTags();
      immichQuery.tagIds = query.tags.map(name => {
        const tag = tags.find(tag => tag.name === name || tag.value === name || tag.id === name);
        if (!tag) throw new Error(`Immich tag not found: ${name}`);
        return tag.id;
      });
      immichQuery.size = 1000;
      immichQuery.page = 1;
      immichQuery.withExif = true;
    }

    // Free text matches the asset filename. `/api/search/metadata` has no
    // `query` field — sending one did not narrow anything, it was dropped and
    // the endpoint returned the newest N assets in the library. Every search,
    // however specific, therefore came back with the same 250 recent photos,
    // which then competed with real matches for the result list. Verified
    // against the Immich API: `{query: "zzzqqqxyz"}` returns newest-first
    // assets, `{originalFileName: "zzzqqqxyz"}` correctly returns none, and
    // `originalFileName` matches case-insensitively on a substring.
    //
    // Name-based discovery (people, tags, albums) is handled by the sibling
    // searches in search(); semantic/CLIP lookup lives on client.smartSearch()
    // and is deliberately not wired into unscoped text search, where it would
    // reintroduce the same always-returns-something noise.
    if (query.text) {
      immichQuery.originalFileName = query.text;
    }

    if (query.mediaType) {
      immichQuery.type = query.mediaType.toUpperCase();
    }

    // Legacy date path: callers that set dateFrom/dateTo directly
    // (deprecated /api/v1/content/search router, ImmichFeedAdapter, QueryAdapter).
    // The unified query path instead sends pre-translated takenAfter/takenBefore
    // (handled below), which take precedence when both are present.
    if (query.dateFrom) {
      immichQuery.takenAfter = query.dateFrom;
    }

    if (query.dateTo) {
      immichQuery.takenBefore = query.dateTo;
    }

    // Canonical time filter arrives pre-translated as takenAfter/takenBefore
    // (ContentQueryService maps `time` → { takenAfter, takenBefore }). Forward verbatim.
    if (query.takenAfter) {
      immichQuery.takenAfter = query.takenAfter;
    }
    if (query.takenBefore) {
      immichQuery.takenBefore = query.takenBefore;
    }

    // Native Immich enrichment flags — forwarded so a single search call returns
    // full exifInfo and people/faces inline (no per-asset hydration).
    if (query.withExif) {
      immichQuery.withExif = true;
    }
    if (query.withPeople) {
      immichQuery.withPeople = true;
    }

    if (query.location) {
      immichQuery.city = query.location;
    }

    if (query.favorites) {
      immichQuery.isFavorite = true;
    }

    if (query.take) {
      immichQuery.take = query.take;
    }

    if (query.skip) {
      immichQuery.skip = query.skip;
    }

    // Explicit person ids (a slideshow of one person's photos). Immich ANDs a
    // personIds list, so a caller wanting "any of these people" searches one id
    // at a time and unions the results. Every page is fetched (see #searchAssets),
    // and faces come back inline for focusPerson zoom.
    if (query.personIds?.length > 0) {
      immichQuery.personIds = query.personIds;
      immichQuery.size = 1000;
      immichQuery.page = 1;
      immichQuery.withExif = true;
      immichQuery.withPeople = true;
    }

    // Resolve people names to IDs
    if (query.people?.length > 0) {
      const personIds = await this.#resolvePersonIds(query.people);
      if (personIds.length > 0) {
        immichQuery.personIds = personIds;
      }
    }

    return immichQuery;
  }

  /**
   * Resolve person names to Immich person IDs
   * @param {string[]} names
   * @returns {Promise<string[]>}
   */
  async #resolvePersonIds(names) {
    // Cache people for 5 minutes
    const now = Date.now();
    if (!this.#peopleCache || now - this.#peopleCacheTime > 300000) {
      this.#peopleCache = await this.#client.getPeople();
      this.#peopleCacheTime = now;
    }

    const lowerNames = names.map(n => n.toLowerCase());
    return this.#peopleCache
      .filter(p => lowerNames.includes(p.name?.toLowerCase()))
      .map(p => p.id);
  }

  /**
   * Convert album to ListableItem
   * @param {Object} album
   * @returns {ListableItem}
   */
  #toAlbumListable(album) {
    const assetCount = album.assetCount || album.assets?.length || 0;
    return new ListableItem({
      id: `${this.#source}:album:${album.id}`,
      source: this.#source,
      title: album.albumName,
      itemType: 'container',
      childCount: assetCount,
      thumbnail: album.albumThumbnailAssetId
        ? this.#thumbnailUrl(album.albumThumbnailAssetId)
        : null,
      description: album.description || null,
      metadata: {
        type: 'album',
        category: ContentCategory.CURATED,
        // Parent info - Albums is a root concept in Immich
        librarySectionTitle: 'Immich',
        parentTitle: 'Albums',
        // Item counts
        childCount: assetCount,
        leafCount: assetCount,
        // Album-specific
        shared: album.shared || false
      }
    });
  }

  /**
   * Convert person to ListableItem (for person selection)
   * @param {Object} person
   * @returns {ListableItem}
   */
  #toPersonListable(person) {
    const assetCount = person.assetCount || 0;
    return new ListableItem({
      id: `${this.#source}:person:${person.id}`,
      source: this.#source,
      title: person.name || 'Unknown',
      itemType: 'container',
      childCount: assetCount,
      // Use API endpoint for person thumbnails (not internal file path)
      thumbnail: `${this.#proxyPath}/api/people/${person.id}/thumbnail`,
      metadata: {
        type: 'person',
        category: ContentCategory.IDENTITY,
        // Parent info - Person is a root concept in Immich
        librarySectionTitle: 'Immich',
        parentTitle: 'Person',
        // Item counts for display
        childCount: assetCount,
        leafCount: assetCount,
        // Person-specific fields
        birthDate: person.birthDate,
        isHidden: person.isHidden || false,
        isFavorite: person.isFavorite || false,
        assetCount: assetCount
      }
    });
  }

  /**
   * Build a stable, curated EXIF subset from Immich's raw exifInfo.
   * Returns undefined when no exif is present so the field can be omitted entirely.
   * Individual null/undefined members are left in place; the API boundary strips them.
   * @param {Object|null|undefined} exifInfo
   * @returns {Object|undefined}
   */
  #curateExif(exifInfo) {
    if (!exifInfo || typeof exifInfo !== 'object') return undefined;
    return {
      capturedAt: exifInfo.dateTimeOriginal,
      timeZone: exifInfo.timeZone,
      city: exifInfo.city,
      state: exifInfo.state,
      country: exifInfo.country,
      latitude: exifInfo.latitude,
      longitude: exifInfo.longitude,
      make: exifInfo.make,
      model: exifInfo.model,
      lensModel: exifInfo.lensModel,
      fNumber: exifInfo.fNumber,
      iso: exifInfo.iso,
      exposureTime: exifInfo.exposureTime,
      focalLength: exifInfo.focalLength,
    };
  }

  /**
   * Convert asset to ListableItem (for images in browse view)
   * @param {Object} asset
   * @param {Object} [context] - Optional context for parent info
   * @param {string} [context.parentTitle] - Parent container name
   * @param {string} [context.parentId] - Parent container ID
   * @returns {ListableItem}
   */
  #toListableItem(asset, context = {}) {
    const { width, height } = immichDimensions(asset);
    const capture = captureClock(asset);
    return new ListableItem({
      id: `${this.#source}:${asset.id}`,
      source: this.#source,
      title: asset.originalFileName,
      itemType: 'leaf',
      mediaType: 'image',
      thumbnail: this.#thumbnailUrl(asset.id),
      imageUrl: this.#displayImageUrl(asset.id),
      metadata: {
        type: asset.type?.toLowerCase() || 'image',
        category: ContentCategory.MEDIA,
        // Library/parent info
        librarySectionTitle: 'Immich',
        parentTitle: context.parentTitle || null,
        parentId: context.parentId || null,
        // Asset details
        width,
        height,
        capturedAt: asset.exifInfo?.dateTimeOriginal,
        localDateTime: capture.localDateTime,
        captureTimeZone: capture.captureTimeZone,
        location: asset.exifInfo?.city,
        exif: this.#curateExif(asset.exifInfo),
        favorite: asset.isFavorite,
        people: asset.people?.map(p => ({
          name: p.name,
          id: p.id,
          faces: p.faces?.map(f => ({
            x1: f.boundingBoxX1, y1: f.boundingBoxY1,
            x2: f.boundingBoxX2, y2: f.boundingBoxY2,
            imageWidth: f.imageWidth, imageHeight: f.imageHeight,
          })) || [],
        })) || []
      }
    });
  }

  /**
   * Convert asset to PlayableItem (for videos or slideshow images)
   * @param {Object} asset
   * @param {boolean} [forSlideshow=false] - If true, images get synthetic duration
   * @param {Object} [context] - Optional context for parent info
   * @param {string} [context.parentTitle] - Parent container name
   * @param {string} [context.parentId] - Parent container ID
   * @returns {PlayableItem}
   */
  #toPlayableItem(asset, forSlideshow = false, context = {}) {
    const isVideo = asset.type === 'VIDEO';
    const duration = isVideo
      ? this.#client.parseDuration(asset.duration)
      : (forSlideshow ? this.slideDuration : null);
    const { width, height } = immichDimensions(asset);
    const capture = captureClock(asset);

    const item = new PlayableItem({
      id: `${this.#source}:${asset.id}`,
      source: this.#source,
      title: asset.originalFileName,
      mediaType: isVideo ? 'video' : 'image',
      mediaUrl: isVideo ? this.#videoUrl(asset.id) : this.#displayImageUrl(asset.id),
      duration,
      resumable: isVideo,
      thumbnail: this.#thumbnailUrl(asset.id),
      metadata: {
        type: asset.type?.toLowerCase(),
        category: ContentCategory.MEDIA,
        // Library/parent info
        librarySectionTitle: 'Immich',
        parentTitle: context.parentTitle || null,
        parentId: context.parentId || null,
        // Asset details
        width,
        height,
        capturedAt: asset.exifInfo?.dateTimeOriginal,
        localDateTime: capture.localDateTime,
        captureTimeZone: capture.captureTimeZone,
        location: asset.exifInfo?.city,
        exif: this.#curateExif(asset.exifInfo),
        favorite: asset.isFavorite,
        people: asset.people?.map(p => ({
          name: p.name,
          id: p.id,
          faces: p.faces?.map(f => ({
            x1: f.boundingBoxX1, y1: f.boundingBoxY1,
            x2: f.boundingBoxX2, y2: f.boundingBoxY2,
            imageWidth: f.imageWidth, imageHeight: f.imageHeight,
          })) || [],
        })) || []
      }
    });
    // A queued video plays straight from its queue entry (no /play), so the
    // item carries its whole-file timeline (catalog end, zero origins) itself;
    // toQueueItem copies it. Without it the position froze and the end held.
    const contentTimeline = wholeMediaContentTimeline(item);
    if (contentTimeline) item.contentTimeline = contentTimeline;
    return item;
  }

  // ---------------------------------------------------------------------------
  // Sibling resolution (ISiblingsCapable)
  // ---------------------------------------------------------------------------

  /**
   * Resolve siblings for Immich items.
   * Assets have parentId metadata when listed within an album/person context.
   * Falls back to null if no parent context is available.
   *
   * @param {string} compoundId - e.g., "immich:uuid", "immich:album:uuid"
   * @returns {Promise<{parent: Object|null, items: Array}|null>}
   */
  async resolveSiblings(compoundId) {
    const localId = this.#stripPrefix(compoundId);
    if (!localId) return null;

    // For container items (album:id, person:id, tag:id), list their children
    if (localId.startsWith('album:') || localId.startsWith('person:') || localId.startsWith('tag:')) {
      const items = await this.getList(localId);
      const listItems = Array.isArray(items) ? items : (items?.children || []);
      listItems.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
      const containerItem = await this.getItem(localId);

      const parent = containerItem ? {
        id: containerItem.id || `${this.#source}:${localId}`,
        title: containerItem.title || localId,
        source: this.#source,
        thumbnail: containerItem.thumbnail || null,
        parentId: null,
        libraryId: null
      } : null;

      return { parent, items: listItems };
    }

    // For individual assets, we'd need the album context.
    // Since an asset can belong to multiple albums, return null to indicate
    // the caller needs to provide parent context.
    return null;
  }
}

export default ImmichAdapter;
/**
 * Immich serializes localDateTime with a trailing Z even though it represents a
 * wall clock, not UTC. Prefer that field when an original timezone survived.
 * Older imports (notably videos) may be tagged UTC after losing their offset;
 * their normalized YYYY-MM-DD HH.mm.ss filename is the reliable local fallback.
 */
function captureClock(asset) {
  const match = asset.originalFileName?.match(
    /(\d{4})-(\d{2})-(\d{2})[ _](\d{2})[.:](\d{2})[.:](\d{2})/
  );
  const filenameLocalDateTime = match
    ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`
    : null;
  const captureTimeZone = asset.exifInfo?.timeZone || null;
  const metadataHasOriginalZone = captureTimeZone && captureTimeZone !== 'UTC';
  return {
    localDateTime: metadataHasOriginalZone
      ? (asset.localDateTime || filenameLocalDateTime)
      : (filenameLocalDateTime || asset.localDateTime || null),
    captureTimeZone,
  };
}
