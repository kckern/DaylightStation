/**
 * Share policy — household `share/config.yml`, and the pure rules of a share.
 *
 *   default_target: livingroom-tv          # where a share plays when the phone names none
 *   targets:                               # every screen a share may be sent to
 *     livingroom-tv: { label: Living room TV }
 *     office-tv: { label: Office }
 *
 * Destinations take what nothing can cast (default: `journal`):
 *
 *   destinations:                          # POST /to/<id>/text
 *     journal: { label: Journal }
 *   fallback: journal                      # the default for non-castable content
 *
 * A target id is a `devices.yml` screen id. With no file, the living-room TV
 * is the one target.
 *
 * Reference: __docs/reference/core/share.md
 */
export const TARGET_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** The one target that is not a screen: the fetch runs and the phone plays it itself. Never a configured target. */
export const PHONE_TARGET = 'phone';
/** The phone carries a target id inside `share-<id>` and allows 26 characters of it. */
export const TARGET_ID_PHONE_MAX = 26;
export const SHARE_DEFAULTS = Object.freeze({ defaultTarget: 'livingroom-tv', fallback: 'journal' });
/** Receivers of what nothing can cast (see ShareGateway); `journal` unless config says otherwise. */
const DEFAULT_DESTINATIONS = Object.freeze({ journal: { label: 'Journal' } });

/** @returns {{ defaultTarget: string, targets: Array<{ id: string, label: string }>, phoneTarget: string,
 *   destinations: Array<{ id: string, label: string }>, fallback: string|null }} */
export function sharePolicy(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const targets = [];
  const seen = new Set();
  const entries = cfg.targets && typeof cfg.targets === 'object' ? Object.entries(cfg.targets) : [];
  for (const [id, value] of entries) {
    if (!TARGET_ID.test(id) || id === PHONE_TARGET || seen.has(id)) continue;
    seen.add(id);
    const label = typeof value?.label === 'string' && value.label.trim() ? value.label.trim().slice(0, 40) : id;
    targets.push({ id, label });
  }
  let defaultTarget = typeof cfg.default_target === 'string' && TARGET_ID.test(cfg.default_target)
    ? cfg.default_target : null;
  if (!targets.length) targets.push({ id: defaultTarget || SHARE_DEFAULTS.defaultTarget, label: 'Living room TV' });
  if (!defaultTarget || !targets.some((t) => t.id === defaultTarget)) defaultTarget = targets[0].id;
  // Non-cast destinations: ids and labels here, the adapters behind them registered in composition.
  const taken = new Set([...targets.map((t) => t.id), PHONE_TARGET]);
  const rawDest = cfg.destinations && typeof cfg.destinations === 'object' ? cfg.destinations : DEFAULT_DESTINATIONS;
  const destinations = [];
  for (const [id, value] of Object.entries(rawDest)) {
    if (!TARGET_ID.test(id) || taken.has(id)) continue;
    taken.add(id);
    const label = typeof value?.label === 'string' && value.label.trim() ? value.label.trim().slice(0, 40) : id;
    destinations.push({ id, label });
  }
  const fallback = typeof cfg.fallback === 'string' && destinations.some((d) => d.id === cfg.fallback)
    ? cfg.fallback : (destinations[0]?.id ?? null);
  return { defaultTarget, targets, phoneTarget: PHONE_TARGET, destinations, fallback };
}

/**
 * The targets as `GET /targets` lists them: each with `device`, the household
 * device (`devices.yml` id) it plays on, or null when no such device is
 * configured. A client that speaks devices (the Media app's screen list) offers a
 * share only on a device some target names; it never guesses from the id.
 * @param {{ targets: Array<{ id: string, label: string }> }} policy
 * @param {(id: string) => boolean} isDevice
 * @returns {Array<{ id: string, label: string, device: string|null }>}
 */
export function shareTargetsView(policy, isDevice) {
  return (policy?.targets ?? []).map((t) => {
    let device = null;
    try { device = typeof isDevice === 'function' && isDevice(t.id) ? t.id : null; } catch { device = null; }
    return { id: t.id, label: t.label, device };
  });
}

/**
 * The URL a share is about: the first http(s) URL in the shared text (apps put
 * a title or a sentence around it). null when there is none.
 */
export function sharedUrlIn(text) {
  const match = /https?:\/\/[^\s<>"']+/i.exec(String(text ?? ''));
  if (!match) return null;
  const url = match[0].replace(/[),.;!?\]]+$/, '');
  try { return new URL(url).toString(); } catch { return null; }
}

/** The intake path of one target: the default target also answers at /text. */
export function shareIntakePaths(policy, base = '/api/v1/share') {
  return ['/text', ...[...policy.targets.map((t) => t.id), PHONE_TARGET, ...(policy.destinations ?? []).map((d) => d.id)].map((id) => `/to/${id}/text`)].map((p) => `${base}${p}`);
}

/**
 * A message with every URL cut to its scheme and host: a link a person shared can
 * carry tracking parameters or a private playlist token, and no log line may keep them.
 * @param {unknown} text
 * @returns {string}
 */
export function redactUrls(text) {
  return String(text ?? '').replace(/\b(https?):\/\/([^\s/?#<>"'),;]+)[^\s<>"']*/gi, (_m, scheme, host) => `${scheme.toLowerCase()}://${host}/<redacted>`);
}

/** Configured target ids the phone cannot carry (longer than 26 characters): the server still takes them. */
export function longTargetIds(raw) {
  const targets = raw && typeof raw === 'object' && raw.targets && typeof raw.targets === 'object' ? Object.keys(raw.targets) : [];
  return targets.filter((id) => id.length > TARGET_ID_PHONE_MAX);
}

const TRACKING_PARAM = /^(utm_[a-z0-9_]+|si|fbclid|gclid|igshid)$/i;

/**
 * The shared text with tracking parameters removed from every URL in it (`utm_*`, `si`, `fbclid`,
 * `gclid`, `igshid`). Nothing else changes: a link keeps every other parameter and stays usable.
 * @param {unknown} text
 * @returns {string}
 */
export function stripTrackingParams(text) {
  return String(text ?? '').replace(/https?:\/\/[^\s<>"']+/gi, (found) => {
    const trailing = /[),.;!?\]]+$/.exec(found)?.[0] ?? '';
    const raw = trailing ? found.slice(0, -trailing.length) : found;
    let url;
    try { url = new URL(raw); } catch { return found; }
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAM.test(key)) { url.searchParams.delete(key); changed = true; }
    }
    return changed ? `${url.toString()}${trailing}` : found;
  });
}
