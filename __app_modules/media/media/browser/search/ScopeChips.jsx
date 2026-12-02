// frontend/src/modules/Media/search/ScopeChips.jsx
// Tappable scope chips replacing the native scope select element (spec D5). A
// 360px dock rendered the select at 96px/13px, and CSS hid it entirely
// while the search field had focus — the one moment scope mattered. Chips
// are laid out as a horizontally scrollable row instead of squeezing a
// fixed-width control, so a chip never gets shrunk into unreadability the
// way the select did.
//
// Interim state: on today's dock, MediaShell.scss still hides
// .media-scope-chips on mobile while the search field has focus, same as
// the select before it — the dock row genuinely doesn't have room for both
// at once. That collapse goes away when Task 13's full-screen Search Mode
// (spec D1) lands: the mobile dock stops carrying scope at all, and this
// component mounts inside the full-screen surface instead, where width
// isn't contested.
//
// No props — everything comes from useSearchContext(), so this exact
// component mounts unchanged inside the desktop popover header (here, via
// MediaContentSearch) and the full-screen mobile Search Mode surface
// (Task 13).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { IconRefresh } from '@tabler/icons-react';
import { useSearchContext } from "./useSearchContext.js";
import getLogger from "../../../../../frontend/src/lib/logging/Logger.js";
import { Button } from '@/lib/ui/Button.jsx';

export function ScopeChips() {
  const { scopes, currentScopeKey, scopeError, retryScopes, setScopeKey } = useSearchContext();
  const log = useMemo(() => getLogger().child({ component: 'scope-chips' }), []);

  // The child row auto-opens under whichever parent currently owns the
  // selected scope, so mounting with a child scope already chosen (e.g.
  // after Task 11's scoped-empty fallback keeps the chip selected) shows
  // the row that explains it, instead of an unexplained collapsed parent.
  const [expandedKey, setExpandedKey] = useState(() => {
    const owner = scopes.find(
      (s) => Array.isArray(s.children) && s.children.some((c) => c.key === currentScopeKey)
    );
    return owner?.key ?? null;
  });

  // The row scrolls sideways beside the box: keep the chosen scope in sight,
  // so a narrowed search always shows what it is narrowed to (2026-12-02).
  const rootRef = useRef(null);
  const firstRenderRef = useRef(true);
  useEffect(() => {
    if (firstRenderRef.current) { firstRenderRef.current = false; return; }
    const chip = [...(rootRef.current?.querySelectorAll('.media-scope-chip[aria-pressed="true"]') ?? [])][0];
    chip?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [currentScopeKey]);

  const selectScope = (scope) => {
    setScopeKey(scope.key);
    log.info('search.scope_selected', { scopeKey: scope.key, viaFallback: false });
  };

  const retryScopeConfig = () => {
    log.info('search.scope_config_retry');
    retryScopes();
  };

  const handleTopLevelClick = (scope) => {
    const hasChildren = Array.isArray(scope.children) && scope.children.length > 0;
    if (hasChildren) {
      setExpandedKey((prev) => (prev === scope.key ? null : scope.key));
      // A grouping-only parent (no params of its own — e.g. "Music" over
      // Library/Hymns/Ambient) isn't a searchable scope by itself; tapping
      // it only reveals its children. A parent that DOES carry params (per
      // search-scopes.md, "the whole category searchable in addition to
      // its leaves") is selectable too, same as any leaf.
      if (scope.params == null) return;
    }
    selectScope(scope);
  };

  const expandedScope = scopes.find((s) => s.key === expandedKey) ?? null;
  const childScopes = Array.isArray(expandedScope?.children) ? expandedScope.children : [];

  return (
    <div className="media-scope-chips" data-testid="scope-chips" ref={rootRef}>
      <div className="media-scope-chip-row" role="group" aria-label="Search scope">
        {scopes.map((scope) => (
          <Button bare
            key={scope.key}
            type="button"
            className="media-scope-chip"
            data-testid={`scope-chip-${scope.key}`}
            data-ignore-outside-clicks
            aria-pressed={scope.children?.length > 0 && scope.params == null
              ? undefined
              : scope.key === currentScopeKey}
            aria-expanded={scope.children?.length > 0 ? scope.key === expandedKey : undefined}
            // Desktop scope chips live beside the active Combobox input. Keep
            // its focus through a pointer click so Mantine does not interpret
            // this in-surface narrowing action as an outside dismissal.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => handleTopLevelClick(scope)}
          >
            {scope.label}
          </Button>
        ))}
      </div>
      {childScopes.length > 0 && (
        <div
          className="media-scope-chip-row media-scope-chip-row--children"
          role="group"
          aria-label={`${expandedScope.label} scopes`}
        >
          {childScopes.map((child) => (
            <Button bare
              key={child.key}
              type="button"
              className="media-scope-chip"
              data-testid={`scope-chip-${child.key}`}
              data-ignore-outside-clicks
              aria-pressed={child.key === currentScopeKey}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => selectScope(child)}
            >
              {child.label}
            </Button>
          ))}
        </div>
      )}
      {scopeError && (
        <Button bare
          type="button"
          className="media-scope-retry"
          aria-label="Retry loading search scopes"
          title={scopeError.message}
          onMouseDown={(event) => event.preventDefault()}
          onClick={retryScopeConfig}
        >
          <IconRefresh size={16} aria-hidden="true" />
          <span>Scopes unavailable · Retry</span>
        </Button>
      )}
    </div>
  );
}

export default ScopeChips;
