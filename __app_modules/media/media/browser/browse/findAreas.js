// browse/findAreas.js
// Find (job 4) on the start page: the library's main areas as tiles, read from
// the media config's search scopes (`searchScopes`, see
// __docs/reference/media/search-scopes.md). Each leaf scope is an area (a
// parent's children, or a parent with none); a catch-all scope that names no
// source ("All") is not an area. Pure.
//
// What a tile opens:
// - one Plex library (`source=plex&plex.libraryId=6`) → Browse at that
//   library (`plex/library/sections/6/all`);
// - anything else (several libraries, another source) → the search, narrowed
//   to that scope.

function paramsOf(scope) {
  return new URLSearchParams(typeof scope?.params === 'string' ? scope.params : '');
}

function actionFor(scope) {
  const params = paramsOf(scope);
  const libraries = String(params.get('plex.libraryId') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (params.get('source') === 'plex' && libraries.length === 1 && /^\d+$/.test(libraries[0])) {
    return { kind: 'browse', path: `plex/library/sections/${libraries[0]}/all`, label: scope.label };
  }
  return { kind: 'search', scopeKey: scope.key };
}

/**
 * @param {Array<{key, label, icon?, params?, children?}>} scopes
 * @returns {Array<{key, label, icon: string|null, action: {kind: 'browse', path, label}|{kind: 'search', scopeKey}}>}
 */
export function findAreas(scopes) {
  const out = [];
  const seen = new Set();
  for (const scope of Array.isArray(scopes) ? scopes : []) {
    if (!scope?.key) continue;
    const children = Array.isArray(scope.children) ? scope.children.filter((c) => c?.key && c?.label) : [];
    const leaves = children.length ? children : [scope];
    for (const leaf of leaves) {
      if (!leaf.label || seen.has(leaf.key)) continue;
      if (!paramsOf(leaf).get('source')) continue;
      seen.add(leaf.key);
      out.push({ key: leaf.key, label: leaf.label, icon: leaf.icon ?? scope.icon ?? null, action: actionFor(leaf) });
    }
  }
  return out;
}

export default findAreas;
