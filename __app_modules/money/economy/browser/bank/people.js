/**
 * Who the bank can show: `config.people` (ids or {id, name}) names the faces
 * on the Door and the people a child can give to. Names come from that entry,
 * then the host's `roster` ([{id, name}]), then the id.
 */
const idOf = (p) => (typeof p === 'string' ? p : p?.id || p?.username || p?.slug || null);

const rosterOf = (roster) => (Array.isArray(roster) ? roster : []);

export function makeNamer(config, roster) {
  const names = new Map();
  for (const u of rosterOf(roster)) {
    const id = idOf(u);
    if (id) names.set(String(id).toLowerCase(), u.displayName || u.name || id);
  }
  for (const p of Array.isArray(config?.people) ? config.people : []) {
    const id = idOf(p);
    if (id && typeof p === 'object' && p.name) names.set(String(id).toLowerCase(), p.name);
  }
  return (id) => {
    if (!id) return '';
    return names.get(String(id).toLowerCase()) || String(id)[0].toUpperCase() + String(id).slice(1);
  };
}

/** The ids on the Door: only `config.people` (the household kids). */
export function doorPeople(config) {
  return (Array.isArray(config?.people) ? config.people : []).map(idOf).filter(Boolean);
}

/** People a child can give to: config.people, else the roster; never themselves. */
export function giveTargets(config, roster, self) {
  const listed = doorPeople(config);
  const ids = listed.length ? listed : rosterOf(roster).map(idOf).filter(Boolean);
  return [...new Set(ids)].filter((id) => id !== self);
}
