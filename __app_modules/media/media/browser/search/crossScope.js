// crossScope.js — naming where a picked scope's missing matches were found.
// A scope that finds nothing (or very little) looks everywhere else in the
// background (useContentCombobox crossScopeOnEmpty). Its matches are shown
// under their own heading, "Not in Music — found in Movies", so they never
// read as the scope's own results. The scope names come from the household's
// search scopes (searchScopes in the media config, search-scopes.md).
import { sourceLabel } from "../../../../../__capabilities/content-catalog/browser/source-labels.mjs";

function listParam(params, name) {
  const raw = params.get(name);
  if (!raw) return null;
  const list = raw.split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
  return list.length ? list : null;
}

/** What a scope's params ask for: sources, Plex libraries, a media type. */
function scopeMatcher(scope, isChild) {
  if (scope?.params == null) return null;
  const params = new URLSearchParams(String(scope.params));
  const sources = listParam(params, 'source');
  const libraries = listParam(params, 'plex.libraryId');
  const mediaType = params.get('mediaType')?.toLowerCase() || null;
  const constraints = (sources ? 1 : 0) + (libraries ? 1 : 0) + (mediaType ? 1 : 0);
  // A scope that narrows nothing is the catalog-wide one: never a place.
  if (constraints === 0) return null;
  return { scope, sources, libraries, mediaType, rank: constraints + (isChild ? 0.5 : 0) };
}

function itemSource(item) {
  if (item?.source) return String(item.source).toLowerCase();
  const id = String(item?.id ?? '');
  const at = id.indexOf(':');
  return at > 0 ? id.slice(0, at).toLowerCase() : null;
}

function itemLibrary(item) {
  const id = item?.metadata?.librarySectionID ?? item?.librarySectionID;
  return id == null ? null : String(id).toLowerCase();
}

function matches(matcher, item) {
  const source = itemSource(item);
  if (matcher.sources && !matcher.sources.includes(source)) return false;
  if (matcher.libraries && !matcher.libraries.includes(itemLibrary(item))) return false;
  if (matcher.mediaType && String(item?.mediaType ?? '').toLowerCase() !== matcher.mediaType) return false;
  return true;
}

/**
 * Group background matches by the scope they belong to, in first-seen order.
 * An item no scope holds is named by its library, else by its source.
 * @param {object[]} items
 * @param {object[]} scopes - searchScopes (parents with optional children)
 * @param {{exclude?: string[]}} [options] - scope keys never to name (the scope that came up empty)
 * @returns {{key: string, label: string, count: number}[]}
 */
export function crossScopeGroups(items = [], scopes = [], { exclude = [] } = {}) {
  const skip = new Set(exclude.filter(Boolean));
  const matchers = scopes
    .flatMap((scope) => [
      scopeMatcher(scope, false),
      ...(Array.isArray(scope.children) ? scope.children.map((child) => scopeMatcher(child, true)) : []),
    ])
    .filter((matcher) => matcher && !skip.has(matcher.scope.key));
  const groups = new Map();
  for (const item of items) {
    const best = matchers
      .filter((matcher) => matches(matcher, item))
      .sort((a, b) => b.rank - a.rank)[0];
    const libraryTitle = item?.metadata?.librarySectionTitle ?? item?.librarySectionTitle;
    const source = itemSource(item);
    const place = best
      ? { key: best.scope.key, label: best.scope.label }
      : libraryTitle
        ? { key: `library:${libraryTitle}`, label: libraryTitle }
        : { key: `source:${source}`, label: sourceLabel(source) || 'elsewhere' };
    const group = groups.get(place.key) ?? { ...place, count: 0 };
    group.count += 1;
    groups.set(place.key, group);
  }
  return [...groups.values()];
}

function joinLabels(labels) {
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}

/**
 * The heading over the background matches.
 * @param {{from: string, groups: {label: string}[], scopedCount: number}} args
 */
export function crossScopeHeading({ from, groups = [], scopedCount = 0 }) {
  const places = joinLabels(groups.map((group) => group.label));
  const scope = from || 'this scope';
  return scopedCount > 0
    ? `Also found outside ${scope} — in ${places}`
    : `Not in ${scope} — found in ${places}`;
}
