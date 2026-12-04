import getLogger from "../../../../../../frontend/src/lib/logging/Logger.js";
import { createHrSlewGate } from "./hrPlausibility.js";

// Raw ANT+ fields worth keeping on a spike line: they tell a corrupt packet
// (BeatCount advancing normally) from a beat misdetection.
const rawHrFields = (rawData) => {
  if (!rawData || typeof rawData !== 'object') return null;
  const out = {};
  for (const [key, value] of Object.entries(rawData)) {
    if (key === 'ComputedHeartRate' || key === 'BeatCount' || key === 'BeatTime'
        || key === 'PreviousBeat' || /page/i.test(key)) out[key] = value;
  }
  return out;
};

/**
 * Authoritative ANT+ profile → fitness device type. The strap's broadcast
 * profile is the source of truth for what kind of device it is, present even
 * when the current reading is missing (e.g. backend stripped an out-of-range
 * 0 bpm to null). Without this, a HR strap reading 0 bpm degrades to 'unknown'
 * equipment and becomes un-assignable. Profile strings observed in the garage
 * backend broadcasts: 'HR', 'CAD', 'PWR'.
 * See ops:docs/superpowers/plans/2026-06-25-fitness-hr-profile-classification.md
 */
const PROFILE_TYPE_MAP = {
  HR: 'heart_rate',
  CAD: 'cadence',
  PWR: 'power',
};

/**
 * An HR device with no real reading for longer than this reads heartRate null,
 * even while its packets keep arriving. Straps beat ~4 Hz; a few seconds of no
 * reading is a strap that is not reading, not a gap between beats.
 * See __docs/reference/fitness/fitness-system-architecture.md ("No reading: null everywhere")
 */
export const DEFAULT_HR_STALE_MS = 5000;

export class Device {
  constructor(data = {}) {
    // Device ID must be explicitly provided - usually from ANT+ device ID
    const rawId = data.id || data.deviceId;
    if (!rawId) {
      getLogger().warn('device.missing_id_generating_fallback');
    }
    this.id = rawId ? String(rawId) : `device-${Date.now()}`;
    this.name = data.name || `Device ${this.id}`;
    this.type = data.type || 'unknown';
    this.profile = data.profile || null;
    
    this.batteryLevel = Number.isFinite(data.batteryLevel) ? data.batteryLevel : null;
    this.isCharging = !!data.isCharging;
    this.lastSeen = data.lastSeen || Date.now();
    this.assignedUser = data.assignedUser || null; // userId
    this.connectionState = data.connectionState || 'disconnected';
    
    // Inactivity Lifecycle
    this.inactiveSince = data.inactiveSince || null;
    this.removalAt = data.removalAt || null;
    this.removalCountdown = Number.isFinite(data.removalCountdown) ? data.removalCountdown : null;
    this.lastSignificantActivity = data.lastSignificantActivity || this.lastSeen;

    // 5A: Track last occupant for detecting reassignments
    this.lastOccupantSlug = data.lastOccupantSlug || null;
    this._isNew = false; // Flag for newly registered devices

    // Sensor Data
    this.heartRate = Number.isFinite(data.heartRate) ? data.heartRate : null;
    // Wall-clock of the last REAL heart-rate reading. lastSeen moves on every
    // packet, including the strap's "no reading" packets, so it cannot say
    // whether the strap is reading — this can.
    this.lastHeartRateAt = Number.isFinite(data.lastHeartRateAt)
      ? data.lastHeartRateAt
      : (this.heartRate != null ? this.lastSeen : null);
    this.cadence = Number.isFinite(data.cadence) ? data.cadence : null;
    this.power = Number.isFinite(data.power) ? data.power : null;
    this.speed = Number.isFinite(data.speed) ? data.speed : null;
    this.distance = Number.isFinite(data.distance) ? data.distance : null;
    this.revolutionCount = Number.isFinite(data.revolutionCount) ? data.revolutionCount : null;
    this.timestamp = data.timestamp || null;
  }

  get deviceId() {
    return this.id;
  }

  get isActive() {
    return !this.inactiveSince;
  }

  resetMetrics() {
    this.cadence = 0;
    this.power = 0;
    this.speed = 0;
    this.heartRate = null;
  }

  update(data = {}) {
    if (data.name) this.name = data.name;
    if (data.type) this.type = data.type;
    if (data.profile) this.profile = data.profile;
    
    if (Number.isFinite(data.batteryLevel)) this.batteryLevel = data.batteryLevel;
    if (typeof data.isCharging === 'boolean') this.isCharging = data.isCharging;
    if (data.lastSeen) this.lastSeen = data.lastSeen;
    if (data.connectionState) this.connectionState = data.connectionState;
    
    if (Number.isFinite(data.heartRate)) {
      this.heartRate = data.heartRate;
      this.lastHeartRateAt = Number.isFinite(data.lastHeartRateAt) ? data.lastHeartRateAt : Date.now();
    } else if (data.heartRate === null) {
      // An HR packet without a reading is a real state ("the strap is not
      // reading"), not "keep the last value". Holding it let a strap that sent
      // nulls for seven minutes keep earning rings at 144 bpm (2026-10-20).
      this.heartRate = null;
    }
    if (Number.isFinite(data.cadence)) this.cadence = data.cadence;
    if (Number.isFinite(data.power)) this.power = data.power;
    if (Number.isFinite(data.speed)) this.speed = data.speed;
    if (Number.isFinite(data.distance)) this.distance = data.distance;
    if (Number.isFinite(data.revolutionCount)) this.revolutionCount = data.revolutionCount;
    if (data.timestamp) this.timestamp = data.timestamp;

    // Significance check: bump lastSignificantActivity based on the INCOMING
    // payload, not the device's persisted state. ANT+ sensors broadcast
    // non-cadence pages (battery, manufacturer, common 80-82) for 60-120s
    // after pedaling stops; reading post-merge `this.cadence` here would let
    // those frames refresh the timer forever via stale data.
    // See ops:docs/_wip/bugs/2026-05-28-fitness-rpm-cadence-freeze-and-ghost-devices.md
    const payloadHasHeartRate = Number.isFinite(data.heartRate) && data.heartRate > 0;
    const payloadHasCadence   = Number.isFinite(data.cadence)   && data.cadence   > 0;
    const payloadHasPower     = Number.isFinite(data.power)     && data.power     > 0;
    const payloadHasSpeed     = Number.isFinite(data.speed)     && data.speed     > 0;

    if (payloadHasHeartRate || payloadHasCadence || payloadHasPower || payloadHasSpeed) {
      this.lastSignificantActivity = Date.now();
      this.inactiveSince = null;
      this.removalAt = null;
      this.removalCountdown = null;
    }
  }

  serialize() {
    return {
      id: this.id,
      name: this.name,
      type: this.type,
      profile: this.profile,
      batteryLevel: this.batteryLevel,
      isCharging: this.isCharging,
      lastSeen: this.lastSeen,
      assignedUser: this.assignedUser,
      connectionState: this.connectionState,
      inactiveSince: this.inactiveSince,
      removalAt: this.removalAt,
      removalCountdown: this.removalCountdown,
      lastSignificantActivity: this.lastSignificantActivity,
      heartRate: this.heartRate,
      lastHeartRateAt: this.lastHeartRateAt,
      cadence: this.cadence,
      power: this.power,
      speed: this.speed,
      distance: this.distance
    };
  }

  getMetricsSnapshot() {
    return {
      deviceId: this.id,
      label: this.name,
      type: this.type,
      rpm: Number.isFinite(this.cadence) ? this.cadence : null,
      cadence: Number.isFinite(this.cadence) ? this.cadence : null,
      power: Number.isFinite(this.power) ? this.power : null,
      heartRate: Number.isFinite(this.heartRate) ? this.heartRate : null,
      speed: Number.isFinite(this.speed) ? this.speed : null,
      distance: Number.isFinite(this.distance) ? this.distance : null,
      revolutionCount: Number.isFinite(this.revolutionCount) ? this.revolutionCount : null,
      timestamp: Number.isFinite(this.timestamp) ? this.timestamp : this.lastSeen
    };
  }
}

export class DeviceManager {
  constructor() {
    this.devices = new Map(); // deviceId -> Device
    // Monotonic counter bumped on any mutation that can change roster output
    // (device add/update/remove, inactive-state transitions). Read by
    // ParticipantRoster's roster cache to know when a rebuild is required.
    // See ops:docs/superpowers/specs/2026-07-17-fitness-context-rearchitecture.md (Stage 1).
    this.mutationVersion = 0;
    // Wall-clock of the last packet from ANY device — the pipeline's liveness
    // signal. While it advances, one device's silence is that device (the
    // rider stopped). When it stops advancing, nothing is being delivered
    // (__backend/socket stalled) and per-device staleness is meaningless.
    // See ops:docs/_wip/bugs/2026-09-02-fitness-rpm-false-zeros-pause-video-during-cycle-challenge.md
    this.lastPacketAt = 0;
    this._transportStalledSince = null;
    // A reading that jumps >= 25 bpm inside 2s is held until the next one
    // decides it (hrPlausibility.createHrSlewGate). Ops: 2026-10-23 single
    // 204 bpm packets became Fire ceremonies.
    this._hrSlewGate = createHrSlewGate();
  }

  updateDevice(deviceId, profile, rawData) {
    // Use device ID directly - no transformation
    const id = deviceId ? String(deviceId) : null;
    if (!id) return null;

    this.lastPacketAt = Date.now();

    // Normalize raw ANT+ data
    const normalized = {
      id,
      profile,
      lastSeen: Date.now(),
      connectionState: 'connected'
    };

    // Authoritative ANT+ profile is the primary type signal (SSoT). A strap
    // broadcasting the HR profile is a heart-rate device even when the current
    // reading is null (backend stripped an out-of-range 0 bpm). Data-field
    // inference below only refines the type when the profile is unknown/absent.
    const profileType = PROFILE_TYPE_MAP[profile] || null;
    if (profileType) normalized.type = profileType;

    // Map ANT+ fields to normalized fields
    if (rawData) {
      if (Number.isFinite(rawData.ComputedHeartRate)) {
        normalized.heartRate = rawData.ComputedHeartRate;
        normalized.type = normalized.type || 'heart_rate';
      }
    }
    // Slew gate: a held reading reaches nothing — not the device, the user,
    // the zone store or TreasureBox. The packet is not a "no reading" either;
    // the device keeps its last accepted value. Logged unthrottled with the
    // raw packet fields, because a spike between once-a-second log lines is
    // what made the 2026-10-22 ceremony unprovable.
    let hrHeld = false;
    if (Number.isFinite(normalized.heartRate) && normalized.heartRate > 0) {
      const slew = this._hrSlewGate.evaluate(id, normalized.heartRate, Date.now());
      const detail = {
        deviceId: id, hr: slew.hr, heldHr: slew.heldHr, heldAgeMs: slew.heldAgeMs,
        previousHr: slew.previousHr, previousAgeMs: slew.previousAgeMs,
        raw: rawHrFields(rawData)
      };
      if (slew.verdict === 'suspect') {
        hrHeld = true;
        delete normalized.heartRate;
        getLogger().warn('fitness.hr.spike_held', { ...detail, replacedHr: slew.replacedHr ?? null });
      } else if (slew.verdict === 'confirmed') {
        getLogger().info('fitness.hr.spike_confirmed', detail);
      } else if (slew.verdict === 'rejected') {
        getLogger().warn('fitness.hr.spike_rejected', detail);
      }
    }
    // A heart-rate packet with no reading (null, missing, out of range) says
    // the strap has nothing — carry that as an explicit null so the device's
    // last value is cleared rather than held.
    const isHrPacket = normalized.type === 'heart_rate'
      || (!normalized.type && this.devices.get(id)?.type === 'heart_rate');
    if (isHrPacket && !hrHeld && !Number.isFinite(normalized.heartRate)) {
      normalized.heartRate = null;
      // No reading: the strap's last value is no longer a baseline to judge
      // the next one against (a reconnect is never held for being different).
      this._hrSlewGate.reset(id);
    }
    if (rawData) {
      if (Number.isFinite(rawData.CalculatedCadence)) {
        normalized.cadence = rawData.CalculatedCadence;
        normalized.type = normalized.type || 'cadence';
      }
      if (Number.isFinite(rawData.InstantaneousPower)) {
        normalized.power = rawData.InstantaneousPower;
        normalized.type = normalized.type || 'power';
      }
      if (Number.isFinite(rawData.CumulativeCadenceRevolutionCount)) {
        normalized.revolutionCount = rawData.CumulativeCadenceRevolutionCount;
      }
      if (Number.isFinite(rawData.BatteryLevel)) {
        normalized.batteryLevel = rawData.BatteryLevel;
      }
      // Add other mappings as needed
    }

    const device = this.registerDevice(normalized);
    // Read (and cleared) by FitnessSession: a held packet carries no reading
    // for the rider, so it must not be processed as one.
    if (device) device._hrHeld = hrHeld;
    return device;
  }

  registerDevice(data) {
    // Use device ID directly - no transformation
    const id = data.id || data.deviceId;
    const idStr = id ? String(id) : null;
    if (!idStr) return null;

    let device = this.devices.get(idStr);
    let isNew = false;
    if (!device) {
      device = new Device({ ...data, id: idStr });
      this.devices.set(idStr, device);
      isNew = true; // 5A: Flag for newly registered devices
    } else {
      device.update(data);
    }
    // Any register/update can change roster output (new device, HR/active
    // state, inactiveSince clear) — invalidate the roster cache.
    this.mutationVersion++;
    // 5A: Attach isNew flag to device object for caller to check
    device._isNew = isNew;
    return device;
  }

  removeDevice(deviceId) {
    // Use device ID directly
    const id = deviceId ? String(deviceId) : null;
    if (!id) return false;
    this._hrSlewGate.reset(id);
    const deleted = this.devices.delete(id);
    if (deleted) this.mutationVersion++;
    return deleted;
  }

  getDevice(id) {
    // Direct lookup - no transformation
    return id ? this.devices.get(String(id)) : null;
  }

  /**
   * True when no device at all has delivered a packet for longer than
   * `stallMs` — the sensor pipeline is starved, not any one sensor. Never
   * true before the first packet.
   */
  isTransportStalled(stallMs, now = Date.now()) {
    if (!this.lastPacketAt) return false;
    return (now - this.lastPacketAt) > stallMs;
  }

  getAllDevices() {
    return Array.from(this.devices.values());
  }

  assignDeviceToUser(deviceId, userId) {
    const device = this.getDevice(deviceId);
    if (device) {
      // Unassign from other users if needed (optional policy)
      // For now, just set the user
      device.assignedUser = userId;
      return true;
    }
    return false;
  }

  unassignDevice(deviceId) {
    const device = this.getDevice(deviceId);
    if (device) {
      device.assignedUser = null;
      return true;
    }
    return false;
  }

  getDevicesForUser(userId) {
    return this.getAllDevices().filter(d => d.assignedUser === userId);
  }

  pruneStaleDevices(config = {}) {
    const now = Date.now();
    const staleIds = [];
    let mutated = false;

    // Handle legacy signature (timeoutMs) or new config object
    const timeouts = typeof config === 'number' 
      ? { inactive: config, remove: config * 3, rpmZero: 1200, transportStallMs: 1200, hrStaleMs: DEFAULT_HR_STALE_MS }
      : {
          inactive: config.inactive || 60000,
          remove: config.remove || 180000,
          rpmZero: config.rpmZero || 1200,
          // MUST match rpmZero above: if the stall gate lags the zero gate, a
          // prune tick landing between them zeroes the meter and the hold branch
          // then preserves that zero for the rest of the stall.
          transportStallMs: config.transportStallMs || 1200,
          hrStaleMs: config.hrStaleMs || DEFAULT_HR_STALE_MS
        };

    // Pipeline liveness gate. If NO device has delivered recently the link is
    // stalled, and "this cadence device is stale" says nothing about the rider
    // — every device would read stale at once. Hold the last values; a starved
    // pipeline must never render as 0 RPM. Logged on the edges so a stall is
    // visible in the log store instead of reconstructed from two sources.
    const transportStalled = this.isTransportStalled(timeouts.transportStallMs, now);
    if (transportStalled && this._transportStalledSince == null) {
      this._transportStalledSince = now;
      getLogger().warn('device-manager.transport_stalled', {
        sinceMs: now - this.lastPacketAt, deviceCount: this.devices.size
      });
    } else if (!transportStalled && this._transportStalledSince != null) {
      getLogger().info('device-manager.transport_resumed', { stalledMs: now - this._transportStalledSince });
      this._transportStalledSince = null;
    }

    for (const [id, device] of this.devices) {
      if (device.transportStalled !== transportStalled) {
        device.transportStalled = transportStalled;
        mutated = true;
      }
      // Determine effective last activity time
      // For cadence devices, we use lastSignificantActivity to handle 0 RPM coasting
      // For others, we use lastSeen (which updates on every packet)
      const isCadence = device.type === 'cadence' || (device.cadence !== null && device.type !== 'heart_rate');
      
      // Use lastSignificantActivity for cadence devices so they timeout when stopped (even if connected)
      // Use lastSeen for HR/others so they only timeout when disconnected
      const effectiveLastActivity = isCadence ? (device.lastSignificantActivity || device.lastSeen) : device.lastSeen;
      
      const timeSinceActivity = now - effectiveLastActivity;

      // 0. Check for RPM Zeroing (stale data while connected)
      // If we haven't had significant activity (pedaling) for a while, reset display values to 0
      const timeSinceSignificant = now - (device.lastSignificantActivity || device.lastSeen);
      if (isCadence && !transportStalled && timeSinceSignificant > timeouts.rpmZero) {
        if (device.cadence > 0 || device.power > 0 || device.speed > 0) {
          device.resetMetrics();
          mutated = true;
        }
      }

      // 0b. HR liveness: a strap that keeps sending packets but no reading
      // must not keep its last reading. Held while the whole pipeline is
      // stalled — then nobody's silence says anything about their strap.
      if (device.type === 'heart_rate' && device.heartRate != null && !transportStalled) {
        const lastReadingAt = Number.isFinite(device.lastHeartRateAt) ? device.lastHeartRateAt : device.lastSeen;
        if (now - lastReadingAt > timeouts.hrStaleMs) {
          device.heartRate = null;
          mutated = true;
        }
      }

      // 1. Check for Inactivity (Connection Loss OR Stopped Pedaling)
      // Deliberately NOT gated on transportStalled (unlike rpmZero/hrStale):
      // a lone rider's strap dying IS a pipeline stall — "no packets from any
      // device" cannot tell a link blip from the last strap going silent — and
      // that strap must go inactive at the timeout with no held reading
      // (DeviceManager.hrLiveness / FitnessSession.hrReadingLoss tests).
      if (timeSinceActivity > timeouts.inactive) {
        if (device.heartRate != null) {
          // An inactive device has no reading — never a held one.
          device.heartRate = null;
          mutated = true;
        }
        if (!device.inactiveSince) {
          device.inactiveSince = now;
          device.removalAt = now + (timeouts.remove - timeouts.inactive);
          mutated = true; // active → inactive transition changes roster output
        }
        
        // 2. Calculate Countdown
        if (device.removalAt) {
          const totalGracePeriod = timeouts.remove - timeouts.inactive;
          const remaining = device.removalAt - now;
          device.removalCountdown = Math.max(0, Math.min(1, remaining / totalGracePeriod));
        }
        
        // 3. Check for Removal
        if (now > device.removalAt) {
          staleIds.push(id);
        }
      } else {
        // Device is active or re-connected
        if (device.inactiveSince) {
          device.inactiveSince = null;
          device.removalAt = null;
          device.removalCountdown = null;
          mutated = true; // inactive → active transition changes roster output
        }
      }
    }

    staleIds.forEach(id => this.devices.delete(id));
    if (mutated || staleIds.length > 0) this.mutationVersion++;
    return staleIds;
  }
  
  serialize() {
    return this.getAllDevices().map(d => d.serialize());
  }
  
  hydrate(data) {
      if (Array.isArray(data)) {
          data.forEach(d => this.registerDevice(d));
      }
  }
}
