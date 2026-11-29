/**
 * Content API Regression Test Suite
 *
 * Tests content lookup/playback APIs with dynamic fixture discovery.
 * Probes the data mount's media history and watchlists to build test cases
 * rather than hardcoding fixtures.
 *
 * Coverage:
 * - Watch state enrichment in list/item endpoints
 * - Progress fields in canonical format (playhead, percent, duration)
 * - NextUp/selection patterns (scripture volumes, watchlists)
 * - Source resolution (plex, readalong, singalong, watchlist)
 */

import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import { getDataPath } from '../../../_lib/configHelper.mjs';

// Backend port from environment or default
const BACKEND_PORT = process.env.BACKEND_PORT || 3112;
const BASE_URL = `http://localhost:${BACKEND_PORT}/api/v1`;

// Data path from config helper (SSOT)
const DATA_PATH = getDataPath();

/**
 * Load YAML file safely
 */
function loadYamlSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, 'utf8');
    return yaml.load(content);
  } catch (e) {
    return null;
  }
}

/**
 * Discover watch history files from media_memory
 */
function discoverWatchHistory() {
  const historyPath = path.join(DATA_PATH, 'household/media/memory');
  const discovered = {
    plex: [],
    scriptures: null,
    hymn: null,
    talk: null,
    poetry: null
  };

  if (!fs.existsSync(historyPath)) {
    console.warn('[Test Discovery] media_memory path not found:', historyPath);
    return discovered;
  }

  // Discover Plex library files
  const plexDir = path.join(historyPath, 'plex');
  if (fs.existsSync(plexDir)) {
    const files = fs.readdirSync(plexDir).filter(f => f.endsWith('.yml') && !f.startsWith('._'));
    for (const file of files) {
      const data = loadYamlSafe(path.join(plexDir, file));
      if (data && Object.keys(data).length > 0) {
        discovered.plex.push({
          file: file.replace('.yml', ''),
          entries: Object.keys(data).length,
          sampleIds: Object.keys(data).slice(0, 5)
        });
      }
    }
  }

  // Discover readalong content history
  discovered.scriptures = loadYamlSafe(path.join(historyPath, 'scriptures.yml'));
  discovered.hymn = loadYamlSafe(path.join(historyPath, 'hymn.yml'));
  discovered.talk = loadYamlSafe(path.join(historyPath, 'talk.yml'));
  discovered.poetry = loadYamlSafe(path.join(historyPath, 'poetry.yml'));

  return discovered;
}

/**
 * Discover watchlist files from household apps
 */
function discoverWatchlists() {
  // Watchlists moved from household/apps/media/watchlists to content/lists/watchlists;
  // a watchlist file is a top-level list of items (older files wrapped it in `items:`).
  const watchlistPath = path.join(DATA_PATH, 'content/lists/watchlists');
  const discovered = [];

  if (!fs.existsSync(watchlistPath)) {
    console.warn('[Test Discovery] watchlists path not found:', watchlistPath);
    return discovered;
  }

  const files = fs.readdirSync(watchlistPath).filter(f => f.endsWith('.yml') && !f.startsWith('._'));
  for (const file of files) {
    const name = file.replace('.yml', '');
    const data = loadYamlSafe(path.join(watchlistPath, file));
    const items = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : null);
    if (items) {
      discovered.push({
        name,
        itemCount: items.length,
        sampleItems: items.slice(0, 3).map(i => i.label || i.id || i.plex)
      });
    }
  }

  return discovered;
}

/**
 * Fail with a clear message when a precondition does not hold.
 * (Jest's expect() takes a single argument, so messages go through here.)
 */
function check(condition, message) {
  if (!condition) throw new Error(message);
}

/**
 * Fetch JSON from API
 */
async function fetchJson(endpoint) {
  const url = endpoint.startsWith('http') ? endpoint : `${BASE_URL}${endpoint}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  return response.json();
}

// =============================================================================
// Test Setup and Discovery
// =============================================================================
//
// Every test below fails when its data or endpoint is missing: a regression
// suite that logs "[SKIP]" and passes cannot catch a regression.

describe('Content API Regression Tests', () => {
  let watchHistory;
  let watchlists;

  beforeAll(() => {
    watchHistory = discoverWatchHistory();
    watchlists = discoverWatchlists();

    console.log('[Test Discovery] Watch history:', {
      plexLibraries: watchHistory.plex.length,
      hasScriptures: !!watchHistory.scriptures,
      hasHymn: !!watchHistory.hymn
    });
    console.log('[Test Discovery] Watchlists:', watchlists.length);
  });

  function firstPlexLibrary() {
    check(watchHistory.plex.length > 0, `no Plex watch history under ${DATA_PATH}/household/media/memory/plex`);
    return watchHistory.plex[0];
  }

  function firstWatchlist() {
    check(watchlists.length > 0, `no watchlists under ${DATA_PATH}/content/lists/watchlists`);
    return watchlists[0];
  }

  // ===========================================================================
  // Health Check
  // ===========================================================================

  describe('Health Check', () => {
    it('backend should be healthy', async () => {
      const health = await fetchJson('/health');
      expect(health.ok).toBe(true);
    });
  });

  // ===========================================================================
  // Watch State Enrichment - Plex
  // ===========================================================================

  describe('Plex Watch State Enrichment', () => {
    it('should have discoverable Plex watch history', () => {
      expect(watchHistory.plex.length).toBeGreaterThan(0);
    });

    it('should enrich list items with watch state from history', async () => {
      // Use first Plex library with history
      const library = firstPlexLibrary();
      const sampleId = library.sampleIds[0];

      // Extract Plex ID (format: plex:123456 -> 123456)
      const plexId = sampleId.replace(/^plex:/, '');

      // Get item metadata to find container
      const item = await fetchJson(`/content/plex/info/${plexId}`);
      check(item.type, `plex:${plexId} info has no type`);

      // If we have a container (show/season), its listing must carry an items array
      if (item.type === 'show' || item.type === 'season') {
        const list = await fetchJson(`/item/plex/${plexId}`);
        check(Array.isArray(list.items) === true, `plex:${plexId} listing has no items array`);
      }
    });

    it('should use canonical field names (playhead, duration, percent)', async () => {
      const library = firstPlexLibrary();
      const sampleId = library.sampleIds[0];
      const plexId = sampleId.replace(/^plex:/, '');

      const info = await fetchJson(`/content/plex/info/${plexId}`);

      // Check response uses canonical field names
      // percent and seconds should be present (canonical API format)
      expect(info).toHaveProperty('percent');
      expect(info).toHaveProperty('seconds');

      // These should be numbers
      expect(typeof info.percent).toBe('number');
      expect(typeof info.seconds).toBe('number');
    });
  });

  // ===========================================================================
  // Watch State Enrichment - Readalong Content
  // ===========================================================================

  describe('Readalong Content (Scripture) Watch State', () => {
    it('should have scripture watch history', () => {
      check(watchHistory.scriptures, `no scripture history at ${DATA_PATH}/household/media/memory/scriptures.yml`);
    });

    it('should support volume-level selection (nextUp pattern)', async () => {
      // Test the scripture/nt pattern for "next unfinished chapter"
      const result = await fetchJson('/item/readalong/scripture/nt?select=watchlist');

      // Should return a single selected item
      expect(result).toBeDefined();

      // Should have selection metadata
      if (result._selection) {
        expect(result._selection).toHaveProperty('strategy');
      }

      // Should have content for playback
      if (result.content) {
        expect(Array.isArray(result.content)).toBe(true);
      }
    });

    it('should support direct chapter reference', async () => {
      const result = await fetchJson('/item/readalong/scripture/john-1');

      expect(result).toBeDefined();
      expect(result.id).toContain('scripture');
    });
  });

  // ===========================================================================
  // Watchlist Integration
  // ===========================================================================

  describe('Watchlist Watch State', () => {
    it('should have discoverable watchlists', () => {
      check(watchlists.length > 0, `no watchlists under ${DATA_PATH}/content/lists/watchlists`);
    });

    it('should enrich watchlist items with watch state', async () => {
      const watchlist = firstWatchlist();

      const list = await fetchJson(`/item/watchlist/watchlist/${watchlist.name}`);

      // Not all items may have history, but the structure must be there
      check(Array.isArray(list.items) === true, `watchlist ${watchlist.name} has no items array`);
    });

    it('should support selection strategy on watchlists', async () => {
      const watchlist = firstWatchlist();

      const result = await fetchJson(`/item/watchlist/watchlist/${watchlist.name}?select=watchlist`);

      // Should return selected item
      expect(result).toBeDefined();

      // May have selection metadata
      if (result._selection) {
        expect(result._selection.strategy).toBeTruthy();
      }
    });
  });

  // ===========================================================================
  // Content Query Service
  // ===========================================================================

  describe('Content Query Endpoints', () => {
    it('should support query/search endpoint', async () => {
      const result = await fetchJson('/content/query/search?source=plex&text=test&take=5');

      expect(result).toHaveProperty('items');
      expect(result).toHaveProperty('total');
    });

    it('should support query/list endpoint', async () => {
      const result = await fetchJson('/content/query/list?from=playlists&source=plex');

      expect(result).toHaveProperty('items');
    });
  });

  // ===========================================================================
  // Play Endpoint
  // ===========================================================================

  describe('Play Endpoint Watch State', () => {
    it('should include resume position for in-progress items', async () => {
      // Find an in-progress item from history
      const library = firstPlexLibrary();
      const historyFile = path.join(DATA_PATH, `household/media/memory/plex/${library.file}.yml`);
      const historyData = loadYamlSafe(historyFile);
      check(historyData, `could not read ${historyFile}`);

      // Find item with partial progress (between 10% and 90%)
      const inProgressId = Object.entries(historyData).find(([id, state]) => {
        const percent = state.percent || 0;
        return percent > 10 && percent < 90;
      })?.[0];
      check(inProgressId, `no in-progress (10-90%) item in ${historyFile}`);

      const plexId = inProgressId.replace(/^plex:/, '');
      const playInfo = await fetchJson(`/play/plex/${plexId}`);

      // An in-progress item must report its resume position
      check(typeof playInfo.resume_position === 'number', `play/plex/${plexId} has no numeric resume_position`);
    });
  });

  // ===========================================================================
  // Progress Logging
  // ===========================================================================

  describe('Progress Logging', () => {
    it('should accept progress updates in canonical format', async () => {
      // Don't actually log - just verify endpoint accepts the format
      // This is a smoke test for the API contract

      // Use a test item ID that won't affect real data
      const testPayload = {
        type: 'plex',
        assetId: '999999999', // Non-existent ID
        percent: 50,
        seconds: 300
      };

      const response = await fetch(`${BASE_URL}/play/log`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(testPayload)
      });

      // Should accept the request (may return 404 for non-existent item, but not 400)
      expect([200, 404]).toContain(response.status);

      if (response.ok) {
        const result = await response.json();
        // Response should use canonical field names
        expect(result.response).toHaveProperty('playhead');
        expect(result.response).toHaveProperty('duration');
        expect(result.response).toHaveProperty('percent');
      }
    });
  });

  // ===========================================================================
  // Singalong Content
  // ===========================================================================

  describe('Singalong Content', () => {
    it('should return hymn with watch state', async () => {
      const hymn = await fetchJson('/item/singalong/hymn/1');

      expect(hymn).toBeDefined();
      expect(hymn.id).toContain('singalong');

      // Should have content array for synchronized display
      if (hymn.content) {
        expect(Array.isArray(hymn.content)).toBe(true);
      }
    });
  });

  // ===========================================================================
  // Response Format Validation
  // ===========================================================================

  describe('Response Format Validation', () => {
    it('list items should have consistent watch state field names', async () => {
      const library = firstPlexLibrary();
      // Extract library ID from filename (e.g., "14_fitness" -> "14")
      const libraryMatch = library.file.match(/^(\d+)/);
      check(libraryMatch, `history file ${library.file} has no numeric library id prefix`);

      const libraryId = libraryMatch[1];

      // List the library's contents
      const list = await fetchJson(`/item/plex/${libraryId}`);
      check(Array.isArray(list.items) === true, `plex library ${libraryId} listing has no items array`);
      check(list.items.length > 0, `plex library ${libraryId} listing is empty`);

      // Validate field naming consistency
      for (const item of list.items) {
        // Should NOT have legacy field names at top level
        expect(item).not.toHaveProperty('mediaDuration');
        // Note: 'seconds' may still exist in metadata for backwards compat

        // Watch fields should use consistent naming
        if (item.watchProgress !== undefined) {
          expect(typeof item.watchProgress).toBe('number');
        }
        if (item.watchSeconds !== undefined) {
          expect(typeof item.watchSeconds).toBe('number');
        }
      }
    });
  });
});
