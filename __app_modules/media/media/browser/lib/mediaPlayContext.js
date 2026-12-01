// How a play the Media app starts began, as the play ledger takes it
// (server/domain/playContext.mjs; media tech doc, "The item channel"). The
// context rides the queue item to the Player, which reports it on every
// play/log. Entries the queue reaches later are marked `initiation: 'queue'`
// by queueOps, never here.

const ENTRY_POINTS = new Set(['search', 'browse', 'home', 'details', 'queue', 'history', 'link']);

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** `{point, section, position}` where the tap was, or null. */
export function playEntry(entry) {
  if (!entry || typeof entry !== 'object' || !ENTRY_POINTS.has(entry.point)) return null;
  return {
    point: entry.point,
    section: text(entry.section),
    position: Number.isInteger(entry.position) && entry.position >= 0 ? entry.position : null,
  };
}

/** The container a play was started as part of: `{kind, id, name}`, or null. */
export function containerLaunch(id, item) {
  const contentId = text(id) ?? text(item?.id) ?? text(item?.contentId);
  const name = text(item?.title);
  if (!contentId && !name) return null;
  const type = item?.type ?? item?.metadata?.type;
  return { kind: text(type) ?? 'list', id: contentId, name };
}

/**
 * @param {object} opts
 * @param {boolean} [opts.remote] - the play goes to another screen (`sent`)
 * @param {boolean} [opts.resumed] - it continues a saved spot (`resumed`)
 * @param {object} [opts.entry] - `{point, section, position}`
 * @param {object} [opts.launchedFrom] - `{kind, id, name}`
 */
export function mediaPlayContext({ remote = false, resumed = false, entry = null, launchedFrom = null } = {}) {
  const context = { surface: 'media', initiation: remote ? 'sent' : (resumed ? 'resumed' : 'picked') };
  const at = playEntry(entry);
  if (at) context.entry = at;
  if (launchedFrom && (text(launchedFrom.id) || text(launchedFrom.name))) {
    context.launchedFrom = { kind: text(launchedFrom.kind), id: text(launchedFrom.id), name: text(launchedFrom.name) };
  }
  return context;
}

export default mediaPlayContext;
