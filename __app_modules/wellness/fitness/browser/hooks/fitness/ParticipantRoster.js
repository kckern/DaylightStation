/**
 * ParticipantRoster - Manages participant roster computation
 * 
 * Extracted from FitnessSession as part of Phase 4 decomposition.
 * This module handles:
 * - Building roster from devices and user mappings
 * - Tracking historical participants
 * - Guest/member resolution
 * - Zone information integration
 * 
 * @see ops:docs/_archive/2026-01-cleanup/wip-old-audits/2025-12-23-fitness-architecture-review.md Phase 4
 */

import { resolveDisplayLabel, deriveZoneProgressSnapshot } from "./types.js";
import { ParticipantStatus } from "../../domain/types.js";
import getLogger from "../../../../../../frontend/src/lib/logging/Logger.js";

/**
 * Default heart-rate floor (BPM) for UNREGISTERED devices. A stray ANT+ strap
 * sitting in a drawer broadcasts physiologically impossible readings (e.g.
 * 16 BPM); below this floor an unregistered device is treated as noise and
 * dropped from the roster rather than rendered as a tappable `#<deviceId>`
 * card. Registered users and explicitly-assigned guests are never filtered.
 * Overridable per-instance via configure({ anonymousHrFloor }).
 */
export const DEFAULT_ANONYMOUS_HR_FLOOR_BPM = 60;

/**
 * Hard floor (BPM) below which an UNREGISTERED device is dropped as pure noise
 * (e.g. a strap in a drawer broadcasting 16 BPM). Between this hard floor and
 * DEFAULT_ANONYMOUS_HR_FLOOR_BPM the device is KEPT but flagged `weakSignal`,
 * so a real low-HR guest still gets a tappable card. Overridable per-instance
 * via configure({ anonymousHrHardFloor }).
 */
export const DEFAULT_ANONYMOUS_HR_HARD_FLOOR_BPM = 40;

/**
 * Roster cache TTL backstop (ms). The version-key catches every device/user
 * mutation instantly; this bounds staleness from the un-stamped inputs
 * (TreasureBox raw-zone snapshot, ZoneProfileStore committed zones,
 * ActivityMonitor status) to ≤1s — imperceptible for zone colour and 2+ orders
 * of magnitude under the empty-roster timeout window.
 */
export const ROSTER_CACHE_TTL_MS = 1000;

/**
 * @typedef {Object} RosterEntry
 * @property {string} name - Participant name
 * @property {string} displayLabel - Display label
 * @property {string|null} groupLabel - Group label
 * @property {string} profileId - Profile ID for avatar/data lookup
 * @property {string|null} baseUserName - Base user for guests
 * @property {boolean} isGuest - Whether this is a guest
 * @property {string} hrDeviceId - Heart rate device ID
 * @property {number|null} heartRate - Current heart rate
 * @property {string|null} zoneId - Current zone ID
 * @property {string|null} zoneColor - Current zone color
 * @property {string|null} avatarUrl - Avatar URL
 * @property {import('../../modules/Fitness/domain/types.js').ParticipantStatusValue} [status] - Activity status (from ActivityMonitor)
 * @property {boolean} isActive - SINGLE SOURCE OF TRUTH: true if device is broadcasting (no inactiveSince)
 * @property {number|null} inactiveSince - Timestamp when device went inactive (from DeviceManager)
 */

/**
 * ParticipantRoster class - manages roster computation and tracking
 */
export class ParticipantRoster {
  constructor() {
    // Historical participant tracking
    this._historicalParticipants = new Set();
    
    // Cached roster. Rebuilt only when the underlying device/user state
    // changes (tracked via mutationVersion stamps on DeviceManager/UserManager)
    // or the TTL backstop expires. Collapses the ~34 rebuilds/sec render-storm
    // (2026-07-17 incident) down to ~data rate. See
    // ops:docs/superpowers/specs/2026-07-17-fitness-context-rearchitecture.md (Stage 1).
    this._cachedRoster = null;
    this._cacheVersion = 0;
    this._cachedKey = null; // `${deviceMutationVersion}:${userMutationVersion}`
    this._cachedAt = 0;     // timestamp of last real build (TTL backstop)
    
    // External references (set via configure)
    this._deviceManager = null;
    this._userManager = null;
    this._treasureBox = null;
    this._activityMonitor = null;
    this._timeline = null;
    this._zoneProfileStore = null;

    // HR floor (BPM) below which an UNREGISTERED device is dropped as noise.
    this._anonymousHrFloor = DEFAULT_ANONYMOUS_HR_FLOOR_BPM;
    this._anonymousHrHardFloor = DEFAULT_ANONYMOUS_HR_HARD_FLOOR_BPM;
  }

  /**
   * Configure external dependencies
   * @param {Object} config
   * @param {Object} config.deviceManager
   * @param {Object} config.userManager
   * @param {Object} [config.treasureBox]
   * @param {Object} [config.activityMonitor]
   * @param {Object} [config.timeline]
   * @param {Object} [config.zoneProfileStore]
   * @param {number} [config.anonymousHrFloor] - HR floor (BPM) for unregistered devices
   */
  configure(config = {}) {
    if (config.deviceManager) this._deviceManager = config.deviceManager;
    if (config.userManager) this._userManager = config.userManager;
    if (config.treasureBox !== undefined) this._treasureBox = config.treasureBox;
    if (config.activityMonitor !== undefined) this._activityMonitor = config.activityMonitor;
    if (config.timeline !== undefined) this._timeline = config.timeline;
    if (config.zoneProfileStore !== undefined) this._zoneProfileStore = config.zoneProfileStore;
    if (Number.isFinite(config.anonymousHrFloor)) this._anonymousHrFloor = config.anonymousHrFloor;
    if (Number.isFinite(config.anonymousHrHardFloor)) this._anonymousHrHardFloor = config.anonymousHrHardFloor;
    this._invalidateCache();
  }

  /**
   * Reset roster state
   */
  reset() {
    this._historicalParticipants.clear();
    this._invalidateCache();
    
    // Clear external references to force reconfiguration
    // This prevents using stale managers after a session reset
    this._deviceManager = null;
    this._userManager = null;
    this._treasureBox = null;
    this._activityMonitor = null;
    this._timeline = null;
    this._zoneProfileStore = null;
  }

  /**
   * Invalidate cached roster
   */
  _invalidateCache() {
    this._cachedRoster = null;
    this._cachedKey = null;
    this._cachedAt = 0;
    this._cacheVersion++;
  }

  /**
   * Build and return current roster.
   * This computes the roster from current device/user state.
   * 
   * @returns {RosterEntry[]}
   */
  getRoster() {
    if (!this._deviceManager || !this._userManager) {
      return [];
    }

    // Cache check: the roster is a pure function of device/user/zone state.
    // Return the cached array when neither manager has mutated since the last
    // build AND the TTL backstop (covering un-stamped zone/activity inputs)
    // has not expired. Collapses the render-driven read amplification (~4
    // consumers × several renders/sec + governance pulse) to ~one build per
    // real data change. See ROSTER_CACHE_TTL_MS.
    const key = `${this._deviceManager.mutationVersion ?? 'x'}:${this._userManager.mutationVersion ?? 'x'}`;
    const now = Date.now();
    if (
      this._cachedRoster !== null &&
      this._cachedKey === key &&
      (now - this._cachedAt) < ROSTER_CACHE_TTL_MS
    ) {
      return this._cachedRoster;
    }

    const roster = this._buildRoster();
    // Freeze in dev/test so any in-place mutation of the shared cached array
    // (e.g. a caller pushing ghost entries) throws loudly instead of silently
    // poisoning the cache. getFullRoster() copies before mutating.
    if (import.meta.env?.DEV || import.meta.env?.MODE === 'test') {
      Object.freeze(roster);
    }
    this._cachedRoster = roster;
    this._cachedKey = key;
    this._cachedAt = now;
    return roster;
  }

  /**
   * Build the roster from current device/user/zone state (uncached).
   * @returns {RosterEntry[]}
   */
  _buildRoster() {
    const heartRateDevices = this._deviceManager.getAllDevices().filter(d => d.type === 'heart_rate');

    // Zone lookup (TreasureBox baseline + ZoneProfileStore committed zones)
    const zoneLookup = this._buildZoneLookup();

    // Group devices by their user UUID. Devices with no mapped user and no
    // ledger assignment are emitted under a synthetic per-device key so they
    // still render as anonymous-rider cards.
    const devicesByUserId = new Map(); // userId → Device[]
    const anonymousDevices = [];       // no user, no ledger

    for (const device of heartRateDevices) {
      const deviceId = String(device.id || device.deviceId);
      const mappedUser = this._userManager.resolveUserForDevice(deviceId);
      const ledgerEntry = this._userManager?.assignmentLedger?.get?.(deviceId) || null;
      const ledgerName = ledgerEntry?.occupantName || ledgerEntry?.metadata?.name || null;

      if (mappedUser?.id) {
        const bucket = devicesByUserId.get(mappedUser.id);
        if (bucket) bucket.push(device);
        else devicesByUserId.set(mappedUser.id, [device]);
      } else if (ledgerName) {
        // Guest/ledger assignment — keyed by device ID (ledger is always 1:1).
        devicesByUserId.set(`ledger:${deviceId}`, [device]);
      } else {
        // Truly anonymous — no user, no ledger. Rendered as a untagged placeholder
        // card with name `#<deviceId>` so the user can tap to assign
        // via FitnessSidebarMenu. See _buildRosterEntry synthesis path.
        anonymousDevices.push(device);
      }
    }

    // preferGroupLabels must reflect USER presence, not DEVICE count.
    // Count unique users with at least one active (broadcasting) device.
    let presentUserCount = 0;
    for (const devices of devicesByUserId.values()) {
      if (devices.some(d => !d.inactiveSince)) presentUserCount += 1;
    }
    const preferGroupLabels = presentUserCount > 1;

    getLogger().sampled('participant.roster.build', {
      heartRateDeviceCount: heartRateDevices.length,
      userCount: devicesByUserId.size,
      presentUserCount,
      anonymousDeviceCount: anonymousDevices.length,
      preferGroupLabels,
    }, { maxPerMinute: 2, aggregate: true });

    const roster = [];

    // Emit one entry per user UUID (or per ledger device).
    for (const [, devices] of devicesByUserId) {
      // Primary device: first active, else first owned. Drives legacy
      // entry.hrDeviceId and entry.isActive / entry.inactiveSince.
      const active = devices.filter(d => !d.inactiveSince);
      const primary = active.length > 0 ? active[0] : devices[0];
      const entry = this._buildRosterEntry(primary, zoneLookup, {
        preferGroupLabels,
        ownedDevices: devices,
      });
      if (entry) {
        roster.push(entry);
        if (entry.id) this._historicalParticipants.add(entry.id);
      }
    }

    // Emit truly-anonymous device entries with synthesized name + id from
    // _buildRosterEntry, so the assignment UX is reachable.
    for (const device of anonymousDevices) {
      const entry = this._buildRosterEntry(device, zoneLookup, { preferGroupLabels });
      if (entry) {
        roster.push(entry);
        if (entry.id) this._historicalParticipants.add(entry.id);
      }
    }

    return roster;
  }

  /**
   * Cheap presence query: the set of participant IDs that getRoster() would
   * emit for currently-present heart-rate devices, WITHOUT building full entries
   * (no zone lookup, no label resolution, no per-entry logging). Used by the
   * per-packet zone-sync path so it doesn't trigger a full roster rebuild on
   * every HR packet. Truly-anonymous devices (no user, no ledger) are omitted —
   * their getRoster() entry id is `device:<id>`, which never matches a real user.
   *
   * @returns {Set<string>} participant IDs (mapped user IDs + ledger occupant IDs)
   */
  getPresentParticipantIds() {
    const ids = new Set();
    if (!this._deviceManager || !this._userManager) return ids;
    const hrDevices = this._deviceManager.getAllDevices().filter(d => d.type === 'heart_rate');
    for (const device of hrDevices) {
      if (device.id == null) continue; // mirror _buildRosterEntry: null-id devices are dropped
      const deviceId = String(device.id);
      const mappedUser = this._userManager.resolveUserForDevice(deviceId);
      if (mappedUser?.id) { ids.add(mappedUser.id); continue; }
      const ledgerEntry = this._userManager?.assignmentLedger?.get?.(deviceId) || null;
      const ledgerId = ledgerEntry?.occupantId || ledgerEntry?.metadata?.profileId || null;
      if (ledgerId) ids.add(ledgerId);
      // else: truly anonymous → omitted (never matches a real user id)
    }
    return ids;
  }

  /**
   * Get active participants (currently broadcasting)
   * @returns {RosterEntry[]}
   */
  getActive() {
    const roster = this.getRoster();
    if (!this._activityMonitor) return roster;
    
    return roster.filter(entry => {
      return this._activityMonitor.isActive(entry.id);
    });
  }

  /**
   * Get inactive participants (in session but not broadcasting)
   * @returns {RosterEntry[]}
   */
  getInactive() {
    const roster = this.getRoster();
    if (!this._activityMonitor) return [];
    
    return roster.filter(entry => {
      return this._activityMonitor.isInDropout(entry.id);
    });
  }

  /**
   * Get all roster entries with status enrichment
   * @returns {RosterEntry[]}
   */
  getAllWithStatus() {
    const roster = this.getRoster();
    if (!this._activityMonitor) return roster;
    
    return roster.map(entry => {
      return {
        ...entry,
        status: this._activityMonitor.getStatus(entry.id)
      };
    });
  }

  /**
   * Canonical participant state for governance and other consumers.
   * Returns active participant IDs and their zone map in a single call.
   * Consumers should use this instead of reading getRoster() and re-extracting.
   *
   * Guests are included and explicitly flagged: they can contribute to a
   * positive challenge win, but GovernanceEngine keeps them out of blockers,
   * pauses, punishments, and the steady-state denominator.
   *
   * hrInactive users (HR=0/null) are excluded from `participants` and returned
   * in `hrInactiveUsers` instead, matching the snapshot path in
   * FitnessSession._evaluateGovernance. Without this, the pulse evaluation
   * path would let a user whose strap just dropped to zero appear on the lock
   * screen for a tick or two before the next snapshot eval cleared them.
   *
   * @returns {{ participants: string[], zoneMap: Object<string, string>, totalCount: number, hrInactiveUsers: string[], guestIds: string[] }}
   */
  getActiveParticipantState() {
    const roster = this.getRoster();
    const participants = [];
    const hrInactiveUsers = [];
    const guestIds = [];
    const zoneMap = {};

    for (const entry of roster) {
      if (!entry.isActive) continue;
      const id = entry.id || entry.profileId;
      if (!id) continue;
      if (entry.hrInactive) {
        hrInactiveUsers.push(id);
        continue;
      }
      participants.push(id);
      if (entry.isGuest) guestIds.push(id);   // eligible, but flagged non-subject
      const zoneId = entry.zoneId;
      if (zoneId) {
        zoneMap[id] = typeof zoneId === 'string' ? zoneId.toLowerCase() : String(zoneId).toLowerCase();
      }
    }

    // DIAGNOSTIC (2026-06-17): pulse-path governance thrash. This canonical
    // (pulse) read reports 0 active participants while the snapshot path sees a
    // rider pedaling — flipping videoLocked true↔false ~1Hz (stutter + paused
    // spinner). entry.heartRate and entry.hrInactive both derive from the same
    // mappedUser.currentData, so a heartRate>0 with hrInactive===true would prove
    // a stale/wrong-user currentData read; heartRate<=0 would prove a real HR
    // dropout. Capture per-entry exclusion inputs whenever we'd report empty but
    // the roster is non-empty, so the next garage reproduction pins the field.
    if (participants.length === 0 && roster.length > 0) {
      getLogger().sampled('participant.active_state.empty_with_roster', {
        rosterCount: roster.length,
        entries: roster.map((e) => ({
          id: e.id || e.profileId || null,
          name: e.name,
          isActive: e.isActive,
          isGuest: e.isGuest,
          hrInactive: e.hrInactive,
          heartRate: e.heartRate,
          inactiveSince: e.inactiveSince || null,
          zoneId: e.zoneId || null,
        })),
      }, { maxPerMinute: 6, aggregate: false });
    }

    return { participants, zoneMap, totalCount: participants.length, hrInactiveUsers, guestIds };
  }

  /**
   * Get historical participant IDs (all who have been in session)
   * @returns {string[]}
   */
  getHistoricalParticipants() {
    const participants = new Set(this._historicalParticipants);
    
    // Also check timeline for historical data
    if (this._timeline?.getAllParticipantIds) {
      const timelineIds = this._timeline.getAllParticipantIds();
      timelineIds.forEach((id) => {
        if (id) participants.add(id);
      });
    }
    
    return Array.from(participants);
  }

  /**
   * Get full roster including inactive participants from ledger
   * This reconciles device roster with ledger assignments to include
   * participants whose devices are offline but assignment is still active.
   * 
   * @returns {RosterEntry[]}
   * @see /__docs/reviews/guest-assignment-service-audit.md Issue #4
   */
  getFullRoster() {
    // Copy: getRoster() returns the shared (frozen-in-dev) cached array, and we
    // push ledger ghost entries below. Mutating the cache in place would poison
    // every other reader (and throw on the frozen array). See roster cache.
    const deviceRoster = [...this.getRoster()]; // Current behavior - active devices only
    const deviceIds = new Set(deviceRoster.flatMap(e => e.hrDeviceIds || [e.hrDeviceId].filter(Boolean)));
    
    // Add ledger entries for devices not currently broadcasting
    const ledgerEntries = this._userManager?.assignmentLedger?.snapshot?.() || [];
    ledgerEntries.forEach(entry => {
      if (!entry.deviceId || deviceIds.has(entry.deviceId)) return;
      
      // Create "inactive" roster entry from ledger
      const ghostEntry = {
        name: entry.occupantName || entry.metadata?.name || 'Unknown',
        displayLabel: entry.occupantName || entry.metadata?.name || 'Unknown',
        groupLabel: null,
        profileId: entry.metadata?.profileId || entry.occupantId,
        id: entry.metadata?.profileId || entry.occupantId,
        baseUserName: entry.metadata?.baseUserName || null,
        isGuest: (entry.occupantType || 'guest') === 'guest',
        hrDeviceId: entry.deviceId,
        hrDeviceIds: [String(entry.deviceId)], // Ghost entries only have one known device
        heartRate: null,
        zoneId: null,
        zoneColor: null,
        avatarUrl: null,
        status: ParticipantStatus.REMOVED,
        isActive: false,
        inactiveSince: entry.updatedAt || null,
        _source: 'ledger' // For debugging
      };
      deviceRoster.push(ghostEntry);
    });
    
    return deviceRoster;
  }

  /**
   * Check if roster is empty
   * @returns {boolean}
   */
  isEmpty() {
    return this.getRoster().length === 0;
  }

  /**
   * Get roster size
   * @returns {number}
   */
  size() {
    return this.getRoster().length;
  }

  /**
   * Find participant by name or ID
   * @param {string} nameOrId 
   * @returns {RosterEntry|null}
   */
  findParticipant(nameOrId) {
    const roster = this.getRoster();
    // Direct lookup by id, profileId, or hrDeviceId
    return roster.find(entry => {
      return entry.id === nameOrId || entry.profileId === nameOrId || entry.hrDeviceId === nameOrId || entry.name === nameOrId;
    }) || null;
  }

  // Private helpers

  _buildZoneLookup() {
    const zoneLookup = new Map();

    // Start with TreasureBox as baseline (raw zone data)
    if (this._treasureBox && typeof this._treasureBox.getUserZoneSnapshot === 'function') {
      const zoneSnapshot = this._treasureBox.getUserZoneSnapshot();
      (zoneSnapshot || []).forEach((entry) => {
        if (!entry) return;
        const trackingId = entry.trackingId || entry.userId || entry.entityId;
        if (!trackingId) return;
        zoneLookup.set(trackingId, {
          zoneId: entry.zoneId ? String(entry.zoneId).toLowerCase() : null,
          color: entry.color || null
        });
      });
    }

    // Override with ZoneProfileStore committed zones (hysteresis-aware)
    // Preserve raw zone for real-time UI (cards, LEDs) while committed zone
    // is used for governance decisions and historical persistence.
    if (this._zoneProfileStore && typeof this._zoneProfileStore.getZoneState === 'function') {
      const ids = new Set([...zoneLookup.keys(), ...(this._zoneProfileStore.getProfiles?.() || []).map(profile => profile.id)]);
      for (const trackingId of ids) {
        const committed = this._zoneProfileStore.getZoneState(trackingId);
        if (committed) {
          const baseline = zoneLookup.get(trackingId);
          // Raw zone: the store's own read of the current heart rate on the
          // committed ladder (displayZoneId) — the same thresholds the
          // committed zone will settle to — before the TreasureBox baseline.
          // (The store reads a missing heart rate as Cool; only a real reading counts.)
          const storeRead = committed.heartRate > 0 && committed.displayZoneId
            ? String(committed.displayZoneId).toLowerCase() : null;
          const rawZoneId = storeRead || baseline?.zoneId || null;
          const rawZoneColor = (storeRead && committed.displayZoneColor) || baseline?.color || null;
          zoneLookup.set(trackingId, {
            zoneId: committed.zoneTrusted === false ? null : committed.zoneId?.toLowerCase() || null,
            color: committed.zoneTrusted === false ? null : committed.zoneColor || rawZoneColor || null,
            rawZoneId,
            rawZoneColor
          });
        }
      }
    }

    return zoneLookup;
  }

  _buildRosterEntry(device, zoneLookup, options = {}) {
    if (!device || device.id == null) return null;

    const { preferGroupLabels = false, ownedDevices = null } = options;
    const deviceId = String(device.id);
    // HR aggregation: when the user owns multiple devices, UserManager's
    // updateFromDevice has already applied min-HR arbitration and written
    // the result to user.currentData.heartRate. Prefer that value; fall back
    // to the primary device's raw reading for the single-device path.
    let rawHeartRate = Number.isFinite(device.heartRate) ? Math.round(device.heartRate) : null;

    // Resolve participant name + id. Anonymous devices (no user mapping
    // and no guest-assignment ledger entry) get synthetic identifiers so
    // they render as cards the user can tap to tag via FitnessSidebarMenu.
    // Without this, unrecognized ANT+ HR straps broadcast silently — see
    // __docs/reference/fitness/unknown-hr-monitors.md.
    const guestEntry = this._userManager?.assignmentLedger?.get?.(deviceId) || null;
    const ledgerName = guestEntry?.occupantName || guestEntry?.metadata?.name || null;
    const mappedUser = this._userManager.resolveUserForDevice(deviceId);
    const participantName = ledgerName || mappedUser?.name || `#${deviceId}`;

    const userId = mappedUser?.id
      || guestEntry?.occupantId
      || guestEntry?.metadata?.profileId
      || `device:${deviceId}`;

    // §2B: Drop UNREGISTERED devices (no mapped user AND no guest-assignment
    // ledger entry) whose heart rate is below the physiological floor. A stray
    // ANT+ strap in a drawer broadcasts impossible readings (e.g. 16 BPM) that
    // would otherwise render as a `#<deviceId>` card. Registered users and
    // explicitly-assigned guests are exempt — only true ghosts are filtered.
    const isUnregistered = !mappedUser && !guestEntry;
    let weakSignal = false;
    if (isUnregistered && rawHeartRate != null) {
      if (rawHeartRate < this._anonymousHrHardFloor) {
        // Genuine noise (e.g. drawer strap at 16 BPM) — drop. Sampled so a
        // flapping ghost device cannot storm the session log (see audit Issue 7).
        getLogger().sampled('participant.roster.dropped_unregistered_low_hr', {
          deviceId,
          heartRate: rawHeartRate,
          hardFloor: this._anonymousHrHardFloor,
        }, { maxPerMinute: 6, aggregate: true });
        return null;
      }
      if (rawHeartRate < this._anonymousHrFloor) {
        // Real but low (e.g. an older guest at 58-59) — KEEP as a tappable
        // card, flagged so the UI can hint "weak signal / tap to add".
        weakSignal = true;
      }
    }

    // Phase 4: Get entityId from ledger for entity-aware tracking
    const entityId = guestEntry?.entityId || null;

    // Zone lookup is keyed by userId — TreasureBox and ZoneProfileStore are
    // user-keyed; a stint's entityId never keys live data.
    const trackingId = userId;

    // For grace period transfers: include timelineUserId so chart reads original user's data
    // (Note: The Transfer Path approach moves data, but this provides a fallback or metadata-driven path)
    const timelineUserId = guestEntry?.metadata?.timelineUserId || null;

    // Phase 4: Use trackingId for zone lookup (matches TreasureBox key scheme)
    let zoneInfo = zoneLookup.get(trackingId) || null;

    // When the current occupant took the strap (ledger update time)
    let entityStartTime = guestEntry?.updatedAt || null;

    // Prefer the user's aggregated HR (min-HR arbitration across owned
    // devices). Fall back to the primary device's raw reading.
    const aggregatedHR = Number.isFinite(mappedUser?.currentData?.heartRate)
      ? Math.round(mappedUser.currentData.heartRate)
      : null;
    const resolvedHeartRate = aggregatedHR != null ? aggregatedHR : rawHeartRate;

    const isGuest = guestEntry
      ? (guestEntry.occupantType === 'guest')
      : (mappedUser ? ['Guest', 'Friend', 'Family'].includes(mappedUser.source) : true);

    // Base-ladder default (owner ruling 2026-11-06). A non-subject with a live
    // reading but no zone profile of its own — an unassigned strap
    // (`device:<id>`), or a guest whose profile has not been built yet — gets
    // the household base zone ladder, read straight off its heart rate.
    // Without it the rider had no zone at all: no progress bar
    // (fitness.zone_progress.lookup_miss every few seconds) and no way to help
    // a group challenge. It is only ever a non-subject (isGuest): governance
    // lets it help satisfy a challenge but never requires or blames it.
    // Subjects never take this path — their zone comes from their own profile.
    let zoneProgressFallback = null;
    if (!zoneInfo && isGuest && resolvedHeartRate > 0
        && !this._zoneProfileStore?.getProfile?.(trackingId)) {
      const ladder = this._zoneProfileStore?.getBaseZoneConfig?.() || null;
      const snapshot = ladder ? deriveZoneProgressSnapshot({ zoneConfig: ladder, heartRate: resolvedHeartRate }) : null;
      if (snapshot?.currentZoneId) {
        const zoneId = String(snapshot.currentZoneId).toLowerCase();
        zoneInfo = { zoneId, color: snapshot.currentZoneColor || null };
        zoneProgressFallback = {
          profileId: trackingId,
          zoneId,
          progress: Number.isFinite(snapshot.progress) ? snapshot.progress : 0,
          source: 'base-ladder'
        };
      }
    }

    const baseUserName = isGuest
      ? (guestEntry?.metadata?.baseUserName || guestEntry?.metadata?.base_user_name || null)
      : participantName;

    // For primary users, prefer group labels only when multiple participants are present
    // For guests, never use group labels (they don't have them)
    const shouldPreferGroupLabel = !isGuest && preferGroupLabels;
    const groupLabel = isGuest ? null : mappedUser?.groupLabel;

    const displayLabel = resolveDisplayLabel({
      name: participantName,
      groupLabel,
      preferGroupLabel: shouldPreferGroupLabel
    });

    // Log display label resolution for debugging participant count transitions
    if (groupLabel && !isGuest) {
      getLogger().sampled('participant.roster.display_label_resolved', {
        userId,
        name: participantName,
        groupLabel,
        displayLabel,
        preferGroupLabels,
        shouldPreferGroupLabel
      }, { maxPerMinute: 2, aggregate: true });
    }

    // Get status from ActivityMonitor if available
    const status = this._activityMonitor 
      ? this._activityMonitor.getStatus(userId)
      : ParticipantStatus.ACTIVE;

    // SINGLE SOURCE OF TRUTH: isActive is true when ANY owned device is
    // broadcasting. The `primary` device passed in by getRoster is already
    // chosen to be an active one when possible, so !device.inactiveSince
    // captures that — but for safety, also scan ownedDevices explicitly
    // when the group-by-user path supplies them.
    const isActive = Array.isArray(ownedDevices) && ownedDevices.length > 0
      ? ownedDevices.some(d => !d.inactiveSince)
      : !device.inactiveSince;
    // inactiveSince: pick the most-recent inactiveSince when ALL devices are
    // inactive, else null (i.e. isActive=true means no inactiveSince).
    let resolvedInactiveSince = device.inactiveSince || null;
    if (Array.isArray(ownedDevices) && ownedDevices.length > 0 && !isActive) {
      resolvedInactiveSince = ownedDevices
        .map(d => d.inactiveSince)
        .filter(ts => ts != null)
        .reduce((max, ts) => (ts > max ? ts : max), 0) || null;
    } else if (Array.isArray(ownedDevices) && ownedDevices.length > 0 && isActive) {
      resolvedInactiveSince = null;
    }
    
    // (Consolidated above)

    const rosterEntry = {
      name: participantName,
      displayLabel,
      groupLabel: isGuest ? null : mappedUser?.groupLabel || null,
      profileId: userId,
      id: userId,
      entityId, // Phase 5: Session entity ID for entity-aware tracking
      timelineUserId, // Grace period transfer: ID of user whose series to display
      entityStartTime, // Phase 5: When this entity started (for session duration display)
      baseUserName,
      isGuest,
      hrDeviceId: deviceId, // Primary device (first active, else first owned) — legacy singular key
      // Full device list. Prefer the authoritative source (user's hrDeviceIds
      // Set from UserManager). Fall back to the ownedDevices array the caller
      // passed in (covers the rare case of a user hydrated without the Set).
      // Final fallback: just the primary device ID.
      hrDeviceIds: mappedUser?.hrDeviceIds && mappedUser.hrDeviceIds.size > 0
        ? [...mappedUser.hrDeviceIds].map(String)
        : (Array.isArray(ownedDevices) && ownedDevices.length > 0
            ? ownedDevices.map(d => String(d.id || d.deviceId))
            : [String(deviceId)]),
      heartRate: resolvedHeartRate,
      zoneId: zoneInfo?.zoneId || null,
      zoneColor: zoneInfo?.color || null,
      rawZoneId: zoneInfo?.rawZoneId || zoneInfo?.zoneId || null,
      rawZoneColor: zoneInfo?.rawZoneColor || zoneInfo?.color || null,
      // Set only on the base-ladder default above; ParticipantFactory reads it
      // when the zone-progress index has no entry for this participant.
      zoneProgressFallback,
      avatarUrl: isGuest ? null : mappedUser?.avatarUrl || null,
      status,
      isActive, // SINGLE SOURCE OF TRUTH for avatar visibility
      inactiveSince: resolvedInactiveSince, // Null when any owned device is active; else latest inactiveSince across all owned devices
      // Ledger guests can survive a session boundary before UserManager has
      // rebuilt their synthetic user record. Their device reading is still
      // authoritative; do not turn a live guest into "no zone" merely because
      // mappedUser is temporarily absent.
      hrInactive: mappedUser?.currentData?.hrInactive ?? !(resolvedHeartRate > 0),
      weakSignal
    };

    return rosterEntry;
  }

  _normalizeSlug(slug) {
    if (typeof slug !== 'string') return null;
    const normalized = slug.trim();
    return normalized || null;
  }
}

/**
 * Create a ParticipantRoster instance
 * @returns {ParticipantRoster}
 */
export const createParticipantRoster = () => new ParticipantRoster();

export default ParticipantRoster;
