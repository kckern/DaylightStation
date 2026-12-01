// The stored destination (localStorage `media-app.cast-target`): where a
// plain ▶ plays from this browser. Sticky by owner ruling 2026-11-26: nothing
// expires it (the two-hour expiry and its activity clock were removed
// 2026-12-01). Stored shape `{ mode, targetIds, here }`; older records that
// also carry `activityAt` / `exemptionStartedAt` read the same.

const DEFAULT_MODE = 'transfer';

function normalizeTargetIds(targetIds) {
  if (!Array.isArray(targetIds)) return [];
  return [...new Set(targetIds.filter((id) => typeof id === 'string' && id.length > 0))];
}

/**
 * Read the stored aim. A browser with nothing stored (or a record that cannot
 * be read) starts on This device: `here: true` with no screens. A record from
 * before 2026-12-01 that aimed nowhere (`{targetIds: [], here: false}`, which
 * let a film's ▶ follow a learned screen or ask) is read as This device too,
 * so every browser on the build starts alike; the record written back then
 * says so, which makes the migration happen once.
 * @returns {{ state: {mode: 'transfer'|'fork', targetIds: string[], here: boolean}, restored: boolean, migrated: boolean }}
 */
export function restoreAimState(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { state: { mode: DEFAULT_MODE, targetIds: [], here: true }, restored: false, migrated: false };
  }
  const targetIds = normalizeTargetIds(parsed.targetIds);
  const unaimed = targetIds.length === 0 && parsed.here !== true;
  return {
    state: {
      mode: parsed.mode === 'fork' ? 'fork' : DEFAULT_MODE,
      targetIds,
      here: targetIds.length === 0,
    },
    restored: true,
    migrated: unaimed,
  };
}

/** The record written back (only what restoreAimState reads). */
export function storedAim({ mode, targetIds, here }) {
  return { mode, targetIds, here: here === true && targetIds.length === 0 };
}
