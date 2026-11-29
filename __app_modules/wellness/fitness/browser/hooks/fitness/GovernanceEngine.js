const normalizeLabel = (value) => {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
};

import getLogger from "../../../../../../frontend/src/lib/logging/Logger.js";
import { CadenceFilter } from "./CadenceFilter.js";
import { resolveCycleAudioCue } from "./challengeAudioCues.js";
import { hasGovernedLabel } from "./governedContent.js";
import { classifySupervision } from "../../../shared/supervision.mjs";
import { GovernanceTypeRegistry } from "./GovernanceTypeRegistry.js";

const normalizeLabelList = (labels) => {
  if (!Array.isArray(labels)) return [];
  return labels
    .map(normalizeLabel)
    .filter(Boolean);
};

const normalizeZoneId = (value) => {
  if (!value) return null;
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
};

// Unattended: every eligible child must reach the startup zone once within this
// window of joining (or of the video opening, for children already present).
const CHILD_START_WINDOW_MS = 120_000;
// A supervisor confirmed on their own strap stays "present" this long after
// their last live reading, so a flickering strap or watch (a wrist sensor in
// the garage drops for 5-12s every minute or so) does not flip the video into
// the kids-alone start gate. Overridable: unattended_policy.supervisor_hold_seconds.
const SUPERVISOR_HOLD_MS = 120_000;

const normalizeName = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');

// Supported governance audio-cue triggers (see _normalizeAudioCues).
// Edge triggers fire once on a transition; only `challenge_remaining` uses a
// `threshold_seconds` window.
const SUPPORTED_AUDIO_CUE_TRIGGERS = new Set([
  'challenge_start',      // a challenge appears
  'challenge_remaining',  // challenge timer within threshold_seconds of expiring
  'challenge_complete',   // challenge satisfied
  'governance_warning',   // grace phase begins (screen blurs + health bar)
  'cycle_start',          // cycle challenge appears
  'cycle_end',            // cycle challenge completed
  'cycle_fail',           // cycle challenge locked/failed
  'cycle_hurry'           // rider below red zone, health dropping
]);

// Cycle challenge "health" pool: depletes while RPM is below loRpm, regenerates
// while in the green zone (>= hiRpm). At zero the video pauses until the rider
// is back in green. Replaces the old 3-second danger grace.
// Terminal cycle statuses observable on activeChallenge.status. 'abandoned'
// and 'cancelled' are never observable there: abandon records history and nulls
// the challenge, and sensor-offline sets 'cancelled' then nulls it in the same
// synchronous block.
const CYCLE_TERMINAL_STATUSES = ['success', 'failed'];
const CYCLE_HEALTH_MAX_MS = 3000;
const CYCLE_SUCCESS_PUBLISH_MS = 600;
const CYCLE_SENSOR_FRESHNESS_MS = 2000;
const CYCLE_SENSOR_RECOVERY_MS = 10000;
// Never-started failure: once a cycle has been stuck in the init lock (rider at
// 0 rpm, never reaching init.min_rpm) for at least this long, fail it so it is
// recorded and the engine moves on instead of sitting locked forever. Floored
// so a tiny init window can't cause an instant fail.
const CYCLE_INIT_FAIL_GRACE_MS = 15000;
const CYCLE_HEALTH_DEPLETE_RATE = 1;    // ms health lost per ms below loRpm
const CYCLE_HEALTH_REGEN_RATE = 1.5;    // ms health gained per ms in green

// Cycle challenge config helpers (Task 5) ----------------------------------------
// normalizeCycleRange: scalar N -> [N, N], array [a, b] -> [min(a,b), max(a,b)] (finite only), else defaultRange.
const normalizeCycleRange = (value, defaultRange) => {
  if (Array.isArray(value) && value.length >= 2) {
    const a = Number(value[0]);
    const b = Number(value[1]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      return [Math.min(a, b), Math.max(a, b)];
    }
  }
  if (Number.isFinite(Number(value))) {
    const n = Number(value);
    return [n, n];
  }
  return [defaultRange[0], defaultRange[1]];
};

// parseCycleExplicitPhases: snake_case array -> camelCase array; null if not array/empty.
// Drops phases where any numeric field is NaN/non-finite (e.g., `{}` or `{ hi_rpm: 'garbage' }`).
const parseCycleExplicitPhases = (arr) => {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const mapped = arr
    .map((phase) => {
      if (!phase || typeof phase !== 'object') return null;
      return {
        hiRpm: Number(phase.hi_rpm ?? phase.hiRpm),
        loRpm: Number(phase.lo_rpm ?? phase.loRpm),
        rampSeconds: Number(phase.ramp_seconds ?? phase.rampSeconds),
        maintainSeconds: Number(phase.maintain_seconds ?? phase.maintainSeconds)
      };
    })
    .filter(Boolean)
    .filter((p) =>
      Number.isFinite(p.hiRpm)
      && Number.isFinite(p.loRpm)
      && Number.isFinite(p.rampSeconds)
      && Number.isFinite(p.maintainSeconds)
    );
  return mapped.length ? mapped : null;
};

const scoreRequirement = (req, { zoneRankMap } = {}) => {
  const rankMap = zoneRankMap || {};
  const zoneId = normalizeZoneId(req?.zone || req?.zoneLabel);
  const zoneRank = zoneId != null && Number.isFinite(rankMap[zoneId]) ? rankMap[zoneId] : null;
  const targetHeartRate = Number.isFinite(req?.targetHeartRate)
    ? req.targetHeartRate
    : (Number.isFinite(req?.threshold) ? req.threshold : null);
  return {
    zoneRank,
    targetHeartRate
  };
};

export const RequirementSeverity = {
  UNKNOWN: -1
};

// Returns 1 if a is stricter than b, -1 if looser, 0 if equivalent
export const compareSeverity = (a, b, options = {}) => {
  const aScore = scoreRequirement(a, options);
  const bScore = scoreRequirement(b, options);

  if (aScore.zoneRank != null || bScore.zoneRank != null) {
    if (aScore.zoneRank == null) return -1;
    if (bScore.zoneRank == null) return 1;
    if (aScore.zoneRank === bScore.zoneRank) return 0;
    return aScore.zoneRank > bScore.zoneRank ? 1 : -1;
  }

  if (aScore.targetHeartRate != null || bScore.targetHeartRate != null) {
    if (aScore.targetHeartRate == null) return -1;
    if (bScore.targetHeartRate == null) return 1;
    if (aScore.targetHeartRate === bScore.targetHeartRate) return 0;
    return aScore.targetHeartRate > bScore.targetHeartRate ? 1 : -1;
  }

  return 0;
};

const buildRequirementKey = (req) => {
  if (req?.type === 'activity_rate') {
    return `activity_rate|${req.equipment || ''}|${req.metric || ''}|${req.requiredCount || ''}`;
  }
  const zoneId = normalizeZoneId(req?.zone || req?.zoneLabel) || 'zone';
  const selection = req?.selectionLabel || '';
  const rule = req?.ruleLabel || req?.rule || '';
  const requiredCount = Number.isFinite(req?.requiredCount) ? req.requiredCount : '';
  return `${zoneId}|${selection}|${rule}|${requiredCount}`;
};

export const normalizeRequirements = (rawReqs, comparator = compareSeverity, options = {}) => {
  const list = Array.isArray(rawReqs) ? rawReqs.filter(Boolean) : [];
  const perParticipant = new Map();
  const noParticipantReqs = []; // Requirements without specific missing users (e.g. pre-populated)

  list.forEach((req, index) => {
    const missing = Array.isArray(req?.missingUsers) ? req.missingUsers.filter(Boolean) : [];
    if (!missing.length) {
      // Pass through requirements with no missingUsers (governance pending/pre-populated state)
      noParticipantReqs.push(req);
      return;
    }

    missing.forEach((name) => {
      const key = normalizeName(name);
      if (!key) return;
      const existing = perParticipant.get(key);
      const incoming = {
        req,
        participantName: name,
        updatedAt: Number.isFinite(req?.updatedAt) ? req.updatedAt : null,
        index
      };
      if (!existing) {
        perParticipant.set(key, incoming);
        return;
      }
      const cmp = comparator(req, existing.req, options);
      if (cmp > 0) {
        perParticipant.set(key, incoming);
        return;
      }
      if (cmp === 0) {
        const hasIncomingUpdated = Number.isFinite(incoming.updatedAt);
        const hasExistingUpdated = Number.isFinite(existing.updatedAt);
        if (hasIncomingUpdated && hasExistingUpdated) {
          if (incoming.updatedAt > existing.updatedAt) {
            perParticipant.set(key, incoming);
            return;
          }
        } else if (hasIncomingUpdated && !hasExistingUpdated) {
          perParticipant.set(key, incoming);
          return;
        } else if (!hasIncomingUpdated && !hasExistingUpdated && incoming.index > existing.index) {
          perParticipant.set(key, incoming);
        }
      }
    });
  });

  const grouped = new Map();
  perParticipant.forEach(({ req, participantName }) => {
    const key = buildRequirementKey(req);
    const existing = grouped.get(key);
    const missingUsers = participantName ? [participantName] : [];
    if (existing) {
      const mergedMissing = Array.isArray(existing.missingUsers) ? existing.missingUsers : [];
      if (participantName && !mergedMissing.includes(participantName)) {
        mergedMissing.push(participantName);
      }
      grouped.set(key, { ...existing, missingUsers: mergedMissing });
    } else {
      const base = { ...req, missingUsers };
      grouped.set(key, base);
    }
  });

  // Equipment-wide requirements have no missing participant IDs and must remain
  // visible alongside participant-specific zone rows.
  if (noParticipantReqs.length > 0) {
    noParticipantReqs.forEach((req) => {
      const key = buildRequirementKey(req);
      if (!grouped.has(key)) {
        grouped.set(key, { ...req });
      }
    });
  }

  return Array.from(grouped.values());
};

/**
 * How long a configured requirement may produce no summary before it is called
 * inert. Long enough that ordinary start-up — waiting for participants, for a
 * first cadence reading — never trips it; short enough to land in the log while
 * the session it describes is still running.
 */
const INERT_REQUIREMENT_GRACE_MS = 60_000;

export class GovernanceEngine {
  constructor(session = null, options = {}) {
    // Injectable clock and RNG for deterministic testing.
    // Defaults preserve existing behavior (Date.now / Math.random).
    this._now = typeof options.now === 'function' ? options.now : () => Date.now();
    this._random = typeof options.random === 'function' ? options.random : () => Math.random();

    this.session = session;  // Reference to FitnessSession for direct roster access
    this.challengeTypes = new GovernanceTypeRegistry('challenge');
    this.requirementTypes = new GovernanceTypeRegistry('requirement');
    this._registerGovernanceTypes();
    this.config = {};
    this.policies = [];
    this.media = null;
    // True while an ungoverned takeover (e.g. the CycleGame race) owns the
    // screen. A suspended engine goes idle every evaluate() WITHOUT dropping
    // this.media, so governance resumes cleanly when the takeover unmounts.
    this._suspended = false;
    // Kiosk-bound: governance only locks content on the garage fitness kiosk.
    // Defaults ON (so unit tests and the engine-in-isolation still govern); the
    // app flips it off in dev/test via setGovernanceEnabled() (wired from the
    // session's kiosk mode). See frontend/src/lib/kioskEnv.js.
    this._governanceEnabled = true;
    this.phase = 'pending'; // pending, unlocked, warning, locked
    this.pulse = 0;
    this._zoneChangeDebounceTimer = null;

    this.meta = {
      satisfiedOnce: false,
      deadline: null,
      gracePeriodTotal: null
    };

    this.challengeState = {
      activePolicyId: null,
      activePolicyName: null,
      selectionCursor: {},
      activeChallenge: null,
      nextChallengeAt: null,
      nextChallengeRemainingMs: null,
      nextChallenge: null,
      videoLocked: false,
      forceStartRequest: null,
      selectionRandomBag: {},
      challengeHistory: []
    };

    // Per-user cooldown map for cycle challenges. Keys are user IDs; values are
    // expiry timestamps (ms). A user is ineligible to be picked as rider until
    // their stored expiry has passed. Populated on challenge completion/failure.
    this._cycleCooldowns = {};

    this.requirementSummary = {
      policyId: null,
      targetUserCount: null,
      requirements: [],
      activeCount: 0
    };

    this.timers = {
      governance: null,
      challenge: null,
      activity: null,
    };

    this.callbacks = {
      onPhaseChange: null,
      onPulse: null,
      onStateChange: null
    };

    this._governedLabelSet = new Set();
    this._latestInputs = {
      activeParticipants: [],
      userZoneMap: {},
      zoneRankMap: {},
      zoneInfoMap: {},
      totalCount: 0,
      equipmentCadenceMap: {},
      equipmentRiderMap: {},
      activityMetricMap: {},
      guestIds: []
    };
    this._lastEvaluationTs = null;

    // Production logging: track zone changes and warning duration
    this._previousUserZoneMap = {};
    this._warningStartTime = null;
    this._lockStartTime = null;
    this._warningCooldownUntil = null;
    this._cooldownSuppressionLogged = false;

    // Expose governance state globally for cross-component correlation
    this._updateGlobalState();

    // Timer pause state for playback stall coordination
    this._timersPaused = false;
    this._timerPauseReasons = new Set();
    this._pausedAt = null;
    this._remainingMs = null;

    // Debounce flag for _invalidateStateCache microtask batching
    this._stateChangePending = false;

    this._lastCycleSig = null;

    // Config-driven governance audio-duck cues (parsed in configure()).
    this._audioCues = [];

    // Per-equipment cadence filters and freshness watermarks. Filters are
    // created lazily by _filteredCadenceFor(); the watermark map ensures we
    // only treat a cadence-map entry as fresh when its `ts` strictly advances.
    this._cadenceFilters = new Map();      // equipmentId → CadenceFilter
    this._lastSeenCadenceTs = new Map();   // equipmentId → last ts we treated as fresh
    this._activeRequirementIds = new Set();
    // cadence_floor latches: requirementId → { riderId, armedMs, armed, lastTs, zeroSince }
    this._cadenceFloorState = new Map();
    // Per-media latch for the no-parent startup gate. It deliberately does not
    // reuse meta.satisfiedOnce: that flag belongs to the ordinary base
    // requirement and may be set by a much lower zone.
    this._unattendedPolicyState = { mediaId: null, active: false, startupSatisfied: false };
  }

  _registerGovernanceTypes() {
    this.challengeTypes
      .register('zone', {
        isEligible: (_selection, ctx) => ({
          eligible: Array.isArray(ctx.activeParticipants) && ctx.activeParticipants.length > 0,
          reason: Array.isArray(ctx.activeParticipants) && ctx.activeParticipants.length > 0 ? null : 'no_participants',
        }),
        evaluate: (challenge, ctx) => this.evaluateChallengeZone(
          challenge, ctx.activeParticipants, ctx.userZoneMap, ctx.totalCount
        ),
      })
      .register('vibration', {
        isEligible: (selection) => {
          const eligible = Boolean(this.session?.getVibrationTracker?.(selection.vibration));
          return { eligible, reason: eligible ? null : 'sensor_unavailable' };
        },
        evaluate: (challenge, ctx) => {
          const satisfied = this._evaluateVibrationChallenge(challenge);
          const tracker = this.session?.getVibrationTracker?.(challenge.vibration);
          const snap = tracker?.snapshot || {};
          return {
            satisfied,
            metUsers: satisfied ? ctx.activeParticipants : [],
            missingUsers: [],
            actualCount: satisfied ? 1 : 0,
            requiredCount: 1,
            zoneLabel: challenge.selectionLabel || challenge.vibration,
            vibrationSnapshot: snap,
          };
        },
      })
      .register('step', {
        isEligible: (selection, ctx) => {
          const snap = ctx.activityMetricMap?.[selection.equipment];
          if (!snap?.online) return { eligible: false, reason: 'sensor_offline' };
          if (selection.requiresActive !== false && !snap.active) return { eligible: false, reason: 'mat_inactive' };
          return { eligible: true, reason: null };
        },
        evaluate: (challenge, ctx) => {
          const snap = ctx.activityMetricMap?.[challenge.equipment] || null;
          const total = challenge.metric === 'stomps' ? snap?.sessionStomps : snap?.sessionSteps;
          const actualCount = Math.max(0, (Number(total) || 0) - (Number(challenge.startCount) || 0));
          const assignedUserId = ctx.equipmentRiderMap?.[challenge.equipment] || null;
          return {
            satisfied: actualCount >= challenge.target,
            actualCount,
            requiredCount: challenge.target,
            metUsers: actualCount >= challenge.target && assignedUserId ? [assignedUserId] : [],
            missingUsers: [],
            assignedUserId,
            online: Boolean(snap?.online),
            active: Boolean(snap?.active),
            stepsPerMinute: Number(snap?.stepsPerMinute) || 0,
            zoneLabel: challenge.metric === 'stomps' ? 'Stomps' : 'Steps',
          };
        },
      })
      .register('cycle', {
        managed: true,
        isEligible: (selection, ctx) => {
          if (!this._hasAvailableCycleCadence(selection.equipment, this._now())) {
            return { eligible: false, reason: 'sensor_unavailable' };
          }
          const participants = new Set(ctx.activeParticipants || []);
          const claimed = ctx.equipmentRiderMap?.[selection.equipment] || null;
          const eligibleUsers = this._getEligibleUsers(selection.equipment);
          const eligible = Boolean((claimed && participants.has(claimed))
            || eligibleUsers.some((userId) => participants.has(userId)));
          return { eligible, reason: eligible ? null : 'no_eligible_active_rider' };
        },
        start: (selection, context) => this._startCycleChallenge(selection, context),
      });

    this.requirementTypes
      .register('zone', {})
      .register('activity_rate', {
        evaluate: (requirement, ctx) => this._evaluateActivityRateRequirement(requirement, ctx),
      })
      .register('cadence_floor', {
        evaluate: (requirement, ctx) => this._evaluateCadenceFloorRequirement(requirement, ctx),
      });
  }

  /**
   * Get zone info with normalized key lookup
   * @param {string} zoneId - Raw zone ID (will be normalized)
   * @returns {Object|null} Zone info object or null
   */
  _getZoneInfo(zoneId) {
    if (!zoneId) return null;
    const normalized = normalizeZoneId(zoneId);
    return this._latestInputs?.zoneInfoMap?.[normalized] || null;
  }

  /**
   * Get zone rank with normalized key lookup
   * @param {string} zoneId - Raw zone ID (will be normalized)
   * @returns {number|null} Zone rank or null
   */
  _getZoneRank(zoneId) {
    if (!zoneId) return null;
    const normalized = normalizeZoneId(zoneId);
    const rank = this._latestInputs?.zoneRankMap?.[normalized];
    return Number.isFinite(rank) ? rank : null;
  }

  /**
   * Get eligible users (whitelist) for a piece of equipment from the session catalog.
   * Used to determine which participants are allowed to ride a given cycle.
   * @param {string} equipmentId - Equipment identifier (e.g. 'bike_b')
   * @returns {string[]} Copy of the eligible_users array, or [] if not found/no list
   */
  _getEligibleUsers(equipmentId) {
    if (!equipmentId) return [];
    const catalog = this.session?._deviceRouter?.getEquipmentCatalog?.() || [];
    const entry = catalog.find(e => e.id === equipmentId);
    const base = (entry && Array.isArray(entry.eligible_users)) ? [...entry.eligible_users] : [];
    // A physical claim grants eligibility for that equipment (authoritative selector).
    const claimed = this._latestInputs?.equipmentRiderMap?.[equipmentId];
    if (claimed && !base.includes(claimed)) base.push(claimed);
    const guests = new Set(this._latestInputs?.guestIds || []);
    return base.filter(id => !guests.has(id));
  }

  /**
   * True when `zone` ranks strictly above every zone the active policy's
   * baseline requires. A challenge at or below the baseline is no challenge.
   * With no active policy (or no zone baseline) every zone qualifies.
   */
  _isAboveBaselineZone(zone) {
    const policy = this._activePolicy || this._chooseActivePolicy?.(0) || null;
    if (!policy) return true;
    const baselineZones = new Set(Object.keys(policy.baseRequirement || {}).map(normalizeZoneId));
    (policy.requirements || []).forEach((req) => {
      if (req && req.type === 'zone' && req.zone) baselineZones.add(normalizeZoneId(req.zone));
    });
    const rankMap = this._latestInputs?.zoneRankMap || {};
    const fallbackOrder = ['cool', 'active', 'warm', 'hot', 'fire'];
    const rankOf = (z) => {
      const id = normalizeZoneId(z);
      if (Number.isFinite(rankMap[id])) return rankMap[id];
      const idx = fallbackOrder.indexOf(id);
      return idx >= 0 ? idx : null;
    };
    const candidateRank = rankOf(zone);
    if (candidateRank == null) return true;
    let floor = -Infinity;
    baselineZones.forEach((z) => {
      const r = rankOf(z);
      if (r != null && r > floor) floor = r;
    });
    return candidateRank > floor;
  }

  /**
   * Check if a challenge zone is achievable given current participant HR.
   * Used to prevent starting structurally impossible challenges.
   * @param {string} targetZone - Zone the challenge requires
   * @param {string|number} rule - 'all', 'majority', 'any', or a number
   * @param {string[]} activeParticipants - Participant IDs
   * @returns {{feasible: boolean, reason?: string, suggestedZone?: string}}
   */
  _checkChallengeFeasibility(targetZone, rule, activeParticipants) {
    if (!targetZone) return { feasible: true };
    // No participants = challenge is meaningless (don't silently pass through)
    if (!activeParticipants?.length) {
      return { feasible: false, reason: 'No active participants to evaluate' };
    }

    const FEASIBILITY_MARGIN_BPM = 20;
    if (!this.session) return { feasible: true };

    let achievableCount = 0;
    let unresolvedCount = 0;
    for (const pid of activeParticipants) {
      // Use FitnessSession's canonical resolution interface (not direct ZoneProfileStore)
      const profile = this.session.getParticipantProfile?.(pid)
        ?? this.session.zoneProfileStore?.getProfile(pid)
        ?? null;
      if (!profile) {
        // Unresolved participant = NOT achievable (don't assume they can reach the zone)
        unresolvedCount++;
        continue;
      }
      const hr = profile.heartRate ?? 0;
      // Find the min threshold for the target zone from the profile's zone config
      const targetZoneConfig = (profile.zoneConfig || []).find(
        z => normalizeZoneId(z.id || z.name) === normalizeZoneId(targetZone)
      );
      const targetMin = targetZoneConfig?.min ?? null;
      if (targetMin == null) continue; // No zone config for this zone = can't determine, skip
      if ((targetMin - hr) <= FEASIBILITY_MARGIN_BPM) achievableCount++;
    }

    if (unresolvedCount > 0) {
      getLogger().warn('governance.feasibility.unresolved_participants', {
        targetZone, unresolvedCount, total: activeParticipants.length
      });
    }

    const requiredCount = this._normalizeRequiredCount(rule, activeParticipants.length, activeParticipants);
    if (achievableCount < requiredCount) {
      // Tightened gate (2026-05-16 audit): when 0 participants are within
      // FEASIBILITY_MARGIN_BPM of the original target, skip rather than downgrade.
      // The recursive downgrade otherwise turned "nobody close to hot" into a
      // surprise warm challenge the group then had to satisfy. Only downgrade
      // when at least one participant is within striking distance of the target.
      if (achievableCount === 0) {
        return {
          feasible: false,
          reason: `Only 0/${requiredCount} within ${FEASIBILITY_MARGIN_BPM} BPM of ${targetZone}`,
        };
      }
      // Try downgrading: hot → warm → active
      const zoneDowngrades = ['fire', 'hot', 'warm', 'active'];
      const targetIdx = zoneDowngrades.indexOf(normalizeZoneId(targetZone));
      if (targetIdx >= 0 && targetIdx < zoneDowngrades.length - 1) {
        const downgrade = zoneDowngrades[targetIdx + 1];
        // Never downgrade onto (or below) the policy's baseline zone. The
        // baseline already holds everyone there to keep the video playing, so
        // a "warm → active" downgrade completed in ~100ms and was recorded as
        // a won challenge (2026-10-09 Game Cycling and 15 sessions before it).
        if (!this._isAboveBaselineZone(downgrade)) {
          return { feasible: false, reason: `Only ${achievableCount}/${requiredCount} within ${FEASIBILITY_MARGIN_BPM} BPM of ${targetZone}; ${downgrade} is the baseline` };
        }
        const downResult = this._checkChallengeFeasibility(downgrade, rule, activeParticipants);
        if (downResult.feasible) {
          return { feasible: false, suggestedZone: downgrade, reason: `${targetZone} not achievable, downgraded to ${downgrade}` };
        }
      }
      return { feasible: false, reason: `Only ${achievableCount}/${requiredCount} within ${FEASIBILITY_MARGIN_BPM} BPM of ${targetZone}` };
    }
    return { feasible: true };
  }

  /**
   * Update global window state for cross-component logging correlation
   * Uses getters for warningDuration/lockDuration so they're calculated fresh when accessed
   */
  _updateGlobalState() {
    if (typeof window !== 'undefined') {
      const self = this;
      const active = this.challengeState?.activeChallenge || null;
      const isCycle = active?.type === 'cycle';
      window.__fitnessGovernance = {
        phase: this.phase,
        get warningDuration() {
          return self._warningStartTime ? self._now() - self._warningStartTime : 0;
        },
        get lockDuration() {
          return self._lockStartTime ? self._now() - self._lockStartTime : 0;
        },
        activeChallenge: active?.id || null,
        activeChallengeZone: active?.zone || null,
        videoLocked: (this.challengeState?.videoLocked || this._mediaIsGoverned())
          && this.phase !== 'unlocked' && this.phase !== 'warning',
        contentId: this.media?.id || null,
        satisfiedOnce: this.meta?.satisfiedOnce || false,
        userZoneMap: { ...(this._latestInputs?.userZoneMap || {}) },
        activeParticipants: [...(this._latestInputs?.activeParticipants || [])],
        zoneRankMap: { ...(this._latestInputs?.zoneRankMap || {}) },
        // Cycle-challenge state — null when no cycle challenge is active.
        // Consumers: sim-panel.html readCycleChallengeInfo(), CycleChallengeOverlay diagnostics.
        activeChallengeType: active?.type || null,
        activeChallengeEquipment: isCycle ? (active.equipment || null) : null,
        cycleState: isCycle ? (active.cycleState || null) : null,
        currentRpm: isCycle ? (active.currentRpm ?? null) : null,
        riderId: isCycle ? ((active.rider?.id ?? active.rider) || null) : null,
        currentPhaseIndex: isCycle ? (active.currentPhaseIndex ?? null) : null,
        totalPhases: isCycle ? (active.totalPhases ?? null) : null,
        phaseProgressPct: isCycle ? (active.phaseProgressPct ?? null) : null
      };
      // Bridge engine-tick cycle state changes to the sim popout via onCycleStateChange.
      const cycleSig = [
        active?.type === 'cycle' ? 'cycle' : 'none',
        active?.cycleState || null,
        active?.currentPhaseIndex ?? null,
        (active?.rider?.id ?? active?.rider) || null
      ].join('|');
      if (cycleSig !== this._lastCycleSig) {
        this._lastCycleSig = cycleSig;
        if (typeof this.onCycleStateChange === 'function') {
          try { this.onCycleStateChange(); } catch (_) {}
        }
      }
    }
  }

  /**
   * Detect and log zone changes for participants
   */
  _logZoneChanges(userZoneMap, _zoneInfoMap) {
    const logger = getLogger();
    this._now();
    for (const [userId, newZone] of Object.entries(userZoneMap)) {
      const prevZone = this._previousUserZoneMap[userId];
      if (prevZone !== newZone && prevZone !== undefined) {
        // Get roster entry for HR data
        const rosterEntry = this.session?.roster?.find(
          e => (e.id || e.profileId) === userId
        );
        const hr = Number.isFinite(rosterEntry?.heartRate) ? rosterEntry.heartRate : null;
        const hrPercent = Number.isFinite(rosterEntry?.hrPercent) ? rosterEntry.hrPercent : null;

        logger.sampled('governance.user_zone_change', {
          userId: userId,
          userName: rosterEntry?.name || rosterEntry?.displayName || userId,
          fromZone: prevZone || 'none',
          toZone: newZone || 'none',
          fromZoneLabel: this._getZoneInfo(prevZone)?.name || prevZone,
          toZoneLabel: this._getZoneInfo(newZone)?.name || newZone,
          hr,
          hrPercent,
          governancePhase: this.phase,
          contentId: this.media?.id
        }, { maxPerMinute: 30 });

        // Trigger reactive evaluation for faster zone change response
        this.notifyZoneChange(userId, { fromZone: prevZone, toZone: newZone });
      }
    }

    // Update previous map
    this._previousUserZoneMap = { ...userZoneMap };
  }

  /**
   * Filtered RPM read for the given equipment.
   *
   * Returns { rpm, flags } where flags include `stale` and `lostSignal`. The
   * filter still decays lost readings to zero for display. Active challenges
   * freeze effort evaluation while the separate availability gate recovers.
   *
   * **Freshness contract:** the cadence map entry may be re-read every engine
   * tick even when the sensor has gone silent (the upstream pipeline doesn't
   * clear it). We only count a sample as fresh when its `ts` is strictly
   * greater than the last `ts` we observed for this equipment. Without this
   * check, the filter's staleness clock would never advance and the held
   * value would persist indefinitely — which is the bug the user hit:
   * "RPM holds the most recent value much longer than it should."
   */
  _filteredCadenceFor(equipmentId, nowTs) {
    if (!equipmentId) return {
      rpm: 0,
      flags: { implausible: false, smoothed: false, stale: false, lostSignal: true }
    };
    let filter = this._cadenceFilters.get(equipmentId);
    if (!filter) {
      filter = new CadenceFilter();
      this._cadenceFilters.set(equipmentId, filter);
    }
    const cadenceEntry = this._latestInputs?.equipmentCadenceMap?.[equipmentId];
    if (cadenceEntry?.transportStalled) {
      // No device at all is delivering. Hold the filter's value and its clock;
      // do NOT run tick(), whose decay would turn a starved pipeline into a
      // "lost signal" 0 that the cycle SM reads as the rider stopping.
      return {
        rpm: filter.hold(nowTs),
        ts: nowTs,
        flags: { implausible: false, smoothed: false, stale: false, lostSignal: false, transportStalled: true }
      };
    }
    const entryTs = Number(cadenceEntry?.ts);
    const entryRpm = Number(cadenceEntry?.rpm);
    const lastSeen = this._lastSeenCadenceTs.get(equipmentId) ?? -Infinity;

    const isFresh =
      this._hasAvailableCycleCadence(equipmentId, nowTs) &&
      Number.isFinite(entryTs) &&
      entryTs > lastSeen &&
      Number.isFinite(entryRpm);

    if (isFresh) {
      this._lastSeenCadenceTs.set(equipmentId, entryTs);
      return filter.update({ rpm: entryRpm, ts: entryTs });
    }
    // No fresh sample this tick — let the filter advance its staleness clock.
    return filter.tick(nowTs);
  }

  _buildChallengeSnapshot(now) {
    // I-4: anchor `now` on the engine's injectable clock so the debounce math
    // below (which reads `_pendingSince` written by `_startCycleChallenge`
    // using `this._now()`) is guaranteed to use a consistent time source.
    // Current callers pass `this._now()` already; this is defensive against
    // future code paths that might pass a different value.
    now = this._now();
    const state = this.challengeState || {};
    const activeChallenge = state.activeChallenge;
    if (!activeChallenge) return null;

    // Cycle challenge branch: emit cycle-shaped snapshot with rider, phases,
    // ramp/init/phase progress, dim factor, boost info, and swap eligibility.
    if (activeChallenge.type === 'cycle') {
      const phase = activeChallenge.generatedPhases?.[activeChallenge.currentPhaseIndex] || null;
      const filtered = this._filteredCadenceFor(activeChallenge.equipment, this._now());
      const currentRpm = filtered.rpm;
      const cadenceFlags = filtered.flags;

      // Dim factor only applies during maintain when RPM is in [lo, hi) band
      let dimFactor = 0;
      if (activeChallenge.cycleState === 'maintain' && phase
          && currentRpm >= phase.loRpm && currentRpm < phase.hiRpm) {
        dimFactor = (phase.hiRpm - currentRpm) / (phase.hiRpm - phase.loRpm);
      }

      // Reuse the boost helper for consistent behaviour with _evaluateCycleChallenge
      const { multiplier, contributors, contributions } = this._computeBoostMultiplier(activeChallenge, {
        activeParticipants: this._latestInputs?.activeParticipants || [],
        userZoneMap: this._latestInputs?.userZoneMap || {}
      });

      // Swap is allowed only during init or the very first ramp (phase 0)
      const swapAllowed = this._isCycleSwapAllowed(activeChallenge);

      // Eligible swap targets = equipment whitelist minus current rider minus
      // users still on cooldown
      const swapEligibleUsers = this._getEligibleUsers(activeChallenge.equipment)
        .filter((uid) => {
          if (uid === activeChallenge.rider) return false;
          const until = this._cycleCooldowns?.[uid];
          return !until || until <= now;
        });

      const riderName = this.session?.getParticipantProfile?.(activeChallenge.rider)?.name
        || activeChallenge.rider;

      const phases = Array.isArray(activeChallenge.generatedPhases)
        ? activeChallenge.generatedPhases
        : [];
      const allPhasesProgress = phases.map((p, i) => {
        if (i < activeChallenge.currentPhaseIndex) return 1.0;
        if (i > activeChallenge.currentPhaseIndex) return 0.0;
        const total = (p?.maintainSeconds || 0) * 1000;
        if (!total) return 0;
        return Math.min(1.0, (activeChallenge.phaseProgressMs || 0) / total);
      });

      const phaseProgressPct = phase && phase.maintainSeconds
        ? Math.min(1.0, (activeChallenge.phaseProgressMs || 0) / (phase.maintainSeconds * 1000))
        : 0;

      const rampTotalMs = phase ? (phase.rampSeconds || 0) * 1000 : 0;
      const rampRemainingMs = phase
        ? Math.max(0, rampTotalMs - (activeChallenge.rampElapsedMs || 0))
        : 0;

      const initTotalMs = activeChallenge.initTotalMs || 0;
      const initRemainingMs = Math.max(0, initTotalMs - (activeChallenge.initElapsedMs || 0));

      // Edge-triggered audio cue emission. We track the last-seen (cycleState,
      // status, currentPhaseIndex) on the active challenge itself — since each
      // challenge gets a fresh object, a new challenge will naturally emit
      // cycle_challenge_init on its first snapshot.
      //
      // Priority (highest first): success > locked > phase_complete. The init
      // cue is only emitted on the first snapshot we ever see of the challenge.
      let cycleAudioCue = null;
      const priorState = activeChallenge._lastAudioCueState;
      const priorPhase = activeChallenge._lastAudioCuePhase;
      const priorStatus = activeChallenge._lastAudioCueStatus;

      if (priorState === undefined) {
        // First snapshot of this challenge
        cycleAudioCue = 'cycle_challenge_init';
      } else if (activeChallenge.status === 'success' && priorStatus !== 'success') {
        cycleAudioCue = 'cycle_success';
      } else if (activeChallenge.cycleState === 'locked' && priorState !== 'locked') {
        cycleAudioCue = 'cycle_locked';
      } else if (priorPhase !== undefined && activeChallenge.currentPhaseIndex > priorPhase) {
        cycleAudioCue = 'cycle_phase_complete';
      }

      // Update trackers for next snapshot
      activeChallenge._lastAudioCueState = activeChallenge.cycleState;
      activeChallenge._lastAudioCuePhase = activeChallenge.currentPhaseIndex;
      activeChallenge._lastAudioCueStatus = activeChallenge.status;

      if (cycleAudioCue) {
        getLogger().debug('governance.cycle.audio_cue_emitted', {
          challengeId: activeChallenge.id,
          cue: cycleAudioCue,
          cycleState: activeChallenge.cycleState,
          status: activeChallenge.status,
          currentPhaseIndex: activeChallenge.currentPhaseIndex
        });
      }

      // Task 6: 500 ms transition debounce on the *published* cycleState.
      //
      // The internal `activeChallenge.cycleState` continues to track ground
      // truth (so init/ramp timers and phase progress accumulate correctly),
      // but the snapshot exposes a delayed copy that only updates after the
      // internal state has been stable for ≥STATE_DEBOUNCE_MS. This kills
      // sub-500 ms maintain↔locked flickers caused by EMA values briefly
      // straddling loRpm/hiRpm under noisy sensor conditions.
      //
      // Terminal/fatal states bypass the debounce so they surface immediately:
      //   - status === 'success' (challenge completed)
      //   - lockReason === 'init' (init-timeout: rider never started, no point
      //     hiding that behind a 500 ms delay).
      const STATE_DEBOUNCE_MS = 500;
      const internal = activeChallenge.cycleState;
      if (!Number.isFinite(activeChallenge._pendingSince)) {
        // Defensive fallback: every code path that creates an active cycle
        // challenge today seeds _pendingSince in _startCycleChallenge, but a
        // future code path that builds an active challenge through a
        // different route shouldn't crash the debounce math with NaN.
        activeChallenge._pendingSince = now;
        activeChallenge._pendingCycleState = internal;
      }
      if (internal !== activeChallenge._pendingCycleState) {
        activeChallenge._pendingCycleState = internal;
        activeChallenge._pendingSince = now;
      }
      const heldEnough = (now - activeChallenge._pendingSince) >= STATE_DEBOUNCE_MS;
      const fatal = activeChallenge.status === 'success'
                 || activeChallenge.lockReason === 'init'
                 || activeChallenge.lockReason === 'health';
      if (heldEnough || fatal || activeChallenge._publishedCycleState === internal) {
        activeChallenge._publishedCycleState = internal;
        activeChallenge._publishedAt = now;
      }
      const publishedState = activeChallenge._publishedCycleState;

      // Task 8: clockPaused flag for UI — true when rider is not pedalling fast
      // enough to be considered "active" (below init.minRpm threshold).
      // The engine continues advancing timers unconditionally, but the UI can
      // render the countdown as "paused" when this flag is true.
      const clockPaused = currentRpm < (activeChallenge.selection?.init?.minRpm ?? 0);

      // Health meter: fraction of the pool remaining [0..1].
      const cycleHealthPct = Number.isFinite(activeChallenge.cycleHealthMs)
        ? Math.max(0, Math.min(1, activeChallenge.cycleHealthMs / CYCLE_HEALTH_MAX_MS))
        : 1;

      return {
        id: activeChallenge.id,
        type: 'cycle',
        status: activeChallenge.status,
        paused: Number.isFinite(activeChallenge.pausedAt) || this._timersPaused,
        pauseReason: activeChallenge.pauseReason || null,
        rider: { id: activeChallenge.rider, name: riderName },
        cycleState: publishedState,
        sensorUnavailable: Boolean(activeChallenge.sensorUnavailable),
        sensorGraceRemainingMs: activeChallenge.sensorUnavailable
          ? Math.max(0, CYCLE_SENSOR_RECOVERY_MS - (activeChallenge.sensorUnavailableMs || 0))
          : null,
        currentPhaseIndex: activeChallenge.currentPhaseIndex,
        totalPhases: activeChallenge.totalPhases,
        currentPhase: phase ? { ...phase } : null,
        generatedPhases: phases.map((p) => ({ ...p })),
        currentRpm,
        cadenceFlags,
        phaseProgressPct,
        allPhasesProgress,
        rampRemainingMs,
        rampTotalMs,
        initRemainingMs,
        initTotalMs,
        dimFactor,
        clockPaused,
        cycleHealthPct,
        boostMultiplier: multiplier,
        boostingUsers: contributors,
        boostContributions: contributions || {},
        lockReason: activeChallenge.lockReason || null,
        waitingForBaseReq: Boolean(activeChallenge.waitingForBaseReq),
        baseReqSatisfiedForRider: Boolean(activeChallenge.baseReqSatisfiedForRider),
        swapAllowed,
        swapEligibleUsers,
        cycleAudioCue
      };
    }

    const expiresAt = Number.isFinite(activeChallenge.expiresAt) ? activeChallenge.expiresAt : null;
    const startedAt = Number.isFinite(activeChallenge.startedAt) ? activeChallenge.startedAt : null;
    const paused = Number.isFinite(activeChallenge.pausedAt) || this._timersPaused;
    // While paused, expiresAt is frozen at a stale absolute value — the real
    // remaining time is banked in pausedRemainingMs (see the freeze-resume
    // branch in evaluate()). Reading expiresAt - now here would keep counting
    // down in real time against a stopped clock.
    let remainingSeconds = null;
    if (paused && Number.isFinite(activeChallenge.pausedRemainingMs)) {
      remainingSeconds = Math.max(0, Math.round(activeChallenge.pausedRemainingMs / 1000));
    } else if (expiresAt != null) {
      const clockNow = this._timersPaused && Number.isFinite(this._pausedAt) ? this._pausedAt : now;
      remainingSeconds = Math.max(0, Math.round((expiresAt - clockNow) / 1000));
    }
    let totalSeconds = null;
    if (Number.isFinite(activeChallenge.timeLimitSeconds)) {
      totalSeconds = Math.max(1, Math.round(activeChallenge.timeLimitSeconds));
    } else if (expiresAt != null && startedAt != null) {
      totalSeconds = Math.max(1, Math.round((expiresAt - startedAt) / 1000));
    }

    const summary = activeChallenge.summary || null;
    const zoneInfo = this._getZoneInfo(activeChallenge.zone);
    const zoneLabel = (summary && summary.zoneLabel)
      || (zoneInfo && zoneInfo.name)
      || activeChallenge.zone
      || null;

    return {
      id: activeChallenge.id,
      type: activeChallenge.type || 'zone',
      status: activeChallenge.status,
      zone: activeChallenge.zone,
      zoneLabel,
      requiredCount: activeChallenge.requiredCount,
      actualCount: summary && summary.actualCount != null ? summary.actualCount : null,
      metUsers: Array.isArray(summary && summary.metUsers) ? [...summary.metUsers] : [],
      missingUsers: Array.isArray(summary && summary.missingUsers) ? [...summary.missingUsers] : [],
      // D5: riders in the zone whose hold has not completed yet (still in
      // missingUsers — the display layer shows them as "holding").
      holding: Array.isArray(summary && summary.holding) ? [...summary.holding] : [],
      holdRemainingMs: Number.isFinite(summary?.holdRemainingMs) ? summary.holdRemainingMs : null,
      holdProgressByUser: structuredClone(summary?.holdProgressByUser || {}),
      remainingSeconds,
      totalSeconds,
      startedAt,
      expiresAt,
      selectionLabel: activeChallenge.selectionLabel || null,
      equipment: activeChallenge.equipment || null,
      metric: activeChallenge.metric || null,
      target: activeChallenge.target || null,
      startCount: activeChallenge.startCount ?? null,
      assignedUserId: summary?.assignedUserId || null,
      stepsPerMinute: summary?.stepsPerMinute ?? null,
      sensorOnline: summary?.online ?? null,
      reward: activeChallenge.reward || null,
      pauseReason: activeChallenge.pauseReason || null,
      paused
    };
  }

  _buildNextChallengeSnapshot(now) {
    const state = this.challengeState || {};
    const nextChallenge = state.nextChallenge;
    if (!nextChallenge) return null;

    let remainingSeconds = null;
    if (Number.isFinite(state.nextChallengeAt)) {
      remainingSeconds = Math.max(0, Math.round((state.nextChallengeAt - now) / 1000));
    } else if (Number.isFinite(state.nextChallengeRemainingMs)) {
      remainingSeconds = Math.max(0, Math.round(state.nextChallengeRemainingMs / 1000));
    }

    const normalizedTimeLimit = Number.isFinite(nextChallenge.timeLimitSeconds)
      ? Math.max(1, Math.round(nextChallenge.timeLimitSeconds))
      : null;

    return {
      ...nextChallenge,
      remainingSeconds,
      timeLimitSeconds: normalizedTimeLimit
    };
  }

  _getGracePeriodTotalSeconds() {
    if (this.meta && Number.isFinite(this.meta.gracePeriodTotal)) {
      return this.meta.gracePeriodTotal;
    }
    if (this.config && Number.isFinite(this.config.grace_period_seconds)) {
      return this.config.grace_period_seconds;
    }
    return null;
  }

  // A playing item is governed iff it carries a governed scope-label (e.g.
  // KidsFun). Type is NOT a trigger — episodes inherit their show's labels
  // (deriveEpisodeLabels), so this label check == "the parent show is governed".
  // `governed_types` is a discovery scope only; see governedContent.js.
  _mediaIsGoverned() {
    if (!this.media || !this.media.id) return false;
    return hasGovernedLabel(this.media.labels, this._governedLabelSet);
  }

  _captureLatestInputs(payload) {
    if (!payload) return;
    const activeParticipants = Array.isArray(payload.activeParticipants)
      ? Array.from(new Set(payload.activeParticipants))
      : [];
    const userZoneMap = { ...(payload.userZoneMap || {}) };
    const zoneInfoMap = { ...(payload.zoneInfoMap || {}) };

    // Log zone changes before updating latestInputs
    this._logZoneChanges(userZoneMap, zoneInfoMap);

    this._latestInputs = {
      activeParticipants,
      userZoneMap,
      zoneRankMap: { ...(payload.zoneRankMap || {}) },
      zoneInfoMap,
      totalCount: Number.isFinite(payload.totalCount) ? payload.totalCount : activeParticipants.length,
      hrInactiveUsers: Array.isArray(payload.hrInactiveUsers) ? [...payload.hrInactiveUsers] : [],
      // Omitted (a pulse with no session to read from) keeps the last map: an
      // empty one reads as "no cadence source" and disarms a cadence_floor latch.
      equipmentCadenceMap: payload.equipmentCadenceMap && typeof payload.equipmentCadenceMap === 'object'
        ? { ...payload.equipmentCadenceMap }
        : (this._latestInputs?.equipmentCadenceMap || {}),
      equipmentRiderMap: payload.equipmentRiderMap && typeof payload.equipmentRiderMap === 'object'
        ? { ...payload.equipmentRiderMap }
        : (this._latestInputs?.equipmentRiderMap || {}),
      activityMetricMap: payload.activityMetricMap && typeof payload.activityMetricMap === 'object'
        ? { ...payload.activityMetricMap }
        : (this._latestInputs?.activityMetricMap || {}),
      guestIds: Array.isArray(payload.guestIds) ? [...payload.guestIds] : []
    };
    this._lastEvaluationTs = this._now();

    // Update global state on each evaluation
    this._updateGlobalState();
  }

  /**
   * Normalize the `audio_cues` config block into validated cue descriptors.
   * Drops entries with a non-finite threshold, empty sound, or unknown trigger.
   * `duck_to` is clamped to [0, 1] (defaults to 0.1 when absent).
   */
  _normalizeAudioCues(raw) {
    if (!Array.isArray(raw)) return [];
    const cues = [];
    raw.forEach((entry, index) => {
      if (!entry || typeof entry !== 'object') return;
      const trigger = String(entry.trigger || '').trim();
      const sound = typeof entry.sound === 'string' ? entry.sound.trim() : '';
      const thresholdSeconds = Number(entry.threshold_seconds ?? entry.thresholdSeconds);
      // Only the within-window trigger needs a threshold; the edge triggers
      // (start/complete/warning) fire on a transition and ignore it.
      const requiresThreshold = trigger === 'challenge_remaining';
      const supported = SUPPORTED_AUDIO_CUE_TRIGGERS.has(trigger);
      if (!supported || !sound || (requiresThreshold && !Number.isFinite(thresholdSeconds))) {
        const reason = !supported
          ? 'unknown_trigger'
          : !sound
            ? 'missing_sound'
            : 'invalid_threshold';
        getLogger().warn('governance.audio_cue.config_rejected', {
          index,
          id: entry.id || null,
          reason,
          trigger: trigger || null,
          hasSound: Boolean(sound),
          thresholdSeconds: Number.isFinite(thresholdSeconds) ? thresholdSeconds : null
        });
        return;
      }
      const rawDuck = Number(entry.duck_to ?? entry.duckTo ?? 0.1);
      const duckTo = Number.isFinite(rawDuck) ? Math.max(0, Math.min(1, rawDuck)) : 0.1;
      const rawVolume = Number(entry.volume);
      const volume = Number.isFinite(rawVolume) ? Math.max(0, Math.min(1, rawVolume)) : 1;
      cues.push({
        id: String(entry.id || `audio_cue_${index}`),
        trigger,
        thresholdSeconds: Number.isFinite(thresholdSeconds) ? Math.max(0, thresholdSeconds) : null,
        sound,
        duckTo,
        volume
      });
    });
    return cues;
  }

  configure(config, policies, { subscribeToAppEvent } = {}) {
    this.config = config || {};
    if (Array.isArray(policies) && policies.length > 0) {
      this.policies = policies;
    } else if (this.config.policies) {
      this.policies = this._normalizePolicies(this.config.policies);
    } else {
      this.policies = [];
    }
    const governedLabelSource = this.config && Array.isArray(this.config.governed_labels)
      ? this.config.governed_labels
      : [];
    this._governedLabelSet = new Set(normalizeLabelList(governedLabelSource));
    // NOTE: governed_types is a backend DISCOVERY scope, not a runtime trigger —
    // the engine governs by label only (see governedContent.js), so it is not
    // read here.

    // Seed _latestInputs with zone maps from config param or session snapshot
    // This ensures fallbacks work even on first evaluate() call
    // Must happen BEFORE initial evaluation so zone labels are available
    const zoneConfigSource = config.zoneConfig || this.session?.snapshot?.zoneConfig || [];
    if (zoneConfigSource.length > 0) {
      const zoneRankMap = {};
      const zoneInfoMap = {};
      zoneConfigSource.forEach((z, idx) => {
        if (!z || z.id == null) return;
        const zid = normalizeZoneId(z.id);
        if (!zid) return;
        zoneRankMap[zid] = idx;
        zoneInfoMap[zid] = {
          id: zid,
          name: z.name || String(z.id),
          color: z.color || null
        };
      });
      this._latestInputs.zoneRankMap = zoneRankMap;
      this._latestInputs.zoneInfoMap = zoneInfoMap;

      getLogger().debug('governance.configure.seeded_zone_maps', {
        zoneCount: zoneConfigSource.length,
        zoneIds: Object.keys(zoneInfoMap),
        source: config.zoneConfig ? 'config_param' : 'snapshot'
      });
    }

    // Setup playback event subscription for timer coordination
    if (subscribeToAppEvent) {
      this._setupPlaybackSubscription(subscribeToAppEvent);
    }

    this._audioCues = this._normalizeAudioCues(this.config.audio_cues);

    // Initial evaluation from current state
    this.evaluate();
  }

  _normalizePolicies(policiesRaw) {
    if (!policiesRaw || typeof policiesRaw !== 'object') return [];

    const normalized = [];
    Object.entries(policiesRaw).forEach(([policyId, policyValue]) => {
      if (!policyValue || typeof policyValue !== 'object') return;

      const baseRequirementArray = Array.isArray(policyValue.base_requirement)
        ? policyValue.base_requirement
        : [];
      const baseRequirement = baseRequirementArray.reduce((acc, entry) => {
        if (entry && typeof entry === 'object') {
          Object.entries(entry).forEach(([key, value]) => {
            acc[key] = value;
          });
        }
        return acc;
      }, {});

      const typedRequirementsRaw = Array.isArray(policyValue.requirements) ? policyValue.requirements : null;
      const requirements = typedRequirementsRaw
        ? typedRequirementsRaw.map((entry, requirementIndex) => {
          if (!entry || typeof entry !== 'object') return null;
          const type = String(entry.type || 'zone').trim().toLowerCase();
          if (type === 'zone') {
            const zone = entry.zone || entry.zone_id || entry.zoneId;
            if (!zone) return null;
            const rule = entry.rule ?? entry.min_participants ?? entry.minParticipants ?? 'all';
            baseRequirement[String(zone)] = rule;
            return { id: entry.id || `${policyId}_requirement_${requirementIndex}`, type, zone: String(zone), rule };
          }
          if (type === 'activity_rate') {
            const equipment = String(entry.equipment || '').trim();
            const minimum = Number(entry.minimum ?? entry.min_spm);
            const windowSeconds = Number(entry.window_seconds ?? 15);
            if (!equipment || !Number.isFinite(minimum) || minimum <= 0 || !Number.isFinite(windowSeconds) || windowSeconds <= 0) {
              getLogger().warn('governance.activity_rate.config_rejected', { policyId, requirementIndex, equipment, minimum, windowSeconds });
              return null;
            }
            return {
              id: entry.id || `${policyId}_requirement_${requirementIndex}`,
              type,
              equipment,
              metric: String(entry.metric || 'steps_per_minute'),
              minimum,
              windowSeconds,
              enabled: entry.enabled !== false,
              engageOn: String(entry.engage_on || 'first_step'),
              offlinePolicy: String(entry.offline_policy || 'suspend'),
            };
          }
          if (type === 'cadence_floor') {
            const equipment = String(entry.equipment || '').trim();
            const armSeconds = Number(entry.arm_seconds ?? 30);
            const armMinRpm = Number(entry.arm_min_rpm ?? 30);
            const tripAfterSeconds = Number(entry.trip_after_seconds ?? 10);
            const windowSeconds = Number(entry.window_seconds ?? 10);
            const movingMinRpm = Number(entry.moving_min_rpm ?? armMinRpm);
            // The zone that excuses a stop. `none`/false/null switches the
            // alternative off, leaving a pure RPM floor.
            const rawOrZone = entry.or_zone === undefined ? 'active' : entry.or_zone;
            const orZone = rawOrZone && String(rawOrZone).toLowerCase() !== 'none'
              ? String(rawOrZone).toLowerCase()
              : null;
            const positive = (value) => Number.isFinite(value) && value > 0;
            if (!equipment || !positive(armSeconds) || !positive(armMinRpm) || !positive(tripAfterSeconds)
              || !positive(windowSeconds) || !positive(movingMinRpm)) {
              getLogger().warn('governance.cadence_floor.config_rejected', {
                policyId, requirementIndex, equipment, armSeconds, armMinRpm, tripAfterSeconds, windowSeconds, movingMinRpm,
              });
              return null;
            }
            return {
              id: entry.id || `${policyId}_requirement_${requirementIndex}`,
              type,
              equipment,
              armSeconds,
              armMinRpm,
              tripAfterSeconds,
              windowSeconds,
              movingMinRpm,
              orZone,
              enabled: entry.enabled !== false,
              requireRiderHr: entry.require_rider_hr !== false,
              label: entry.label ? String(entry.label) : null,
            };
          }
          getLogger().warn('governance.requirement.unknown_type', { policyId, requirementIndex, type });
          return null;
        }).filter(Boolean)
        : Object.entries(baseRequirement)
          .filter(([zone]) => zone !== 'grace_period_seconds')
          .map(([zone, rule], requirementIndex) => ({
            id: `${policyId}_requirement_${requirementIndex}`, type: 'zone', zone, rule,
          }));

      const minParticipants = Number.isFinite(policyValue.min_participants)
        ? Number(policyValue.min_participants)
        : Number.isFinite(policyValue.minParticipants)
          ? Number(policyValue.minParticipants)
          : null;

      const challengesRaw = Array.isArray(policyValue.challenges) ? policyValue.challenges : [];
      const challenges = challengesRaw
        .map((challengeValue, index) => {
          if (!challengeValue || typeof challengeValue !== 'object') return null;

          const intervalRaw = challengeValue.interval;
          let minIntervalSeconds;
          let maxIntervalSeconds;
          if (Array.isArray(intervalRaw) && intervalRaw.length >= 2) {
            minIntervalSeconds = Number(intervalRaw[0]);
            maxIntervalSeconds = Number(intervalRaw[1]);
          } else if (Number.isFinite(intervalRaw)) {
            minIntervalSeconds = Number(intervalRaw);
            maxIntervalSeconds = Number(intervalRaw);
          }

          if (!Number.isFinite(minIntervalSeconds) || minIntervalSeconds <= 0) {
            minIntervalSeconds = 180;
          }
          if (!Number.isFinite(maxIntervalSeconds) || maxIntervalSeconds <= 0) {
            maxIntervalSeconds = minIntervalSeconds;
          }
          if (maxIntervalSeconds < minIntervalSeconds) {
            const temp = maxIntervalSeconds;
            maxIntervalSeconds = minIntervalSeconds;
            minIntervalSeconds = temp;
          }

          const selectionList = Array.isArray(challengeValue.selections) ? challengeValue.selections : [];
          const selections = selectionList
            .map((selectionValue, selectionIndex) => {
              if (!selectionValue || typeof selectionValue !== 'object') return null;

              if (selectionValue.type === 'step') {
                const selectionId = `${policyId}_${index}_${selectionIndex}`;
                const equipment = String(selectionValue.equipment || '').trim();
                const metric = String(selectionValue.metric || 'steps').trim().toLowerCase();
                const target = Math.round(Number(selectionValue.target ?? selectionValue.count));
                const timeAllowed = Number(selectionValue.time_allowed ?? selectionValue.timeAllowed);
                const weight = Number(selectionValue.weight ?? 1);
                if (!equipment || !['steps', 'stomps'].includes(metric) || !Number.isFinite(target) || target <= 0
                  || !Number.isFinite(timeAllowed) || timeAllowed <= 0) {
                  getLogger().warn('governance.step.config_rejected', { selectionId, equipment, metric, target, timeAllowed });
                  return null;
                }
                return {
                  id: selectionId,
                  type: 'step',
                  label: selectionValue.label || selectionValue.name || null,
                  equipment,
                  metric,
                  target,
                  timeAllowedSeconds: Math.max(1, Math.round(timeAllowed)),
                  weight: Number.isFinite(weight) && weight > 0 ? weight : 1,
                  requiresActive: selectionValue.requires_active !== false,
                  sensorGraceSeconds: Math.max(1, Number(selectionValue.sensor_grace_seconds) || 10),
                  rewardMultiplier: Number.isFinite(Number(selectionValue.reward_multiplier))
                    ? Math.max(0, Number(selectionValue.reward_multiplier))
                    : 1,
                };
              }

              // Cycle challenge selection branch — distinct shape from zone/vibration
              if (selectionValue.type === 'cycle') {
                const selectionId = `${policyId}_${index}_${selectionIndex}`;
                const equipment = selectionValue.equipment;
                if (!equipment || typeof equipment !== 'string' || !equipment.trim()) {
                  getLogger().warn('governance.cycle.config_rejected', {
                    selectionId,
                    reason: 'missing_equipment'
                  });
                  return null;
                }

                const weight = Number(selectionValue.weight ?? 1);
                const normalizedSequenceType = String(selectionValue.sequence_type ?? 'random').toLowerCase();
                const hiRpmRange = normalizeCycleRange(selectionValue.hi_rpm_range, [50, 90]);
                const segmentCount = normalizeCycleRange(selectionValue.segment_count, [3, 5]);
                const segmentDurationSeconds = normalizeCycleRange(selectionValue.segment_duration_seconds, [20, 45]);
                const rampSeconds = normalizeCycleRange(selectionValue.ramp_seconds, [10, 20]);
                const explicitPhases = parseCycleExplicitPhases(selectionValue.phases);
                const usingExplicitPhases = !!(explicitPhases && explicitPhases.length);

                // Warn if both explicit phases and procedural fields provided
                if (usingExplicitPhases) {
                  const hasProcedural = selectionValue.hi_rpm_range !== undefined
                    || selectionValue.segment_count !== undefined
                    || selectionValue.segment_duration_seconds !== undefined
                    || selectionValue.ramp_seconds !== undefined;
                  if (hasProcedural) {
                    getLogger().warn('governance.cycle.config_explicit_overrides_procedural', {
                      selectionId,
                      equipment: String(equipment),
                      explicitPhaseCount: explicitPhases.length
                    });
                  }
                }

                // Guard numeric fields against NaN from malformed YAML (e.g., "ten" instead of 10).
                // `??` only catches null/undefined; Number("ten") = NaN leaks through without Number.isFinite check.
                const rawUserCooldown = Number(selectionValue.user_cooldown_seconds ?? 600);
                const userCooldownSeconds = Number.isFinite(rawUserCooldown) && rawUserCooldown > 0 ? rawUserCooldown : 600;

                const rawLoRpmRatio = Number(selectionValue.lo_rpm_ratio ?? 0.75);
                const loRpmRatio = Number.isFinite(rawLoRpmRatio) && rawLoRpmRatio > 0 ? rawLoRpmRatio : 0.75;

                const rawInitMinRpm = Number(selectionValue.init?.min_rpm ?? 30);
                const initMinRpm = Number.isFinite(rawInitMinRpm) && rawInitMinRpm > 0 ? rawInitMinRpm : 30;

                const rawInitTimeAllowed = Number(selectionValue.init?.time_allowed_seconds ?? 60);
                const initTimeAllowedSeconds = Number.isFinite(rawInitTimeAllowed) && rawInitTimeAllowed > 0 ? rawInitTimeAllowed : 60;

                const rawBoostMaxTotal = Number(selectionValue.boost?.max_total_multiplier ?? 3.0);
                const boostMaxTotalMultiplier = Number.isFinite(rawBoostMaxTotal) && rawBoostMaxTotal > 0 ? rawBoostMaxTotal : 3.0;

                const cycleSelection = {
                  id: selectionId,
                  type: 'cycle',
                  label: selectionValue.label || selectionValue.name || null,
                  weight: Number.isFinite(weight) && weight > 0 ? weight : 1,
                  equipment: String(equipment),
                  userCooldownSeconds,
                  loRpmRatio,
                  sequenceType: normalizedSequenceType,
                  init: {
                    minRpm: initMinRpm,
                    timeAllowedSeconds: initTimeAllowedSeconds
                  },
                  hiRpmRange,
                  segmentCount,
                  segmentDurationSeconds,
                  rampSeconds,
                  explicitPhases,
                  boost: {
                    zoneMultipliers: { ...(selectionValue.boost?.zone_multipliers || {}) },
                    maxTotalMultiplier: boostMaxTotalMultiplier
                  }
                };

                getLogger().info('governance.cycle.config_parsed', {
                  selectionId,
                  equipment: cycleSelection.equipment,
                  sequenceType: cycleSelection.sequenceType,
                  segmentCountRange: cycleSelection.segmentCount,
                  hiRpmRange: cycleSelection.hiRpmRange,
                  loRpmRatio: cycleSelection.loRpmRatio,
                  userCooldownSeconds: cycleSelection.userCooldownSeconds,
                  usingExplicitPhases
                });

                return cycleSelection;
              }

              const zone = selectionValue.zone || selectionValue.zoneId || selectionValue.zone_id;
              const vibration = selectionValue.vibration;

              // Either zone-based or vibration-based selection required
              if (!zone && !vibration) return null;

              const rule = selectionValue.min_participants ?? selectionValue.minParticipants ?? selectionValue.rule ?? 'all';
              const timeAllowed = Number(selectionValue.time_allowed ?? selectionValue.timeAllowed);
              if (!Number.isFinite(timeAllowed) || timeAllowed <= 0) return null;

              const weight = Number(selectionValue.weight ?? 1);

              return {
                id: `${policyId}_${index}_${selectionIndex}`,
                type: vibration ? 'vibration' : 'zone',
                zone: zone ? String(zone) : null,
                rule,
                timeAllowedSeconds: Math.max(1, Math.round(timeAllowed)),
                weight: Number.isFinite(weight) && weight > 0 ? weight : 1,
                label: selectionValue.label || selectionValue.name || null,
                vibration: vibration ? String(vibration) : null,
                criteria: selectionValue.criteria || null,
                target: Number(selectionValue.target) || null,
                count: Number(selectionValue.count) || null,
              };
            })
            .filter(Boolean);

          const challengeMinParticipants = Number(challengeValue.minParticipants ?? challengeValue.min_participants);

          return {
            id: `${policyId}_challenge_${index}`,
            intervalRangeSeconds: [Math.round(minIntervalSeconds), Math.round(maxIntervalSeconds)],
            minParticipants: Number.isFinite(challengeMinParticipants) && challengeMinParticipants >= 0
              ? challengeMinParticipants
              : null,
            selectionType: typeof challengeValue.selection_type === 'string'
              ? challengeValue.selection_type.toLowerCase()
              : 'random',
            selections
          };
        })
        .filter(Boolean);

      normalized.push({
        id: policyId,
        name: policyValue.name || policyId,
        // Default TRUE: live step-platform activity satisfies a zone
        // requirement for the person doing it. Set false to make the
        // heart-rate gate mean heart rate and nothing else.
        activitySatisfiesZone: policyValue.activity_satisfies_zone !== false
          && policyValue.activitySatisfiesZone !== false,
        minParticipants,
        baseRequirement,
        requirements,
        challenges
      });
    });

    return normalized;
  }

  setMedia(media) {
    const previousMediaId = this.media?.id ?? null;
    this.media = media;
    if (previousMediaId !== (media?.id ?? null)) this._playbackEvidence = null;
    const nextMediaId = media?.id ?? null;
    if (previousMediaId !== nextMediaId) {
      this._unattendedPolicyState = {
        mediaId: nextMediaId,
        active: false,
        startupSatisfied: false,
      };
    }
    this._invalidateStateCache();
    // Re-evaluate when governed media is set so phase transitions from null→pending
    if (media && this._mediaIsGoverned()) {
      this._triggerPulse();
    }
  }

  /**
   * Suspend/resume governance for an ungoverned screen takeover (CycleGame
   * race). While suspended, evaluate() resets to idle and returns without
   * touching this.media. Resuming triggers an immediate re-evaluation.
   */
  setSuspended(suspended) {
    const next = Boolean(suspended);
    if (this._suspended === next) return;
    this._suspended = next;
    this._invalidateStateCache();
    getLogger().info('governance.suspended_changed', { suspended: next });
    if (!next) {
      this._triggerPulse();
    }
  }

  /**
   * Bind governance to the kiosk. When disabled (dev/test, off-kiosk), evaluate()
   * stays idle and never locks content — so a developer is never locked out.
   * Enabling re-pulses; disabling drops to idle immediately.
   */
  setGovernanceEnabled(enabled) {
    const next = enabled !== false;
    if (this._governanceEnabled === next) return;
    this._governanceEnabled = next;
    this._invalidateStateCache?.();
    getLogger().info('governance.enabled_changed', { enabled: next });
    if (next) {
      this._triggerPulse?.();
    } else {
      this._resetToIdle();
      this._updateGlobalState?.();
    }
  }

  setCallbacks({ onPhaseChange, onPulse, onStateChange }) {
    this.callbacks.onPhaseChange = onPhaseChange;
    this.callbacks.onPulse = onPulse;
    this.callbacks.onStateChange = onStateChange || null;
  }

  _setPhase(newPhase, evalContext = null) {
    // A cause can change while playback stays locked. Keep historical evidence
    // scoped to that cause, without recapturing live HR on every evaluation.
    const challenge = this.challengeState?.activeChallenge;
    const zones = evalContext?.userZoneMap || this._latestInputs?.userZoneMap || {};
    const unmet = this.requirementSummary?.requirements?.find((requirement) => !requirement.satisfied);
    const challengeOwns = !unmet && challenge?.status === 'failed';
    const missing = challengeOwns ? challenge.summary?.missingUsers : unmet?.missingUsers;
    const participantId = missing?.[0] || Object.keys(zones)[0] || null;
    const reason = newPhase === 'pending' ? 'startup_gate'
      : newPhase === 'locked' && challengeOwns ? 'challenge_failed'
      : newPhase === 'locked' || newPhase === 'warning' ? 'requirements_not_met' : null;
    const startup = newPhase === 'unlocked' && this.phase === 'pending'
      && this._playbackEvidence?.reason === 'startup_gate' && this._playbackEvidence?.participantId;
    if (!startup && (this.phase !== newPhase || (reason && this._playbackEvidence?.reason !== reason))) {
      this._playbackEvidence = this._capturePlaybackEvidence(
        participantId, zones[participantId] || null, reason, challengeOwns ? challenge.id : null,
        challengeOwns ? challenge.zone || null
          : newPhase === 'locked' || newPhase === 'warning' ? (unmet?.zone || unmet?.orZone || null)
          : zones[participantId] || null
      );
      this._invalidateStateCache();
    }
    if (this.phase !== newPhase) {
      const oldPhase = this.phase;
      const now = this._now();
      this.phase = newPhase;
      this._invalidateStateCache(); // Invalidate cache on phase change

      // Track warning/lock timing for production correlation
      const savedWarningStartTime = this._warningStartTime;
      if (newPhase === 'warning' && oldPhase !== 'warning') {
        this._warningStartTime = now;
      } else if (newPhase !== 'warning') {
        this._warningStartTime = null;
      }

      // Start warning cooldown when returning to unlocked from warning or locked.
      // After a warning or lock cycle, suppress immediate re-entry to warning.
      if ((oldPhase === 'warning' || oldPhase === 'locked') && newPhase === 'unlocked') {
        const cooldownSeconds = Number(this.config?.warning_cooldown_seconds);
        if (Number.isFinite(cooldownSeconds) && cooldownSeconds > 0) {
          this._warningCooldownUntil = now + cooldownSeconds * 1000;
          this._cooldownSuppressionLogged = false;
        }
      }

      if (newPhase === 'locked' && oldPhase !== 'locked') {
        this._lockStartTime = now;
      } else if (newPhase !== 'locked') {
        this._lockStartTime = null;
      }

      const logger = getLogger();

      // Skip logging for null-to-null (no-op) transitions
      if (oldPhase !== null || newPhase !== null) {
        // Include requirement summary for debugging lock screen label issues
        const firstReq = this.requirementSummary?.requirements?.[0];
        const cachedState = this._getCachedState();
        logger.sampled('governance.phase_change', {
          from: oldPhase,
          to: newPhase,
          contentId: this.media?.id,
          deadline: this.meta?.deadline,
          satisfiedOnce: this.meta?.satisfiedOnce,
          // ACTIVE requirements, not configured ones — a requirement that stands
          // down produces no summary and vanishes from this number. The pair is
          // what makes that visible: 2 configured, 1 active means one rule is
          // silently inert, which is exactly the state that hid a tricycle gate
          // for a whole session.
          requirementCount: this.requirementSummary?.requirements?.length || 0,
          configuredRequirementCount: this._configuredRequirementCount ?? null,
          firstRequirement: firstReq ? {
            zone: firstReq.zone,
            zoneLabel: firstReq.zoneLabel,
            satisfied: firstReq.satisfied
          } : null,
          lockRowCount: cachedState?.lockRows?.length ?? -1,
          activeParticipantCount: evalContext?.activeParticipants?.length ?? this._latestInputs?.activeParticipants?.length ?? -1,
          videoLocked: cachedState?.videoLocked ?? null,
          evaluatePath: this._lastEvaluatePath || null
        }, { maxPerMinute: 30 });
      }

      // Enhanced production logging for specific transitions
      if (newPhase === 'warning' && oldPhase !== 'warning') {
        const participantsBelowThreshold = this._getParticipantsBelowThreshold(evalContext);
        // Classify so we can confirm a guest/exempt was NEVER the cause of the
        // warning (they must never appear in a requirement's missingUsers).
        // ONE exception: a `cadence_floor` requirement deliberately blames an
        // exempt rider it has watched ride and then stop. If an exempt id shows
        // up below, check for a cadence_floor summary before calling it a bug.
        const warnCls = this._classifyParticipants(
          evalContext?.activeParticipants ?? this._latestInputs.activeParticipants ?? []
        );
        logger.info('governance.warning_started', {
          contentId: this.media?.id,
          deadline: this.meta?.deadline,
          gracePeriodTotal: this.meta?.gracePeriodTotal,
          participantsBelowThreshold,
          participantCount: evalContext?.activeParticipants?.length ?? this._latestInputs.activeParticipants?.length ?? 0,
          subjects: warnCls.subjects,
          guests: warnCls.guests,   // expected: never the reason for a warning
          exempt: warnCls.exempt,   // expected: never — except via cadence_floor
          requirements: this.requirementSummary?.requirements?.slice(0, 5) // Limit for log size
        });
      }

      if (newPhase === 'locked') {
        const timeSinceWarning = oldPhase === 'warning' && savedWarningStartTime
          ? now - savedWarningStartTime
          : null;
        const lockCls = this._classifyParticipants(
          evalContext?.activeParticipants ?? this._latestInputs.activeParticipants ?? []
        );
        logger.info('governance.lock_triggered', {
          contentId: this.media?.id,
          reason: challengeOwns ? 'challenge_failed' : 'requirements_not_met',
          timeSinceWarningMs: timeSinceWarning,
          participantStates: this._getParticipantStates(evalContext),
          subjects: lockCls.subjects,
          guests: lockCls.guests,   // expected: never the reason for a lock
          exempt: lockCls.exempt,   // expected: never — except via cadence_floor
          challengeActive: !!this.challengeState?.activeChallenge,
          challengeId: this.challengeState?.activeChallenge?.id || null
        });
      }

      // Update global state for cross-component correlation
      this._updateGlobalState();

      if (this.callbacks.onPhaseChange) {
        this.callbacks.onPhaseChange(newPhase);
      }
    }
  }

  /**
   * Get participants below threshold for warning logging
   */
  _getParticipantsBelowThreshold(evalContext = null) {
    const requirements = this.requirementSummary?.requirements || [];
    const userZoneMap = evalContext?.userZoneMap || this._latestInputs.userZoneMap || {};
    const below = [];
    for (const req of requirements) {
      if (!Array.isArray(req.missingUsers)) continue;
      const requiredRank = this._getZoneRank(req.zone || req.zoneLabel);
      const requiredZoneId = (req.zone || req.zoneLabel || '').toLowerCase();
      for (const name of req.missingUsers) {
        const currentZone = userZoneMap[name];
        const currentRank = this._getZoneRank(currentZone) ?? 0;
        // Only include if they are actually below the required zone right now
        if (!Number.isFinite(requiredRank) || currentRank < requiredRank) {
          // Get HR from roster
          const rosterEntry = this.session?.roster?.find(
            e => (e.id || e.profileId) === name
          );
          const hr = Number.isFinite(rosterEntry?.heartRate) ? rosterEntry.heartRate : null;

          // Get per-user zone threshold from ZoneProfileStore
          let threshold = null;
          if (this.session?.zoneProfileStore) {
            const profile = this.session.zoneProfileStore.getProfile(name);
            if (profile?.zoneConfig) {
              const requiredZone = profile.zoneConfig.find(
                z => z.id === requiredZoneId
              );
              threshold = requiredZone?.min ?? null;
            }
          }

          const delta = (hr != null && threshold != null) ? hr - threshold : null;

          below.push({
            name,
            zone: currentZone || req.zone || req.zoneLabel,
            requiredZone: requiredZoneId,
            required: req.requiredCount,
            hr,
            threshold,
            delta
          });
        }
      }
    }
    return below.slice(0, 10); // Limit for log size
  }

  /**
   * Get participant states for lock logging
   */
  _capturePlaybackEvidence(participantId, zone, reason, challengeId = null, requiredZone = zone) {
    const entry = this.session?.roster?.find(e => (e.id || e.profileId) === participantId);
    const profile = this.session?.zoneProfileStore?.getProfile(participantId);
    const threshold = profile?.zoneConfig?.find(z => z.id === zone)?.min;
    const requiredThreshold = profile?.zoneConfig?.find(z => z.id === requiredZone)?.min;
    return Object.freeze({
      participantId, participantName: entry?.name || entry?.displayName || participantId, zone, reason, challengeId,
      requiredZone, requiredThresholdBpm: Number.isFinite(requiredThreshold) ? requiredThreshold : null,
      hrBpm: Number.isFinite(entry?.heartRate) ? entry.heartRate : null,
      thresholdBpm: Number.isFinite(threshold) ? threshold : null,
    });
  }

  _getParticipantStates(evalContext = null) {
    const userZoneMap = evalContext?.userZoneMap || this._latestInputs.userZoneMap || {};
        const states = [];
    for (const [userId, zoneId] of Object.entries(userZoneMap)) {
      const rosterEntry = this.session?.roster?.find(
        e => (e.id || e.profileId) === userId
      );
      states.push({
        id: userId,
        name: rosterEntry?.name || rosterEntry?.displayName || userId,
        zone: zoneId,
        zoneLabel: this._getZoneInfo(zoneId)?.name || zoneId,
        hr: Number.isFinite(rosterEntry?.heartRate) ? rosterEntry.heartRate : null
      });
    }
    return states.slice(0, 10); // Limit for log size
  }

  _triggerPulse() {
    this.pulse += 1;

    // SIMPLIFIED: Self-evaluate on each pulse using canonical participant state
    if (this.session?.getActiveParticipantState) {
      this.evaluate();  // No params needed - reads from session.getActiveParticipantState() directly
    }

    if (this.callbacks.onPulse) {
      this.callbacks.onPulse(this.pulse);
    }
  }

  /**
   * @deprecated Governance is now tick-driven via ZoneProfileStore.
   * This method exists only for backwards compatibility if called directly.
   */
  _evaluateFromTreasureBox() {
    this.evaluate();
  }

  /**
   * Notify governance of a zone change for immediate evaluation.
   * Debounces rapid changes to prevent thrashing.
   *
   * @param {string} userId - User whose zone changed
   * @param {Object} change - { fromZone, toZone }
   */
  notifyZoneChange(userId, change = {}) {
    const { fromZone, toZone } = change;

    getLogger().debug('governance.zone_change_notification', {
      userId,
      fromZone,
      toZone,
      currentPhase: this.phase
    });

    if (this._zoneChangeDebounceTimer) {
      clearTimeout(this._zoneChangeDebounceTimer);
    }

    this._zoneChangeDebounceTimer = setTimeout(() => {
      this._zoneChangeDebounceTimer = null;
      this.evaluate();
    }, 100);
  }

  _schedulePulse(delayMs) {
    if (this.timers.challenge) {
      clearTimeout(this.timers.challenge);
      this.timers.challenge = null;
    }
    if (delayMs === null) return;
    const safeDelay = Math.max(50, delayMs);
    this.timers.challenge = setTimeout(() => this._triggerPulse(), safeDelay);
  }

  _scheduleActivityPulse(delayMs) {
    if (this.timers.activity) {
      clearTimeout(this.timers.activity);
      this.timers.activity = null;
    }
    if (delayMs === null) return;
    this.timers.activity = setTimeout(() => this._triggerPulse(), Math.max(250, delayMs));
  }

  _clearTimers() {
    if (this.timers.governance) {
      clearTimeout(this.timers.governance);
      this.timers.governance = null;
    }
    if (this.timers.challenge) {
      clearTimeout(this.timers.challenge);
      this.timers.challenge = null;
    }
    if (this.timers.activity) {
      clearTimeout(this.timers.activity);
      this.timers.activity = null;
    }
  }

  /**
   * Pause governance timers during playback stalls.
   * Preserves remaining time so countdown can resume accurately.
   */
  _pauseTimers(reason = 'transport') {
    this._timerPauseReasons.add(reason);
    if (this._timersPaused) return;
    this._timersPaused = true;
    this._pausedAt = this._now();

    if (this.meta?.deadline) {
      this._remainingMs = Math.max(0, this.meta.deadline - this._now());
    }

    getLogger().info('governance.timers_paused', {
      phase: this.phase,
      remainingMs: this._remainingMs,
      contentId: this.media?.id
    });
  }

  /**
   * Resume governance timers after playback recovers (stall) or a video pause
   * clears (issue 4). Freeze-and-resume: every future deadline is advanced by the
   * paused span so governance continues EXACTLY where it stopped — the grace
   * countdown, the active HR challenge timer, the cycle tick clock, the warning/
   * lock stopwatches, and the next-challenge schedule.
   */
  _resumeTimers(reason = 'transport') {
    this._timerPauseReasons.delete(reason);
    if (!this._timersPaused || this._timerPauseReasons.size) return;
    this._timersPaused = false;

    const pauseDuration = Number.isFinite(this._pausedAt) ? this._now() - this._pausedAt : 0;
    this._pausedAt = null;
    this._remainingMs = null;

    this._shiftDeadlinesBy(pauseDuration);

    getLogger().info('governance.timers_resumed', {
      phase: this.phase,
      newDeadline: this.meta?.deadline,
      pauseDurationMs: pauseDuration,
      contentId: this.media?.id
    });
  }

  /**
   * Advance every future-facing absolute timestamp by `delta` ms. Used on resume
   * so a pause adds no real progress to any governance clock (freeze-and-resume).
   * Stopwatch anchors (_warningStartTime/_lockStartTime) shift too, so elapsed
   * durations exclude the paused span.
   */
  _shiftDeadlinesBy(delta) {
    if (!Number.isFinite(delta) || delta <= 0) return;
    if (this.meta && Number.isFinite(this.meta.deadline)) this.meta.deadline += delta;
    if (Number.isFinite(this._warningStartTime)) this._warningStartTime += delta;
    if (Number.isFinite(this._lockStartTime)) this._lockStartTime += delta;
    if (Number.isFinite(this._warningCooldownUntil)) this._warningCooldownUntil += delta;

    const cs = this.challengeState || {};
    const active = cs.activeChallenge;
    // A floor suspension already banks this entire interval, including any
    // nested playback pause. Shift challenge clocks exactly once on floor resume.
    const floorSuspended = active?.pauseReason === 'floor_unmet';
    if (!floorSuspended && Number.isFinite(cs.nextChallengeAt)) cs.nextChallengeAt += delta;

    if (active && !floorSuspended) {
      Object.keys(active.zoneHold || {}).forEach((id) => { active.zoneHold[id] += delta; });
      // HR challenge anchors
      if (Number.isFinite(active.expiresAt)) active.expiresAt += delta;
      if (Number.isFinite(active.startedAt)) active.startedAt += delta;
      // Cycle challenge clocks (tick delta source + state-debounce anchors)
      if (Number.isFinite(active._lastCycleTs)) active._lastCycleTs += delta;
      if (Number.isFinite(active._pendingSince)) active._pendingSince += delta;
      if (Number.isFinite(active._publishedAt)) active._publishedAt += delta;
      if (Number.isFinite(active._initFailSince)) active._initFailSince += delta;
      if (Number.isFinite(active.sensorUnavailableAt)) active.sensorUnavailableAt += delta;
      if (Number.isFinite(active._sensorRecoveryLastTs)) active._sensorRecoveryLastTs += delta;
    }
  }

  /**
   * Freeze (or resume) ALL governance while the video is paused for a reason
   * other than governance's own lock — a voice memo overlay or a manual pause
   * (issue 4). Freezing stops the grace countdown, challenge scheduling, the
   * active challenge timer, and the always-on base-requirement lock; resuming
   * continues exactly where it left off and re-evaluates immediately.
   */
  setPlaybackPaused(paused) {
    const next = Boolean(paused);
    if (next === this._timerPauseReasons.has('playback')) return;
    if (next) {
      this._pauseTimers('playback');
      this._updateGlobalState?.();
    } else {
      this._resumeTimers('playback');
      this._invalidateStateCache?.();
      this._triggerPulse?.();
    }
  }

  /**
   * Subscribe to playback events for timer coordination.
   * Call during configure() when subscribeToAppEvent is available.
   */
  _setupPlaybackSubscription(subscribeToAppEvent) {
    if (!subscribeToAppEvent || typeof subscribeToAppEvent !== 'function') {
      return;
    }

    // Clean up any existing subscriptions
    this._cleanupPlaybackSubscription();

    this._unsubscribeStalled = subscribeToAppEvent('playback:stalled', () => {
      this._pauseTimers();
    });

    this._unsubscribeRecovered = subscribeToAppEvent('playback:recovered', () => {
      this._resumeTimers();
    });

    getLogger().debug('governance.playback_subscription_setup');
  }

  /**
   * Clean up playback event subscriptions.
   */
  _cleanupPlaybackSubscription() {
    if (typeof this._unsubscribeStalled === 'function') {
      this._unsubscribeStalled();
      this._unsubscribeStalled = null;
    }
    if (typeof this._unsubscribeRecovered === 'function') {
      this._unsubscribeRecovered();
      this._unsubscribeRecovered = null;
    }
  }

  /**
   * Forget per-session alarm memory (the inert-requirement alarm is "once per
   * requirement per SESSION"). Called from FitnessSession.reset() at session
   * end — NOT from reset(), which also runs mid-session in evaluate()'s
   * no-policy branch and would let the alarm fire again within one session.
   */
  resetSessionAlarms() {
    this._requirementLiveness = null;
    // Session end: a supervisor seen in the last session is not present in the next.
    this._clearSupervisorHold();
  }

  reset() {
    this._clearTimers();
    this._cleanupPlaybackSubscription();
    if (this._zoneChangeDebounceTimer) {
      clearTimeout(this._zoneChangeDebounceTimer);
      this._zoneChangeDebounceTimer = null;
    }
    this.meta = {
      satisfiedOnce: false,
      deadline: null,
      gracePeriodTotal: null
    };
    this.challengeState = {
      activePolicyId: null,
      activePolicyName: null,
      selectionCursor: {},
      activeChallenge: null,
      nextChallengeAt: null,
      nextChallengeRemainingMs: null,
      nextChallenge: null,
      videoLocked: false,
      forceStartRequest: null,
      selectionRandomBag: {},
      challengeHistory: []
    };
    this.requirementSummary = {
      policyId: null,
      targetUserCount: null,
      requirements: [],
      activeCount: 0
    };
    this._setPhase('pending');
    this._latestInputs = {
      activeParticipants: [],
      userZoneMap: {},
      zoneRankMap: {},
      zoneInfoMap: {},
      totalCount: 0,
      equipmentCadenceMap: {},
      equipmentRiderMap: {},
      activityMetricMap: {}
    };
    this._lastEvaluationTs = null;
    this._timersPaused = false;
    this._timerPauseReasons = new Set();
    this._pausedAt = null;
    this._remainingMs = null;
    this._warningCooldownUntil = null;
    this._cooldownSuppressionLogged = false;
    this._activeRequirementIds.clear();
    this._cadenceFloorState.clear();
    this._unattendedPolicyState = { mediaId: this.media?.id ?? null, active: false, startupSatisfied: false };

    // State caching for performance - throttle recomputation to 200ms
    this._stateCache = null;
    this._stateCacheTs = 0;
    this._stateCacheThrottleMs = 200;
    this._stateVersion = 0; // Incremented on evaluate() to invalidate cache
    this._stateCacheVersion = -1; // Track which version the cache represents
    this._stateChangePending = false;
  }

  /**
   * Reset to idle state (null phase) without double phase transitions.
   * Use this instead of reset() + _setPhase(null) to avoid triggering
   * two separate phase change callbacks.
   *
   * Note: Preserves zoneRankMap and zoneInfoMap that were seeded during configure()
   * to ensure zone label fallbacks work even when no media/participants are present.
   */
  _resetToIdle() {
    // Preserve an active cycle challenge across reset. Cycle has its own
    // lifecycle (rider + RPM + phases) driven by equipment cadence, not by
    // media governance, so it should survive transitions to non-governed
    // media. Particularly relevant for the simulator popout, where a user
    // can trigger a cycle from any view.
    const preservedCycleChallenge = this.challengeState?.activeChallenge?.type === 'cycle'
      ? this.challengeState.activeChallenge
      : null;

    // Already idle — skip all work to avoid thousands of wasted onStateChange callbacks
    if (this.phase === null && !this.meta.satisfiedOnce && !this.challengeState.activeChallenge) {
      return;
    }
    this._clearTimers();
    this._cleanupPlaybackSubscription();
    if (this._zoneChangeDebounceTimer) {
      clearTimeout(this._zoneChangeDebounceTimer);
      this._zoneChangeDebounceTimer = null;
    }
    this.meta = {
      satisfiedOnce: false,
      deadline: null,
      gracePeriodTotal: null
    };
    this.challengeState = {
      activePolicyId: null,
      activePolicyName: null,
      selectionCursor: {},
      activeChallenge: preservedCycleChallenge,
      nextChallengeAt: null,
      nextChallengeRemainingMs: null,
      nextChallenge: null,
      videoLocked: false,
      forceStartRequest: null,
      selectionRandomBag: {},
      challengeHistory: []
    };
    this.requirementSummary = {
      policyId: null,
      targetUserCount: null,
      requirements: [],
      activeCount: 0
    };
    // Preserve zone maps that were seeded during configure()
    const preservedZoneRankMap = this._latestInputs?.zoneRankMap || {};
    const preservedZoneInfoMap = this._latestInputs?.zoneInfoMap || {};
    const preservedEquipmentCadenceMap = this._latestInputs?.equipmentCadenceMap || {};
    const preservedEquipmentRiderMap = this._latestInputs?.equipmentRiderMap || {};
    const preservedActivityMetricMap = this._latestInputs?.activityMetricMap || {};
    this._latestInputs = {
      activeParticipants: [],
      userZoneMap: {},
      zoneRankMap: preservedZoneRankMap,
      zoneInfoMap: preservedZoneInfoMap,
      totalCount: 0,
      equipmentCadenceMap: preservedEquipmentCadenceMap,
      equipmentRiderMap: preservedEquipmentRiderMap,
      activityMetricMap: preservedActivityMetricMap
    };
    this._lastEvaluationTs = null;
    this._timersPaused = false;
    this._timerPauseReasons = new Set();
    this._pausedAt = null;
    this._remainingMs = null;
    this._warningCooldownUntil = null;
    this._cooldownSuppressionLogged = false;
    this._stateCache = null;
    this._activeRequirementIds.clear();
    this._cadenceFloorState.clear();
    this._stateCacheTs = 0;
    this._stateCacheThrottleMs = 200;
    this._stateVersion = 0;
    this._stateCacheVersion = -1;
    this._stateChangePending = false;

    // Only set phase if actually changing to avoid unnecessary callbacks
    if (this.phase !== null) {
      this._setPhase(null);
    }
  }

  /**
   * Full cleanup for component unmount.
   */
  destroy() {
    this._clearSupervisorHold();
    this.reset();
    this._cleanupPlaybackSubscription();
  }

  get state() {
    return this._getCachedState();
  }

  /**
   * Returns cached state if still valid, otherwise recomputes.
   * Cache is invalidated after throttle period OR when evaluate() is called.
   */
  _getCachedState() {
    const now = this._now();
    const cacheAge = now - this._stateCacheTs;
    const watcherCount = Array.isArray(this._latestInputs.activeParticipants)
      ? this._latestInputs.activeParticipants.length
      : 0;
    const cachedWatcherCount = Array.isArray(this._stateCache?.watchers)
      ? this._stateCache.watchers.length
      : 0;
    if (watcherCount !== cachedWatcherCount) {
      this._stateVersion += 1; // Invalidate cache when watcher count changes
    }

    const cacheValid = this._stateCache
      && cacheAge < this._stateCacheThrottleMs
      && this._stateCacheVersion === this._stateVersion;
    
    if (cacheValid) {
      // Components now compute countdown from deadline timestamp themselves
      return this._stateCache;
    }
    
    // Recompute and cache
    this._stateCache = this._composeState();
    this._stateCacheTs = now;
    this._stateCacheVersion = this._stateVersion;
    return this._stateCache;
  }

  /**
   * Invalidate state cache - call this when significant state changes occur.
   * Fires onStateChange callback so React can re-render with fresh state.
   */
  _invalidateStateCache() {
    this._stateVersion++;
    if (this.callbacks.onStateChange && !this._stateChangePending) {
      this._stateChangePending = true;
      queueMicrotask(() => {
        this._stateChangePending = false;
        if (this.callbacks.onStateChange) {
          this.callbacks.onStateChange();
        }
      });
    }
  }

  /**
   * Compute a cue event (or null when there is no new cue this tick). Zone/HR
   * stages use stable tokens; cycle edges and cooldown-gated hurry emit once.
   * The React consumer dedupes tokens and owns playback through cue completion;
   * a later null descriptor is not a request to cancel the previous cue.
   *
   * Triggers, in precedence order (highest first):
   *   - governance_warning : the grace phase (screen blur + health bar) begins,
   *                          keyed to the warning episode. An impending lock
   *                          outranks any challenge cue.
   *   - challenge_complete : the (zone) challenge is satisfied / succeeded.
   *   - challenge_remaining: the challenge timer is within threshold_seconds of
   *                          expiring while still unsatisfied (the "hurry" cue).
   *   - challenge_start    : the challenge has appeared and is still pending,
   *                          before the remaining-threshold window.
   *
   * Cycle challenges map their lifecycle edges + a health-based hurry to the
   * cycle_start/cycle_end/cycle_fail/cycle_hurry cues via resolveCycleAudioCue.
   * For HR/zone challenges, failure is intentionally not a cue: the lock screen
   * (which pauses the video) already covers it.
   */
  _computeAudioDuck(challengeSnapshot) {
    if (!Array.isArray(this._audioCues) || this._audioCues.length === 0) {
      return null;
    }

    const emit = (cue, token, extra = {}) => {
      // The cue is recomputed on every state compose (~4/s) with the same
      // token; the consumer dedupes by token and plays it once, so log it once.
      if (token !== this._lastLoggedCueToken) {
        this._lastLoggedCueToken = token;
        getLogger().info('governance.audio_cue.fired', {
          cueId: cue.id,
          trigger: cue.trigger,
          token,
          ...extra
        });
      }
      return { cueId: cue.id, trigger: cue.trigger, sound: cue.sound, duckTo: cue.duckTo, volume: cue.volume, token };
    };

    // Governance grace phase (impending lock) takes precedence over challenge cues.
    if (this.phase === 'warning') {
      const cue = this._audioCues.find((c) => c.trigger === 'governance_warning');
      if (cue) {
        const episode = Number.isFinite(this._warningStartTime) ? this._warningStartTime : 0;
        return emit(cue, `${cue.id}:${episode}`);
      }
    }

    // Hard lock: the lock overlay owns the screen and the video is paused —
    // no cue of any kind (zone or cycle) should sound underneath it. Cues
    // resume once the phase leaves 'locked'.
    if (this.phase === 'locked') return null;

    // Cycle challenges: map the snapshot's lifecycle edges + a health-based
    // hurry to cue triggers (shared duck/SFX engine; see challengeAudioCues.js).
    if (!challengeSnapshot) return null;
    if (challengeSnapshot.type === 'cycle') {
      // Frozen health and decayed RPM during sensor recovery are not effort
      // failures. Suppress cycle edges/hurry before resolving or consuming its
      // cooldown; the authoritative base HR warning branch above still applies.
      if (challengeSnapshot.sensorUnavailable) return null;
      const cycleNow = this._now();
      const { trigger, cooldownUntil } = resolveCycleAudioCue(challengeSnapshot, {
        now: cycleNow,
        cooldownUntil: this._cycleHurryCooldownUntil || 0
      });
      this._cycleHurryCooldownUntil = cooldownUntil;
      if (!trigger) return null;
      const cue = this._audioCues.find((c) => c.trigger === trigger);
      if (!cue) return null;
      const chId = challengeSnapshot.id || 'cycle';
      const token = trigger === 'cycle_hurry'
        ? `${chId}:cycle_hurry:${Math.floor(cycleNow)}`
        : `${chId}:${cue.id}`;
      return emit(cue, token);
    }

    const { id: challengeId, status, remainingSeconds, requiredCount, actualCount, metUsers, missingUsers } = challengeSnapshot;
    const chId = challengeId || 'challenge';
    // The challenge clock is frozen during a warning/lock collision — stage
    // cues (start/hurry/complete) must not fire against a stopped clock.
    if (challengeSnapshot.paused) return null;
    // A brand-new challenge has no summary yet (actualCount null, empty user
    // lists) — that is "no data", not "satisfied". The list fallback therefore
    // requires at least one met user alongside an empty missing list.
    const satisfied = Number.isFinite(requiredCount) && Number.isFinite(actualCount)
      ? actualCount >= requiredCount
      : (Array.isArray(metUsers) && metUsers.length > 0
        && Array.isArray(missingUsers) && missingUsers.length === 0);

    // Complete: the challenge has been satisfied or reached success.
    if (status === 'success' || satisfied) {
      const cue = this._audioCues.find((c) => c.trigger === 'challenge_complete');
      return cue ? emit(cue, `${chId}:${cue.id}`) : null;
    }

    if (status !== 'pending' || !Number.isFinite(remainingSeconds)) return null;

    // Hurry: the challenge timer is within a configured threshold of expiring.
    const hurry = this._audioCues.find(
      (c) => c.trigger === 'challenge_remaining'
        && Number.isFinite(c.thresholdSeconds)
        && remainingSeconds <= c.thresholdSeconds
    );
    if (hurry) return emit(hurry, `${chId}:${hurry.id}`, { remainingSeconds, threshold: hurry.thresholdSeconds });

    // Start: the challenge is pending and not yet in the hurry window.
    const start = this._audioCues.find((c) => c.trigger === 'challenge_start');
    if (start) return emit(start, `${chId}:${start.id}`);

    return null;
  }

  _composeState() {
    const now = this._now();
    const summary = this.requirementSummary || {};
    const watchers = Array.isArray(this._latestInputs.activeParticipants)
      ? [...this._latestInputs.activeParticipants]
      : [];
    const countdownSecondsRemaining = this.meta && Number.isFinite(this.meta.deadline)
      ? Math.max(0, Math.round((this.meta.deadline - now) / 1000))
      : null;
    const gracePeriodTotal = this._getGracePeriodTotalSeconds();
    const challengeSnapshot = this._buildChallengeSnapshot(now);
    const nextChallengeSnapshot = this._buildNextChallengeSnapshot(now);

    const unsatisfied = Array.isArray(summary.requirements)
      ? summary.requirements.filter((rule) => rule && !rule.satisfied)
      : [];
    const combinedRequirements = [...unsatisfied];

    const lockRowsNormalized = normalizeRequirements(
      combinedRequirements,
      (a, b) => compareSeverity(a, b, { zoneRankMap: this._latestInputs.zoneRankMap || {} }),
      { zoneRankMap: this._latestInputs.zoneRankMap || {} }
    ).map((entry) => ({
      ...entry,
      participantKey: entry.participantKey || null,
      targetZoneId: entry.targetZoneId || entry.zone || null,
      severity: entry.severity != null ? entry.severity : this._getZoneRank(entry.targetZoneId)
    }));

    const enforceOneRowPerParticipant = (rows) => {
      const seen = new Map();
      const deduped = [];
      const dropped = [];
      rows.forEach((row) => {
        const missing = Array.isArray(row.missingUsers) ? row.missingUsers : [];
        if (!missing.length) {
          deduped.push({ ...row, missingUsers: [] });
          return;
        }
        const remaining = [];
        missing.forEach((name) => {
          const key = normalizeName(name);
          if (!key) return;
          if (seen.has(key)) {
            dropped.push({ participant: key, kept: seen.get(key), dropped: row.targetZoneId || row.zone || null });
            return;
          }
          seen.set(key, row.targetZoneId || row.zone || null);
          remaining.push(name);
        });
        if (remaining.length) {
          deduped.push({ ...row, missingUsers: remaining });
        }
      });
      if (dropped.length) {
        getLogger().warn('governance.dropped_duplicate_requirements', { dropped });
      }
      return deduped;
    };

    const lockRows = enforceOneRowPerParticipant(lockRowsNormalized);

    return {
      isGoverned: this._mediaIsGoverned(),
      status: this.phase || 'idle',
      playbackEvidence: this._playbackEvidence || null,
      labels: Array.isArray(this.media && this.media.labels) ? [...this.media.labels] : [],
      requirements: summary.requirements || [],
      lockRows,
      zoneRankMap: { ...(this._latestInputs.zoneRankMap || {}) },
      targetUserCount: summary.targetUserCount != null ? summary.targetUserCount : null,
      policyId: summary.policyId || null,
      policyName: this.challengeState?.activePolicyName || summary.policyId || null,
      activeUserCount: summary.activeCount != null ? summary.activeCount : 0,
      watchers,
      countdownSecondsRemaining,
      countdownSecondsTotal: gracePeriodTotal,
      deadline: this.meta?.deadline || null,
      gracePeriodTotal,
      // A cycle challenge pauses the video for ANY lock reason (health, ramp,
      // init, maintain) — videoLocked is the single governance pause authority,
      // decoupled from the overlay UX (resolveLockScreen / lockReason only steer
      // how the lock screen *looks*, not whether the video is paused). Keyed on
      // the published (debounced) cycleState so the pause and the lock overlay
      // surface together. Previously this was special-cased to lockReason ===
      // 'health', which left ramp/init locks showing a lock screen over a video
      // that kept playing.
      videoLocked: ((this.challengeState?.videoLocked || this._mediaIsGoverned())
          && this.phase !== 'unlocked' && this.phase !== 'warning')
        || (challengeSnapshot?.type === 'cycle'
            && challengeSnapshot?.cycleState === 'locked'
            && !challengeSnapshot?.sensorUnavailable
            // Only the floor backgrounds a cycle lock; a playback pause
            // (voice memo, stall) freezes its clock but keeps it locking.
            && challengeSnapshot?.pauseReason !== 'floor_unmet'),
      challengePaused: challengeSnapshot ? Boolean(challengeSnapshot.paused) : false,
      challenge: challengeSnapshot,
      audioDuck: this._computeAudioDuck(challengeSnapshot),
      challengeHistory: Array.isArray(this.challengeState?.challengeHistory)
        ? [...this.challengeState.challengeHistory]
        : [],
      challengeCountdownSeconds: challengeSnapshot ? challengeSnapshot.remainingSeconds : null,
      challengeCountdownTotal: challengeSnapshot ? challengeSnapshot.totalSeconds : null,
      nextChallenge: nextChallengeSnapshot,
      unattendedStart: this._buildUnattendedStartSnapshot(now),
      hrInactiveUsers: Array.isArray(this._latestInputs?.hrInactiveUsers) ? [...this._latestInputs.hrInactiveUsers] : []
    };
  }

  /**
   * D3 per-child start state for the display: who still has to reach the
   * startup zone once, and how long they have. Null unless the unattended
   * policy is active and the video has opened.
   */
  _buildUnattendedStartSnapshot(now) {
    const state = this._unattendedPolicyState;
    if (!state?.active || !state.startupSatisfied) return null;
    const settings = this.config?.unattended_policy || {};
    const zone = String(settings.startup_zone || 'hot').toLowerCase();
    const zoneInfo = this._getZoneInfo(zone);
    const children = {};
    // state.children keeps departed children too (their start survives a
    // rejoin), so this is NOT the live roster — consumers key by participant.
    Object.entries(state.children || {}).forEach(([id, child]) => {
      if (!child) return;
      if (child.started) {
        children[id] = { started: true, overdue: false, remainingMs: 0 };
        return;
      }
      const remainingMs = Math.max(0, CHILD_START_WINDOW_MS - (now - child.since));
      children[id] = { started: false, overdue: remainingMs === 0, remainingMs };
    });
    return { zone, zoneLabel: zoneInfo?.name || zone, children };
  }

  // Main evaluation loop, called periodically or on data change
  /**
   * Evaluate governance rules against current session state.
   * 
   * @param {Object} params
   * @param {string[]} params.activeParticipants - Array of userIds (stable, lowercase)
   * @param {Record<string, string>} params.userZoneMap - Map userId -> zoneId
   * @param {Record<string, number>} params.zoneRankMap - Map zoneId -> rank (higher is more intense)
   * @param {Record<string, Object>} params.zoneInfoMap - Map zoneId -> zone metadata
   * @param {number} params.totalCount - Total number of active participants
   * @param {Object.<string, {rpm: number, connected: boolean}>} input.equipmentCadenceMap - Latest cadence reading per equipment id. Default: {}.
   */
  evaluate({ activeParticipants, userZoneMap, zoneRankMap, zoneInfoMap, totalCount, hrInactiveUsers, guestIds, equipmentCadenceMap, equipmentRiderMap, activityMetricMap } = {}) {
    // Tag which code path triggered this evaluation (for prod log diagnostics)
    this._lastEvaluatePath = activeParticipants ? 'snapshot' : 'pulse';

    // Skip evaluation while timers are paused (playback stalled)
    if (this._timersPaused) {
      const challenge = this.challengeState?.activeChallenge;
      if (challenge && Array.isArray(activeParticipants) && userZoneMap) {
        this._invalidateChallengeHolds(challenge, activeParticipants, userZoneMap);
        this._invalidateStateCache();
      }
      getLogger().debug('governance.evaluate.skipped_paused', { phase: this.phase });
      return;
    }

    const now = this._now();
    // Governance is configured iff there are governed labels — the trigger.
    // governed_types alone (no labels) governs nothing (see governedContent.js).
    const hasGovernanceRules = this._governedLabelSet.size > 0;

    // Timer-driven pulses must age pressure-mat liveness as well as HR state.
    // A cached snapshot can otherwise remain `online: true` forever after the
    // relay disappears, because the disappearance itself produces no event.
    if (activityMetricMap === undefined && this.session?.getPressureMatSnapshots) {
      activityMetricMap = this.session.getPressureMatSnapshots(now);
    }
    // Same for cadence: a pulse that carried none would otherwise judge a
    // cadence_floor rider on the last snapshot's reading, or on nothing at all.
    if (equipmentCadenceMap === undefined && this.session?.getEquipmentCadenceMap) {
      equipmentCadenceMap = this.session.getEquipmentCadenceMap();
    }

    // Use canonical participant state from ParticipantRoster (SSOT).
    // This replaces reading session.roster and re-extracting IDs/zones.
    if (!activeParticipants && this.session?.getActiveParticipantState) {
      const state = this.session.getActiveParticipantState();
      activeParticipants = state.participants;
      userZoneMap = state.zoneMap;
      totalCount = state.totalCount;
      // Pulse path: take fresh hrInactiveUsers from the same call so the
      // lock-screen filter in useGovernanceDisplay sees current data, not the
      // stale snapshot value from _latestInputs.
      if (hrInactiveUsers === undefined && Array.isArray(state.hrInactiveUsers)) {
        hrInactiveUsers = state.hrInactiveUsers;
      }
      // Pulse path: carry guest ids from the same canonical state so the engine
      // keeps guests out of the subject set (never required, never blamed),
      // consistent with the snapshot path's guestIds payload.
      if (guestIds === undefined && Array.isArray(state.guestIds)) {
        guestIds = state.guestIds;
      }
    }

    // BUGFIX: Fall back to previous zoneRankMap/zoneInfoMap when not provided
    // This fixes internal _triggerPulse() calls which don't pass these maps
    let usedZoneRankMapFallback = false;
    let usedZoneInfoMapFallback = false;
    if (!zoneRankMap && this._latestInputs?.zoneRankMap) {
      zoneRankMap = this._latestInputs.zoneRankMap;
      usedZoneRankMapFallback = true;
    }
    if (!zoneInfoMap && this._latestInputs?.zoneInfoMap) {
      zoneInfoMap = this._latestInputs.zoneInfoMap;
      usedZoneInfoMapFallback = true;
    }
    // DIAGNOSTIC: Log when fallback is used (helps diagnose race conditions)
    if (usedZoneRankMapFallback || usedZoneInfoMapFallback) {
      getLogger().debug('governance.evaluate.used_cached_zone_maps', {
        usedZoneRankMapFallback,
        usedZoneInfoMapFallback,
        cachedZoneRankMapSize: Object.keys(zoneRankMap || {}).length,
        cachedZoneInfoMapSize: Object.keys(zoneInfoMap || {}).length
      });
    }

    // Ensure defaults (these now only apply if _latestInputs also didn't have them)
    activeParticipants = activeParticipants || [];
    userZoneMap = userZoneMap || {};
    zoneRankMap = zoneRankMap || {};
    zoneInfoMap = zoneInfoMap || {};
    totalCount = totalCount || activeParticipants.length;

    // W3 — Defensive INACTIVE-device filter at the governance boundary.
    //
    // Per 2026-05-26 guest-mode-ux audit Decision §4: an INACTIVE card
    // (device signal silent ≥10s, gray card in the UI) MUST NOT count as a
    // current participant for governance evaluation. Both upstream call sites
    // — ParticipantRoster.getActiveParticipantState() (pulse path) and
    // FitnessSession._evaluateGovernance() (snapshot path) — already filter
    // these out. This guard is belt-and-suspenders for the SNAPSHOT path
    // only: it re-applies the filter so a future upstream refactor cannot
    // accidentally regress §4 by letting INACTIVE IDs leak into
    // base-requirement / min-participants evaluation.
    //
    // The pulse path is intentionally skipped — the participant SET comes from
    // getActiveParticipantState() (canonical state), never from session.roster
    // (enforced by tests/isolated/domain/fitness/governance-canonical-state.unit.test.mjs).
    // The roster is read elsewhere only to decorate evidence/lock logs
    // (_capturePlaybackEvidence, _getParticipantStates).
    if (this._lastEvaluatePath === 'snapshot'
        && Array.isArray(this.session?.roster)
        && activeParticipants.length > 0) {
      const inactiveIds = new Set();
      for (const entry of this.session.roster) {
        if (!entry) continue;
        const id = entry.id || entry.profileId;
        if (!id) continue;
        if (entry.isActive === false || entry.inactiveSince) {
          inactiveIds.add(id);
        }
      }
      if (inactiveIds.size > 0) {
        const before = activeParticipants.length;
        const filtered = activeParticipants.filter((pid) => !inactiveIds.has(pid));
        if (filtered.length !== before) {
          getLogger().debug('governance.evaluate.inactive_filtered', {
            beforeCount: before,
            afterCount: filtered.length,
            droppedIds: activeParticipants.filter((pid) => inactiveIds.has(pid))
          });
          activeParticipants = filtered;
          // Keep totalCount in sync — `active: all` and min_participants
          // both use this as the denominator.
          totalCount = activeParticipants.length;
        }
      }
    }

    // DIAGNOSTIC: Warn if zoneRankMap is empty but we have participants
    // This was the exact bug condition - zones not configured, causing false warnings
    if (activeParticipants.length > 0 && Object.keys(zoneRankMap).length === 0) {
      getLogger().warn('governance.evaluate.empty_zoneRankMap', {
        activeParticipantCount: activeParticipants.length,
        phase: this.phase,
        hasGovernanceRules,
        usedZoneRankMapFallback: usedZoneRankMapFallback || false
      });
    }

    // Zone enrichment and ghost filtering removed:
    // - Second-pass zone enrichment via getParticipantProfile is redundant —
    //   the roster already includes ZoneProfileStore data via _buildZoneLookup().
    // - Ghost filter (removing participants without zone data) is redundant —
    //   isActive from ParticipantRoster is the authority, not zone-data presence.
    //   Removing it fixes the startup bug where participants without zone data
    //   (because zones haven't arrived yet) were incorrectly excluded.

    // Classification must use this payload before any requirement or phase
    // decision, including paths that return before the final input capture.
    this._latestInputs.guestIds = Array.isArray(guestIds) ? [...guestIds] : [];
    this._cancelGuestChallenge(activeParticipants);

    // Capture zone maps early so _getZoneRank()/_getZoneInfo() work during evaluation
    // (Previously stored only after evaluation, causing first-call misses)
    if (zoneRankMap && Object.keys(zoneRankMap).length > 0) {
      this._latestInputs.zoneRankMap = zoneRankMap;
    }
    if (zoneInfoMap && Object.keys(zoneInfoMap).length > 0) {
      this._latestInputs.zoneInfoMap = zoneInfoMap;
    }
    // Capture equipmentCadenceMap early so it survives no-media/no-participant early-exit paths.
    // Only update when a map is in hand — pulse-timer evaluate() calls read it from the session above
    // when they can, and must never overwrite the last good snapshot with an empty object.
    if (equipmentCadenceMap && typeof equipmentCadenceMap === 'object') {
      this._latestInputs.equipmentCadenceMap = { ...equipmentCadenceMap };
    }
    // Capture equipmentRiderMap early so claim-based rider selection works even when evaluation
    // exits early (no media, no rules, etc.). Like cadence, the
    // rider claim PERSISTS across ticks that omit it — a standing selector press stays active.
    if (equipmentRiderMap && typeof equipmentRiderMap === 'object') {
      this._latestInputs.equipmentRiderMap = { ...equipmentRiderMap };
    }
    if (activityMetricMap && typeof activityMetricMap === 'object') {
      this._latestInputs.activityMetricMap = { ...activityMetricMap };
    }

    // Build evalContext so _setPhase logging reads current data (not stale _latestInputs)
    const evalContext = { userZoneMap, zoneRankMap, zoneInfoMap, activeParticipants };

    // Manual cycle tick: keep a manually-triggered cycle ticking even when
    // the surrounding governance early-returns. This is what the demo relies
    // on: the user's Plex video isn't governed, but the cycle SM should still
    // advance based on RPM input alone.
    const tickManualCycle = () => {
      const active = this.challengeState?.activeChallenge;
      if (!active || active.type !== 'cycle' || !active.manualTrigger) return;
      // Reconcile a changed standing claim in the early-exit (no-media) path as well.
      const _claimManual = this._latestInputs?.equipmentRiderMap?.[active.equipment];
      if (_claimManual && _claimManual !== active.rider) {
        // swapCycleRider self-gates on non-terminal state; let it decide.
        this.swapCycleRider(_claimManual, { force: true });
      }
      const filtered = this._filteredCadenceFor(active.equipment, this._now());
      const equipmentRpm = filtered.rpm;
      active.currentRpm = equipmentRpm;
      if (this._updateCycleSensorRecovery(active, this._now())) {
        this._updateGlobalState();
        return;
      }
      this._evaluateCycleChallenge(active, {
        equipmentRpm,
        cadenceFlags: filtered.flags,
        activeParticipants: this._latestInputs?.activeParticipants || [],
        userZoneMap: this._latestInputs?.userZoneMap || {},
        baseReqSatisfiedForRider: true,
        baseReqSatisfiedGlobal: true
      });
      // Propagate currentRpm + phaseProgressPct so window globals reflect.
      active.currentRpm = equipmentRpm;
      const phase = active.generatedPhases?.[active.currentPhaseIndex];
      active.phaseProgressPct = phase?.maintainSeconds
        ? Math.min(1.0, (active.phaseProgressMs || 0) / (phase.maintainSeconds * 1000))
        : 0;
      this._updateGlobalState();
    };

    // 1. Check if media is governed
    if (!this.media || !this.media.id || !hasGovernanceRules) {
      getLogger().sampled('governance.evaluate.no_media_or_rules', {
        hasMedia: !!(this.media && this.media.id),
        hasGovernanceRules
      }, { maxPerMinute: 2, aggregate: true });
      this._resetToIdle();
      tickManualCycle();
      return;
    }

    // Kiosk-bound governance: off-kiosk (dev/test) we never lock — go idle and
    // bail so content always plays freely while developing. this.media is left
    // intact so re-enabling on the kiosk re-engages cleanly.
    if (!this._governanceEnabled) {
      getLogger().sampled('governance.evaluate.disabled_non_kiosk', {
        contentId: this.media?.id
      }, { maxPerMinute: 1, aggregate: true });
      this._resetToIdle();
      return;
    }

    // Ungoverned takeover (CycleGame race owns the screen): go fully dormant
    // even though this.media still points at the paused governed video.
    // Without this the engine keeps evaluating HR zones and firing challenges
    // over the race (see 2026-06-06 audit). this.media is preserved so the
    // next un-suspended evaluate() re-engages on the same video.
    if (this._suspended) {
      getLogger().sampled('governance.evaluate.suspended', {
        contentId: this.media?.id
      }, { maxPerMinute: 2, aggregate: true });
      this._resetToIdle();
      return;
    }

    const hasGovernedMedia = this._mediaIsGoverned();
    if (!hasGovernedMedia) {
      getLogger().sampled('governance.evaluate.media_not_governed', {
        contentId: this.media?.id
      }, { maxPerMinute: 2, aggregate: true });
      this._resetToIdle();
      tickManualCycle();
      return;
    }

    // 2. Check participants. An engaged equipment requirement is itself a
    // governance subject, so it may continue even without an HR broadcaster.
    const zeroParticipantPolicy = activeParticipants.length === 0 ? this._chooseActivePolicy(0) : null;
    const hasEngagedActivityRequirement = Boolean(zeroParticipantPolicy?.requirements?.some((requirement) =>
      requirement?.type === 'activity_rate'
      && requirement.enabled !== false
      && this._latestInputs?.activityMetricMap?.[requirement.equipment]?.engaged
    ));
    if (activeParticipants.length === 0 && !hasEngagedActivityRequirement) {
      // Already pending with no participants — skip redundant work to avoid feedback loop
      if (this.phase === 'pending' && this._latestInputs?.activeParticipants?.length === 0) {
        return;
      }
      getLogger().sampled('governance.evaluate.no_participants', {}, { maxPerMinute: 2, aggregate: true });

      // DIAGNOSTIC: Log if zone maps are empty when pre-populating
      const zoneInfoMapSize = Object.keys(zoneInfoMap || {}).length;
      const zoneRankMapSize = Object.keys(zoneRankMap || {}).length;
      if (zoneInfoMapSize === 0 || zoneRankMapSize === 0) {
        getLogger().warn('governance.evaluate.empty_zone_maps_on_prepopulate', {
          zoneInfoMapSize,
          zoneRankMapSize,
          hasSessionSnapshot: !!this.session?.snapshot?.zoneConfig,
          snapshotZoneCount: this.session?.snapshot?.zoneConfig?.length || 0
        });
      }

      // Don't call reset() here - it clears satisfiedOnce which breaks grace period logic.
      // If user had satisfied requirements before, we want to preserve that so the
      // grace period countdown can continue when participants return with low HR.
      
      // FIX: Pre-populate requirements from policy even without participants.
      // This ensures lock screen shows proper zone labels (e.g., "Active") immediately,
      // rather than falling back to "Target zone" for ~2 seconds until HR data arrives.
      const activePolicy = this._chooseActivePolicy(0);
      if (activePolicy) {
        const baseRequirement = activePolicy.baseRequirement || {};
        const prePopulatedRequirements = this._buildRequirementShell(
          activePolicy.requirements || baseRequirement,
          zoneRankMap || {},
          zoneInfoMap || {}
        );

        // Log what we pre-populated for debugging
        if (prePopulatedRequirements.length > 0) {
          const firstReq = prePopulatedRequirements[0];
          getLogger().debug('governance.evaluate.prepopulated_requirements', {
            count: prePopulatedRequirements.length,
            firstZone: firstReq?.zone,
            firstZoneLabel: firstReq?.zoneLabel,
            hasProperLabel: firstReq?.zoneLabel !== firstReq?.zone
          });
        }

        this.requirementSummary = {
          policyId: activePolicy.id,
          targetUserCount: activePolicy.minParticipants,
          requirements: prePopulatedRequirements,
          activeCount: 0
        };
      } else {
        // No policy applies: drop the summary so an earlier policyId doesn't
        // survive and read as "waiting for riders" (sidebar keys on policyId).
        this.requirementSummary = { policyId: null, targetUserCount: null, requirements: [], activeCount: 0 };
      }

      this._clearTimers();
      if (this.challengeState.activeChallenge) {
        this._suspendChallengeForFloor(this.challengeState.activeChallenge, now, activeParticipants, userZoneMap);
        this.challengeState.videoLocked = false;
      }
      this._setPhase('pending', evalContext);
      // Capture latest inputs so UI (watchers) reflects the current empty state
      this._latestInputs = {
        activeParticipants: [],
        userZoneMap: userZoneMap || {},
        zoneRankMap: zoneRankMap || {},
        zoneInfoMap: zoneInfoMap || {},
        totalCount: totalCount || 0,
        hrInactiveUsers: Array.isArray(hrInactiveUsers) ? [...hrInactiveUsers] : [],
        equipmentCadenceMap: equipmentCadenceMap && typeof equipmentCadenceMap === 'object'
          ? { ...equipmentCadenceMap }
          : (this._latestInputs?.equipmentCadenceMap || {}),
        equipmentRiderMap: equipmentRiderMap && typeof equipmentRiderMap === 'object'
          ? { ...equipmentRiderMap }
          : (this._latestInputs?.equipmentRiderMap || {}),
        activityMetricMap: activityMetricMap && typeof activityMetricMap === 'object'
          ? { ...activityMetricMap }
          : (this._latestInputs?.activityMetricMap || {}),
      };
      this._invalidateStateCache();
      // No polling needed here - governance is reactive via TreasureBox mutation callback
      // in FitnessContext, which calls _triggerPulse() to re-evaluate when HR data arrives.
      return;
    }

    // 3. Choose Policy
    let activePolicy = this._chooseActivePolicy(totalCount);
    // Held for the zone evaluator, which is called far below and takes its
    // arguments positionally — threading one more flag through six call sites
    // would be a worse trade than remembering which policy is in force.
    this._activePolicy = activePolicy;
    if (!activePolicy) {
      this.reset();
      this._setPhase('pending', evalContext);
      return;
    }
    activePolicy = this._applyUnattendedPolicy(activePolicy, activeParticipants, userZoneMap);

    // 4. Update Challenge State Context
    if (this.challengeState.activePolicyId !== activePolicy.id) {
      this._clearTimers(); // Clear challenge timer specifically?
      this.challengeState.activePolicyId = activePolicy.id;
      this.challengeState.activePolicyName = activePolicy.name || activePolicy.id;
      this.challengeState.selectionCursor = {};
      this.challengeState.activeChallenge = null;
      this.challengeState.nextChallengeAt = null;
      this.challengeState.nextChallengeRemainingMs = null;
      this.challengeState.nextChallenge = null;
      this.challengeState.videoLocked = false;
    }

    // 5. Evaluate Base Requirements
    const baseRequirement = activePolicy.baseRequirement || {};
    const { summaries, allSatisfied, justEngaged } = this._evaluateRequirementSet(
      activePolicy.requirements || baseRequirement,
      activeParticipants,
      userZoneMap,
      zoneRankMap,
      zoneInfoMap,
      totalCount
    );

    this.requirementSummary = {
      policyId: activePolicy.id,
      targetUserCount: activePolicy.minParticipants,
      requirements: summaries,
      activeCount: activeParticipants.length
    };

    // 6. Determine Phase
    const activeChallengeForPhase = this.challengeState.activeChallenge;
    const failedStepSensorUnavailable = activeChallengeForPhase?.type === 'step'
      && !this._latestInputs?.activityMetricMap?.[activeChallengeForPhase.equipment]?.online;
    const challengeForcesRed = activeChallengeForPhase?.status === 'failed'
      && !failedStepSensorUnavailable;
    const defaultGrace = this.config.grace_period_seconds || 0;
    const baseGraceSeconds = Number.isFinite(baseRequirement.grace_period_seconds) ? baseRequirement.grace_period_seconds : defaultGrace;
    if (justEngaged && !allSatisfied && summaries.every((summary) => summary.type === 'activity_rate' || summary.satisfied)) {
      // First use receives the ordinary governance grace instead of locking
      // while the rolling SPM window fills.
      this.meta.satisfiedOnce = true;
    }

    if (challengeForcesRed && allSatisfied) {
      // Failed challenge -> locked, but only once the floor is satisfied; an unmet
      // floor owns the phase (6bb1f83d42).
      if (this.timers.governance) clearTimeout(this.timers.governance);
      this.meta.deadline = null;
      this.meta.gracePeriodTotal = null;
      this._setPhase('locked', evalContext);
    } else if (allSatisfied) {
      // Requirements met -> unlocked immediately (no hysteresis delay)
      this.meta.satisfiedOnce = true;
      this.meta.deadline = null;
      this.meta.gracePeriodTotal = null;
      this._cooldownSuppressionLogged = false;
      this._setPhase('unlocked', evalContext);
    } else if (!this.meta.satisfiedOnce) {
      // Never been satisfied -> pending
      this.meta.deadline = null;
      this.meta.gracePeriodTotal = null;
      this._setPhase('pending', evalContext);
    } else {
      // Was satisfied, now failing -> warning with grace period
      // Check warning cooldown: if recently dismissed a warning, suppress re-entry
      const inCooldown = this._warningCooldownUntil && now < this._warningCooldownUntil;
      if (inCooldown) {
        // Stay in current phase (unlocked) during cooldown
        // Don't clear satisfiedOnce so next eval after cooldown works normally
        if (!this._cooldownSuppressionLogged) {
          this._cooldownSuppressionLogged = true;
          const missingUsers = [...new Set(summaries
            .filter((summary) => !summary.satisfied)
            .flatMap((summary) => (Array.isArray(summary.missingUsers) ? summary.missingUsers : [])))];
          getLogger().info('governance.warning_suppressed', {
            contentId: this.media?.id ?? null,
            cooldownRemainingMs: this._warningCooldownUntil - now,
            missingUsers
          });
        }
      } else {
        let graceSeconds = baseGraceSeconds;
        if (!Number.isFinite(graceSeconds) || graceSeconds <= 0) {
          // No grace period configured -> locked immediately
          if (this.timers.governance) clearTimeout(this.timers.governance);
          this.meta.deadline = null;
          this.meta.gracePeriodTotal = null;
          this._setPhase('locked', evalContext);
        } else {
          // Start or continue grace period countdown
          // A failed-challenge lock stays locked when the floor also drops:
          // backgrounding the challenge must never open a fresh grace window.
          if (!Number.isFinite(this.meta.deadline) && this.phase !== 'locked') {
            this.meta.deadline = now + graceSeconds * 1000;
            this.meta.gracePeriodTotal = graceSeconds;
          }

          if (!Number.isFinite(this.meta.deadline)) {
            if (this.timers.governance) clearTimeout(this.timers.governance);
            this.meta.gracePeriodTotal = null;
            this._setPhase('locked', evalContext);
          } else {
            const remainingMs = this.meta.deadline - now;
            if (remainingMs <= 0) {
              // Grace period expired -> locked
              if (this.timers.governance) clearTimeout(this.timers.governance);
              this.meta.deadline = null;
              this.meta.gracePeriodTotal = null;
              this._setPhase('locked', evalContext);
            } else {
              // Grace period active -> warning
              if (this.timers.governance) clearTimeout(this.timers.governance);
              this.timers.governance = setTimeout(() => this._triggerPulse(), remainingMs);
              this._setPhase('warning', evalContext);
            }
          }
        }
      }
    }

    // 7. Handle Challenges
    // Reconcile a changed standing claim: a physical re-press at any non-terminal
    // point in the challenge reassigns the active cycle rider (force = bypass
    // cooldown) so a tired rider can tag-team out.
    const _activeCycle = this.challengeState?.activeChallenge;
    if (_activeCycle && _activeCycle.type === 'cycle') {
      const _claim = this._latestInputs?.equipmentRiderMap?.[_activeCycle.equipment];
      if (_claim && _claim !== _activeCycle.rider) {
        // Tag-team: honor a rider-change press at any non-terminal point in the
        // challenge (swapCycleRider self-gates). force = bypass cooldown.
        this.swapCycleRider(_claim, { force: true });
      }
    }
    this._evaluateChallenges(activePolicy, activeParticipants, userZoneMap, zoneRankMap, zoneInfoMap, totalCount, evalContext, allSatisfied);

    // Once an activity requirement is latched, keep a low-rate clock running
    // even if both the mat and all HR broadcasters disappear. This ages SPM,
    // online state, the fail-open indicator, and the realtime card without
    // relying on a new sensor event to announce that the sensor went silent.
    const needsActivityPulse = activePolicy.requirements?.some((requirement) =>
      requirement?.type === 'activity_rate'
      && requirement.enabled !== false
      && this._latestInputs?.activityMetricMap?.[requirement.equipment]?.engaged
    );
    this._scheduleActivityPulse(needsActivityPulse ? 1000 : null);

    this._captureLatestInputs({
      activeParticipants,
      userZoneMap,
      zoneRankMap,
      zoneInfoMap,
      totalCount,
      hrInactiveUsers,
      guestIds,
      equipmentCadenceMap,
      equipmentRiderMap,
      activityMetricMap
    });

    // Invalidate state cache after evaluation completes
    this._invalidateStateCache();
  }

  _chooseActivePolicy(totalCount) {
    if (!this.policies.length) return null;
    let fallback = this.policies[0];
    let chosen = null;
    this.policies.forEach((policy) => {
      const threshold = Number.isFinite(policy.minParticipants) ? policy.minParticipants : 0;
      if (threshold <= totalCount) {
        if (!chosen || threshold > (Number.isFinite(chosen.minParticipants) ? chosen.minParticipants : -1)) {
          chosen = policy;
        }
      }
      if (!fallback) {
        fallback = policy;
      } else {
        const fallbackThreshold = Number.isFinite(fallback.minParticipants) ? fallback.minParticipants : Infinity;
        if (Number.isFinite(policy.minParticipants) && policy.minParticipants < fallbackThreshold) {
          fallback = policy;
        }
      }
    });
    return chosen || fallback;
  }

  /**
   * Whether a supervisor is present, holding a confirmed one for
   * `unattended_policy.supervisor_hold_seconds` (default 120) after their last
   * live reading. Only a supervisor seen on their own strap starts the hold
   * (classifySupervision already refuses one picked as a guest). The hold is
   * per session: resetSessionAlarms() clears it, engine.reset() does not.
   */
  _supervisorPresentWithHold(liveSupervision, settings = {}) {
    const now = this._now();
    const configured = Number(settings.supervisor_hold_seconds);
    const holdMs = Number.isFinite(configured) && configured >= 0 ? configured * 1000 : SUPERVISOR_HOLD_MS;
    if (liveSupervision?.supervised) {
      if (this._supervisorHoldLogged) {
        getLogger().info('governance.unattended.supervisor_hold_recovered', {
          contentId: this.media?.id ?? null,
          supervisorIds: liveSupervision.supervisorIds,
          goneMs: Number.isFinite(this._supervisorSeenAt) ? now - this._supervisorSeenAt : null,
        });
      }
      if (this._supervisorHoldTimer) {
        clearTimeout(this._supervisorHoldTimer);
        this._supervisorHoldTimer = null;
      }
      this._supervisorSeenAt = now;
      this._supervisorSeenIds = liveSupervision.supervisorIds;
      this._supervisorHoldLogged = false;
      return true;
    }
    if (!Number.isFinite(this._supervisorSeenAt) || holdMs <= 0) return false;
    const goneMs = now - this._supervisorSeenAt;
    if (goneMs < holdMs) {
      if (!this._supervisorHoldLogged) {
        this._supervisorHoldLogged = true;
        // Expiry must not wait for some other pulse: with no strap pulsing,
        // the room would stay "supervised" past the hold.
        if (this._supervisorHoldTimer) clearTimeout(this._supervisorHoldTimer);
        this._supervisorHoldTimer = setTimeout(() => {
          this._supervisorHoldTimer = null;
          this._triggerPulse();
        }, holdMs - goneMs + 50);
        getLogger().info('governance.unattended.supervisor_hold', {
          contentId: this.media?.id ?? null,
          supervisorIds: this._supervisorSeenIds || [],
          holdMs,
        });
      }
      return true;
    }
    if (this._supervisorHoldLogged) {
      getLogger().info('governance.unattended.supervisor_hold_expired', {
        contentId: this.media?.id ?? null,
        supervisorIds: this._supervisorSeenIds || [],
        goneMs,
      });
    }
    this._supervisorSeenAt = null;
    this._supervisorHoldLogged = false;
    return false;
  }

  _clearSupervisorHold() {
    if (this._supervisorHoldTimer) clearTimeout(this._supervisorHoldTimer);
    this._supervisorHoldTimer = null;
    this._supervisorSeenAt = null;
    this._supervisorHoldLogged = false;
  }

  /** An in-progress challenge that belongs to the ordinary policy, not the kids-alone schedule. */
  _keepableActiveChallenge() {
    const active = this.challengeState.activeChallenge;
    if (!active || active.status !== 'pending') return null;
    if (String(active.configId || '').startsWith('__unattended')) return null;
    return active;
  }

  /**
   * The unattended policy switched on or off. On stand-down an ordinary
   * challenge in progress carries on (the restored policy still schedules
   * it). Anything else ends, recorded as cancelled — never silently dropped.
   */
  _endChallengeForPolicySwitch(reason) {
    const active = this.challengeState.activeChallenge;
    if (!active) return;
    if (reason === 'unattended_stood_down' && this._keepableActiveChallenge()) return;
    if (active.status === 'pending') {
      const now = this._now();
      this.challengeState.challengeHistory.push({
        id: active.id, type: active.type || 'zone', status: 'cancelled', cancelReason: reason,
        zone: active.zone ?? null, equipment: active.equipment ?? null, rider: active.rider ?? null,
        startedAt: active.startedAt, completedAt: now,
      });
      if (this.challengeState.challengeHistory.length > 20) {
        this.challengeState.challengeHistory.splice(0, this.challengeState.challengeHistory.length - 20);
      }
      this.session?.logEvent?.('challenge_cancelled', {
        challengeId: active.id, type: active.type || 'zone', reason,
      }, now);
      getLogger().info('governance.challenge.cancelled', {
        id: active.id, type: active.type || 'zone', reason,
      });
    }
    this.challengeState.activeChallenge = null;
    this.challengeState.videoLocked = false;
  }

  /**
   * Strengthen a governed video's policy whenever no configured parent/admin
   * is in the live roster. The first real child to reach Hot opens playback;
   * after that, configured all-child zone challenges cycle on a fixed interval.
   * Guests and configured exemptions are intentionally not eligible to open
   * the startup gate or satisfy the recurring challenge.
   */
  _applyUnattendedPolicy(policy, activeParticipants, userZoneMap) {
    const settings = this.config?.unattended_policy || {};
    const superusers = new Set((this.config?.superusers || []).map(normalizeName));
    const enabled = settings.enabled !== false && superusers.size > 0;
    const guestIds = new Set(this._latestInputs?.guestIds || []);
    // A supervisor counts only on their own strap: one picked in the guest
    // picker (no PIN) is a guest, or a child could "pick Mom" to escape.
    const liveSupervision = classifySupervision({
      participantIds: activeParticipants, supervisorIds: [...superusers], guestIds: [...guestIds],
    });
    const adminPresent = this._supervisorPresentWithHold(liveSupervision, settings);
    const exemptUsers = new Set((this.config?.exemptions || []).map(normalizeName));
    const eligibleChildren = activeParticipants.filter((id) =>
      !guestIds.has(id)
      && !superusers.has(normalizeName(id))
      && !exemptUsers.has(normalizeName(id))
    );
    // Guests never unlock governed content by themselves: a guest on the roster
    // keeps the policy engaged even with no eligible child, and the start gate
    // (which only eligible children can satisfy) keeps the video locked. An
    // exempt-only roster gets the normal policy.
    const guestPresent = activeParticipants.some((id) => guestIds.has(id));
    const shouldApply = enabled && !adminPresent && (eligibleChildren.length > 0 || guestPresent);
    const state = this._unattendedPolicyState || {
      mediaId: this.media?.id ?? null,
      active: false,
      startupSatisfied: false,
    };

    if (!shouldApply) {
      if (state.active) {
        getLogger().info('governance.unattended.stood_down', {
          contentId: this.media?.id ?? null,
          reason: adminPresent ? 'admin_present' : (eligibleChildren.length === 0 ? 'no_eligible_child' : 'disabled'),
          keptChallengeId: this._keepableActiveChallenge()?.id ?? null,
        });
        // An ordinary challenge in progress (a cycle ride, a zone push)
        // carries on under the restored policy; a kids-alone one ends with
        // its policy, recorded as cancelled.
        this._endChallengeForPolicySwitch('unattended_stood_down');
        this.challengeState.nextChallenge = null;
        this.challengeState.nextChallengeAt = null;
        this.challengeState.nextChallengeRemainingMs = null;
        this.challengeState.videoLocked = false;
      }
      const mediaId = this.media?.id ?? null;
      this._unattendedPolicyState = {
        mediaId,
        active: false,
        startupSatisfied: false,
        // A child who leaves and rejoins within the same video keeps their start.
        children: state.mediaId === mediaId ? (state.children || {}) : {},
      };
      return policy;
    }

    if (!state.active) {
      state.active = true;
      state.startupSatisfied = false;
      state.mediaId = this.media?.id ?? null;
      if (this.timers.governance) clearTimeout(this.timers.governance);
      this.timers.governance = null;
      this.meta.satisfiedOnce = false;
      this.meta.deadline = null;
      this.meta.gracePeriodTotal = null;
      getLogger().info('governance.unattended.engaged', {
        contentId: state.mediaId,
        endedChallengeId: this.challengeState.activeChallenge?.id ?? null,
      });
      this._endChallengeForPolicySwitch('unattended_engaged');
      this.challengeState.nextChallenge = null;
      this.challengeState.nextChallengeAt = null;
      this.challengeState.nextChallengeRemainingMs = null;
      this.challengeState.videoLocked = false;
    }

    const startupZone = String(settings.startup_zone || 'hot').toLowerCase();
    const startupRank = this._getZoneRank(startupZone);
    const now = this._now();
    const currentMediaId = this.media?.id ?? null;
    if (state.mediaId !== currentMediaId) {
      state.mediaId = currentMediaId;
      state.startupSatisfied = false;
      state.children = {};
    }
    state.children = state.children || {};
    for (const id of eligibleChildren) {
      const rank = this._getZoneRank(userZoneMap?.[id]);
      const child = state.children[id] || (state.children[id] = { since: now, started: false });
      if (!child.started && Number.isFinite(rank) && Number.isFinite(startupRank) && rank >= startupRank) {
        child.started = true;
        getLogger().info('governance.unattended.child_started', { contentId: state.mediaId, participantId: id });
      }
    }
    if (!state.startupSatisfied && Number.isFinite(startupRank)) {
      const achiever = eligibleChildren.find((id) => {
        const rank = this._getZoneRank(userZoneMap?.[id]);
        return Number.isFinite(rank) && rank >= startupRank;
      });
      if (achiever) {
        state.startupSatisfied = true;
        // The 120s window counts from the video opening for children already present.
        for (const child of Object.values(state.children)) {
          if (!child.started) child.since = now;
        }
        this._playbackEvidence = this._capturePlaybackEvidence(achiever, startupZone, 'startup_gate');
        getLogger().info('governance.unattended.startup_satisfied', {
          contentId: state.mediaId,
          participantId: achiever,
          zone: startupZone,
        });
      }
    }
    this._unattendedPolicyState = state;

    // No eligible child (guests only): nobody can hold the video open, even
    // after it was opened by a child who has since left.
    if (!state.startupSatisfied || eligibleChildren.length === 0) {
      return {
        ...policy,
        requirements: [
          ...(policy.requirements || []),
          { id: '__unattended_startup_hot', type: 'unattended_startup', zone: startupZone, rule: 1, eligibleChildren },
        ],
        challenges: [],
      };
    }

    const overdue = eligibleChildren.filter((id) => !state.children[id]?.started
      && now - state.children[id].since >= CHILD_START_WINDOW_MS);
    for (const id of overdue) {
      if (!state.children[id].overdueLogged) {
        state.children[id].overdueLogged = true;
        getLogger().info('governance.unattended.child_start_overdue', { contentId: state.mediaId, participantId: id });
      }
    }
    const childStartRequirement = overdue.length
      ? [{ id: '__unattended_child_start', type: 'unattended_startup', zone: startupZone, rule: 'all', eligibleChildren: overdue }]
      : [];

    const intervalSeconds = Math.max(1, Math.round(Number(settings.challenge_interval_seconds) || 180));
    const timeAllowedSeconds = Math.max(1, Math.round(Number(settings.challenge_time_allowed_seconds) || 90));
    const configuredChallengeZones = Array.isArray(settings.challenge_zones)
      ? settings.challenge_zones
      : ['warm', startupZone];
    const challengeZones = [...new Set(configuredChallengeZones
      .map((zone) => String(zone || '').toLowerCase())
      .filter((zone) => Number.isFinite(this._getZoneRank(zone))))];
    const effectiveChallengeZones = challengeZones.length > 0 ? challengeZones : [startupZone];
    // One or two children must all make it; with three or more, "most" keeps a
    // single straggler from locking everyone (still named in missingUsers).
    const groupRule = eligibleChildren.length >= 3 ? 'most' : 'all';
    return {
      ...policy,
      requirements: [...(policy.requirements || []), ...childStartRequirement],
      challenges: [{
        id: '__unattended_zone_cycle',
        intervalRangeSeconds: [intervalSeconds, intervalSeconds],
        minParticipants: 1,
        selectionType: 'cyclic',
        // The kids-alone cycle exists to demand effort on a fixed beat. The
        // 20-BPM feasibility gate would skip (or downgrade) hot whenever the
        // children are coasting — which is exactly when it should fire.
        skipFeasibility: true,
        selections: effectiveChallengeZones.map((zone, index) => ({
          id: `__unattended_${zone}_${index}`,
          type: 'zone',
          zone,
          rule: groupRule,
          timeAllowedSeconds,
          weight: 1,
          label: `${groupRule === 'most' ? 'Most' : 'All'} ${zone}`,
        })),
      }],
    };
  }

  /**
   * Build requirement structure from policy config WITHOUT participant data.
   * Used to pre-populate lock screen with proper zone labels before HR arrives.
   * 
   * @param {Object} requirementMap - Policy's baseRequirement map (zone -> rule)
   * @param {Object} zoneRankMap - Map of zoneId -> rank
   * @param {Object} zoneInfoMap - Map of zoneId -> zone metadata (name, color, etc.)
   * @returns {Array} - Array of requirement objects with zone labels but no participant data
   */
  _buildRequirementShell(requirementMap, _zoneRankMap, _zoneInfoMap) {
    const definitions = Array.isArray(requirementMap)
      ? requirementMap
      : Object.entries(requirementMap || {})
        .filter(([key]) => key !== 'grace_period_seconds')
        .map(([zone, rule], index) => ({ id: `legacy_${index}`, type: 'zone', zone, rule }));
    return definitions.map((definition) => {
      // A cadence_floor gate cannot be armed before participant data exists —
      // arming requires a claimed rider with a live strap and a ride already in
      // progress. It contributes nothing to a pre-HR lock screen shell.
      if (definition?.type === 'cadence_floor') return null;
      if (definition?.type === 'activity_rate') {
        const snap = this._latestInputs?.activityMetricMap?.[definition.equipment];
        if (!definition.enabled || !snap?.engaged) return null;
        return {
          id: definition.id,
          type: 'activity_rate',
          equipment: definition.equipment,
          zone: null,
          zoneLabel: 'Step Mat',
          targetZoneId: null,
          severity: definition.minimum,
          rule: 'minimum',
          ruleLabel: `Keep ${Math.round(definition.minimum)} SPM`,
          requiredCount: definition.minimum,
          actualCount: Number(snap.stepsPerMinute) || 0,
          metUsers: [],
          missingUsers: [],
          suspended: !snap.online,
          satisfied: !snap.online,
        };
      }
      const zoneKey = definition?.zone;
      const rule = definition?.rule;
      const zoneId = zoneKey ? String(zoneKey).toLowerCase() : null;
      if (!zoneId) return null;

      const requiredRank = this._getZoneRank(zoneId);
      const zoneInfo = this._getZoneInfo(zoneId);

      return {
        zone: zoneId,
        zoneLabel: zoneInfo?.name || zoneId,
        targetZoneId: zoneId,
        participantKey: null,
        severity: Number.isFinite(requiredRank) ? requiredRank : null,
        rule,
        ruleLabel: this._describeRule(rule, 0),
        requiredCount: null, // Unknown until we have participant count
        actualCount: 0,
        metUsers: [],
        missingUsers: [], // Empty - no participants to be missing yet
        satisfied: false
      };
    }).filter(Boolean);
  }

  /**
   * Everyone who is demonstrably working RIGHT NOW on a step platform.
   *
   * Only counts a mat that is both `online` (the sensor is reporting) and
   * `active` (a step inside its own activity window) — a mat that saw two
   * hundred steps an hour ago is not evidence about this moment. The rider is
   * the claimed one, the same claim a `cadence_floor` uses, so equipment with a
   * `rider:` in config credits its rider without anyone pressing a selector.
   *
   * Opt-in per policy: `activity_satisfies_zone: false` turns it off for a
   * household that wants the heart-rate gate to mean heart rate and nothing
   * else.
   */
  _activityParticipants() {
    const credited = new Set();
    if (this._activePolicy?.activitySatisfiesZone === false) return credited;
    const metrics = this._latestInputs?.activityMetricMap || {};
    const riders = this._latestInputs?.equipmentRiderMap || {};
    Object.entries(metrics).forEach(([equipmentId, snapshot]) => {
      if (!snapshot?.online || !snapshot?.active) return;
      const rider = riders[equipmentId];
      if (rider) credited.add(String(rider));
    });
    return credited;
  }

  /**
   * A configured rule that has NEVER been able to apply is a wiring fault, and
   * it used to be indistinguishable from a rule that does not exist.
   *
   * The distinction that matters is not "did this stand down" — standing down
   * is healthy and happens constantly, every time a rider gets off. It is "has
   * this rule produced a summary even ONCE since the session began". A
   * cadence_floor that never armed reports nothing at all: `standDown()` only
   * logs when the latch was already armed, so a requirement wired to equipment
   * nobody can claim is silent forever. That is how a tricycle gate sat inert
   * for twenty-four minutes with a live sensor and a rider on it.
   *
   * At most one line per requirement per session, after a grace window — a
   * report of a broken rule, not a per-tick stream.
   */
  _noteRequirementInert(definition) {
    const id = definition?.id;
    if (!id) return;
    if (!this._requirementLiveness) this._requirementLiveness = new Map();
    const now = Date.now();
    const record = this._requirementLiveness.get(id)
      || { firstSeenAt: now, everActive: false, reported: false };
    this._requirementLiveness.set(id, record);
    if (record.everActive || record.reported) return;
    if (now - record.firstSeenAt < INERT_REQUIREMENT_GRACE_MS) return;
    record.reported = true;
    getLogger().warn('governance.requirement.inert', {
      requirementId: id,
      type: definition?.type || 'zone',
      equipment: definition?.equipment ?? null,
      inertForMs: now - record.firstSeenAt,
    });
  }

  /** A requirement that produced a summary is alive; it can never be inert. */
  _noteRequirementActive(definition) {
    const id = definition?.id;
    if (!id) return;
    if (!this._requirementLiveness) this._requirementLiveness = new Map();
    const record = this._requirementLiveness.get(id)
      || { firstSeenAt: Date.now(), everActive: false, reported: false };
    record.everActive = true;
    this._requirementLiveness.set(id, record);
  }

  _evaluateRequirementSet(requirementMap, activeParticipants, userZoneMap, zoneRankMap, zoneInfoMap, totalCount) {
    const definitions = Array.isArray(requirementMap)
      ? requirementMap
      : Object.entries(requirementMap || {})
        .filter(([key]) => key !== 'grace_period_seconds')
        .map(([zone, rule], index) => ({ id: `legacy_${index}`, type: 'zone', zone, rule }));
    if (!definitions.length) {
      // Only grace_period_seconds present, no actual zone requirements - treat as unsatisfied
      // to prevent resetting during an active grace period countdown
      return { summaries: [], allSatisfied: false, justEngaged: false };
    }
    const summaries = [];
    let allSatisfied = true;
    let justEngaged = false;
    this._configuredRequirementCount = definitions.length;
    definitions.forEach((definition) => {
      let summary = null;
      const definitionType = definition?.type || 'zone';
      if (definitionType === 'unattended_startup') {
        const zoneId = String(definition.zone || 'hot').toLowerCase();
        const requiredRank = this._getZoneRank(zoneId);
        const children = definition.eligibleChildren || [];
        const ruleAll = definition.rule === 'all';
        const required = ruleAll ? children.length : 1;
        const metUsers = children.filter((id) => {
          const rank = this._getZoneRank(userZoneMap?.[id]);
          return Number.isFinite(rank) && rank >= requiredRank;
        });
        summary = {
          id: definition.id,
          type: definitionType,
          zone: zoneId,
          zoneLabel: this._getZoneInfo(zoneId)?.name || zoneId,
          targetZoneId: zoneId,
          severity: requiredRank,
          rule: ruleAll ? 'all' : 1,
          ruleLabel: this._describeRule(ruleAll ? 'all' : 1, required),
          requiredCount: required,
          actualCount: metUsers.length,
          metUsers,
          missingUsers: children.filter((id) => !metUsers.includes(id)),
          satisfied: metUsers.length >= required,
        };
      } else if (definitionType !== 'zone') {
        summary = this.requirementTypes.evaluate(definitionType, definition, {
          activityMetricMap: this._latestInputs?.activityMetricMap || {},
          equipmentCadenceMap: this._latestInputs?.equipmentCadenceMap || {},
          equipmentRiderMap: this._latestInputs?.equipmentRiderMap || {},
          hrInactiveUsers: this._latestInputs?.hrInactiveUsers || [],
          activeParticipants,
          userZoneMap: userZoneMap || {},
          timestamp: Date.now(),
        });
        if (summary?.justEngaged) justEngaged = true;
      } else {
        summary = this._evaluateZoneRequirement(definition?.zone, definition?.rule, activeParticipants, userZoneMap, zoneRankMap, zoneInfoMap, totalCount);
        if (summary) summary.type = 'zone';
      }
      if (summary) {
        this._noteRequirementActive(definition);
        summaries.push(summary);
        if (!summary.satisfied) {
          allSatisfied = false;
        }
      } else {
        this._noteRequirementInert(definition);
      }
    });
    // BUG FIX: If we have requirement entries but produced no summaries, zoneRankMap may be
    // incomplete (race condition). Treat as unsatisfied to prevent accidentally clearing
    // an active grace period countdown.
    if (definitions.length > 0 && summaries.length === 0) {
      // A disengaged/disabled activity requirement is intentionally dormant,
      // not a failed requirement. Preserve the defensive fail-closed behavior
      // for zone definitions whose metadata has not loaded yet.
      const containsZoneRequirement = definitions.some((definition) => (definition?.type || 'zone') === 'zone');
      return { summaries: [], allSatisfied: !containsZoneRequirement, justEngaged };
    }
    return { summaries, allSatisfied, justEngaged };
  }

  _evaluateActivityRateRequirement(requirement, { activityMetricMap = {} } = {}) {
    const snap = activityMetricMap?.[requirement.equipment];
    const id = requirement.id || `activity_rate:${requirement.equipment}`;
    if (!requirement.enabled || !snap?.engaged) {
      this._activeRequirementIds.delete(id);
      return null;
    }
    const justEngaged = !this._activeRequirementIds.has(id);
    this._activeRequirementIds.add(id);
    const online = Boolean(snap.online);
    const actual = Number(snap.stepsPerMinute) || 0;
    const suspended = !online && requirement.offlinePolicy === 'suspend';
    return {
      id,
      type: 'activity_rate',
      equipment: requirement.equipment,
      metric: requirement.metric,
      zone: null,
      zoneLabel: 'Step Mat',
      targetZoneId: null,
      severity: requirement.minimum,
      rule: 'minimum',
      ruleLabel: suspended ? 'Sensor unavailable' : `Keep ${Math.round(requirement.minimum)} SPM`,
      requiredCount: requirement.minimum,
      actualCount: actual,
      currentRate: actual,
      targetRate: requirement.minimum,
      metUsers: [],
      missingUsers: [],
      suspended,
      justEngaged,
      satisfied: suspended || actual >= requirement.minimum,
    };
  }

  /**
   * Steady-state "you were riding, now you're not" gate for a cadence machine.
   *
   * WHY THIS EXISTS: the zone requirement governs heart rate, and a rider in
   * `governance.exemptions` is filtered out of it entirely — so an exempt kid
   * could sit on the tricycle doing nothing and no gate ever noticed. The cycle
   * CHALLENGE enforces RPM, but only episodically and only for a rider it
   * selected. This is the always-on counterpart.
   *
   * ARMED BY EVIDENCE, NOT BY ROSTER. It only bites someone this session has
   * already watched ride: a claimed rider (with a live HR strap unless the
   * requirement sets `require_rider_hr: false`) who has accumulated
   * `armSeconds` above `armMinRpm` on this equipment. That is why
   * bypassing the exemption here is not a loophole — there is proof of a ride
   * in progress, and the exemption exists to excuse people from an HR TARGET,
   * not to excuse them from continuing an activity they visibly started.
   * This is the ONE place a non-subject can land in `missingUsers`.
   *
   * PEDAL OR GET ACTIVE. Once armed, the rider is in good standing while EITHER
   * the rolling `windowSeconds` cadence is at least `movingMinRpm` (counted
   * from the crank's revolution counter — see `_cadenceFloorWindowRpm`), OR
   * their heart rate is in `orZone` or above. The idle clock starts from the
   * last moment they were doing either, and trips after `tripAfterSeconds`. A
   * trip clears only on the same terms, so a lone push of the pedal neither
   * resets the clock nor clears the warning (2026-10-21: a rider stopped for
   * 4.5 minutes nudging one revolution at a time and never locked).
   *
   * READING CADENCE HERE IS SUBTLE. `_readCadenceDevice` reports
   * `connected: false` within rpmZero (~1.2s) of the rider stopping, because
   * `lastSignificantActivity` only advances on non-zero cadence. So
   * "disconnected" is the STOP signal, not a reason to stand down — gating the
   * latch on `connected` would disarm the gate at exactly the moment it should
   * fire. Only `transportStalled` (no device anywhere is delivering) means
   * "cannot tell", and that suspends.
   *
   * A cadence sensor that genuinely dies reads the same as a rider who stopped.
   * That is accepted: the rider is required to be present with a live strap, a
   * warning precedes the lock, and a dead sensor on a machine someone is
   * actively riding is a fault the household should be told about.
   */
  _evaluateCadenceFloorRequirement(requirement, {
    equipmentCadenceMap = {},
    equipmentRiderMap = {},
    activeParticipants = [],
    hrInactiveUsers = [],
    userZoneMap = {},
    timestamp = Date.now(),
  } = {}) {
    const id = requirement.id || `cadence_floor:${requirement.equipment}`;
    const fresh = (riderId) => ({
      riderId, armedMs: 0, armed: false, lastTs: null,
      samples: [], lastRev: null, lastRevDevice: null,
      lastMotionTs: null, lastActiveTs: null, idleSince: null, tripped: false,
    });
    const state = this._cadenceFloorState.get(id) || fresh(null);

    const standDown = (reason) => {
      if (state.armed) {
        getLogger().info('governance.cadence_floor.disarmed', {
          requirementId: id, equipment: requirement.equipment, riderId: state.riderId, reason,
        });
      }
      this._cadenceFloorState.set(id, fresh(state.riderId));
      this._activeRequirementIds.delete(id);
      return null;
    };

    if (!requirement.enabled) return standDown('disabled');

    const riderId = equipmentRiderMap?.[requirement.equipment] || null;
    // Evidence belongs to the person who produced it. A new rider starts over.
    if (state.riderId !== riderId) Object.assign(state, fresh(riderId));
    if (!riderId) return standDown('unclaimed');
    if ((this._latestInputs.guestIds || []).includes(riderId)) return standDown('guest-rider');

    // With `require_rider_hr: false` the machine itself is the evidence: the
    // claimed rider need not wear a strap or be on the HR roster, because the
    // gate only arms after `armSeconds` of real riding on this equipment
    // (2026-11-28: a strapless child rode the tricycle, got off, and no gate
    // ever noticed — the floor stood down as 'rider_absent' every tick).
    if (requirement.requireRiderHr) {
      const present = (Array.isArray(activeParticipants) ? activeParticipants : []).includes(riderId);
      if (!present) return standDown('rider_absent');
      if ((Array.isArray(hrInactiveUsers) ? hrInactiveUsers : []).includes(riderId)) {
        return standDown('rider_hr_inactive');
      }
    }

    const cadence = equipmentCadenceMap?.[requirement.equipment] || null;
    // No cadence entry at all is not evidence of a stopped rider.
    if (!cadence) return standDown('no_cadence_source');
    if (cadence.transportStalled) {
      // Hold the latch — a starved pipeline says nothing about this rider — but
      // never accrue evidence or count down toward a lock on data we don't have.
      state.lastTs = timestamp;
      state.idleSince = null;
      // Unknown is not idle: the idle clock restarts when data resumes.
      state.lastMotionTs = timestamp;
      this._cadenceFloorState.set(id, state);
      if (!state.armed) return null;
      return this._cadenceFloorSummary(requirement, id, riderId, { suspended: true, windowRpm: 0 });
    }

    const rpm = Number(cadence.rpm) || 0;
    // `connected: false` without a stall = the cadence device went quiet = stopped.
    const liveRpm = cadence.connected ? rpm : 0;
    const elapsed = state.lastTs == null ? 0 : Math.max(0, timestamp - state.lastTs);
    state.lastTs = timestamp;

    const windowRpm = this._cadenceFloorWindowRpm(requirement, state, cadence, liveRpm, timestamp);

    if (!state.armed) {
      if (cadence.connected && rpm >= requirement.armMinRpm) state.armedMs += elapsed;
      if (state.armedMs >= requirement.armSeconds * 1000) {
        state.armed = true;
        getLogger().info('governance.cadence_floor.armed', {
          requirementId: id, equipment: requirement.equipment, riderId, armSeconds: requirement.armSeconds,
        });
      }
      state.idleSince = null;
      this._cadenceFloorState.set(id, state);
      if (!state.armed) {
        this._activeRequirementIds.delete(id);
        return null;
      }
    }

    // Either alternative keeps the rider in good standing: pedaling (judged on
    // the rolling window, so a lone push of the pedal cannot pass) or a heart
    // rate in `orZone` or above (off the bike, doing something else).
    const pedaling = windowRpm >= requirement.movingMinRpm;
    const riderZone = userZoneMap?.[riderId] || null;
    const orRank = requirement.orZone ? this._getZoneRank(requirement.orZone) : null;
    const riderRank = riderZone ? this._getZoneRank(riderZone) : null;
    const active = Number.isFinite(orRank) && Number.isFinite(riderRank) && riderRank >= orRank;
    if (active) state.lastActiveTs = timestamp;

    if (pedaling || active) {
      state.idleSince = null;
    } else if (state.idleSince == null) {
      // The idle clock runs from the last moment the rider was actually doing
      // something — the last revolution, or the last sample in `orZone` — not
      // from when the rolling average sank, which lags a clean stop.
      const lastDoing = Math.max(state.lastMotionTs ?? -Infinity, state.lastActiveTs ?? -Infinity);
      state.idleSince = Number.isFinite(lastDoing) ? Math.min(lastDoing, timestamp) : timestamp;
      getLogger().info('governance.cadence_floor.idle_started', {
        requirementId: id, equipment: requirement.equipment, riderId,
        windowRpm: Math.round(windowRpm), riderZone, idleForMs: timestamp - state.idleSince,
      });
    }

    const stoppedMs = state.idleSince == null ? 0 : timestamp - state.idleSince;
    const tripped = stoppedMs >= requirement.tripAfterSeconds * 1000;
    if (tripped && !state.tripped) {
      getLogger().info('governance.cadence_floor.tripped', {
        requirementId: id, equipment: requirement.equipment, riderId, stoppedMs,
        windowRpm: Math.round(windowRpm), riderZone,
      });
    } else if (!tripped && state.tripped) {
      getLogger().info('governance.cadence_floor.cleared', {
        requirementId: id, equipment: requirement.equipment, riderId,
        // `resumed`: a transport stall restarted the idle clock.
        reason: pedaling ? 'pedaling' : (active ? 'active' : 'resumed'), windowRpm: Math.round(windowRpm), riderZone,
      });
    }
    state.tripped = tripped;
    this._cadenceFloorState.set(id, state);

    const justEngaged = !this._activeRequirementIds.has(id);
    this._activeRequirementIds.add(id);
    const status = pedaling ? 'pedaling' : (active ? 'active' : 'idle');
    return this._cadenceFloorSummary(requirement, id, riderId, {
      tripped, justEngaged, stoppedMs, windowRpm, status, riderZone,
    });
  }

  /**
   * Rolling-window cadence for a cadence_floor, in RPM. Counts real crank
   * revolutions from the sensor's cumulative counter when it sends one: the
   * instantaneous RPM is held by the sensor for ~2.5s after every single push
   * (a lone nudge reads ~41 RPM for three packets), so it cannot tell a rider
   * from a fidget. Without a counter, averages the RPM samples in the window.
   * Records `state.lastMotionTs` for the idle clock either way.
   */
  _cadenceFloorWindowRpm(requirement, state, cadence, liveRpm, timestamp) {
    const windowMs = requirement.windowSeconds * 1000;
    const revs = Number(cadence.revolutions);
    const hasRevs = Number.isFinite(revs) && cadence.revolutions !== null;
    const device = cadence.deviceId ?? null;
    let turns = 0;
    if (hasRevs) {
      if (state.lastRev != null && state.lastRevDevice === device) {
        // 16-bit counter. A jump this large between samples is a resync, not riding.
        const delta = (revs - state.lastRev + 65536) % 65536;
        turns = delta <= 64 ? delta : 0;
      }
      state.lastRev = revs;
      state.lastRevDevice = device;
      if (turns > 0) state.lastMotionTs = timestamp;
    } else if (liveRpm > 0) {
      state.lastMotionTs = timestamp;
    }
    state.samples.push({ ts: timestamp, turns, rpm: liveRpm, counted: hasRevs });
    const cutoff = timestamp - windowMs;
    while (state.samples.length && state.samples[0].ts <= cutoff) state.samples.shift();

    // Mode by history, not by this sample: one reading without a counter must
    // not flip a counted window to the RPM average and read a rider as stopped.
    if (state.samples.some((s) => s.counted)) {
      const total = state.samples.reduce((sum, s) => sum + (s.counted ? s.turns : 0), 0);
      return (total * 60_000) / windowMs;
    }
    const rpmSamples = state.samples.filter((s) => !s.counted);
    if (!rpmSamples.length) return 0;
    return rpmSamples.reduce((sum, s) => sum + s.rpm, 0) / rpmSamples.length;
  }

  _cadenceFloorSummary(requirement, id, riderId, {
    tripped = false, suspended = false, justEngaged = false, stoppedMs = 0,
    windowRpm = 0, status = 'pedaling', riderZone = null,
  } = {}) {
    const label = requirement.label || 'Keep pedaling';
    const orZoneLabel = requirement.orZone
      ? (this._getZoneInfo(requirement.orZone)?.name || requirement.orZone)
      : null;
    return {
      id,
      type: 'cadence_floor',
      equipment: requirement.equipment,
      metric: 'rpm',
      zone: null,
      zoneLabel: requirement.label || 'Pedaling',
      targetZoneId: null,
      // The alternative that also satisfies this requirement — the display
      // targets it so a rider off the bike sees how close their HR is.
      orZone: requirement.orZone,
      orZoneLabel,
      riderZone,
      severity: requirement.armMinRpm,
      rule: 'minimum',
      ruleLabel: suspended ? 'Sensor unavailable' : label,
      requiredCount: 1,
      actualCount: tripped ? 0 : 1,
      currentRate: Math.round(windowRpm),
      targetRate: requirement.movingMinRpm,
      riderId,
      stoppedMs,
      status: suspended ? 'suspended' : status,
      metUsers: tripped ? [] : [riderId],
      // The one deliberate exception to "an exempt rider is never blamed" — see
      // the evaluator's header for why the evidence latch makes this fair.
      missingUsers: tripped ? [riderId] : [],
      suspended,
      justEngaged,
      satisfied: suspended || !tripped,
    };
  }

  _evaluateZoneRequirement(zoneKey, rule, activeParticipants, userZoneMap, zoneRankMap, zoneInfoMap, totalCount) {
    const zoneId = zoneKey ? String(zoneKey).toLowerCase() : null;
    if (!zoneId) return null;
    const requiredRank = this._getZoneRank(zoneId);
    if (!Number.isFinite(requiredRank)) return null;

    const isSubject = this._buildSubjectFilter(activeParticipants);
    const metUsers = [];
    const metViaActivity = [];
    let subjectMetCount = 0;
    const activityMet = this._activityParticipants();
    activeParticipants.forEach((participantId) => {
      const participantZoneId = userZoneMap[participantId];
      if (!participantZoneId) {
        // Runs every tick (~5-10Hz). A rider with no committed zone yet (just
        // joined, untagged strap, a guest) used to log a warn on EVERY tick —
        // ~50 per session for one guest. A non-subject can't satisfy or be
        // blamed by steady-state, so its miss is debug; a subject's stays a
        // warn, rate-limited.
        // (Separate event names: sampling budgets are per event name, so a
        // guest's misses must not spend a subject's warn budget.)
        const subject = isSubject(participantId);
        getLogger().sampled(subject ? 'participant.zone.lookup_failed' : 'participant.zone.lookup_failed_nonsubject', {
          key: participantId,
          availableKeys: Object.keys(userZoneMap),
          caller: 'GovernanceEngine._evaluateZoneRequirement'
        }, { maxPerMinute: subject ? 6 : 1, aggregate: true, level: subject ? 'warn' : 'debug' });
      }
      const participantRank = this._getZoneRank(participantZoneId);
      // STEPPING COUNTS. A zone is a heart-rate band, and a heart-rate band is
      // a proxy for "is this person working" that fails exactly where it is
      // needed most: the youngest riders wear the least reliable straps, and a
      // dropped strap read as "not participating" while they stepped. Live mat
      // activity answers the same question directly, so it satisfies the
      // requirement — but it does NOT invent a zone. Writing a nominal band
      // onto someone with no pulse reading would put "Active" beside an empty
      // heart rate on every readout downstream. The credit stays here, in
      // governance, and says so in `metViaActivity`.
      const met = (Number.isFinite(participantRank) && participantRank >= requiredRank) || activityMet.has(participantId);
      if (met) {
        if (participantRank < requiredRank) metViaActivity.push(participantId);
        metUsers.push(participantId);
        if (isSubject(participantId)) subjectMetCount++;
      }
    });

    const subjectCount = activeParticipants.filter(isSubject).length;
    // A guest can appear alone (or outlast the registered riders). That must
    // be neutral, never a warning/lock: guests may earn a challenge win but
    // must never create a blocker or punishment.
    const cls = this._classifyParticipants(activeParticipants);
    const anchorMissing = subjectCount === 0 && cls.exempt.length > 0;
    const requiredCount = anchorMissing ? 1 : subjectCount === 0
      ? 0
      : this._normalizeRequiredCount(rule, totalCount, activeParticipants);
    // Steady-state: only SUBJECTS satisfy it (guests/exempt can't clear the
    // always-on requirement — anti-cheat). They are also never blamed.
    const satisfied = !anchorMissing && subjectMetCount >= requiredCount;
    const missingUsers = activeParticipants.filter((participantId) =>
      !metUsers.includes(participantId) && isSubject(participantId)
    );
    const zoneInfo = this._getZoneInfo(zoneId);

    // Diagnostic: steady-state is satisfied/blamed by SUBJECTS only. Log the
    // classification whenever a non-subject is present or the requirement is
    // unmet (the interesting cases), so a real session can verify guests/exempt
    // neither satisfy nor get blamed here. Rate-limited (runs ~5-10Hz).
    if (cls.guests.length || cls.exempt.length || !satisfied) {
      getLogger().sampled('governance.steadystate_eval', {
        zone: zoneId,
        rule,
        requiredCount,
        subjectMetCount,
        satisfied,
        subjects: cls.subjects,
        guests: cls.guests,     // never blamed; do NOT satisfy steady-state
        exempt: cls.exempt,     // never blamed; do NOT satisfy steady-state
        missingUsers            // subjects-only
      }, { maxPerMinute: 12, aggregate: true });
    }

    return {
      zone: zoneId,
      zoneLabel: zoneInfo?.name || zoneId,
      targetZoneId: zoneId,
      participantKey: null,
      severity: requiredRank,
      rule,
      ruleLabel: this._describeRule(rule, requiredCount),
      requiredCount,
      actualCount: subjectMetCount,
      eligibleMetUsers: metUsers.filter(isSubject),
      ...(anchorMissing ? { reason: 'non_exempt_contributor_required' } : {}),
      metUsers,
      missingUsers,
      satisfied
    };
  }

  /**
   * Challenge zone scoring. Unlike steady-state, the numerator counts EVERY
   * eligible participant who met the zone (subjects + guests + exempt) — a guest
   * can fill the group tally, and can satisfy it alone. When subjects are
   * present they set requiredCount, and only subjects appear in missingUsers.
   */
  evaluateChallengeZone(challenge, activeParticipants, userZoneMap, totalCount) {
    const zoneId = challenge.zone;
    const zoneInfo = this._getZoneInfo(zoneId);
    const requiredRank = this._getZoneRank(zoneId) ?? 0;
    const isSubject = this._buildSubjectFilter(activeParticipants);

    // A rider counts only after holding the zone for challenge_hold_seconds
    // continuously within this challenge (0 = instant). Dropping out resets.
    // A challenge may carry its own hold (set at start when it was already met
    // — see _alreadyMetHoldSeconds); otherwise the configured hold applies.
    const holdSetting = Number(challenge.holdSeconds ?? this.config?.challenge_hold_seconds ?? 0);
    const holdMs = (Number.isFinite(holdSetting) && holdSetting >= 0 ? holdSetting : 0) * 1000;
    const now = this._now();
    challenge.zoneHold = challenge.zoneHold || {};
    // The already-met hold (challenge.holdSeconds) exists only to keep a
    // challenge from completing on its first tick. A rider whose HR straddles
    // the zone boundary must not lose it to one sub-zone sample — that turned
    // an instant win into a failed challenge and a video lock. Brief dips (up
    // to challenge_hold_dip_grace_seconds, default 3) keep the hold; a longer
    // one resets it. A configured challenge_hold_seconds keeps its strict
    // reset-on-any-dip contract.
    const dipGraceSetting = Number(this.config?.challenge_hold_dip_grace_seconds ?? 3);
    const dipGraceMs = challenge.holdSeconds != null && Number.isFinite(dipGraceSetting) && dipGraceSetting > 0
      ? dipGraceSetting * 1000
      : 0;
    challenge.zoneDipAt = challenge.zoneDipAt || {};
    const inZone = [];
    activeParticipants.forEach((participantId) => {
      const pRank = this._getZoneRank(userZoneMap[participantId]);
      if (Number.isFinite(pRank) && pRank >= requiredRank) {
        inZone.push(participantId);
        delete challenge.zoneDipAt[participantId];
        if (challenge.zoneHold[participantId] == null) challenge.zoneHold[participantId] = now;
      } else if (dipGraceMs > 0 && challenge.zoneHold[participantId] != null) {
        if (challenge.zoneDipAt[participantId] == null) challenge.zoneDipAt[participantId] = now;
        if (now - challenge.zoneDipAt[participantId] <= dipGraceMs) {
          inZone.push(participantId); // a brief dip: the hold keeps running
        } else {
          delete challenge.zoneHold[participantId];
          delete challenge.zoneDipAt[participantId];
        }
      } else {
        delete challenge.zoneHold[participantId];
        delete challenge.zoneDipAt[participantId];
      }
    });
    // Riders who left the session lose their hold too.
    Object.keys(challenge.zoneHold).forEach((id) => {
      if (!activeParticipants.includes(id)) {
        delete challenge.zoneHold[id];
        delete challenge.zoneDipAt[id];
      }
    });
    const holdProgressByUser = Object.fromEntries(inZone.map((id) => {
      const elapsedMs = Math.min(holdMs, Math.max(0, now - challenge.zoneHold[id]));
      return [id, { elapsedMs, remainingMs: holdMs - elapsedMs, totalMs: holdMs }];
    }));
    const metUsers = inZone.filter((id) => holdProgressByUser[id].remainingMs === 0);
    const holding = inZone.filter((id) => !metUsers.includes(id));
    // Time until the earliest in-progress hold completes, so the caller can
    // pulse then instead of waiting for the challenge deadline.
    const holdRemainingMs = holding.length
      ? Math.max(0, holdMs - (now - Math.min(...holding.map((id) => challenge.zoneHold[id]))))
      : null;

    const requiredCount = this._challengeRequiredCount(challenge, totalCount, activeParticipants);
    const cls = this._classifyParticipants(activeParticipants);
    // Owner ruling (2026-10-29): guests and exempt riders are never punished,
    // but they DO count toward winning. A guest alone in the zone satisfies the
    // challenge — there is no "a subject must also contribute" anchor here
    // (that anchor cost three video locks while a household member rode as a
    // guest). The steady-state anti-cheat in _evaluateZoneRequirement still
    // stands: only subjects clear the always-on requirement.
    const satisfied = metUsers.length >= requiredCount;
    const missingUsers = activeParticipants.filter((participantId) =>
      !metUsers.includes(participantId) && isSubject(participantId)
    );

    // Diagnostic: challenges count EVERY eligible met participant (group tally),
    // so log which non-subjects (guests/exempt) fed the count, plus the
    // subjects-only missingUsers, whenever a non-subject is present or it's unmet.
    // Lets a real session confirm a guest's contribution counts but never blames.
    const nonSubjectContributors = metUsers.filter(
      (id) => cls.guests.includes(id) || cls.exempt.includes(id)
    );
    if (cls.guests.length || cls.exempt.length || !satisfied) {
      getLogger().sampled('governance.challenge_eval', {
        zone: zoneId,
        rule: challenge.rule,
        requiredCount,
        actualCount: metUsers.length,   // eligible numerator
        satisfied,
        metUsers,
        holding,                        // in zone, hold not yet complete
        holdMs,
        nonSubjectContributors,         // guests/exempt whose in-zone HR fed the tally
        missingUsers,                   // subjects-only
        subjects: cls.subjects,
        guests: cls.guests,
        exempt: cls.exempt
      }, { maxPerMinute: 12, aggregate: true });
    }

    return {
      satisfied,
      metUsers,
      missingUsers,
      holding,
      holdRemainingMs,
      holdProgressByUser,
      actualCount: metUsers.length,
      requiredCount,
      zoneLabel: zoneInfo?.name || zoneId
    };
  }

  /**
   * If a zone challenge would be satisfied the instant it starts and no hold is
   * configured, return the hold (seconds) it must require instead —
   * `challenge_already_met_hold_seconds` (default 10). Otherwise null.
   * Pure: reads the zone map, never mutates the challenge.
   */
  _alreadyMetHoldSeconds(challenge, activeParticipants = [], userZoneMap = {}, totalCount = 0) {
    if (!challenge?.zone) return null;
    const configured = Number(this.config?.challenge_hold_seconds ?? 0);
    if (Number.isFinite(configured) && configured > 0) return null;
    const requiredRank = this._getZoneRank(challenge.zone) ?? 0;
    const inZone = (activeParticipants || []).filter((id) => {
      const rank = this._getZoneRank(userZoneMap?.[id]);
      return Number.isFinite(rank) && rank >= requiredRank;
    });
    const requiredCount = this._challengeRequiredCount(challenge, totalCount, activeParticipants);
    if (inZone.length < requiredCount) return null;
    const setting = Number(this.config?.challenge_already_met_hold_seconds ?? 10);
    return Number.isFinite(setting) && setting > 0 ? setting : 10;
  }

  /**
   * A "subject" is a participant who is governed: registered, NOT in
   * config.exemptions, and NOT a guest. Only subjects can be required
   * (denominator) or blamed (missingUsers). Guests/exempt are eligible for
   * challenge credit but never carry a negative consequence.
   * Exempt match is by normalized name (exemptions are usernames); guest match
   * is by participant id (the ids that arrive in activeParticipants).
   * @returns {(participantId: string) => boolean}
   */
  _buildSubjectFilter(activeParticipants) {
    const guestIds = new Set(this._latestInputs?.guestIds || []);
    // Exemptions never turn into obligations when the other riders leave.
    const exemptUsers = (this.config?.exemptions || []).map((u) => normalizeName(u));
    return (participantId) =>
      !guestIds.has(participantId) &&
      !exemptUsers.includes(normalizeName(participantId));
  }

  /**
   * Split active participants into subjects / guests / exempt for diagnostic
   * logging. Mirrors _buildSubjectFilter's rules so the logs explain exactly WHY
   * a participant was (not) counted/blamed. Guests match by id (guestIds);
   * exempt match by normalized username (config.exemptions).
   * @returns {{ subjects: string[], guests: string[], exempt: string[] }}
   */
  _classifyParticipants(activeParticipants = []) {
    const exemptUsers = (this.config?.exemptions || []).map((u) => normalizeName(u));
    const guestSet = new Set(this._latestInputs?.guestIds || []);
    const subjects = [];
    const guests = [];
    const exempt = [];
    for (const id of activeParticipants) {
      if (guestSet.has(id)) guests.push(id);
      else if (exemptUsers.includes(normalizeName(id))) exempt.push(id);
      else subjects.push(id);
    }
    return { subjects, guests, exempt };
  }

  _normalizeRequiredCount(rule, totalCount, activeParticipants = []) {
    // Only subjects (registered, non-exempt, non-guest) count toward the
    // denominator — guests/exempt never raise the bar.
    let effectiveCount = totalCount;
    if (Array.isArray(activeParticipants) && activeParticipants.length > 0) {
      const isSubject = this._buildSubjectFilter(activeParticipants);
      effectiveCount = activeParticipants.filter(isSubject).length;
    }

    if (typeof rule === 'number' && Number.isFinite(rule)) {
      return Math.min(Math.max(0, Math.round(rule)), effectiveCount);
    }
    if (typeof rule === 'string') {
      const normalized = rule.toLowerCase().trim();
      if (normalized === 'all') return effectiveCount;
      if (normalized === 'majority' || normalized === 'most') {
        return Math.max(1, Math.ceil(effectiveCount * 0.5));
      }
      if (normalized === 'some') {
        return Math.max(1, Math.ceil(effectiveCount * 0.3));
      }
      if (normalized === 'any') {
        return 1;
      }
      const numeric = Number(rule);
      if (Number.isFinite(numeric)) {
        return Math.min(Math.max(0, Math.round(numeric)), effectiveCount);
      }
    }
    return effectiveCount;
  }

  /**
   * The count a running zone challenge needs. The bar is fixed when the
   * challenge starts (challenge.requiredCount, the number the toast shows): a
   * rider who joins or becomes a subject mid-challenge never raises it. It can
   * still fall when riders leave, so the challenge stays winnable.
   * Field case 2026-11-27: "some warm" started at 1 of 3; a fourth strap came
   * online during the floor pause, the live count became 2, and one rider in
   * Warm no longer cleared a challenge that said 1.
   */
  _challengeRequiredCount(challenge, totalCount, activeParticipants = []) {
    const live = this._normalizeChallengeRequiredCount(challenge?.rule, totalCount, activeParticipants);
    const frozen = Number(challenge?.requiredCount);
    return Number.isFinite(frozen) && frozen > 0 ? Math.min(live, frozen) : live;
  }

  _normalizeChallengeRequiredCount(rule, totalCount, activeParticipants = []) {
    // A visitor's presence must never raise a failure threshold. With subjects
    // present, all target forms use their count; every rider still earns credit.
    // Guest-only scoring remains positive-only; the scheduler below never starts
    // or retains a blocking challenge for that roster.
    const subjects = activeParticipants.filter(this._buildSubjectFilter(activeParticipants));
    const eligibleCount = subjects.length || (Array.isArray(activeParticipants) && activeParticipants.length > 0
      ? activeParticipants.length
      : Math.max(0, Number(totalCount) || 0));
    if (typeof rule === 'number' && Number.isFinite(rule)) {
      return Math.min(Math.max(0, Math.round(rule)), eligibleCount);
    }
    if (typeof rule === 'string') {
      const normalized = rule.toLowerCase().trim();
      if (normalized === 'all') return eligibleCount;
      if (normalized === 'majority' || normalized === 'most') return Math.max(1, Math.ceil(eligibleCount * 0.5));
      if (normalized === 'some') return Math.max(1, Math.ceil(eligibleCount * 0.3));
      if (normalized === 'any') return eligibleCount > 0 ? 1 : 0;
      const numeric = Number(rule);
      if (Number.isFinite(numeric)) return Math.min(Math.max(0, Math.round(numeric)), eligibleCount);
    }
    return eligibleCount;
  }

  _describeRule(rule, requiredCount) {
    if (typeof rule === 'number' && Number.isFinite(rule)) {
      return `${requiredCount} participant${requiredCount === 1 ? '' : 's'}`;
    }
    if (typeof rule === 'string') {
      const normalized = rule.toLowerCase().trim();
      switch (normalized) {
        case 'all': return 'All participants';
        case 'majority': return `Majority (${requiredCount})`;
        case 'most': return `Most (${requiredCount})`;
        case 'some': return `Some (${requiredCount})`;
        case 'any': return 'Any participant';
        default: break;
      }
    }
    return `${requiredCount} participant${requiredCount === 1 ? '' : 's'}`;
  }

  /**
   * Evaluate a vibration-based challenge against the current tracker state.
   * @param {Object} selection - { vibration: equipmentId, criteria, target, count? }
   * @returns {boolean} Whether the challenge criteria are satisfied
   */
  _evaluateVibrationChallenge(selection) {
    if (!selection?.vibration || !this.session?.getVibrationTracker) return false;
    const tracker = this.session.getVibrationTracker(selection.vibration);
    if (!tracker) return false;

    const snap = tracker.snapshot;
    const criteria = selection.criteria;
    const target = Number(selection.target);

    if (!Number.isFinite(target) || target <= 0) return false;

    switch (criteria) {
      case 'duration':
        return snap.sessionDurationMs >= target * 1000;

      case 'impacts':
        return snap.estimatedImpacts >= target;

      case 'intensity': {
        const count = Number(selection.count) || 1;
        const hits = (snap.recentIntensityHistory || []).filter((entry) => {
          const magnitude = typeof entry === 'number' ? entry : entry?.magnitude;
          return Number.isFinite(magnitude) && magnitude >= target;
        });
        return hits.length >= count;
      }

      default:
        getLogger().warn('governance.vibration_challenge.unknown_criteria', { criteria });
        return false;
    }
  }

  _awardStepChallengeBonus(challenge, summary, userZoneMap) {
    if (challenge?.type !== 'step' || !summary?.assignedUserId || !this.session?.treasureBox?.awardBonus) return null;
    const userId = summary.assignedUserId;
    const zoneId = userZoneMap?.[userId] || null;
    const zone = zoneId ? this._getZoneInfo(zoneId) : null;
    const baseRings = Number(zone?.rings);
    const multiplier = Number(challenge.rewardMultiplier ?? 1);
    const rings = baseRings * (Number.isFinite(multiplier) ? Math.max(0, multiplier) : 1);
    if (!zone || !Number.isFinite(rings) || rings <= 0) {
      challenge.reward = { awarded: false, reason: zone ? 'zone_has_no_rings' : 'no_completion_zone', userId, zoneId };
      return challenge.reward;
    }
    const result = this.session.treasureBox.awardBonus({
      idempotencyKey: `${challenge.id}:${userId}:completion`,
      userId,
      rings,
      zoneId,
      color: zone.color,
      source: 'step_challenge',
      metadata: { challengeId: challenge.id, equipmentId: challenge.equipment, metric: challenge.metric },
    });
    challenge.reward = { ...result, userId, zoneId, multiplier };
    return challenge.reward;
  }

  _pickIntervalMs(rangeSeconds) {
    if (!Array.isArray(rangeSeconds) || rangeSeconds.length < 2) return 180000;
    const min = rangeSeconds[0];
    const max = rangeSeconds[1];
    const randomSeconds = Math.floor(this._random() * (max - min + 1)) + min;
    return randomSeconds * 1000;
  }

  _pickInRange([min, max]) {
    if (min === max) return min;
    return Math.floor(this._random() * (max - min + 1)) + min;
  }

  _generateCyclePhases(selection) {
    if (Array.isArray(selection.explicitPhases) && selection.explicitPhases.length) {
      const phases = selection.explicitPhases.map(p => ({ ...p }));
      getLogger().info('governance.cycle.phases_generated', {
        selectionId: selection.id,
        sequenceType: selection.sequenceType,
        phaseCount: phases.length,
        phases: phases.map(({ hiRpm, loRpm, rampSeconds, maintainSeconds }) => ({
          hiRpm, loRpm, rampSeconds, maintainSeconds
        }))
      });
      return phases;
    }
    const count = this._pickInRange(selection.segmentCount);
    const [minHi, maxHi] = selection.hiRpmRange;
    let hiValues;
    switch (selection.sequenceType) {
      case 'progressive':
      case 'regressive': {
        const span = maxHi - minHi;
        const stepBase = count > 1 ? span / (count - 1) : 0;
        hiValues = Array.from({ length: count }, (_, i) => {
          const jitter = (this._random() - 0.5) * 0.1 * span; // ±5%
          return Math.round(minHi + stepBase * i + jitter);
        });
        if (selection.sequenceType === 'regressive') hiValues.reverse();
        break;
      }
      case 'constant': {
        const v = this._pickInRange([minHi, maxHi]);
        hiValues = Array(count).fill(v);
        break;
      }
      case 'random':
      default:
        hiValues = Array.from({ length: count }, () => this._pickInRange([minHi, maxHi]));
    }
    const ratio = selection.loRpmRatio ?? 0.75;
    const phases = hiValues.map(hiRpm => ({
      hiRpm: Math.max(1, Math.min(300, hiRpm)),
      loRpm: Math.round(hiRpm * ratio),
      rampSeconds: this._pickInRange(selection.rampSeconds),
      maintainSeconds: this._pickInRange(selection.segmentDurationSeconds)
    }));
    getLogger().info('governance.cycle.phases_generated', {
      selectionId: selection.id,
      sequenceType: selection.sequenceType,
      phaseCount: phases.length,
      phases: phases.map(({ hiRpm, loRpm, rampSeconds, maintainSeconds }) => ({
        hiRpm, loRpm, rampSeconds, maintainSeconds
      }))
    });
    return phases;
  }

  /**
   * Start a cycle challenge: pick a rider from equipment's eligible users (minus
   * those still on cooldown), generate phases, and build the initial activeChallenge
   * object in the 'init' cycleState.
   *
   * This method does NOT mutate challengeState.activeChallenge — that wiring is
   * performed by the evaluator in a later task. It simply produces the structure.
   *
   * @param {Object} selection - Normalized cycle selection (from _normalizePolicies)
   * @param {Object} [ctx] - Context fields: { policyId, policyName, configId, forceRiderId }
   * @returns {Object} Either the activeChallenge object on success, or
   *   { ok: false, reason } where reason is one of:
   *   'equipment_not_found', 'no_eligible_riders',
   *   'force_rider_not_eligible', 'all_riders_on_cooldown'.
   */
  _startCycleChallenge(selection, ctx = {}) {
    const catalog = this.session?._deviceRouter?.getEquipmentCatalog?.() || [];
    const catalogEntry = catalog.find(e => e.id === selection.equipment);
    if (!catalogEntry) {
      getLogger().info('governance.cycle.start_skipped', {
        equipment: selection.equipment,
        reason: 'equipment_not_found',
        eligibleCount: 0,
        onCooldownCount: 0
      });
      return { ok: false, reason: 'equipment_not_found' };
    }
    const eligible = this._getEligibleUsers(selection.equipment);
    if (!eligible.length) {
      getLogger().info('governance.cycle.start_skipped', {
        equipment: selection.equipment,
        reason: 'no_eligible_riders',
        eligibleCount: 0,
        onCooldownCount: 0
      });
      return { ok: false, reason: 'no_eligible_riders' };
    }
    const now = this._now();
    let rider;
    let riderPool;
    if (ctx.forceRiderId) {
      // Admin/manual trigger path: bypass cooldown filter + random pick. Caller is expected
      // to have verified eligibility, but double-check here defensively.
      if (!eligible.includes(ctx.forceRiderId)) {
        getLogger().info('governance.cycle.start_skipped', {
          equipment: selection.equipment,
          reason: 'force_rider_not_eligible',
          forceRiderId: ctx.forceRiderId,
          eligibleCount: eligible.length,
          onCooldownCount: 0
        });
        return { ok: false, reason: 'force_rider_not_eligible' };
      }
      rider = ctx.forceRiderId;
      riderPool = [ctx.forceRiderId];
    } else if (this._latestInputs?.equipmentRiderMap?.[selection.equipment]) {
      // Standing claim: the rider physically claimed this bike. Authoritative —
      // skip the cooldown filter (a deliberate press overrides cooldown).
      const claimedRider = this._latestInputs.equipmentRiderMap[selection.equipment];
      if (!eligible.includes(claimedRider)) {
        getLogger().info('governance.cycle.start_skipped', {
          equipment: selection.equipment, reason: 'claimed_rider_not_eligible', eligibleCount: eligible.length
        });
        return { ok: false, reason: 'claimed_rider_not_eligible' };
      }
      rider = claimedRider;
      riderPool = [claimedRider];
    } else {
      const filtered = eligible.filter(uid => {
        const until = this._cycleCooldowns[uid];
        return !until || until <= now;
      });
      if (!filtered.length) {
        getLogger().info('governance.cycle.start_skipped', {
          equipment: selection.equipment,
          reason: 'all_riders_on_cooldown',
          eligibleCount: eligible.length,
          onCooldownCount: eligible.length
        });
        return { ok: false, reason: 'all_riders_on_cooldown' };
      }
      rider = filtered[Math.floor(this._random() * filtered.length)];
      riderPool = filtered;
    }
    const phases = this._generateCyclePhases(selection);
    const initTotalMs = Math.max(0, Number(selection?.init?.timeAllowedSeconds) || 0) * 1000;
    const active = {
      id: `${selection.id}_${now}`,
      type: 'cycle',
      selectionId: selection.id,
      selectionLabel: selection.label || null,
      configId: ctx.configId || null,
      policyId: ctx.policyId || null,
      policyName: ctx.policyName || null,
      equipment: selection.equipment,
      // Forced cycles (manually triggered via the simulator or the
      // CycleChallengeDemo widget) bypass the surrounding governance
      // gates — they run standalone regardless of whether the policy's
      // base requirement is satisfied or whether the engine has reached
      // the 'unlocked' phase.
      manualTrigger: Boolean(ctx.forceRiderId),
      rider,
      ridersUsed: [rider],
      generatedPhases: phases,
      totalPhases: phases.length,
      currentPhaseIndex: 0,
      cycleState: 'init',
      status: 'pending',
      startedAt: now,
      initStartedAt: now,
      initElapsedMs: 0,
      initTotalMs,
      rampElapsedMs: 0,
      phaseProgressMs: 0,
      totalLockEventsCount: 0,
      // Task 7 (audit F2): set to true while init is held open because the
      // rider is pedalling at >= minRpm but baseReqSatisfiedForRider is false.
      // Surfaced in the snapshot so the overlay can explain the wait instead
      // of locking the rider out every initTotalMs.
      waitingForBaseReq: false,
      totalBoostedMs: 0,
      boostContributors: new Set(),
      lockReason: null,
      // 3-second grace window timestamp for the maintain → locked transition.
      cycleHealthMs: CYCLE_HEALTH_MAX_MS,
      pausedAt: null,
      pausedRemainingMs: null,
      // Task 6: 500ms debounce for the published cycleState. The internal
      // `cycleState` above continues to track ground truth (so progress
      // accumulates correctly), but the snapshot exposes a hold-stable view
      // that suppresses sub-500ms flickers from EMA values straddling
      // loRpm/hiRpm under noisy sensor conditions.
      _publishedCycleState: 'init',
      _publishedAt: now,
      _pendingCycleState: 'init',
      _pendingSince: now,
      selection
    };
    // Reset cadence filter for this equipment so the new challenge starts with
    // fresh smoothing state, not a residual EMA from the prior challenge.
    this._cadenceFilters.delete(active.equipment);
    this._lastSeenCadenceTs.delete(active.equipment);
    getLogger().info('governance.cycle.started', {
      challengeId: active.id,
      equipment: selection.equipment,
      rider,
      eligibleUsers: eligible,
      riderPool,
      forced: Boolean(ctx.forceRiderId),
      totalPhases: phases.length,
      initTotalMs: active.initTotalMs
    });
    return active;
  }

  _hasAvailableCycleCadence(equipmentId, now) {
    const sample = this._latestInputs?.equipmentCadenceMap?.[equipmentId];
    return Boolean(sample?.connected
      && !sample.transportStalled
      && Number.isFinite(sample.rpm)
      && Number.isFinite(sample.ts)
      && sample.ts <= now
      && now - sample.ts <= CYCLE_SENSOR_FRESHNESS_MS);
  }

  // Returns true while equipment-specific recovery owns this tick. The timer
  // belongs to the challenge, so a rider swap cannot restart hardware recovery.
  _updateCycleSensorRecovery(active, now, queueNextChallenge = null) {
    if (active.status !== 'pending') return false;
    const sample = this._latestInputs?.equipmentCadenceMap?.[active.equipment];
    if (sample?.transportStalled) {
      active._sensorRecoveryLastTs = now;
      active._sensorRecoveryTransportStalled = true;
      return false; // Keep the existing pipeline freeze and its edge logs.
    }

    const unavailableMs = (active.sensorUnavailableMs || 0)
      + (active.sensorUnavailable && !active._sensorRecoveryTransportStalled
        ? Math.max(0, now - active._sensorRecoveryLastTs) : 0);
    // A returning packet cannot revive a challenge whose recovery window expired.
    if (this._hasAvailableCycleCadence(active.equipment, now)
        && unavailableMs < CYCLE_SENSOR_RECOVERY_MS) {
      if (active.sensorUnavailable) {
        // All effort stopwatches resume from the point at which cadence vanished.
        if (Number.isFinite(active._initFailSince)) {
          active._initFailSince += Math.max(0, now - active.sensorUnavailableAt);
        }
        active._lastCycleTs = now;
        active.sensorUnavailable = false;
        active.sensorUnavailableAt = null;
        active.sensorUnavailableMs = 0;
        getLogger().info('governance.cycle.sensor_recovered', {
          challengeId: active.id, equipmentId: active.equipment, unavailableMs
        });
      }
      active._sensorRecoveryTransportStalled = false;
      return false;
    }

    if (!active.sensorUnavailable) {
      active.sensorUnavailable = true;
      active.sensorUnavailableAt = now;
      active.sensorUnavailableMs = 0;
      getLogger().warn('governance.cycle.sensor_unavailable', {
        challengeId: active.id, equipmentId: active.equipment, unavailableMs: 0
      });
    } else {
      active.sensorUnavailableMs = unavailableMs;
    }
    active._sensorRecoveryTransportStalled = false;
    active._sensorRecoveryLastTs = now;
    active._lastCycleTs = now;
    this.challengeState.videoLocked = false;
    if (active.sensorUnavailableMs >= CYCLE_SENSOR_RECOVERY_MS) {
      active.status = 'cancelled';
      this.challengeState.challengeHistory.push({
        id: active.id, type: 'cycle', status: 'cancelled', cancelReason: 'sensor_offline',
        equipment: active.equipment, rider: active.rider,
        startedAt: active.startedAt, completedAt: now
      });
      if (this.challengeState.challengeHistory.length > 20) {
        this.challengeState.challengeHistory.splice(0, this.challengeState.challengeHistory.length - 20);
      }
      this.session?.logEvent?.('challenge_cancelled', {
        challengeId: active.id, type: 'cycle', reason: 'sensor_offline', equipmentId: active.equipment
      }, now);
      getLogger().info('governance.cycle.cancelled', {
        challengeId: active.id, equipmentId: active.equipment,
        reason: 'sensor_offline', unavailableMs: active.sensorUnavailableMs
      });
      this.challengeState.activeChallenge = null;
      // Governed cycles use the same preview/queue path as step cancellation.
      // Standalone manual cycles have no governing evaluation to build a preview;
      // retain the normal interval for the next governed evaluation instead.
      const policy = this.policies.find(p => p.id === active.policyId);
      const config = policy?.challenges?.find(c => c.id === active.configId) || policy?.challenges?.[0];
      const nextDelay = this._pickIntervalMs(config?.intervalRangeSeconds || [60, 60]);
      if (queueNextChallenge) queueNextChallenge(nextDelay);
      else {
        this.challengeState.nextChallenge = null;
        this.challengeState.nextChallengeAt = now + nextDelay;
        this.challengeState.nextChallengeRemainingMs = nextDelay;
      }
      this._schedulePulse(50);
    } else {
      this._schedulePulse(Math.min(500, Math.max(50, CYCLE_SENSOR_RECOVERY_MS - active.sensorUnavailableMs)));
    }
    return true;
  }

  _evaluateCycleChallenge(active, ctx) {
    // Stash the latest baseReqSatisfiedForRider so the snapshot can publish it
    // for the HR-zone indicator. Recorded BEFORE the terminal-status guard so
    // post-success snapshots still reflect the most recent rider gate state.
    if (ctx && Object.prototype.hasOwnProperty.call(ctx, 'baseReqSatisfiedForRider')) {
      active.baseReqSatisfiedForRider = ctx.baseReqSatisfiedForRider;
    }

    // Terminal-status guard: once a cycle has resolved (success or failed),
    // do not re-evaluate. The state-machine's branch conditions stay true
    // (e.g. phaseProgressMs >= maintainSeconds*1000) and would otherwise
    // re-emit the same state_transition every tick.
    // Terminal challenges are held published for a brief window (success) or
    // about to clear (failed); do not re-process their state machine.
    if (CYCLE_TERMINAL_STATUSES.includes(active.status)) {
      return;
    }

    const now = this._now();

    // Playback-pause gate (issue 4): the video is paused (voice memo / manual
    // pause). Freeze the cycle clock — consume dt so the resume tick computes a
    // small delta, never a pause-sized jump. Defense-in-depth; evaluate() also
    // early-returns while paused, so this rarely runs.
    if (this._timersPaused) {
      active._lastCycleTs = now;
      return;
    }

    // Pipeline-stall gate: no device at all is delivering (__backend/socket
    // stalled — 2026-09-02). We know nothing about the rider, so freeze the
    // clock exactly like a pause: no depletion, no progress, no ramp/init
    // timeout, no lock. A starved pipeline must never lock a kid who is
    // pedalling. Consume dt so the resume tick computes a small delta.
    // Edge-logged, like the base-requirement gate below it. This is the event
    // that proves the fix fired: without it the only evidence a stall was
    // survived is the ABSENCE of a lock, and absence cannot distinguish "the
    // gate worked" from "there was no stall". Pairs with
    // `device-manager.transport_stalled` (which says the pipeline went quiet)
    // to answer "did a quiet pipeline cost a rider a lock?" in one query.
    if (ctx.cadenceFlags?.transportStalled) {
      if (active._stalledAt == null) {
        active._stalledAt = now;
        getLogger().warn('governance.cycle.frozen_by_transport_stall', {
          challengeId: active.id,
          cycleState: active.cycleState,
          rider: active.rider,
          heldRpm: ctx.equipmentRpm ?? null,
          frozenFields: {
            initElapsedMs: active.initElapsedMs,
            rampElapsedMs: active.rampElapsedMs,
            phaseProgressMs: active.phaseProgressMs,
            cycleHealthMs: active.cycleHealthMs
          }
        });
      }
      active._lastCycleTs = now;
      return;
    }

    // Resume edge. `stalledMs` is the headline number: how long a rider would
    // have been depleting toward a lock under the pre-2026-09-02 behaviour.
    if (active._stalledAt != null) {
      getLogger().info('governance.cycle.resumed_after_transport_stall', {
        challengeId: active.id,
        cycleState: active.cycleState,
        rider: active.rider,
        stalledMs: now - active._stalledAt,
        cycleHealthMs: active.cycleHealthMs
      });
      active._stalledAt = null;
    }

    // Pause gate: base requirement failing globally → freeze all cycle timers.
    // Manually-triggered cycles bypass this gate — they're run as a directed
    // demo or test, and shouldn't be silently frozen because the surrounding
    // governance phase isn't 'unlocked'.
    // A locked cycle (health/ramp/init) must ALWAYS remain escapable by
    // cadence — the rider pedals back into the green to resume. The base-
    // requirement pause gate (HR governance) must not freeze a locked cycle,
    // or a swapped-in rider whose HR hasn't yet caught up can never recover
    // (deadlock — see ops:docs/_wip/audits/2026-06-06-cycle-governance-deadlock-
    // and-stale-media-audit.md). Non-locked states still freeze as before.
    if (ctx.baseReqSatisfiedGlobal === false && !active.manualTrigger && active.cycleState !== 'locked') {
      if (active._pausedAt == null) {
        active._pausedAt = now;
        getLogger().info('governance.cycle.paused_by_base_req', {
          challengeId: active.id,
          cycleState: active.cycleState,
          frozenFields: {
            initElapsedMs: active.initElapsedMs,
            rampElapsedMs: active.rampElapsedMs,
            phaseProgressMs: active.phaseProgressMs
          }
        });
      }
      active._lastCycleTs = now; // consume dt so resume tick computes correctly
      return;
    }

    // Resume edge: emit log with duration
    if (active._pausedAt != null) {
      const pausedDurationMs = now - active._pausedAt;
      getLogger().info('governance.cycle.resumed_after_base_req', {
        challengeId: active.id,
        cycleState: active.cycleState,
        pausedDurationMs
      });
      active._pausedAt = null;
    }

    const dt = ctx.baseReqSatisfiedGlobal === false && !active.manualTrigger
      ? 0 : (Number.isFinite(active._lastCycleTs) ? now - active._lastCycleTs : 0);
    active._lastCycleTs = now;

    if (active.cycleState === 'init') {
      active.initElapsedMs += dt;
      const rpmAtMin = ctx.equipmentRpm >= active.selection.init.minRpm;
      const gatesOpen = active.manualTrigger || ctx.baseReqSatisfiedForRider;

      // Happy path: rider is pedalling AND HR/manual gate is open → ramp.
      if (rpmAtMin && gatesOpen) {
        const prev = active.cycleState;
        active.waitingForBaseReq = false;
        active.cycleState = 'ramp';
        active.rampElapsedMs = 0;
        getLogger().info('governance.cycle.state_transition', {
          challengeId: active.id,
          from: prev,
          to: 'ramp',
          currentPhaseIndex: active.currentPhaseIndex,
          rider: active.rider,
          currentRpm: ctx.equipmentRpm
        });
        return;
      }

      // Init clock expired. Decide: hold (rider pedalling, HR gate unmet) or
      // lock (true abandonment — rider not pedalling).
      if (active.initElapsedMs >= active.initTotalMs) {
        if (rpmAtMin) {
          // Audit F2 fix: rider IS doing the work but baseReq is unmet.
          // Holding here prevents the init→locked→init oscillation that used
          // to cycle every `initTotalMs` (locked→init recovery only checks
          // rpm, so the engine immediately bounced back to a fresh init,
          // then timed out again, etc.). Reset the clock and surface
          // `waitingForBaseReq` so the overlay can explain the wait.
          active.initElapsedMs = 0;
          active.waitingForBaseReq = true;
          getLogger().sampled('governance.cycle.holding_for_base_req', {
            challengeId: active.id,
            currentRpm: ctx.equipmentRpm
          }, { maxPerMinute: 1, aggregate: true });
          return;
        }
        // True abandonment — rider not pedalling AND base-req not met.
        const prev = active.cycleState;
        active.cycleState = 'locked';
        active.lockReason = 'init';
        active.totalLockEventsCount += 1;
        active.waitingForBaseReq = false;
        getLogger().info('governance.cycle.state_transition', {
          challengeId: active.id,
          from: prev,
          to: 'locked',
          currentPhaseIndex: active.currentPhaseIndex,
          rider: active.rider,
          currentRpm: ctx.equipmentRpm,
          reason: 'init_timeout'
        });
        getLogger().info('governance.cycle.locked', {
          challengeId: active.id,
          lockReason: 'init',
          phaseIndex: active.currentPhaseIndex,
          currentRpm: ctx.equipmentRpm,
          threshold: active.selection.init.minRpm,
          totalLockEventsCount: active.totalLockEventsCount
        });
      }
      return;
    }

    if (active.cycleState === 'ramp') {
      const phase = active.generatedPhases[active.currentPhaseIndex];
      active.rampElapsedMs += dt;
      if (ctx.equipmentRpm >= phase.hiRpm) {
        active.cycleState = 'maintain';
        active.phaseProgressMs = 0;
        getLogger().info('governance.cycle.state_transition', {
          challengeId: active.id, from: 'ramp', to: 'maintain',
          currentPhaseIndex: active.currentPhaseIndex, rider: active.rider,
          currentRpm: ctx.equipmentRpm
        });
        return;
      }
      if (active.rampElapsedMs >= phase.rampSeconds * 1000) {
        active.cycleState = 'locked';
        active.lockReason = 'ramp';
        active.totalLockEventsCount += 1;
        getLogger().info('governance.cycle.state_transition', {
          challengeId: active.id, from: 'ramp', to: 'locked',
          currentPhaseIndex: active.currentPhaseIndex, rider: active.rider,
          currentRpm: ctx.equipmentRpm, reason: 'ramp_timeout'
        });
        getLogger().info('governance.cycle.locked', {
          challengeId: active.id, lockReason: 'ramp', phaseIndex: active.currentPhaseIndex,
          currentRpm: ctx.equipmentRpm, threshold: phase.hiRpm,
          totalLockEventsCount: active.totalLockEventsCount
        });
      }
      return;
    }

    if (active.cycleState === 'maintain') {
      const phase = active.generatedPhases[active.currentPhaseIndex];

      if (ctx.equipmentRpm < phase.loRpm) {
        // Below the red line — deplete health; pause (lock) when empty.
        active.cycleHealthMs = Math.max(0, active.cycleHealthMs - dt * CYCLE_HEALTH_DEPLETE_RATE);
        if (active.cycleHealthMs <= 0) {
          active.cycleState = 'locked';
          active.lockReason = 'health';
          active.totalLockEventsCount += 1;
          getLogger().info('governance.cycle.state_transition', {
            challengeId: active.id, from: 'maintain', to: 'locked',
            currentPhaseIndex: active.currentPhaseIndex, rider: active.rider,
            currentRpm: ctx.equipmentRpm, reason: 'health_depleted'
          });
          getLogger().info('governance.cycle.locked', {
            challengeId: active.id, lockReason: 'health', phaseIndex: active.currentPhaseIndex,
            currentRpm: ctx.equipmentRpm, threshold: phase.loRpm,
            totalLockEventsCount: active.totalLockEventsCount
          });
        }
        return; // below lo: no progress
      }

      if (ctx.equipmentRpm >= phase.hiRpm) {
        // Green — regenerate health AND accumulate phase progress.
        active.cycleHealthMs = Math.min(CYCLE_HEALTH_MAX_MS, active.cycleHealthMs + dt * CYCLE_HEALTH_REGEN_RATE);

        const { multiplier, contributors } = this._computeBoostMultiplier(active, ctx);
        const progressAdd = dt * multiplier;
        active.phaseProgressMs += progressAdd;
        if (multiplier > 1.0) {
          active.totalBoostedMs += (progressAdd - dt);
          contributors.forEach(u => active.boostContributors.add(u));
        }
        if (active.phaseProgressMs >= phase.maintainSeconds * 1000) {
          const prev = active.currentPhaseIndex;
          if (active.currentPhaseIndex + 1 >= active.generatedPhases.length) {
            active.status = 'success';
            active.completedAt = now;
            getLogger().info('governance.cycle.state_transition', {
              challengeId: active.id, from: 'maintain', to: 'success',
              currentPhaseIndex: prev, rider: active.rider, currentRpm: ctx.equipmentRpm
            });
          } else {
            active.currentPhaseIndex += 1;
            active.cycleState = 'ramp';
            active.rampElapsedMs = 0;
            active.phaseProgressMs = 0;
            active.cycleHealthMs = CYCLE_HEALTH_MAX_MS; // fresh health each phase
            getLogger().info('governance.cycle.phase_advanced', {
              challengeId: active.id, fromPhaseIndex: prev, toPhaseIndex: active.currentPhaseIndex,
              elapsedMs: phase.maintainSeconds * 1000, boostedMs: Math.round(active.totalBoostedMs)
            });
            getLogger().info('governance.cycle.state_transition', {
              challengeId: active.id, from: 'maintain', to: 'ramp',
              currentPhaseIndex: active.currentPhaseIndex, rider: active.rider,
              currentRpm: ctx.equipmentRpm, reason: 'phase_complete'
            });
          }
        }
        return;
      }

      // Amber band (lo..hi): hold health and progress, no change.
      return;
    }

    if (active.cycleState === 'locked') {
      const phase = active.generatedPhases[active.currentPhaseIndex];
      if (active.lockReason === 'init') {
        if (ctx.equipmentRpm >= active.selection.init.minRpm) {
          const prevLockReason = active.lockReason;
          active.cycleState = 'init';
          active.initElapsedMs = 0;
          active.initLockElapsedMs = 0; // rider showed up — reset the fail timer
          active.lockReason = null;
          getLogger().info('governance.cycle.state_transition', {
            challengeId: active.id, from: 'locked', to: 'init',
            currentPhaseIndex: active.currentPhaseIndex, rider: active.rider,
            currentRpm: ctx.equipmentRpm, reason: 'recovered_from_init_lock'
          });
          getLogger().info('governance.cycle.recovered', {
            challengeId: active.id, fromLockReason: prevLockReason,
            currentRpm: ctx.equipmentRpm, resumeState: 'init',
            lockDurationMs: null
          });
          return;
        }
        // Rider still hasn't started. Accumulate init-lock time and fail the
        // challenge once it exceeds the grace, so a never-started cycle is
        // recorded as a failure instead of sitting locked indefinitely.
        active.initLockElapsedMs = (active.initLockElapsedMs || 0) + dt;
        const failGraceMs = Math.max(active.initTotalMs || 0, CYCLE_INIT_FAIL_GRACE_MS);
        if (active.initLockElapsedMs >= failGraceMs) {
          active.status = 'failed';
          active.failReason = 'never_started';
          active.completedAt = now;
          getLogger().info('governance.cycle.state_transition', {
            challengeId: active.id, from: 'locked', to: 'failed',
            currentPhaseIndex: active.currentPhaseIndex, rider: active.rider,
            currentRpm: ctx.equipmentRpm, reason: 'never_started'
          });
          getLogger().info('governance.cycle.failed', {
            challengeId: active.id, failReason: 'never_started',
            rider: active.rider,
            initLockElapsedMs: Math.round(active.initLockElapsedMs),
            failGraceMs
          });
        }
        return;
      }
      if (active.lockReason === 'ramp' || active.lockReason === 'maintain' || active.lockReason === 'health') {
        if (ctx.equipmentRpm >= phase.hiRpm) {
          const prevLockReason = active.lockReason;
          active.cycleState = 'maintain';
          if (prevLockReason === 'ramp') active.phaseProgressMs = 0;
          active.cycleHealthMs = CYCLE_HEALTH_MAX_MS;
          active.lockReason = null;
          getLogger().info('governance.cycle.state_transition', {
            challengeId: active.id, from: 'locked', to: 'maintain',
            currentPhaseIndex: active.currentPhaseIndex, rider: active.rider,
            currentRpm: ctx.equipmentRpm, reason: 'recovered_from_health_lock'
          });
          getLogger().info('governance.cycle.recovered', {
            challengeId: active.id, fromLockReason: prevLockReason,
            currentRpm: ctx.equipmentRpm, resumeState: 'maintain',
            lockDurationMs: null
          });
        }
        return;
      }
    }
  }

  // Keep a freshly-successful cycle challenge published in `status: 'success'`
  // for one short window before clearing, so the ~200ms-sampled governance
  // snapshot can surface the success toast + ✅ hold (mirrors the HR challenge,
  // which likewise does not null the challenge the instant it succeeds).
  // Returns true once the challenge has been cleared and the next queued.
  _maybeClearCycleSuccess(challenge, challengeConfig, queueNextChallenge) {
    const now = this._now();
    this.challengeState.videoLocked = false;
    if (!Number.isFinite(challenge.successPublishedAt)) {
      challenge.successPublishedAt = now;
    }
    if (now - challenge.successPublishedAt < CYCLE_SUCCESS_PUBLISH_MS) {
      this._schedulePulse(100);
      return false;
    }
    this.challengeState.activeChallenge = null;
    const nextDelay = this._pickIntervalMs(challengeConfig.intervalRangeSeconds);
    queueNextChallenge(nextDelay);
    this._schedulePulse(50);
    return true;
  }

  _computeBoostMultiplier(active, ctx) {
    const mults = active.selection?.boost?.zoneMultipliers || {};
    const cap = active.selection?.boost?.maxTotalMultiplier || 3.0;
    const participants = ctx.activeParticipants || [];
    let sum = 0;
    const contributors = [];
    const contributions = {};
    participants.forEach(uid => {
      const z = ctx.userZoneMap?.[uid];
      const m = z && mults[z];
      if (m) { sum += m; contributors.push(uid); contributions[uid] = m; }
    });
    const total = Math.min(1.0 + sum, cap);
    return { multiplier: Math.max(1.0, total), contributors, contributions };
  }

  /**
   * Compute the minimum zone rank required by a policy's base_requirement
   * for a rider to be considered "satisfying" the base requirement themselves.
   *
   * base_requirement is a map of zone -> rule (e.g. { active: 'all', hot: 'some' }).
   * For a rider to satisfy ALL requirements they must be at >= rank(highest zone).
   * Returns 0 when no finite rank can be derived (effectively always satisfied).
   *
   * @param {Object} baseRequirement - Policy baseRequirement map (zone -> rule).
   * @returns {number} - Minimum zone rank the rider must meet.
   */
  _getBaseRequirementMinRank(baseRequirement) {
    if (!baseRequirement || typeof baseRequirement !== 'object') return 0;
    let maxRank = 0;
    Object.keys(baseRequirement).forEach((key) => {
      if (key === 'grace_period_seconds') return;
      const rank = this._getZoneRank(key);
      if (Number.isFinite(rank) && rank > maxRank) {
        maxRank = rank;
      }
    });
    return maxRank;
  }

  _cancelGuestChallenge(activeParticipants) {
    const classification = this._classifyParticipants(activeParticipants);
    const activeCycle = this.challengeState.activeChallenge;
    const guestCycleRider = activeCycle?.type === 'cycle'
      && (this._latestInputs?.guestIds || []).includes(activeCycle.rider?.id ?? activeCycle.rider);
    if ((classification.guests.length > 0 && classification.subjects.length === 0 && classification.exempt.length === 0) || guestCycleRider) {
      if (this.challengeState.activeChallenge || this.challengeState.nextChallenge) {
        getLogger().info('governance.challenge.cancelled', {
          id: this.challengeState.activeChallenge?.id || null,
          reason: guestCycleRider ? 'guest-cycle-rider' : 'no-governed-subjects'
        });
      }
      this.challengeState.activeChallenge = null;
      this.challengeState.nextChallenge = null;
      this.challengeState.nextChallengeAt = null;
      this.challengeState.nextChallengeRemainingMs = null;
      this.challengeState.videoLocked = false;
      return true;
    }

    return false;
  }

  _suspendChallengeForFloor(challenge, now, activeParticipants, userZoneMap) {
    if (challenge.pauseReason !== 'floor_unmet') {
      challenge.pausedAt = now;
      challenge.pauseReason = 'floor_unmet';
      challenge.pausedRemainingMs = Number.isFinite(challenge.expiresAt)
        ? Math.max(0, challenge.expiresAt - now) : null;
      challenge._floorStepProgress = challenge.summary?.actualCount || 0;
      getLogger().info('governance.challenge.paused', {
        challengeId: challenge.id, type: challenge.type || 'zone', reason: 'floor_unmet',
        status: challenge.status, remainingMs: challenge.pausedRemainingMs,
      });
    }
    this._invalidateChallengeHolds(challenge, activeParticipants, userZoneMap);
    challenge._lastCycleTs = now;
  }

  _invalidateChallengeHolds(challenge, activeParticipants, userZoneMap) {
    const rank = this._getZoneRank(challenge.zone);
    Object.keys(challenge.zoneHold || {}).forEach((id) => {
      const currentRank = this._getZoneRank(userZoneMap[id]);
      if (!activeParticipants.includes(id) || !Number.isFinite(currentRank) || currentRank < rank) {
        delete challenge.zoneHold[id];
        if (challenge.summary?.holdProgressByUser) delete challenge.summary.holdProgressByUser[id];
        ['metUsers', 'holding'].forEach((key) => {
          if (Array.isArray(challenge.summary?.[key])) {
            challenge.summary[key] = challenge.summary[key].filter((userId) => userId !== id);
          }
        });
      }
    });
  }

  _resumeChallengeFromFloor(challenge, now) {
    if (challenge.pauseReason !== 'floor_unmet') return;
    const durationMs = now - challenge.pausedAt;
    if (Number.isFinite(challenge.pausedRemainingMs)) challenge.expiresAt = now + challenge.pausedRemainingMs;
    ['startedAt', 'completedAt', 'successPublishedAt', 'failPublishedAt'].forEach((key) => {
      if (Number.isFinite(challenge[key])) challenge[key] += durationMs;
    });
    Object.keys(challenge.zoneHold || {}).forEach((id) => { challenge.zoneHold[id] += durationMs; });
    // A completed challenge's follow-up is already scheduled; the floor pause
    // must not count toward it.
    if (Number.isFinite(this.challengeState.nextChallengeAt)) this.challengeState.nextChallengeAt += durationMs;
    if (challenge.type === 'step') {
      const mat = this._latestInputs?.activityMetricMap?.[challenge.equipment];
      const count = challenge.metric === 'stomps' ? mat?.sessionStomps : mat?.sessionSteps;
      challenge.startCount = (Number(count) || 0) - (challenge._floorStepProgress || 0);
      // Offline time before the floor dropped still counts toward the sensor
      // grace and the deadline extension; only the paused interval is excluded.
      if (Number.isFinite(challenge.sensorUnavailableAt)) challenge.sensorUnavailableAt += durationMs;
    }
    challenge._lastCycleTs = now;
    challenge.pausedAt = null;
    challenge.pausedRemainingMs = null;
    challenge.pauseReason = null;
    delete challenge._floorStepProgress;
    getLogger().info('governance.challenge.resumed', {
      challengeId: challenge.id, type: challenge.type || 'zone', reason: 'floor_recovered',
      status: challenge.status, durationMs,
    });
  }

  _evaluateChallenges(activePolicy, activeParticipants, userZoneMap, zoneRankMap, zoneInfoMap, totalCount, evalContext = null, floorSatisfied = this.phase === 'unlocked') {
    const now = this._now();
    const challengeConfig = Array.isArray(activePolicy.challenges) && activePolicy.challenges.length
      ? activePolicy.challenges[0]
      : null;

    if (!challengeConfig) {
      // Never a silent drop: a pending challenge ends on the record.
      this._endChallengeForPolicySwitch('policy_has_no_challenges');
      this.challengeState.nextChallenge = null;
      this.challengeState.nextChallengeAt = null;
      this.challengeState.nextChallengeRemainingMs = null;
      return;
    }

    if (this._cancelGuestChallenge(activeParticipants)) return;

    // The start minimum prevents scheduling, not resumption of an existing
    // obligation. Departures invalidate their own holds without clearing it.
    if (Number.isFinite(challengeConfig.minParticipants)
        && totalCount < challengeConfig.minParticipants) {
      this.challengeState.nextChallenge = null;
      this.challengeState.nextChallengeAt = null;
      this.challengeState.nextChallengeRemainingMs = null;
      if (!this.challengeState.activeChallenge) return;
    }

    const chooseSelectionPayload = () => {
      if (!challengeConfig.selections || !challengeConfig.selections.length) return null;
      let selection = null;
      let cursorIndex = null;
      const eligibilityContext = {
        activityMetricMap: this._latestInputs?.activityMetricMap || {},
        equipmentRiderMap: this._latestInputs?.equipmentRiderMap || {},
        activeParticipants,
        userZoneMap,
        totalCount,
      };
      const eligibleIndexes = challengeConfig.selections
        .map((candidate, idx) => ({ candidate, idx, result: this.challengeTypes.eligibility(candidate.type || 'zone', candidate, eligibilityContext) }))
        .filter(({ result }) => result.eligible)
        .map(({ idx }) => idx);
      if (!eligibleIndexes.length) {
        getLogger().sampled('governance.challenge.no_eligible_selection', {
          configId: challengeConfig.id,
          types: challengeConfig.selections.map((candidate) => candidate.type || 'zone'),
        }, { maxPerMinute: 2, aggregate: true });
        return null;
      }

      if (challengeConfig.selectionType === 'cyclic') {
        const cursor = this.challengeState.selectionCursor[challengeConfig.id] || 0;
        for (let offset = 0; offset < challengeConfig.selections.length; offset += 1) {
          const idx = (cursor + offset) % challengeConfig.selections.length;
          if (!eligibleIndexes.includes(idx)) continue;
          selection = challengeConfig.selections[idx];
          cursorIndex = (idx + 1) % challengeConfig.selections.length;
          break;
        }
      } else {
        // Random weighted
        let bag = this.challengeState.selectionRandomBag[challengeConfig.id];
        if (Array.isArray(bag)) bag = bag.filter((idx) => eligibleIndexes.includes(idx));
        if (!Array.isArray(bag) || bag.length === 0) {
          bag = [];
          challengeConfig.selections.forEach((sel, idx) => {
            if (!eligibleIndexes.includes(idx)) return;
            const weight = sel.weight || 1;
            for (let i = 0; i < weight; i++) bag.push(idx);
          });
          // Shuffle
          for (let i = bag.length - 1; i > 0; i--) {
            const j = Math.floor(this._random() * (i + 1));
            [bag[i], bag[j]] = [bag[j], bag[i]];
          }
        }
        const idx = bag.pop();
        this.challengeState.selectionRandomBag[challengeConfig.id] = bag;
        selection = challengeConfig.selections[idx];
      }

      if (!selection) return null;
      return { selection, cursorIndex };
    };

    const assignNextChallengePreview = (scheduledForTs, payload) => {
      const challengeZone = payload.selection.zone ? String(payload.selection.zone).toLowerCase() : null;
      const timeLimitSeconds = payload.selection.timeAllowedSeconds;
      const requiredCount = payload.selection.type === 'step'
        ? payload.selection.target
        : this._normalizeRequiredCount(payload.selection.rule, totalCount, activeParticipants);
      const selectionType = payload.selection.type || (payload.selection.vibration ? 'vibration' : 'zone');

      this.challengeState.nextChallenge = {
        configId: challengeConfig.id,
        selectionId: payload.selection.id,
        selectionLabel: payload.selection.label || null,
        zone: challengeZone,
        rule: payload.selection.rule,
        requiredCount,
        timeLimitSeconds,
        cursorIndex: payload.cursorIndex ?? null,
        scheduledFor: scheduledForTs,
        type: selectionType,
        // Keep the normalized selection object around so start/evaluate branches
        // (especially cycle) can access equipment, phase config, boost, etc.
        selection: payload.selection
      };
      return this.challengeState.nextChallenge;
    };

    const ensureNextChallengePreview = ({ scheduledFor } = {}) => {
      const baseTarget = Number.isFinite(scheduledFor)
        ? scheduledFor
        : Number.isFinite(this.challengeState.nextChallengeAt)
          ? this.challengeState.nextChallengeAt
          : Number.isFinite(this.challengeState.nextChallengeRemainingMs)
            ? now + this.challengeState.nextChallengeRemainingMs
            : null;
      const targetTs = Number.isFinite(baseTarget) ? baseTarget : null;
      // Challenges can only trigger in unlocked phase - they pause during warning
      const canTriggerChallenge = this.phase === 'unlocked';

      if (!Number.isFinite(targetTs)) {
        this.challengeState.nextChallenge = null;
        return false;
      }

      if (targetTs <= now && !canTriggerChallenge) {
        this.challengeState.nextChallenge = null;
        return false;
      }

      const existing = this.challengeState.nextChallenge;
      const existingEligibility = existing?.selection
        ? this.challengeTypes.eligibility(existing.type || 'zone', existing.selection, {
          activityMetricMap: this._latestInputs?.activityMetricMap || {},
          equipmentRiderMap: this._latestInputs?.equipmentRiderMap || {},
          activeParticipants,
          userZoneMap,
          totalCount,
        })
        : { eligible: false };
      if (
        existing &&
        existing.configId === challengeConfig.id &&
        Math.abs((existing.scheduledFor ?? targetTs) - targetTs) < 5 &&
        Number.isFinite(existing.requiredCount) &&
        existing.requiredCount > 0 &&
        (existing.type === 'step' || existing.requiredCount <= totalCount) &&
        existingEligibility.eligible
      ) {
        return true;
      }

      const payload = chooseSelectionPayload();
      if (!payload) {
        this.challengeState.nextChallenge = null;
        return false;
      }

      assignNextChallengePreview(targetTs, payload);
      return true;
    };

    const queueNextChallenge = (delayMs) => {
      const normalizedDelay = Number.isFinite(delayMs) && delayMs > 0 ? Math.max(50, Math.round(delayMs)) : 1000;
      const scheduledFor = now + normalizedDelay;
      this.challengeState.nextChallengeAt = scheduledFor;
      this.challengeState.nextChallengeRemainingMs = normalizedDelay;
      if (!ensureNextChallengePreview({ scheduledFor })) {
        this.challengeState.nextChallengeAt = null;
        this.challengeState.nextChallengeRemainingMs = null;
        this._schedulePulse(null);
        return false;
      }
      this._schedulePulse(Math.max(50, scheduledFor - now));
      return true;
    };

    const startChallenge = (options = {}) => {
      const { previewOverride = null, forced = false } = options;

      let preview = null;
      if (previewOverride) {
        preview = assignNextChallengePreview(now, previewOverride);
      } else if (this.challengeState.nextChallenge && this.challengeState.nextChallenge.configId === challengeConfig.id) {
        preview = this.challengeState.nextChallenge;
      } else {
        const payload = chooseSelectionPayload();
        preview = payload ? assignNextChallengePreview(now, payload) : null;
      }

      if (!preview) {
        this.challengeState.forceStartRequest = null;
        this._schedulePulse(null);
        return false;
      }

      // Cycle challenge branch — distinct lifecycle (RPM-driven phases), so it
      // bypasses the zone-feasibility check (which is specific to HR zones) and
      // delegates construction to _startCycleChallenge. If no rider is
      // available, treat as a skipped-infeasible case and re-queue.
      const managedChallengeType = this.challengeTypes.get(preview.type);
      if (managedChallengeType?.managed && preview.selection) {
        const cycleActive = managedChallengeType.start?.(preview.selection, {
          policyId: activePolicy.id,
          policyName: this.challengeState.activePolicyName,
          configId: challengeConfig.id
        });
        if (!cycleActive || cycleActive.ok === false) {
          const nextDelay = this._pickIntervalMs?.(challengeConfig.intervalRangeSeconds) || 60000;
          queueNextChallenge(nextDelay);
          this._schedulePulse(50);
          return false;
        }

        this.challengeState.activeChallenge = cycleActive;
        this.challengeState.nextChallenge = null;
        this.challengeState.nextChallengeAt = null;
        this.challengeState.nextChallengeRemainingMs = null;
        this.challengeState.videoLocked = false;

        if (challengeConfig.selectionType === 'cyclic' && Number.isInteger(preview.cursorIndex)) {
          this.challengeState.selectionCursor[challengeConfig.id] = preview.cursorIndex;
        }

        this.challengeState.forceStartRequest = null;

        getLogger().debug('governance.cycle.dispatched', {
          challengeId: cycleActive.id,
          equipment: cycleActive.equipment,
          rider: cycleActive.rider,
          forced
        });

        // Short pulse so next tick progresses cycle state (init timeout etc.).
        this._schedulePulse(250);
        return true;
      }

      // A zone challenge at or below the baseline is satisfied the moment it
      // starts; skip it the same way an infeasible one is skipped.
      if (!forced && preview.type === 'zone' && !this._isAboveBaselineZone(preview.zone)) {
        getLogger().warn('governance.challenge.skipped_baseline_zone', {
          zone: preview.zone, selectionLabel: preview.selectionLabel || null
        });
        if (challengeConfig.selectionType === 'cyclic' && Number.isInteger(preview.cursorIndex)) {
          this.challengeState.selectionCursor[challengeConfig.id] = preview.cursorIndex;
        }
        this.challengeState.nextChallenge = null;
        queueNextChallenge(this._pickIntervalMs?.(challengeConfig.intervalRangeSeconds) || 60000);
        this._schedulePulse(50);
        return false;
      }

      // Feasibility check: don't start challenges participants can't reach
      if (!forced && preview.type === 'zone' && !challengeConfig.skipFeasibility) {
        const feasibility = this._checkChallengeFeasibility(
          preview.zone, preview.rule, activeParticipants
        );
        if (!feasibility.feasible) {
          if (feasibility.suggestedZone) {
            getLogger().info('governance.challenge.zone_downgraded', {
              original: preview.zone, downgraded: feasibility.suggestedZone,
              reason: feasibility.reason
            });
            preview.zone = feasibility.suggestedZone;
          } else {
            getLogger().info('governance.challenge.skipped_infeasible', { reason: feasibility.reason });
            // Advance the cyclic cursor past the skipped selection; otherwise
            // the next pick is the same infeasible selection, every time.
            if (challengeConfig.selectionType === 'cyclic' && Number.isInteger(preview.cursorIndex)) {
              this.challengeState.selectionCursor[challengeConfig.id] = preview.cursorIndex;
            }
            this.challengeState.nextChallenge = null;
            const nextDelay = this._pickIntervalMs?.(challengeConfig.intervalRangeSeconds) || 60000;
            queueNextChallenge(nextDelay);
            this._schedulePulse(50);
            return false;
          }
        }
      }

      const timeLimitSeconds = Number.isFinite(preview.timeLimitSeconds) && preview.timeLimitSeconds > 0
        ? Math.round(preview.timeLimitSeconds)
        : 60;
      const startedAt = now;
      const expiresAt = startedAt + timeLimitSeconds * 1000;
      const requiredCount = Number.isFinite(preview.requiredCount) && preview.requiredCount > 0
        ? preview.requiredCount
        : this._normalizeRequiredCount(preview.rule, totalCount, activeParticipants);
      const activitySnapshot = preview.type === 'step'
        ? this._latestInputs?.activityMetricMap?.[preview.selection?.equipment]
        : null;
      const startCount = preview.type === 'step'
        ? (preview.selection?.metric === 'stomps' ? activitySnapshot?.sessionStomps : activitySnapshot?.sessionSteps)
        : null;

      this.challengeState.activeChallenge = {
        id: `${challengeConfig.id}_${startedAt}`,
        policyId: activePolicy.id,
        policyName: this.challengeState.activePolicyName,
        configId: challengeConfig.id,
        selectionId: preview.selectionId,
        selectionLabel: preview.selectionLabel || null,
        type: preview.type || 'zone',
        selection: preview.selection || null,
        zone: preview.zone,
        rule: preview.rule,
        equipment: preview.selection?.equipment || null,
        metric: preview.selection?.metric || null,
        vibration: preview.selection?.vibration || null,
        criteria: preview.selection?.criteria || null,
        target: preview.selection?.target || requiredCount,
        count: preview.selection?.count || null,
        startCount: Number(startCount) || 0,
        sensorGraceSeconds: preview.selection?.sensorGraceSeconds || 10,
        rewardMultiplier: preview.selection?.rewardMultiplier ?? 1,
        requiredCount,
        timeLimitSeconds,
        startedAt,
        expiresAt,
        status: 'pending',
        historyRecorded: false,
        summary: null,
        pausedAt: null,
        pausedRemainingMs: null
      };
      this.challengeState.nextChallenge = null;
      this.challengeState.nextChallengeAt = null;
      this.challengeState.nextChallengeRemainingMs = null;
      this.challengeState.videoLocked = false;

      // A zone challenge the room ALREADY meets at its start would complete on
      // the next tick (audit 2026-10-29: 6 of 12 completed 1–158ms after
      // starting, cutting their own start sound). Never let one be satisfied at
      // start: when no hold is configured, it asks the riders to HOLD the zone.
      if ((preview.type || 'zone') === 'zone') {
        const holdSeconds = this._alreadyMetHoldSeconds(this.challengeState.activeChallenge, activeParticipants, userZoneMap, totalCount);
        if (holdSeconds != null) {
          this.challengeState.activeChallenge.holdSeconds = holdSeconds;
          getLogger().info('governance.challenge.already_met_at_start', {
            zone: this.challengeState.activeChallenge.zone,
            rule: this.challengeState.activeChallenge.rule,
            selectionLabel: this.challengeState.activeChallenge.selectionLabel,
            holdSeconds
          });
        }
      }

      if (challengeConfig.selectionType === 'cyclic' && Number.isInteger(preview.cursorIndex)) {
        this.challengeState.selectionCursor[challengeConfig.id] = preview.cursorIndex;
      }

      this.challengeState.forceStartRequest = null;
      
      getLogger().info('governance.challenge.started', {
        id: this.challengeState.activeChallenge.id,
        policyId: activePolicy.id,
        zone: this.challengeState.activeChallenge.zone,
        selectionLabel: this.challengeState.activeChallenge.selectionLabel,
        requiredCount: this.challengeState.activeChallenge.requiredCount,
        timeLimitSeconds: this.challengeState.activeChallenge.timeLimitSeconds,
        forced
      });

      this._schedulePulse(preview.type === 'step'
        ? Math.min(500, Math.max(50, expiresAt - startedAt))
        : Math.max(50, expiresAt - startedAt));
      return true;
    };

    const buildChallengeSummary = (challenge) => {
      if (!challenge) return null;
      return this.challengeTypes.evaluate(challenge.type || 'zone', challenge, {
        activeParticipants,
        userZoneMap,
        totalCount,
        activityMetricMap: this._latestInputs?.activityMetricMap || {},
        equipmentRiderMap: this._latestInputs?.equipmentRiderMap || {},
      });
    };

    // --- Main Logic ---
    // A manual start cannot override an unmet floor. Drop it rather than
    // queue it, so it never fires unexpectedly minutes after recovery.
    if (!floorSatisfied && this.challengeState.forceStartRequest) {
      getLogger().info('governance.challenge.force_start_dropped', { reason: 'floor_unmet' });
      this.challengeState.forceStartRequest = null;
    }
    const forceStartRequest = this.challengeState.forceStartRequest;

    if (this.challengeState.activeChallenge) {
      if (forceStartRequest) {
        this.challengeState.activeChallenge = null;
        this.challengeState.videoLocked = false;
      } else {
        const challenge = this.challengeState.activeChallenge;

        if (!floorSatisfied) {
          this._suspendChallengeForFloor(challenge, now, activeParticipants, userZoneMap);
          // Recovery still observes the sensor/cadence, but cannot earn effort,
          // expire a challenge, award a reward, or own playback over the floor.
          if (challenge.type === 'cycle') {
            if (this._updateCycleSensorRecovery(challenge, now, queueNextChallenge)) return;
            const filtered = this._filteredCadenceFor(challenge.equipment, now);
            this._evaluateCycleChallenge(challenge, {
              equipmentRpm: filtered.rpm, cadenceFlags: filtered.flags,
              activeParticipants, userZoneMap, baseReqSatisfiedGlobal: false,
              baseReqSatisfiedForRider: false,
            });
          }
          this.challengeState.videoLocked = false;
          this._schedulePulse(500);
          return;
        }
        this._resumeChallengeFromFloor(challenge, now);

        if (challenge.type === 'step') {
          const mat = this._latestInputs?.activityMetricMap?.[challenge.equipment];
          if (!mat?.online) {
            challenge.summary = buildChallengeSummary(challenge);
            if (!Number.isFinite(challenge.sensorUnavailableAt)) challenge.sensorUnavailableAt = now;
            const unavailableMs = now - challenge.sensorUnavailableAt;
            const sensorGraceMs = (challenge.sensorGraceSeconds || 10) * 1000;
            this.challengeState.videoLocked = false;
            if (unavailableMs >= sensorGraceMs) {
              this.challengeState.challengeHistory.push({
                id: challenge.id,
                type: 'step',
                status: 'cancelled',
                cancelReason: 'sensor_offline',
                equipment: challenge.equipment,
                metric: challenge.metric,
                target: challenge.target,
                startedAt: challenge.startedAt,
                completedAt: now,
              });
              if (this.challengeState.challengeHistory.length > 20) {
                this.challengeState.challengeHistory.splice(
                  0,
                  this.challengeState.challengeHistory.length - 20
                );
              }
              this.session?.logEvent?.('challenge_cancelled', {
                challengeId: challenge.id,
                type: 'step',
                reason: 'sensor_offline',
                equipmentId: challenge.equipment,
                metric: challenge.metric,
              }, now);
              this.challengeState.activeChallenge = null;
              const nextDelay = this._pickIntervalMs(challengeConfig.intervalRangeSeconds);
              queueNextChallenge(nextDelay);
              this._schedulePulse(50);
              return;
            }
            this._schedulePulse(Math.min(500, Math.max(50, sensorGraceMs - unavailableMs)));
            return;
          }
          if (Number.isFinite(challenge.sensorUnavailableAt)) {
            const unavailableMs = Math.max(0, now - challenge.sensorUnavailableAt);
            if (challenge.status === 'pending') challenge.expiresAt += unavailableMs;
            challenge.sensorUnavailableAt = null;
          }
        }

        // Cycle challenge branch — RPM-driven state machine. Skips the
        // zone-specific pending/expiry/summary flow entirely.
        if (this.challengeTypes.get(challenge.type)?.managed) {
          const filtered = this._filteredCadenceFor(challenge.equipment, this._now());
          const equipmentRpm = filtered.rpm;
          challenge.currentRpm = equipmentRpm;

          const riderZone = userZoneMap?.[challenge.rider];
          const riderRank = this._getZoneRank(riderZone) ?? 0;
          const baseReqMinRank = this._getBaseRequirementMinRank(activePolicy.baseRequirement);
          const baseReqSatisfiedForRider = riderRank >= baseReqMinRank;
          const baseReqSatisfiedGlobal = floorSatisfied;

          const ctx = {
            equipmentRpm,
            cadenceFlags: filtered.flags,
            activeParticipants,
            userZoneMap,
            baseReqSatisfiedForRider,
            baseReqSatisfiedGlobal
          };

          // Stash the latest baseReqSatisfiedForRider on the active challenge so
          // _buildChallengeSnapshot can publish it for the HR-zone indicator.
          // Mirrors how other transient flags (e.g. _lastAudioCueState) are
          // remembered between ticks.
          challenge.baseReqSatisfiedForRider = baseReqSatisfiedForRider;
          if (this._updateCycleSensorRecovery(challenge, now, queueNextChallenge)) return;

          this._evaluateCycleChallenge(challenge, ctx);
          challenge.currentRpm = equipmentRpm;
          const _cPhase = challenge.generatedPhases?.[challenge.currentPhaseIndex];
          challenge.phaseProgressPct = _cPhase?.maintainSeconds
            ? Math.min(1.0, (challenge.phaseProgressMs || 0) / (_cPhase.maintainSeconds * 1000))
            : 0;

          // Success: record history, apply cooldowns, clear, schedule next.
          if (challenge.status === 'success') {
            if (!challenge.historyRecorded) {
              const completedAt = challenge.completedAt || now;
              const cooldownMs = (challenge.selection?.userCooldownSeconds || 600) * 1000;
              const ridersUsed = Array.isArray(challenge.ridersUsed)
                ? [...challenge.ridersUsed]
                : (challenge.rider ? [challenge.rider] : []);
              const boostContributors = challenge.boostContributors
                ? [...challenge.boostContributors]
                : [];
              const totalBoostedMs = Math.round(challenge.totalBoostedMs || 0);
              const totalLockEventsCount = challenge.totalLockEventsCount || 0;

              ridersUsed.forEach(uid => {
                this._cycleCooldowns[uid] = now + cooldownMs;
              });

              this.challengeState.challengeHistory.push({
                id: challenge.id,
                type: 'cycle',
                status: 'success',
                startedAt: challenge.startedAt,
                completedAt,
                selectionLabel: challenge.selectionLabel || null,
                equipment: challenge.equipment,
                rider: challenge.rider,
                ridersUsed,
                totalPhases: challenge.totalPhases,
                phasesCompleted: challenge.totalPhases,
                totalLockEventsCount,
                totalBoostedMs,
                boostContributors
              });
              if (this.challengeState.challengeHistory.length > 20) {
                this.challengeState.challengeHistory.splice(
                  0,
                  this.challengeState.challengeHistory.length - 20
                );
              }
              challenge.historyRecorded = true;

              getLogger().info('governance.cycle.completed', {
                challengeId: challenge.id,
                status: 'success',
                rider: challenge.rider,
                ridersUsed,
                totalPhases: challenge.totalPhases,
                phasesCompleted: challenge.totalPhases,
                totalLockEventsCount,
                totalBoostedMs,
                boostContributors,
                durationMs: completedAt - challenge.startedAt
              });

              ridersUsed.forEach(uid => {
                getLogger().info('governance.cycle.cooldown_applied', {
                  rider: uid,
                  cooldownUntilMs: this._cycleCooldowns[uid],
                  trigger: 'success'
                });
              });
            }

            this._maybeClearCycleSuccess(challenge, challengeConfig, queueNextChallenge);
            return;
          }

          // Failure (e.g. never started past the init grace): record history,
          // apply the rider cooldown, hold the locked video for one brief window
          // (so the fail is visible), then clear and schedule the next challenge.
          if (challenge.status === 'failed') {
            if (!challenge.historyRecorded) {
              const completedAt = challenge.completedAt || now;
              const cooldownMs = (challenge.selection?.userCooldownSeconds || 600) * 1000;
              const ridersUsed = Array.isArray(challenge.ridersUsed)
                ? [...challenge.ridersUsed]
                : (challenge.rider ? [challenge.rider] : []);
              const phasesCompleted = Math.max(0, challenge.currentPhaseIndex || 0);

              ridersUsed.forEach((uid) => { this._cycleCooldowns[uid] = now + cooldownMs; });

              this.challengeState.challengeHistory.push({
                id: challenge.id,
                type: 'cycle',
                status: 'failed',
                failReason: challenge.failReason || null,
                startedAt: challenge.startedAt,
                completedAt,
                selectionLabel: challenge.selectionLabel || null,
                equipment: challenge.equipment,
                rider: challenge.rider,
                ridersUsed,
                totalPhases: challenge.totalPhases,
                phasesCompleted,
                totalLockEventsCount: challenge.totalLockEventsCount || 0,
                totalBoostedMs: Math.round(challenge.totalBoostedMs || 0),
                boostContributors: challenge.boostContributors ? [...challenge.boostContributors] : []
              });
              if (this.challengeState.challengeHistory.length > 20) {
                this.challengeState.challengeHistory.splice(
                  0,
                  this.challengeState.challengeHistory.length - 20
                );
              }
              challenge.historyRecorded = true;

              getLogger().info('governance.cycle.completed', {
                challengeId: challenge.id,
                status: 'failed',
                failReason: challenge.failReason || null,
                rider: challenge.rider,
                ridersUsed,
                totalPhases: challenge.totalPhases,
                phasesCompleted,
                durationMs: completedAt - challenge.startedAt
              });

              ridersUsed.forEach((uid) => {
                getLogger().info('governance.cycle.cooldown_applied', {
                  rider: uid,
                  cooldownUntilMs: this._cycleCooldowns[uid],
                  trigger: 'failed'
                });
              });
            }

            this.challengeState.videoLocked = true;
            if (!Number.isFinite(challenge.failPublishedAt)) {
              challenge.failPublishedAt = now;
            }
            if (now - challenge.failPublishedAt < CYCLE_SUCCESS_PUBLISH_MS) {
              this._schedulePulse(100);
              return;
            }
            this.challengeState.activeChallenge = null;
            const nextDelay = this._pickIntervalMs(challengeConfig.intervalRangeSeconds);
            queueNextChallenge(nextDelay);
            this._schedulePulse(50);
            return;
          }

          // Locked cycleState: drive lock screen but keep the challenge alive
          // so rider can recover (handled by _evaluateCycleChallenge next tick).
          if (challenge.cycleState === 'locked') {
            this.challengeState.videoLocked = true;
            this._schedulePulse(250);
            return;
          }

          // Otherwise (init / ramp / maintain): challenge is progressing.
          this.challengeState.videoLocked = false;
          const nextPulseMs = challenge.cycleState === 'maintain' ? 200 : 500;
          this._schedulePulse(nextPulseMs);
          return;
        }

        if (challenge.status === 'pending') {
          challenge.summary = buildChallengeSummary(challenge);

          if (challenge.summary?.satisfied) {
            challenge.status = 'success';
            challenge.completedAt = now;
            challenge.pausedAt = null;
            challenge.pausedRemainingMs = null;
            challenge.summary = buildChallengeSummary(challenge);
            this._awardStepChallengeBonus(challenge, challenge.summary, userZoneMap);
            if (!challenge.historyRecorded) {
              this.challengeState.challengeHistory.push({
                id: challenge.id,
                type: challenge.type || 'zone',
                status: 'success',
                zone: challenge.zone,
                zoneLabel: challenge.summary?.zoneLabel || null,
                rule: challenge.rule,
                requiredCount: challenge.requiredCount,
                actualCount: challenge.summary?.actualCount ?? null,
                equipment: challenge.equipment || null,
                metric: challenge.metric || null,
                target: challenge.target || null,
                startCount: challenge.startCount ?? null,
                assignedUserId: challenge.summary?.assignedUserId || null,
                reward: challenge.reward || null,
                startedAt: challenge.startedAt,
                completedAt: challenge.completedAt,
                selectionLabel: challenge.selectionLabel || null
              });
              if (this.challengeState.challengeHistory.length > 20) {
                this.challengeState.challengeHistory.splice(0, this.challengeState.challengeHistory.length - 20);
              }
              challenge.historyRecorded = true;
            }
            this.challengeState.videoLocked = false;

            getLogger().info('governance.challenge.completed', {
              id: challenge.id,
              zone: challenge.zone,
              durationMs: now - challenge.startedAt,
              participants: activeParticipants.map(uid => ({ userId: uid, zone: userZoneMap[uid] || null }))
            });

            const nextDelay = this._pickIntervalMs(challengeConfig.intervalRangeSeconds);
            queueNextChallenge(nextDelay);
            this._schedulePulse(50);
            return;
          } else if (now >= challenge.expiresAt) {
            challenge.status = 'failed';
            challenge.completedAt = null;
            challenge.pausedAt = null;
            challenge.pausedRemainingMs = null;
            challenge.summary = buildChallengeSummary(challenge);
            
            getLogger().info('governance.challenge.failed', {
              id: challenge.id,
              zone: challenge.zone,
              requiredCount: challenge.requiredCount,
              actualCount: challenge.summary?.actualCount,
              missingUsers: challenge.summary?.missingUsers
            });

            this.challengeState.videoLocked = true;
            this.challengeState.nextChallenge = null;
            this.challengeState.nextChallengeAt = null;
            this.challengeState.nextChallengeRemainingMs = null;
            if (this.timers.governance) {
              clearTimeout(this.timers.governance);
              this.timers.governance = null;
            }
            this.meta.deadline = null;
            this.meta.gracePeriodTotal = null;
            this._setPhase('locked', evalContext);
            this._schedulePulse(500);
            return;
          } else {
            const untilDeadline = challenge.type === 'step'
              ? Math.min(500, Math.max(50, challenge.expiresAt - now))
              : Math.max(50, challenge.expiresAt - now);
            // A rider mid-hold completes before the deadline: pulse at the
            // earliest hold end so completion is not late.
            const holdRemainingMs = challenge.summary?.holdRemainingMs;
            this._schedulePulse(Number.isFinite(holdRemainingMs)
              ? Math.min(untilDeadline, Math.max(50, holdRemainingMs))
              : untilDeadline);
            return;
          }
        } else {
          // Challenge is success or failed
          challenge.pausedAt = null;
          challenge.pausedRemainingMs = null;
          challenge.summary = buildChallengeSummary(challenge);

          if (challenge.status === 'success') {
            const completedAt = challenge.completedAt || now;
            const remainingFlash = Math.max(0, 2000 - (now - completedAt));
            if (remainingFlash > 0) {
              this._schedulePulse(Math.max(50, remainingFlash));
            } else {
              this.challengeState.activeChallenge = null;
              this._schedulePulse(50);
            }
            return;
          }

          if (challenge.status === 'failed') {
            if (challenge.summary?.satisfied) {
              challenge.status = 'success';
              challenge.completedAt = now;
              challenge.summary = buildChallengeSummary(challenge);
              this._awardStepChallengeBonus(challenge, challenge.summary, userZoneMap);
              this.challengeState.videoLocked = false;
              this._setPhase('unlocked', evalContext);
              if (!challenge.historyRecorded) {
                this.challengeState.challengeHistory.push({
                  id: challenge.id,
                  type: challenge.type || 'zone',
                  status: 'success',
                  zone: challenge.zone,
                  zoneLabel: challenge.summary?.zoneLabel || null,
                  rule: challenge.rule,
                  requiredCount: challenge.requiredCount,
                  actualCount: challenge.summary?.actualCount ?? null,
                  equipment: challenge.equipment || null,
                  metric: challenge.metric || null,
                  target: challenge.target || null,
                  startCount: challenge.startCount ?? null,
                  assignedUserId: challenge.summary?.assignedUserId || null,
                  reward: challenge.reward || null,
                  startedAt: challenge.startedAt,
                  completedAt: challenge.completedAt,
                  selectionLabel: challenge.selectionLabel || null
                });
                if (this.challengeState.challengeHistory.length > 20) {
                  this.challengeState.challengeHistory.splice(0, this.challengeState.challengeHistory.length - 20);
                }
                challenge.historyRecorded = true;
              }
              
              getLogger().info('governance.challenge.recovered', {
                id: challenge.id,
                zone: challenge.zone,
                durationMs: now - challenge.startedAt,
                participants: activeParticipants.map(uid => ({ userId: uid, zone: userZoneMap[uid] || null }))
              });

              const nextDelay = this._pickIntervalMs(challengeConfig.intervalRangeSeconds);
              queueNextChallenge(nextDelay);
              this._schedulePulse(50);
            } else {
              this.challengeState.videoLocked = true;
              this._schedulePulse(500);
            }
            return;
          }

          if (this.challengeState.nextChallengeAt != null) {
            ensureNextChallengePreview({});
            if (now >= this.challengeState.nextChallengeAt) {
              this.challengeState.activeChallenge = null;
              this.challengeState.nextChallengeAt = null;
              if (!startChallenge()) {
                const fallbackDelay = this._pickIntervalMs(challengeConfig.intervalRangeSeconds);
                queueNextChallenge(fallbackDelay);
              }
            } else {
              this._schedulePulse(Math.max(50, this.challengeState.nextChallengeAt - now));
            }
          } else {
            this.challengeState.activeChallenge = null;
            this._schedulePulse(null);
          }
        }
        return;
      }
    }

    const shouldForceStart = Boolean(forceStartRequest);
    const forcePreviewPayload = shouldForceStart && forceStartRequest?.payload && typeof forceStartRequest.payload === 'object'
      ? { ...forceStartRequest.payload }
      : null;

    // A failed challenge may own a locked phase even with a satisfied floor.
    const canTriggerChallenge = floorSatisfied;

    if (!canTriggerChallenge) {
      if (Number.isFinite(this.challengeState.nextChallengeAt)) {
        this.challengeState.nextChallengeRemainingMs = Math.max(0, this.challengeState.nextChallengeAt - now);
        this.challengeState.nextChallengeAt = null;
      }
      this._schedulePulse(null);
      return;
    }

    if (shouldForceStart) {
      // Only bypass feasibility if explicitly requested via payload.forced
      const isForced = forceStartRequest?.payload?.forced === true;
      startChallenge({ previewOverride: forcePreviewPayload, forced: isForced });
      return;
    }
    
    // If we are here, we can trigger challenges (unlocked phase) and no active challenge
    if (this.challengeState.nextChallengeAt == null) {
        // Check if we have a paused countdown to resume or trigger
        if (Number.isFinite(this.challengeState.nextChallengeRemainingMs)) {
            if (this.challengeState.nextChallengeRemainingMs > 0) {
                // Resume paused countdown
                this.challengeState.nextChallengeAt = now + this.challengeState.nextChallengeRemainingMs;
                this.challengeState.nextChallengeRemainingMs = null;
                this._schedulePulse(Math.max(50, this.challengeState.nextChallengeAt - now));
            } else {
                // Countdown expired during warning phase - trigger now
                this.challengeState.nextChallengeRemainingMs = null;
                if (!startChallenge()) {
                    const delay = this._pickIntervalMs(challengeConfig.intervalRangeSeconds);
                    queueNextChallenge(delay);
                }
            }
        } else {
            // Schedule a new challenge
            const delay = this._pickIntervalMs(challengeConfig.intervalRangeSeconds);
            queueNextChallenge(delay);
        }
    } else {
        ensureNextChallengePreview({});
        if (now >= this.challengeState.nextChallengeAt) {
            if (!startChallenge()) {
                const delay = this._pickIntervalMs(challengeConfig.intervalRangeSeconds);
                queueNextChallenge(delay);
            }
        } else {
            this._schedulePulse(Math.max(50, this.challengeState.nextChallengeAt - now));
        }
    }

  }
  
  // Public method to trigger a challenge manually.
  //
  // Two shapes are supported:
  //
  //   1. Cycle challenge trigger (admin/manual firing):
  //        { type: 'cycle', selectionId, riderId? }
  //      - Finds the cycle selection by its normalized ID
  //        (format `${policyId}_${challengeIdx}_${selectionIdx}`).
  //      - If `riderId` is provided, forces that rider (bypasses the per-user
  //        cooldown + random pick in `_startCycleChallenge`). Caller must pass
  //        a userId that appears in the equipment's `eligible_users`.
  //      - On success, sets `challengeState.activeChallenge` directly and
  //        returns `{ success: true, challengeId }`.
  //      - On failure returns `{ success: false, reason }` where reason is
  //        one of: 'selection_not_found', 'rider_not_eligible',
  //        'equipment_not_found', 'no_eligible_riders',
  //        'force_rider_not_eligible', 'all_riders_on_cooldown',
  //        or 'failed_to_start' as a defensive fallback.
  //
  //   2. Legacy zone/vibration trigger (any other payload shape):
  //      - Sets `challengeState.forceStartRequest` and kicks a pulse so the
  //        main `_evaluateChallenges` loop picks it up and schedules/starts a
  //        challenge the normal way. Returns undefined (unchanged behavior).
  triggerChallenge(payload) {
    if (payload && payload.type === 'cycle') {
      const selectionId = payload.selectionId;
      // Find the cycle selection by ID in the active, normalized policies.
      let cycleSelection = null;
      let matchingPolicyId = null;
      let matchingPolicyName = null;
      for (const policy of (this.policies || [])) {
        for (const challenge of (policy.challenges || [])) {
          const found = (challenge.selections || []).find(s => s.id === selectionId && s.type === 'cycle');
          if (found) {
            cycleSelection = found;
            matchingPolicyId = policy.id || policy.policyId || null;
            matchingPolicyName = policy.name || policy.label || null;
            break;
          }
        }
        if (cycleSelection) break;
      }

      if (!cycleSelection) {
        getLogger().info('governance.cycle.triggered_manually', {
          selectionId: selectionId || null,
          riderId: payload.riderId || null,
          force: false,
          accepted: false,
          rejectionReason: 'selection_not_found'
        });
        return { success: false, reason: 'selection_not_found' };
      }

      if (payload.riderId) {
        const eligible = this._getEligibleUsers(cycleSelection.equipment);
        if (!eligible.includes(payload.riderId)) {
          getLogger().info('governance.cycle.triggered_manually', {
            selectionId,
            riderId: payload.riderId,
            equipment: cycleSelection.equipment,
            force: true,
            accepted: false,
            rejectionReason: 'rider_not_eligible'
          });
          return { success: false, reason: 'rider_not_eligible' };
        }
      }

      const active = this._startCycleChallenge(cycleSelection, {
        forceRiderId: payload.riderId || null,
        policyId: matchingPolicyId,
        policyName: matchingPolicyName,
        configId: null
      });

      if (!active || active.ok === false) {
        const rejectionReason = active?.reason || 'failed_to_start';
        getLogger().info('governance.cycle.triggered_manually', {
          selectionId,
          riderId: payload.riderId || null,
          force: Boolean(payload.riderId),
          accepted: false,
          rejectionReason
        });
        return { success: false, reason: rejectionReason };
      }

      this.challengeState.activeChallenge = active;
      // Immediately reflect the new challenge in window.__fitnessGovernance so
      // the sim popout and tests can read activeChallengeType / cycleState
      // without waiting for the next timer-driven evaluate() cycle.
      this._updateGlobalState();

      getLogger().info('governance.cycle.triggered_manually', {
        selectionId,
        riderId: active.rider,
        challengeId: active.id,
        equipment: cycleSelection.equipment,
        force: Boolean(payload.riderId),
        accepted: true
      });

      return { success: true, challengeId: active.id };
    }

    // Legacy path — zone/vibration and any other non-cycle payloads.
    this.challengeState.forceStartRequest = {
      requestedAt: this._now(),
      payload: payload ? { ...payload } : null
    };
    // Wrap pulse so malformed payloads (e.g., missing `.selection`) don't throw
    // out of the public trigger method — the payload remains queued on
    // challengeState.forceStartRequest and will be evaluated on the next tick.
    try {
      this._triggerPulse();
    } catch (err) {
      getLogger().warn('governance.triggerChallenge.pulse_error', {
        error: err?.message || String(err)
      });
    }
  }

  /**
   * Swap the rider on the currently active cycle challenge.
   *
   * Allowed at any non-terminal point in the challenge (init/ramp/maintain/
   * locked) so a tired rider can tag-team out mid-challenge — see
   * _isCycleSwapAllowed.
   *
   * Rejected if:
   *   - there is no active cycle challenge
   *   - the challenge is terminal (success/failed)
   *   - riderId not in equipment's eligible_users
   *   - rider is on cooldown (unless { force: true })
   *
   * On success, updates active.rider, appends to ridersUsed (unique), resets
   * cycleState to 'init' and all in-phase timers, stamps a fresh initStartedAt.
   *
   * @param {string} riderId - Target rider user ID
   * @param {{ force?: boolean }} [options] - force: bypass cooldown check
   * @returns {{ success: boolean, reason?: string }}
   */
  swapCycleRider(riderId, { force = false } = {}) {
    const active = this.challengeState.activeChallenge;
    if (!active || active.type !== 'cycle') {
      getLogger().info('governance.cycle.swap_requested', {
        challengeId: active?.id || null,
        fromRider: active?.rider || null,
        toRider: riderId,
        cycleState: active?.cycleState || null,
        force,
        accepted: false,
        rejectionReason: 'no_active_cycle_challenge'
      });
      return { success: false, reason: 'no active cycle challenge' };
    }
    if (!this._isCycleSwapAllowed(active)) {
      getLogger().info('governance.cycle.swap_requested', {
        challengeId: active.id,
        fromRider: active.rider,
        toRider: riderId,
        cycleState: active.cycleState,
        force,
        accepted: false,
        rejectionReason: 'challenge_terminal'
      });
      return { success: false, reason: 'challenge is terminal' };
    }
    const eligible = this._getEligibleUsers(active.equipment);
    if (!eligible.includes(riderId)) {
      getLogger().info('governance.cycle.swap_requested', {
        challengeId: active.id,
        fromRider: active.rider,
        toRider: riderId,
        cycleState: active.cycleState,
        force,
        accepted: false,
        rejectionReason: 'not_eligible'
      });
      return { success: false, reason: 'rider not eligible for this equipment' };
    }
    const now = this._now();
    if (!force && this._cycleCooldowns[riderId] && this._cycleCooldowns[riderId] > now) {
      getLogger().info('governance.cycle.swap_requested', {
        challengeId: active.id,
        fromRider: active.rider,
        toRider: riderId,
        cycleState: active.cycleState,
        force,
        accepted: false,
        rejectionReason: 'on_cooldown'
      });
      return { success: false, reason: 'rider on cooldown' };
    }
    const fromRider = active.rider;
    active.rider = riderId;
    if (!active.ridersUsed.includes(riderId)) active.ridersUsed.push(riderId);
    active.cycleState = 'init';
    active.initElapsedMs = 0;
    active.initStartedAt = now;
    active.rampElapsedMs = 0;
    active.phaseProgressMs = 0;
    getLogger().info('governance.cycle.swap_requested', {
      challengeId: active.id,
      fromRider,
      toRider: riderId,
      cycleState: active.cycleState,
      force,
      accepted: true
    });
    getLogger().info('governance.cycle.swap_completed', {
      challengeId: active.id,
      fromRider,
      toRider: riderId,
      ridersUsed: [...active.ridersUsed]
    });
    return { success: true };
  }

  /**
   * Whether the active cycle challenge can accept a rider swap right now.
   *
   * Tag-team rule: a rider may hand off at ANY point during an active
   * (non-terminal) cycle challenge — init, ramp, maintain, OR while
   * health-locked. The health-lock case is the whole point: when one rider is
   * too tired and the challenge locks, a teammate can take over and pedal it
   * back to green. Only terminal states (success/failed) reject a swap.
   *
   * @param {Object|null} active - the active challenge
   * @returns {boolean}
   */
  _isCycleSwapAllowed(active) {
    if (!active || active.type !== 'cycle') return false;
    // Terminal lives in `status`: success holds cycleState 'maintain' for the
    // success-publish window, so cycleState alone would accept a swap there.
    if (CYCLE_TERMINAL_STATUSES.includes(active.status)) return false;
    return ['init', 'ramp', 'maintain', 'locked'].includes(active.cycleState);
  }

  /**
   * Abandon the currently active cycle challenge (e.g. session ending, user
   * explicitly gives up). Records an 'abandoned' history entry, applies
   * cooldowns to every rider that participated, clears the active challenge,
   * and releases the video lock. No-op if there is no active challenge or if
   * the active challenge is not a cycle.
   */
  abandonActiveChallenge() {
    const active = this.challengeState.activeChallenge;
    if (!active || active.type !== 'cycle') return;
    const now = this._now();
    const cooldownMs = (active.selection?.userCooldownSeconds || 600) * 1000;
    const ridersUsed = Array.isArray(active.ridersUsed) ? [...active.ridersUsed] : [];
    const boostContributors = active.boostContributors ? [...active.boostContributors] : [];
    const totalBoostedMs = Math.round(active.totalBoostedMs || 0);
    const totalLockEventsCount = active.totalLockEventsCount || 0;

    ridersUsed.forEach(uid => {
      this._cycleCooldowns[uid] = now + cooldownMs;
    });

    this.challengeState.challengeHistory.push({
      id: active.id,
      type: 'cycle',
      status: 'abandoned',
      startedAt: active.startedAt,
      completedAt: now,
      selectionLabel: active.selectionLabel || null,
      equipment: active.equipment,
      rider: active.rider,
      ridersUsed,
      totalPhases: active.totalPhases,
      phasesCompleted: active.currentPhaseIndex,
      totalLockEventsCount,
      totalBoostedMs,
      boostContributors
    });
    if (this.challengeState.challengeHistory.length > 20) {
      this.challengeState.challengeHistory.splice(
        0,
        this.challengeState.challengeHistory.length - 20
      );
    }

    getLogger().info('governance.cycle.completed', {
      challengeId: active.id,
      status: 'abandoned',
      rider: active.rider,
      ridersUsed,
      totalPhases: active.totalPhases,
      phasesCompleted: active.currentPhaseIndex,
      totalLockEventsCount,
      totalBoostedMs,
      boostContributors,
      durationMs: now - active.startedAt
    });
    ridersUsed.forEach(uid => {
      getLogger().info('governance.cycle.cooldown_applied', {
        rider: uid,
        cooldownUntilMs: this._cycleCooldowns[uid],
        trigger: 'abandoned'
      });
    });

    this.challengeState.activeChallenge = null;
    this.challengeState.videoLocked = false;
  }
}
