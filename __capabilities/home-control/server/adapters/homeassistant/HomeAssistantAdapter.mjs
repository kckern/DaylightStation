/**
 * HomeAssistantAdapter - Home Assistant implementation of IHomeAutomationGateway
 *
 * Provides access to Home Assistant's REST API for device control,
 * state queries, scene activation, and script execution.
 */

import { nowTs24 } from '#system/utils/index.mjs';
import { InfrastructureError } from '#system/utils/errors/index.mjs';

/**
 * @typedef {import('../../../3_applications/home-automation/ports/IHomeAutomationGateway.mjs').DeviceState} DeviceState
 * @typedef {import('../../../3_applications/home-automation/ports/IHomeAutomationGateway.mjs').ServiceResult} ServiceResult
 * @typedef {import('../../../3_applications/home-automation/ports/IHomeAutomationGateway.mjs').WaitOptions} WaitOptions
 * @typedef {import('../../../3_applications/home-automation/ports/IHomeAutomationGateway.mjs').WaitResult} WaitResult
 */

// One round trip for every area and every entity's area. Jinja's namespace is
// the only way to accumulate across a loop.
const AREA_ASSIGNMENTS_TEMPLATE = [
  '{%- set ns = namespace(areas={}, assignments={}) -%}',
  '{%- for a in areas() -%}{%- set ns.areas = dict(ns.areas, **{a: area_name(a)}) -%}{%- endfor -%}',
  '{%- for s in states -%}{%- set a = area_id(s.entity_id) -%}',
  '{%- if a -%}{%- set ns.assignments = dict(ns.assignments, **{s.entity_id: a}) -%}{%- endif -%}',
  '{%- endfor -%}',
  '{{ {"areas": ns.areas, "assignments": ns.assignments} | tojson }}',
].join('');


/** `entity_id` of a service call, as logged: a string, or a list capped at 10. */
function entityFields(data) {
  const id = data?.entity_id;
  if (typeof id === 'string') return { entityId: id };
  if (Array.isArray(id)) return { entityId: id.slice(0, 10).join(','), entityCount: id.length };
  return {};
}

export class HomeAssistantAdapter {
  #baseUrl;
  #token;
  #logger;
  #httpClient;
  #metrics;
  #historyCache = new Map(); // key → { expires, data }
  #HISTORY_TTL_MS = 60_000;

  /**
   * @param {Object} config
   * @param {string} config.baseUrl - Home Assistant base URL (e.g., 'http://homeassistant.local:8123')
   * @param {string} config.token - Long-lived access token
   * @param {Object} deps
   * @param {import('#system/services/HttpClient.mjs').HttpClient} deps.httpClient
   * @param {Object} [deps.logger] - Logger instance
   */
  constructor(config, deps = {}) {
    if (!config?.baseUrl) {
      throw new InfrastructureError('HomeAssistantAdapter requires baseUrl', {
        code: 'MISSING_CONFIG',
        field: 'baseUrl'
      });
    }
    if (!config?.token) {
      throw new InfrastructureError('HomeAssistantAdapter requires token', {
        code: 'MISSING_CONFIG',
        field: 'token'
      });
    }
    if (!deps.httpClient) {
      throw new InfrastructureError('HomeAssistantAdapter requires httpClient', {
        code: 'MISSING_DEPENDENCY',
        dependency: 'httpClient'
      });
    }

    // Normalize baseUrl (remove trailing slash)
    this.#baseUrl = config.baseUrl.replace(/\/$/, '');
    this.#token = config.token;
    this.#logger = deps.logger || console;
    this.#httpClient = deps.httpClient;

    this.#metrics = {
      startedAt: Date.now(),
      requestCount: 0,
      successCount: 0,
      errorCount: 0,
      lastRequestAt: null
    };
  }

  // =============================================================================
  // IHomeAutomationGateway Implementation
  // =============================================================================

  /**
   * Get current state of a device/entity
   * @param {string} entityId - Entity ID (e.g., 'light.living_room', 'binary_sensor.door')
   * @returns {Promise<DeviceState | null>}
   */
  async getState(entityId) {
    if (!entityId) return null;

    try {
      const response = await this.#apiGet(`/api/states/${entityId}`);

      if (!response) return null;

      return {
        entityId: response.entity_id,
        state: response.state,
        attributes: response.attributes || {},
        lastChanged: response.last_changed,
        lastReported: response.last_reported,
        lastUpdated: response.last_updated
      };
    } catch (error) {
      this.#logger.debug?.('ha.getState.error', { entityId, error: error.message });
      return null;
    }
  }

  /**
   * Batch read of current state for a list of entities.
   * Single HTTP call to /api/states, filtered locally.
   * @param {string[]} entityIds
   * @returns {Promise<Map<string, DeviceState>>}
   */
  async getStates(entityIds) {
    if (!Array.isArray(entityIds) || entityIds.length === 0) return new Map();

    try {
      const response = await this.#apiGet('/api/states');
      const wanted = new Set(entityIds);
      const out = new Map();
      for (const entry of response || []) {
        if (!wanted.has(entry.entity_id)) continue;
        out.set(entry.entity_id, {
          entityId:    entry.entity_id,
          state:       entry.state,
          attributes:  entry.attributes || {},
          lastChanged: entry.last_changed,
        });
      }
      return out;
    } catch (error) {
      this.#logger.error?.('ha.getStates.error', { error: error.message });
      return new Map();
    }
  }

  /**
   * Read all current entity states. Used by the concierge's friendly-name resolver
   * to enumerate the full device surface for fuzzy matching.
   * @returns {Promise<DeviceState[]>}
   */
  async listAllStates() {
    try {
      const response = await this.#apiGet('/api/states');
      return (response || []).map((entry) => ({
        entityId: entry.entity_id,
        state: entry.state,
        attributes: entry.attributes || {},
        lastChanged: entry.last_changed,
      }));
    } catch (error) {
      this.#logger.error?.('ha.listAllStates.error', { error: error.message });
      return [];
    }
  }

  /**
   * Rooms (HA areas) and each entity's room. HA's REST API has no area
   * registry, so this renders a template — area_id() resolves through the
   * entity's device, which the registry alone would miss. Empty on failure:
   * room data is decoration, never a reason to fail a read.
   * @returns {Promise<{areas: Array<{id: string, name: string}>, assignments: Object.<string, string>}>}
   */
  async listAreaAssignments() {
    try {
      const raw = await this.#apiPost('/api/template', { template: AREA_ASSIGNMENTS_TEMPLATE });
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const areas = Object.entries(parsed?.areas || {}).map(([id, name]) => ({ id, name: name || id }));
      return { areas, assignments: parsed?.assignments || {} };
    } catch (error) {
      this.#logger.warn?.('ha.listAreaAssignments.error', { error: error.message });
      return { areas: [], assignments: {} };
    }
  }

  /**
   * Fetch historical state series for given entities since an ISO timestamp.
   * Response from HA is an array of arrays; each inner array is one entity's history.
   * Cached for 60 seconds keyed on (sinceIso, sorted entityIds).
   * @param {string[]} entityIds
   * @param {{ sinceIso: string }} options
   * @returns {Promise<Map<string, Array<{t:string,v:number|string}>>>}
   */
  async getHistory(entityIds, { sinceIso, endIso } = {}) {
    if (!Array.isArray(entityIds) || entityIds.length === 0) return new Map();
    if (!sinceIso) throw new Error('getHistory requires sinceIso');

    const key = `${sinceIso}|${endIso ?? ''}|${[...entityIds].sort().join(',')}`;
    const cached = this.#historyCache.get(key);
    if (cached && cached.expires > Date.now()) return cached.data;

    const filter = entityIds.join(',');
    // `end_time` bounds the window. Without it, asking for a day ten days back
    // returns everything from then until now — for high-frequency entities like
    // camera detections that is orders of magnitude more data than needed.
    const endParam = endIso ? `&end_time=${encodeURIComponent(endIso)}` : '';
    const path = `/api/history/period/${encodeURIComponent(sinceIso)}?filter_entity_id=${encodeURIComponent(filter)}${endParam}&minimal_response`;

    try {
      const response = await this.#apiGet(path);
      const out = new Map();
      for (const series of response || []) {
        if (!Array.isArray(series) || series.length === 0) continue;
        const entityId = series[0].entity_id;
        const points = series.map(s => {
          const num = Number(s.state);
          return { t: s.last_changed, v: Number.isFinite(num) ? num : s.state };
        });
        out.set(entityId, points);
      }
      this.#historyCache.set(key, { expires: Date.now() + this.#HISTORY_TTL_MS, data: out });
      return out;
    } catch (error) {
      this.#logger.error?.('ha.getHistory.error', { error: error.message });
      return new Map();
    }
  }

  /**
   * Call a service on Home Assistant
   * @param {string} domain - Service domain (e.g., 'light', 'switch', 'script')
   * @param {string} service - Service name (e.g., 'turn_on', 'toggle')
   * @param {Object} [data] - Service data (e.g., { entity_id: 'light.living_room' })
   * @returns {Promise<ServiceResult>}
   */
  async callService(domain, service, data = {}, options = {}) {
    if (!domain || !service) {
      return { ok: false, error: 'Domain and service are required' };
    }

    try {
      this.#logger.debug?.('ha.callService', { domain, service, data:options.sensitive?{redacted:true}:data });

      const response = await this.#apiPost(`/api/services/${domain}/${service}`, data, options);

      // Which entity: `{domain, service}` alone could not say what turned off
      // at 21:40. Ids only, never the payload (`options.sensitive` covers that).
      this.#logger.info?.('ha.callService.success', { domain, service, ...entityFields(data) });
      return { ok: true, data: options.sensitive?{redacted:true}:response };
    } catch (error) {
      this.#logger.error?.('ha.callService.error', {
        domain,
        service,
        error: options.sensitive?'Sensitive HA service call failed':error.message
      });
      return { ok: false, error: options.sensitive?'Sensitive HA service call failed':error.message };
    }
  }

  /**
   * Activate a scene
   * @param {string} sceneId - Scene ID (with or without 'scene.' prefix)
   * @returns {Promise<ServiceResult>}
   */
  async activateScene(sceneId) {
    if (!sceneId) {
      return { ok: false, error: 'Scene ID is required' };
    }

    const entityId = this.#normalizeEntityId(sceneId, 'scene');

    // Use sampled logging to reduce log spam during frequent scene activations
    this.#logger.sampled?.('ha.scene.activating', { entityId }, { maxPerMinute: 30 });

    return this.callService('scene', 'turn_on', { entity_id: entityId });
  }

  /**
   * Run a script
   * @param {string} scriptId - Script ID (with or without 'script.' prefix)
   * @returns {Promise<ServiceResult>}
   */
  async runScript(scriptId) {
    if (!scriptId) {
      return { ok: false, error: 'Script ID is required' };
    }

    const entityId = this.#normalizeEntityId(scriptId, 'script');

    this.#logger.debug?.('ha.runScript', { scriptId, entityId });

    return this.callService('script', 'turn_on', { entity_id: entityId });
  }

  /**
   * Wait for an entity to reach a desired state
   * @param {string} entityId - Entity ID to monitor
   * @param {string} desiredState - State value to wait for (e.g., 'on', 'off')
   * @param {WaitOptions} [options]
   * @returns {Promise<WaitResult>}
   */
  async waitForState(entityId, desiredState, options = {}) {
    const timeoutMs = options.timeoutMs ?? 30000;
    const pollIntervalMs = options.pollIntervalMs ?? 2000;

    const startTime = Date.now();
    let finalState = 'unknown';

    this.#logger.debug?.('ha.waitForState.start', { entityId, desiredState, timeoutMs });

    while (Date.now() - startTime < timeoutMs) {
      const state = await this.getState(entityId);
      finalState = state?.state ?? 'unknown';

      if (finalState === desiredState) {
        const elapsedMs = Date.now() - startTime;
        this.#logger.info?.('ha.waitForState.reached', { entityId, desiredState, elapsedMs });
        return { reached: true, elapsedMs, finalState };
      }

      await this.#sleep(pollIntervalMs);
    }

    const elapsedMs = Date.now() - startTime;
    this.#logger.warn?.('ha.waitForState.timeout', { entityId, desiredState, finalState, elapsedMs });
    return { reached: false, elapsedMs, finalState };
  }

  /**
   * Connection info for a websocket client (the WS listener builds ws(s)://…/api/websocket).
   * @returns {{ baseUrl: string, token: string }}
   */
  getConnection() {
    return { baseUrl: this.#baseUrl, token: this.#token };
  }

  /**
   * Check if adapter is connected/configured
   * @returns {boolean}
   */
  isConnected() {
    return !!(this.#baseUrl && this.#token);
  }

  isConfigured() {
    return this.isConnected();
  }

  /**
   * Get provider name
   * @returns {string}
   */
  getProviderName() {
    return 'homeassistant';
  }

  // =============================================================================
  // Additional Convenience Methods
  // =============================================================================

  /**
   * Turn on an entity
   * @param {string} entityId - Entity ID
   * @returns {Promise<ServiceResult>}
   */
  async turnOn(entityId) {
    const domain = this.#extractDomain(entityId);
    return this.callService(domain, 'turn_on', { entity_id: entityId });
  }

  /**
   * Turn off an entity
   * @param {string} entityId - Entity ID
   * @returns {Promise<ServiceResult>}
   */
  async turnOff(entityId) {
    const domain = this.#extractDomain(entityId);
    return this.callService(domain, 'turn_off', { entity_id: entityId });
  }

  /**
   * Toggle an entity
   * @param {string} entityId - Entity ID
   * @returns {Promise<ServiceResult>}
   */
  async toggle(entityId) {
    const domain = this.#extractDomain(entityId);
    return this.callService(domain, 'toggle', { entity_id: entityId });
  }

  /**
   * Get adapter metrics
   * @returns {Object}
   */
  getMetrics() {
    const uptimeMs = Date.now() - this.#metrics.startedAt;
    return {
      provider: 'homeassistant',
      uptime: {
        ms: uptimeMs,
        formatted: this.#formatDuration(uptimeMs)
      },
      requests: {
        total: this.#metrics.requestCount,
        success: this.#metrics.successCount,
        errors: this.#metrics.errorCount
      },
      lastRequestAt: this.#metrics.lastRequestAt
    };
  }

  // =============================================================================
  // Private Methods
  // =============================================================================

  /**
   * Make a GET request to HA API
   * @private
   */
  async #apiGet(path) {
    return this.#apiRequest('GET', path);
  }

  /**
   * Make a POST request to HA API
   * @private
   */
  async #apiPost(path, data, options) {
    return this.#apiRequest('POST', path, data, options);
  }

  /**
   * Make an API request
   * @private
   */
  async #apiRequest(method, path, data = null, options = {}) {
    const url = `${this.#baseUrl}${path}`;
    const headers = {
      'Authorization': `Bearer ${this.#token}`,
      'Content-Type': 'application/json'
    };

    this.#metrics.requestCount++;
    this.#metrics.lastRequestAt = nowTs24();

    try {
      let response;

      if (method === 'GET') {
        response = await this.#httpClient.get(url, { headers });
      } else {
        response = await this.#httpClient.post(url, data, { headers });
      }

      this.#metrics.successCount++;
      return response.data;
    } catch (error) {
      this.#metrics.errorCount++;
      this.#logger.error?.('ha.api.error', {
        method,
        path,
        error:options.sensitive?'Sensitive HA request failed':error.message,
        code:options.sensitive?'HA_SERVICE_FAILED':error.code
      });
      if(options.sensitive)throw Object.assign(new Error('Sensitive HA request failed'),{code:'HA_SERVICE_FAILED'});
      throw error;
    }
  }

  /**
   * Normalize entity ID with domain prefix
   * @private
   */
  #normalizeEntityId(id, domain) {
    if (!id) return id;
    const prefix = `${domain}.`;
    return id.startsWith(prefix) ? id : `${prefix}${id}`;
  }

  /**
   * Extract domain from entity ID
   * @private
   */
  #extractDomain(entityId) {
    if (!entityId || !entityId.includes('.')) return 'homeassistant';
    return entityId.split('.')[0];
  }

  /**
   * Sleep helper
   * @private
   */
  #sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Format duration for display
   * @private
   */
  #formatDuration(ms) {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);

    if (hours > 0) return `${hours}h ${minutes % 60}m`;
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
  }
}

export default HomeAssistantAdapter;
