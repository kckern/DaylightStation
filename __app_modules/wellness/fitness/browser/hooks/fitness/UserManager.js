import { buildZoneConfig, deriveZoneProgressSnapshot } from "./types.js";
import getLogger from "../../../../../../frontend/src/lib/logging/Logger.js";
import { DeviceOwnershipIndex } from "./DeviceOwnershipIndex.js";
import { isGenericGuestProfileId } from "../../lib/guestPlaceholders.js";

/**
 * How long a user keeps their last real heart rate through a no-reading spell
 * before going hrInactive. Rings and zone accrual stop at the first null
 * (TreasureBox gets null at once); only the governance-facing state waits, so
 * a strap blip (beat freeze, short radio gap) does not drop a solo child out of
 * governance and freeze the video. Same span as DeviceManager's hrStaleMs.
 */
export const HR_LOSS_GRACE_MS = 5000;

export class User {
  constructor(name, birthyear, hrDeviceId = null, cadenceDeviceId = null, options = {}) {
    const { id: configuredId, globalZones, zoneOverrides, groupLabel, source, category, avatarUrl, schoolLearner } = options;
    // ID must be explicitly provided - never derive from name
    if (!configuredId) {
      getLogger().warn('user.missing_id', { name });
    }
    this.id = configuredId ? String(configuredId) : String(name).toLowerCase().replace(/\s+/g, '_');
    this.name = name;
    this.birthyear = birthyear;
    // Multi-device support: hrDeviceIds is the source of truth (Set of string IDs)
    // hrDeviceId is a getter for backwards compat (returns first ID or null)
    this.hrDeviceIds = new Set();
    if (hrDeviceId) this.hrDeviceIds.add(String(hrDeviceId));
    // Straps the household config gives this user (hrDeviceIds also gains
    // straps he is assigned at runtime). Used by the one-sending-strap rule.
    this.configuredHrDeviceIds = new Set(this.hrDeviceIds);
    this._pendingHR = new Map(); // deviceId → { hr, ts } for multi-device arbitration
    this._lastRealHrAt = null; // wall-clock of the last real (>0) reading, for HR_LOSS_GRACE_MS
    this.cadenceDeviceId = cadenceDeviceId;
    this.groupLabel = groupLabel || null; // e.g., "Dad", "Mom", etc.
    this.source = source || null; // e.g., "Primary", "Secondary", "Guest"
    this.category = category || null; // e.g., "Family", "Friend"
    this.avatarUrl = avatarUrl || null;
    this.schoolLearner = typeof schoolLearner === 'boolean' ? schoolLearner : undefined;
    this.age = new Date().getFullYear() - (birthyear || new Date().getFullYear());
    this.zoneConfig = buildZoneConfig(globalZones, zoneOverrides);
    this.zoneSnapshot = deriveZoneProgressSnapshot({ zoneConfig: this.zoneConfig, heartRate: 0 });
    this.currentData = this.#createDefaultCurrentData(this.zoneSnapshot);
    this._cumulativeData = {
      heartRate: { readings: [], avgHR: 0, maxHR: 0, minHR: 0, zones: this.#createZoneBuckets() },
      cadence: { readings: [], avgRPM: 0, maxRPM: 0, totalRevolutions: 0 },
      power: { readings: [], avgPower: 0, maxPower: 0, totalWork: 0 },
      distance: { total: 0, sessions: [] },
      sessionStartTime: null,
      totalWorkoutTime: 0
    };
  }

  // Backwards-compat getter/setter — returns first device ID or null
  get hrDeviceId() {
    if (this.hrDeviceIds.size === 0) return null;
    return this.hrDeviceIds.values().next().value;
  }
  set hrDeviceId(val) {
    if (val === null) {
      this.hrDeviceIds.clear();
    } else {
      this.hrDeviceIds.add(String(val));
    }
  }

  ownsHrDevice(deviceId) {
    return this.hrDeviceIds.has(String(deviceId));
  }

  #createZoneBuckets() {
    if (!Array.isArray(this.zoneConfig) || this.zoneConfig.length === 0) {
      return {};
    }
    return this.zoneConfig.reduce((acc, zone) => {
      acc[zone.id] = 0;
      return acc;
    }, {});
  }

  #createDefaultCurrentData(snapshot = null) {
    const zoneSnapshot = snapshot
      || deriveZoneProgressSnapshot({ zoneConfig: this.zoneConfig, heartRate: 0 })
      || null;
    const firstZone = Array.isArray(this.zoneConfig) && this.zoneConfig.length > 0 ? this.zoneConfig[0] : null;
    return {
      heartRate: zoneSnapshot?.currentHR ?? 0,
      heartRateDeviceId: null,
      zoneReadingEligible: false,
      zone: zoneSnapshot?.currentZoneId ?? firstZone?.id ?? null,
      zoneName: zoneSnapshot?.currentZoneName ?? firstZone?.name ?? null,
      color: zoneSnapshot?.currentZoneColor ?? firstZone?.color ?? null,
      progressToNextZone: zoneSnapshot?.progress ?? 0,
      nextZoneId: zoneSnapshot?.nextZoneId ?? null,
      rangeMin: zoneSnapshot?.rangeMin ?? null,
      rangeMax: zoneSnapshot?.rangeMax ?? null,
      targetHeartRate: zoneSnapshot?.targetHeartRate ?? null,
      showProgress: zoneSnapshot?.showBar ?? false,
      hrInactive: true
    };
  }

  #updateCurrentData(zoneSnapshot) {
    if (!zoneSnapshot) {
      this.zoneSnapshot = deriveZoneProgressSnapshot({ zoneConfig: this.zoneConfig, heartRate: 0 });
      this.currentData = this.#createDefaultCurrentData(this.zoneSnapshot);
      return;
    }
    this.zoneSnapshot = zoneSnapshot;
    this.currentData = {
      heartRate: zoneSnapshot.currentHR ?? 0,
      zone: zoneSnapshot.currentZoneId ?? null,
      zoneName: zoneSnapshot.currentZoneName ?? null,
      color: zoneSnapshot.currentZoneColor ?? null,
      progressToNextZone: zoneSnapshot.progress ?? 0,
      nextZoneId: zoneSnapshot.nextZoneId ?? null,
      rangeMin: zoneSnapshot.rangeMin ?? null,
      rangeMax: zoneSnapshot.rangeMax ?? null,
      targetHeartRate: zoneSnapshot.targetHeartRate ?? null,
      showProgress: zoneSnapshot.showBar ?? false,
      hrInactive: false
    };
  }

  #updateHeartRateData(heartRate) {
    if (!heartRate || heartRate <= 0) {
      // A short no-reading spell keeps the last reading for governance and
      // display; it ends after HR_LOSS_GRACE_MS (re-checked on every null
      // packet and on every prune tick by FitnessSession).
      if (this._lastRealHrAt != null && !this.currentData?.hrInactive
          && (Date.now() - this._lastRealHrAt) <= HR_LOSS_GRACE_MS) {
        return;
      }
      // Device disconnect or cold start: clear stale HR data.
      // Downstream consumers (ZoneProfileStore, TimelineRecorder) will see null
      // and correctly treat this as "no data" rather than using cached values.
      this.currentData.heartRate = null;
      this.currentData.heartRateDeviceId = null;
      this.currentData.zoneReadingEligible = false;
      this.currentData.zone = null;
      this.currentData.color = null;
      this.currentData.hrInactive = true;
      return;
    }

    this._lastRealHrAt = Date.now();
    const hrData = this._cumulativeData.heartRate;
    hrData.readings.push({ value: heartRate, timestamp: new Date() });
    
    if (hrData.readings.length > 1000) {
      hrData.readings = hrData.readings.slice(-1000);
    }

    const validReadings = hrData.readings.map(r => r.value).filter(r => r > 0);
    hrData.avgHR = Math.round(validReadings.reduce((a, b) => a + b, 0) / validReadings.length) || 0;
    hrData.maxHR = Math.max(...validReadings, hrData.maxHR);
    hrData.minHR = hrData.minHR === 0 ? Math.min(...validReadings) : Math.min(...validReadings, hrData.minHR);

    const zoneSnapshot = deriveZoneProgressSnapshot({ zoneConfig: this.zoneConfig, heartRate });
    if (zoneSnapshot?.currentZoneId) {
      const zoneId = zoneSnapshot.currentZoneId;
      hrData.zones[zoneId] = (hrData.zones[zoneId] || 0) + 1;
    }

    this.#updateCurrentData(zoneSnapshot);
  }

  #updateCadenceData(cadence, revolutionCount = 0) {
    if (cadence === undefined || cadence === null) return;

    const cadData = this._cumulativeData.cadence;
    cadData.readings.push({ value: cadence, timestamp: new Date() });
    
    if (cadData.readings.length > 1000) {
      cadData.readings = cadData.readings.slice(-1000);
    }

    const validReadings = cadData.readings.map(r => r.value).filter(r => r >= 0);
    cadData.avgRPM = Math.round(validReadings.reduce((a, b) => a + b, 0) / validReadings.length) || 0;
    cadData.maxRPM = Math.max(...validReadings, cadData.maxRPM);
    
    if (revolutionCount > cadData.totalRevolutions) {
      cadData.totalRevolutions = revolutionCount;
    }
  }

  #updatePowerData(power) {
    if (!power || power <= 0) return;

    const pwrData = this._cumulativeData.power;
    pwrData.readings.push({ value: power, timestamp: new Date() });
    
    if (pwrData.readings.length > 1000) {
      pwrData.readings = pwrData.readings.slice(-1000);
    }

    const validReadings = pwrData.readings.map(r => r.value).filter(r => r > 0);
    pwrData.avgPower = Math.round(validReadings.reduce((a, b) => a + b, 0) / validReadings.length) || 0;
    pwrData.maxPower = Math.max(...validReadings, pwrData.maxPower);
    pwrData.totalWork += power * 1; 
  }

  updateFromDevice(device = {}) {
    if (!this._cumulativeData.sessionStartTime) {
      this._cumulativeData.sessionStartTime = new Date();
    }

    switch (device.type) {
      case 'heart_rate':
        if (this.ownsHrDevice(device.deviceId)) {
          // Multi-device arbitration: when user has multiple HR monitors,
          // store each device's latest reading and use the lowest as canon
          // (lowest reading is most accurate — high readings are often sensor error)
          const devId = String(device.deviceId);
          const now = Date.now();
          const STALE_MS = 10000; // drop readings older than 10s
          const sample = {
            deviceId: devId, hr: device.heartRate, ts: now,
            // Session supplies acceptance for THIS packet, before arbitration.
            // Standalone User callers retain their existing real-reading behavior.
            zoneReadingEligible: device.zoneReadingEligible !== false
          };
          this._pendingHR.set(devId, sample);
          let selected = sample;
          if (this.hrDeviceIds.size > 1) {
            for (const [id, entry] of this._pendingHR) {
              if (!this.ownsHrDevice(id) || now - entry.ts > STALE_MS) this._pendingHR.delete(id);
            }
            // Lowest-HR display arbitration is unchanged. Carry its provenance
            // and acceptance; an accepted higher packet cannot authorize it.
            for (const entry of this._pendingHR.values()) {
              if (entry.hr > 0 && (!(selected.hr > 0) || entry.hr < selected.hr)) selected = entry;
            }
          }
          this.#updateHeartRateData(selected.hr);
          if (selected.hr > 0) {
            this.currentData.heartRateDeviceId = selected.deviceId;
            this.currentData.zoneReadingEligible = selected.zoneReadingEligible;
          }
        }
        break;
      case 'cadence':
        if (String(device.deviceId) === String(this.cadenceDeviceId)) {
          this.#updateCadenceData(device.cadence, device.revolutionCount);
        }
        break;
      case 'power':
        this.#updatePowerData(device.power);
        if (device.cadence) {
          this.#updateCadenceData(device.cadence);
        }
        break;
      case 'speed':
        if (device.distance > this._cumulativeData.distance.total) {
          this._cumulativeData.distance.total = device.distance;
        }
        break;
    }
  }

  // Wearer boundaries invalidate reading provenance, not historical statistics.
  resetHrReadings() {
    this._pendingHR.clear();
    this._lastRealHrAt = null;
    this.#updateHeartRateData(null);
  }

  resetSession() {
    this._cumulativeData.sessionStartTime = null;
    this._cumulativeData.heartRate.readings = [];
    this._cumulativeData.cadence.readings = [];
    this._cumulativeData.power.readings = [];
    this._cumulativeData.distance.sessions.push({
      distance: this._cumulativeData.distance.total,
      timestamp: new Date()
    });
    this.zoneSnapshot = deriveZoneProgressSnapshot({ zoneConfig: this.zoneConfig, heartRate: 0 });
    this.currentData = this.#createDefaultCurrentData(this.zoneSnapshot);
  }

  get summary() {
    return {
      name: this.name,
      age: this.age,
      currentHR: this.currentData.heartRate,
      currentZone: this.currentData.zone,
      currentZoneName: this.currentData.zoneName,
      currentZoneColor: this.currentData.color,
      progressToNextZone: this.currentData.progressToNextZone,
      nextZoneId: this.currentData.nextZoneId ?? null,
      targetHeartRate: this.currentData.targetHeartRate ?? null,
      avgHR: this._cumulativeData.heartRate.avgHR,
      maxHR: this._cumulativeData.heartRate.maxHR,
      currentRPM: this._cumulativeData.cadence.readings.length > 0 ? this._cumulativeData.cadence.readings[this._cumulativeData.cadence.readings.length - 1].value : 0,
      avgRPM: this._cumulativeData.cadence.avgRPM,
      distance: this._cumulativeData.distance.total,
      duration: this._cumulativeData.sessionStartTime ? Math.floor((new Date() - this._cumulativeData.sessionStartTime) / 1000) : 0,
      zones: { ...this._cumulativeData.heartRate.zones },
      hrInactive: this.currentData.hrInactive ?? true
    };
  }

  getMetricsSnapshot() {
    const latestCadence = this._cumulativeData?.cadence?.readings;
    const latestPower = this._cumulativeData?.power?.readings;
    const recentCadence = Array.isArray(latestCadence) && latestCadence.length > 0
      ? latestCadence[latestCadence.length - 1]?.value
      : null;
    const recentPower = Array.isArray(latestPower) && latestPower.length > 0
      ? latestPower[latestPower.length - 1]?.value
      : null;
    const heartRate = Number.isFinite(this.currentData?.heartRate)
      ? Math.max(0, Math.round(this.currentData.heartRate))
      : null;
    return {
      userId: this.id,
      name: this.name,
      heartRate,
      zoneId: this.currentData?.zone || null,
      zoneColor: this.currentData?.color || null,
      zoneName: this.currentData?.zoneName || null,
      epochMs: Date.now(),
      rpm: Number.isFinite(recentCadence) ? recentCadence : null,
      power: Number.isFinite(recentPower) ? recentPower : null,
      avgRpm: Number.isFinite(this._cumulativeData?.cadence?.avgRPM)
        ? this._cumulativeData.cadence.avgRPM
        : null,
      avgPower: Number.isFinite(this._cumulativeData?.power?.avgPower)
        ? this._cumulativeData.power.avgPower
        : null,
      distance: Number.isFinite(this._cumulativeData?.distance?.total)
        ? this._cumulativeData.distance.total
        : null
    };
  }
}

export class UserManager {
  constructor() {
    this.users = new Map(); // userId -> User
    this.roster = []; // Array of participant objects
    this._defaultZones = null;
    this.assignmentLedger = null;
    this._onLedgerChange = null;
    this._ownershipIndex = new DeviceOwnershipIndex();
    // Monotonic counter bumped on mutations that change roster output (user
    // set, guest/ledger assignments). Read by ParticipantRoster's roster cache.
    // See ops:docs/superpowers/specs/2026-07-17-fitness-context-rearchitecture.md (Stage 1).
    this.mutationVersion = 0;
  }

  get deviceOwnershipIndex() {
    return this._ownershipIndex;
  }

  _rebuildOwnershipIndex() {
    this._ownershipIndex.rebuild(
      Array.from(this.users.values())
    );
    // User set / device ownership changed → roster output can change.
    this.mutationVersion++;
  }

  configure(usersConfig, globalZones) {
    if (!usersConfig) return;
    this._defaultZones = Array.isArray(globalZones) ? globalZones : null;
    
    const processUserList = (list, defaultSource = null, defaultCategory = null) => {
      if (!Array.isArray(list)) return;
      list.forEach(userConfig => {
        if (!userConfig || !userConfig.name) return;
        this.registerUser({
          ...userConfig,
          globalZones,
          source: userConfig.source || defaultSource,
          category: userConfig.category || defaultCategory
        });
      });
    };

    processUserList(usersConfig.primary, 'Primary', 'Family');
    processUserList(usersConfig.secondary, 'Secondary', 'Family');
    processUserList(usersConfig.family, 'Family', 'Family');
    processUserList(usersConfig.friends, 'Friend', 'Friend');
  }

  /**
   * Install the session's strap-liveness probe ((deviceId) => true|false|null),
   * used by the one-sending-strap rule in resolveUserForDevice.
   */
  setDeviceLivenessProbe(probe) {
    this._deviceLivenessProbe = typeof probe === 'function' ? probe : null;
  }

  /**
   * One member, one SENDING strap: the live strap another of this user's
   * ledger entries holds, when that strap is NOT one his config gives him
   * (a borrowed spare picked for him). Null otherwise. Without a probe (or
   * when liveness is unknown) nothing is held — config ownership resolves as
   * before. Config-owned multi-strap users are never affected.
   * @returns {string|null} the holding device id
   */
  heldOnOtherLiveStrap(user, deviceId) {
    const probe = this._deviceLivenessProbe;
    if (!probe || !user || !this.assignmentLedger?.entries) return null;
    const key = String(deviceId);
    for (const [otherId, entry] of this.assignmentLedger.entries.entries()) {
      if (otherId === key) continue;
      const occupant = entry?.metadata?.profileId || entry?.occupantId;
      if (occupant !== user.id) continue;
      if (user.configuredHrDeviceIds?.has(String(otherId))) continue;
      if (probe(otherId) === true) return String(otherId);
    }
    return null;
  }

  /**
   * The configured owner of a strap who is currently held on another live
   * strap (see heldOnOtherLiveStrap) — why resolveUserForDevice returned null.
   * @returns {{ user: Object, heldDeviceId: string }|null}
   */
  findHeldConfiguredOwner(deviceId) {
    const key = String(deviceId);
    for (const user of this.users.values()) {
      if (!user.configuredHrDeviceIds?.has(key)) continue;
      const heldDeviceId = this.heldOnOtherLiveStrap(user, key);
      if (heldDeviceId) return { user, heldDeviceId };
    }
    return null;
  }

  /**
   * Take back a strap a user was given at RUNTIME (a pick onto a spare)
   * when his entry on it is released or cleared. Without this the strap stays
   * in his hrDeviceIds and its next packet resolves to him by ownership —
   * auto-assigning him onto it again. Config-given straps are never removed.
   * @returns {boolean} whether a strap was dropped
   */
  releaseRuntimeStrap(userId, deviceId) {
    if (!userId || deviceId == null) return false;
    const key = String(deviceId);
    const user = this.getUserById(userId) || this.getUser?.(userId) || null;
    if (!user || user.configuredHrDeviceIds?.has(key) || !user.hrDeviceIds?.has(key)) return false;
    user.hrDeviceIds.delete(key);
    user._pendingHR?.delete?.(key);
    this._rebuildOwnershipIndex();
    getLogger().info('usermanager.runtime_strap_released', { userId: user.id, deviceId: key });
    return true;
  }

  setAssignmentLedger(ledger, { onChange } = {}) {
    this.assignmentLedger = ledger || null;
    this._onLedgerChange = typeof onChange === 'function' ? onChange : null;
  }

  registerUser(config) {
    // Use the actual ID from config - must be explicitly provided
    const userId = config.id || config.profileId;
    if (!userId) {
      getLogger().warn('user_manager.register_user_missing_id', { name: config.name });
    }
    const resolvedUserId = userId || String(config.name).toLowerCase().replace(/\\s+/g, '_');
    console.log('[UserManager] registerUser', { 
      name: config.name, 
      resolvedUserId,
      'config.id': config.id,
      'config.profileId': config.profileId
    });
    const birthYear = config.birth_year ?? config.birthyear ?? config.birthYear ?? null;
    // Support multiple HR device IDs (hr_device_ids array) or single (hr/hr_device_id)
    const hrDeviceIds = config.hr_device_ids ?? null;
    const hrDeviceId = config.hr_device_id ?? config.hr ?? config.hrDeviceId ?? config.deviceId ?? null;
    const cadenceDeviceId = config.cadence_device_id ?? config.cadence ?? config.cadenceDeviceId ?? null;
    const groupLabel = config.group_label ?? config.groupLabel ?? null;
    const source = config.source ?? null;
    const category = config.category ?? null;
    const avatarUrl = config.avatar_url ?? config.avatarUrl ?? null;
    const schoolLearner = config.school_learner ?? config.schoolLearner;

    if (!this.users.has(resolvedUserId)) {
      const user = new User(config.name, birthYear, hrDeviceId, cadenceDeviceId, {
        id: resolvedUserId,
        globalZones: config.globalZones || this._defaultZones,
        zoneOverrides: config.zones,
        groupLabel,
        source,
        category,
        avatarUrl,
        schoolLearner,
      });
      // If backend sent multiple device IDs, add them all
      if (Array.isArray(hrDeviceIds)) {
        for (const id of hrDeviceIds) { user.hrDeviceIds.add(String(id)); user.configuredHrDeviceIds.add(String(id)); }
      }
      getLogger().debug('usermanager.user_created', {
        configName: config.name,
        userId: user.id,
        userName: user.name,
        resolvedUserId,
        hrDeviceIds: [...user.hrDeviceIds],
        hasZoneOverrides: !!config.zones,
        zoneOverrides: config.zones || null,
        userZoneConfigLength: user.zoneConfig?.length || 0
      });
      this.users.set(resolvedUserId, user);
    } else {
      // Update existing user config if needed
      const user = this.users.get(resolvedUserId);
      if (Array.isArray(hrDeviceIds)) {
        for (const id of hrDeviceIds) { user.hrDeviceIds.add(String(id)); user.configuredHrDeviceIds.add(String(id)); }
      } else if (hrDeviceId) {
        user.hrDeviceIds.add(String(hrDeviceId));
        user.configuredHrDeviceIds.add(String(hrDeviceId));
      }
      user.cadenceDeviceId = cadenceDeviceId ?? user.cadenceDeviceId;
      user.groupLabel = groupLabel ?? user.groupLabel;
      user.source = source ?? user.source;
      user.category = category ?? user.category;
      user.avatarUrl = avatarUrl ?? user.avatarUrl;
      if (typeof schoolLearner === 'boolean') user.schoolLearner = schoolLearner;
      if (birthYear && user.birthyear !== birthYear) {
        user.birthyear = birthYear;
        user.age = new Date().getFullYear() - birthYear;
      }
      // Could update zones here too
    }
    this._rebuildOwnershipIndex();
    return this.users.get(resolvedUserId);
  }

  getUser(id) {
    // Direct lookup by ID only - no slug conversion
    return this.users.get(id) || null;
  }

  getUserById(userId) {
    if (!userId) return null;
    // Direct lookup by ID
    return this.users.get(userId) || null;
  }

  getAllUsers() {
    return Array.from(this.users.values());
  }

  setRoster(roster) {
    // Deliberately NOT a mutation (no mutationVersion bump). The roster handed
    // in here is the ParticipantRoster's own output, passed back by the
    // provider on EVERY render (updateSnapshot), and nothing builds roster
    // output from `userManager.roster`. Bumping here invalidated the roster
    // cache on every render and made the next sensor packet look like a change,
    // so each reading cost two provider renders (2026-11-11 render storm).
    this.roster = Array.isArray(roster) ? roster : [];
  }

  assignGuest(deviceId, guestName, metadata = {}) {
    if (deviceId == null) return null;

    const key = String(deviceId);

    if (!guestName) {
      if (this.assignmentLedger) {
        const removed = this.assignmentLedger.remove(key);
        if (removed) {
          this.#emitLedgerChange();
        }
      }
      return null;
    }

    const normalizedMetadata = this.#normalizeMetadata(metadata);
    const zones = Array.isArray(normalizedMetadata?.zones) ? normalizedMetadata.zones : null;
    const timestamp = Number.isFinite(normalizedMetadata?.updatedAt) ? normalizedMetadata.updatedAt : Date.now();
    // Use explicit IDs from metadata if available, generate guest ID otherwise
    const baseUserId = normalizedMetadata?.baseUserId || normalizedMetadata?.baseUserName || null;
    const occupantType = normalizedMetadata?.occupantType || 'guest';
    // Generate a guest ID if profileId not provided
    const guestId = normalizedMetadata?.profileId || `guest-${Date.now()}`;
    // Entity ID from GuestAssignmentService (Phase 1 session entity tracking)
    const entityId = normalizedMetadata?.entityId || null;
    const payload = {
      deviceId: key,
      occupantId: guestId,
      occupantSlug: guestId, // Required for cleanupOrphanGuests
      occupantName: guestName,
      occupantType,
      entityId, // Session entity for this assignment
      displacedUserId: baseUserId,
      displacedSlug: baseUserId, // Consistent naming
      overridesHash: zones ? JSON.stringify(zones) : null,
      metadata: {
        ...normalizedMetadata,
        name: guestName,
        profileId: guestId,
        entityId,
        updatedAt: timestamp
      },
      updatedAt: timestamp
    };

    if (this.assignmentLedger) {
      this.assignmentLedger.upsert(payload);
      this.#emitLedgerChange();
    }

    // Ensure no other user claims this device (fix for flickering/ghost users)
    for (const user of this.users.values()) {
      if (user.ownsHrDevice(key) && user.id !== guestId) {
        getLogger().info('usermanager.unclaim_device', {
          deviceId: key,
          previousUser: user.name,
          newUser: guestName
        });
        user.hrDeviceIds.delete(key);
      }
    }

    const guestUser = this.#ensureUserFromAssignment({
      name: guestName,
      deviceId: key,
      zones,
      profileId: normalizedMetadata?.profileId,
      occupantType
    });
    if (guestUser) {
      guestUser.hrDeviceIds.add(key);
      // Clear stale HR from previous session/device to prevent phantom data
      // leaking into MetricsRecorder via the ?? coalesce fallback
      if (guestUser.currentData) {
        guestUser.currentData.heartRate = null;
      }
    }
    this._rebuildOwnershipIndex();
    return payload;
  }

  clearGuestAssignment(deviceId) {
    this.assignGuest(deviceId, null);
  }

  getGuestNameForDevice(deviceId) {
    const entry = this.assignmentLedger?.get?.(deviceId);
    if (!entry) return null;
    if (entry.occupantType && entry.occupantType !== 'guest') return null;
    return entry.occupantName || entry.metadata?.name || null;
  }

  resolveUserForDevice(deviceId) {
    const idStr = String(deviceId);
    const ledgerEntry = this.assignmentLedger?.get?.(idStr);
    const ledgerName = ledgerEntry?.occupantName || ledgerEntry?.metadata?.name || null;
    if (ledgerName) {
      const zones = Array.isArray(ledgerEntry?.metadata?.zones) ? ledgerEntry.metadata.zones : null;
      const profileId = ledgerEntry?.metadata?.profileId ?? ledgerEntry?.metadata?.profile_id ?? null;
      const occupantType = ledgerEntry?.occupantType || 'guest';
      const user = this.#ensureUserFromAssignment({
        name: ledgerName,
        deviceId: idStr,
        zones,
        profileId,
        occupantType
      });
      if (user) {
        // Always ensure the device mapping is set on the user object
        user.hrDeviceId = idStr;
        return user;
      }
    }

    // Check registered users for direct device ID match. A member already
    // riding a borrowed strap that is still sending does not take his own
    // strap back when it reappears — it resolves to nobody (an unmapped strap
    // the family can pick) until the borrowed strap goes silent.
    for (const user of this.users.values()) {
      if (user.ownsHrDevice(idStr) && this.heldOnOtherLiveStrap(user, idStr)) continue;
      if (user.ownsHrDevice(idStr) ||
          (user.cadenceDeviceId && String(user.cadenceDeviceId) === idStr)) {
        return user;
      }
    }
    return null;
  }

  #normalizeMetadata(metadata) {
    if (metadata && typeof metadata === 'object') {
      return { ...metadata };
    }
    return {};
  }

  #createLedgerPayload(_deviceId, _assignment) {
    return null;
  }

  #writeLedgerEntryFromAssignment(_deviceId, _assignment) {
    return null;
  }

  #removeLedgerEntry(deviceId) {
    if (!this.assignmentLedger) return;
    const removed = this.assignmentLedger.remove(deviceId);
    if (removed) {
      this.#emitLedgerChange();
    }
  }

  #hydrateLedgerFromAssignments() {
    return null;
  }

  #emitLedgerChange() {
    // Ledger assign/remove changes participant labels/ids in roster output.
    this.mutationVersion++;
    if (typeof this._onLedgerChange === 'function') {
      this._onLedgerChange();
    }
  }

  #ensureUserFromAssignment({ name, deviceId, zones, profileId, occupantType = 'guest' }) {
    if (!name) return null;
    
    // Use profileId if available, otherwise generate a guest ID
    const userId = profileId || `guest-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let user = null;

    if (profileId != null) {
      user = this.getUserById(profileId);
    }

    if (!user) {
      user = this.users.get(userId) || null;
    }

    if (!user) {
      user = new User(name, null, deviceId, null, {
        id: userId,
        globalZones: this._defaultZones,
        zoneOverrides: zones || null,
        source: occupantType === 'guest' ? 'Guest' : null,
        category: occupantType === 'guest' ? 'Guest' : null
      });
      this.users.set(userId, user);
      return user;
    }

    if (zones && Array.isArray(this._defaultZones)) {
      user.zoneConfig = buildZoneConfig(this._defaultZones, zones);
    } else if (!zones && isGenericGuestProfileId(userId) && Array.isArray(this._defaultZones)) {
      // Generic guest identities (guest_<deviceId>) are shared across
      // re-tags (kid → adult). A re-tag without overrides must not inherit
      // the previous occupant's zone thresholds. Configured users (non-guest_
      // ids) keep their personal zone overrides through zone-less assignments.
      user.zoneConfig = buildZoneConfig(this._defaultZones, null);
    }
    if (deviceId && user.hrDeviceIds.size === 0) {
      user.hrDeviceIds.add(String(deviceId));
      // Clear stale HR from previous session/device to prevent phantom data
      if (user.currentData) {
        user.currentData.heartRate = null;
      }
    }
    return user;
  }

  #buildUserDescriptor(user) {
    if (!user) return null;
    return {
      id: user.id,
      name: user.name,
      profileId: user.id,
      groupLabel: user.groupLabel || null,
      source: user.source || null,
      category: user.category || user.source || null,
      avatarUrl: user.avatarUrl || null,
      hrDeviceId: user.hrDeviceId ? String(user.hrDeviceId) : null,
      hrDeviceIds: [...user.hrDeviceIds],
      cadenceDeviceId: user.cadenceDeviceId ? String(user.cadenceDeviceId) : null
    };
  }

  getUserCollections() {
    const collections = {
      primary: [],
      secondary: [],
      family: [],
      friends: [],
      other: [],
      all: []
    };
    this.users.forEach((user) => {
      const descriptor = this.#buildUserDescriptor(user);
      if (!descriptor) return;
      const category = (descriptor.category || descriptor.source || '').toLowerCase();
      switch (category) {
        case 'primary':
          collections.primary.push(descriptor);
          break;
        case 'secondary':
          collections.secondary.push(descriptor);
          break;
        case 'family':
          collections.family.push(descriptor);
          break;
        case 'friend':
          collections.friends.push(descriptor);
          break;
        default:
          collections.other.push(descriptor);
          break;
      }
      collections.all.push(descriptor);
    });
    return collections;
  }

  getDeviceOwnership() {
    const owners = {
      heartRate: new Map(),
      cadence: new Map()
    };
    this.users.forEach((user) => {
      const descriptor = this.#buildUserDescriptor(user);
      if (!descriptor) return;
      for (const devId of user.hrDeviceIds) {
        owners.heartRate.set(devId, descriptor);
      }
      if (descriptor.cadenceDeviceId) {
        owners.cadence.set(descriptor.cadenceDeviceId, descriptor);
      }
    });
    return owners;
  }

  getGuestCandidates() {
    const collections = this.getUserCollections();
    return [
      ...collections.family,
      ...collections.friends,
      ...collections.secondary,
      ...collections.other
    ].map((descriptor) => ({
      ...descriptor,
      // allowWhileAssigned: Users who can be assigned to multiple devices simultaneously
      // - Friends: always (can visit multiple households)
      // - Generic Guest (id='guest'): always (placeholder identity)
      // - Primary returnees: set in FitnessSidebar.jsx when building candidate pool
      // - Others: single-device assignment only
      allowWhileAssigned: descriptor.source === 'Friend' || descriptor.id === 'guest'
    }));
  }

  getUserZoneProfiles() {
    const profiles = new Map();
    this.users.forEach((user) => {
      if (!user?.id) return;
      profiles.set(user.id, {
        name: user.name,
        zoneConfig: user.zoneConfig,
        zoneSnapshot: user.zoneSnapshot
      });
    });
    return profiles;
  }

  resetAllSessions() {
    this.users.forEach((user) => {
      if (typeof user?.resetSession === 'function') {
        user.resetSession();
      }
    });
  }
}
