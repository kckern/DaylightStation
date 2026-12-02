// frontend/src/modules/Media/search/SearchProvider.jsx
// Loads search scopes from the household media config, flattens parents +
// children into one lookup tree, tracks the current scope for this session
// only. Scope is never persisted: every mount (and every resetScope() call)
// starts catalog-wide, at the first configured scope.
//
// A scope belongs to the words it was picked for (2026-12-02): the search
// surfaces report the box's words (noteSearchWords), and emptying the box
// returns the scope to the first one, so a new query starts catalog-wide. A
// scope picked while the box is empty (a chip, a recent search), or for the
// next words (`setScopeKey(key, { forNextWords: true })`, a Find tile), holds
// for the words typed next. The desktop box lives as long as the page: a scope
// picked at 00:10 was still on at 04:09 and a film search ran in Music.
// See __docs/reference/media/search-scopes.md.
import React, { createContext, useMemo, useState, useCallback, useRef } from 'react';
import { useApiResource } from "../../../../../frontend/src/lib/hooks/useApiResource.js";
import getLogger from "../../../../../frontend/src/lib/logging/Logger.js";

const EMPTY_SCOPES = [];

export const SearchContext = createContext(null);

export function SearchProvider({ children }) {
  const { data, error: scopeError, reload: retryScopes } = useApiResource('api/v1/media/config', { label: 'Media search scopes' });
  const scopes = Array.isArray(data?.searchScopes) ? data.searchScopes : EMPTY_SCOPES;
  const [selected, setSelected] = useState();
  const currentScopeKey = selected === undefined ? scopes[0]?.key ?? null : selected;
  const resetScope = useCallback(() => setSelected(undefined), []);
  const log = useMemo(() => getLogger().child({ component: 'search-scope' }), []);
  // The box's words as last reported, and whether the scope was picked for
  // the next words (so it survives one emptying of the words in the box).
  const wordsRef = useRef('');
  const forNextWordsRef = useRef(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const allKeyRef = useRef(null);
  allKeyRef.current = scopes[0]?.key ?? null;
  const setScopeKey = useCallback((key, { forNextWords = false } = {}) => {
    forNextWordsRef.current = forNextWords || wordsRef.current === '';
    selectedRef.current = key;
    setSelected(key);
  }, []);
  const noteSearchWords = useCallback((text) => {
    const next = String(text ?? '').trim();
    const prev = wordsRef.current;
    wordsRef.current = next;
    if (next && !prev) { forNextWordsRef.current = false; return; }
    if (next || !prev) return;
    // The box was emptied.
    if (forNextWordsRef.current) return;
    const scopeKey = selectedRef.current;
    if (scopeKey === undefined) return;
    selectedRef.current = undefined;
    setSelected(undefined);
    if (scopeKey === allKeyRef.current) return;
    log.info('search.scope-released', { scopeKey, reason: 'box-emptied' });
  }, [log]);

  // Flatten parent scopes + their children so a child key resolves and
  // currentScope can search the whole tree, not just the top level.
  const flatScopes = useMemo(
    () => scopes.flatMap((s) => [s, ...(Array.isArray(s.children) ? s.children : [])]),
    [scopes]
  );

  const currentScope = useMemo(
    () => flatScopes.find((s) => s.key === currentScopeKey) ?? null,
    [flatScopes, currentScopeKey]
  );

  const value = useMemo(
    () => ({ scopes, currentScopeKey, currentScope, scopeError, retryScopes, setScopeKey, resetScope, noteSearchWords }),
    [scopes, currentScopeKey, currentScope, scopeError, retryScopes, setScopeKey, resetScope, noteSearchWords]
  );

  return <SearchContext.Provider value={value}>{children}</SearchContext.Provider>;
}

export default SearchProvider;
