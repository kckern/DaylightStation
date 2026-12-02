// A scope belongs to the words it was picked for (2026-12-02).
//
// The desktop search box keeps its scope for the life of the page. A scope
// picked at 00:10 for one search ("Music") was still on at 04:09, and a search
// for a film ran in Music and found nothing. Rule: when the box is emptied
// (✕, or the words deleted), the scope goes back to All, so a new query starts
// catalog-wide. A scope picked while the box is empty (a chip, a Find tile, a
// recent search) is for the words typed next and holds for them.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("../../../../../frontend/src/lib/logging/Logger.js", () => {
  const logger = { info, debug: () => {}, warn: () => {}, error: () => {}, sampled: () => {} };
  logger.child = () => logger;
  return { default: () => logger, getLogger: () => logger };
});
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({
  DaylightAPI: vi.fn(async () => ({
    searchScopes: [
      { label: 'All', key: 'all', params: 'take=50' },
      { label: 'Music', key: 'music', params: 'source=plex&plex.libraryId=5' },
    ],
  })),
}));

import { SearchProvider } from "./SearchProvider.jsx";
import { useSearchContext } from "./useSearchContext.js";

let ctx;
function Probe() {
  ctx = useSearchContext();
  return <span data-testid="current">{ctx.currentScopeKey}</span>;
}

async function mount() {
  render(<SearchProvider><Probe /></SearchProvider>);
  await waitFor(() => expect(ctx.scopes).toHaveLength(2));
}

const words = (text) => act(() => { ctx.noteSearchWords(text); });

describe('SearchProvider: a scope belongs to its words', () => {
  beforeEach(() => { info.mockClear(); });

  it('emptying the box after a search in a scope returns the scope to All, and logs it', async () => {
    await mount();
    words('gentle christmas');
    act(() => { ctx.setScopeKey('music'); });
    expect(screen.getByTestId('current')).toHaveTextContent('music');

    words('');
    expect(screen.getByTestId('current')).toHaveTextContent('all');
    expect(info).toHaveBeenCalledWith('search.scope-released', { scopeKey: 'music', reason: 'box-emptied' });

    // The next words, hours later, search everything.
    words("donald's snow");
    expect(screen.getByTestId('current')).toHaveTextContent('all');
  });

  it('a scope picked on an empty box holds for the words typed next, until they are emptied', async () => {
    await mount();
    act(() => { ctx.setScopeKey('music'); });
    words('snow');
    words('sno');
    expect(screen.getByTestId('current')).toHaveTextContent('music');
    words('');
    expect(screen.getByTestId('current')).toHaveTextContent('all');
  });

  it('a Find tile (forNextWords) holds through clearing the words already in the box', async () => {
    await mount();
    words('gentle christmas');
    act(() => { ctx.setScopeKey('music', { forNextWords: true }); });
    words('');
    expect(screen.getByTestId('current')).toHaveTextContent('music');
    words('snow');
    words('');
    expect(screen.getByTestId('current')).toHaveTextContent('all');
  });

  it('changing words without emptying the box keeps the scope', async () => {
    await mount();
    words('gentle');
    act(() => { ctx.setScopeKey('music'); });
    words('gentle christmas');
    words('silent night');
    expect(screen.getByTestId('current')).toHaveTextContent('music');
    expect(info).not.toHaveBeenCalledWith('search.scope-released', expect.anything());
  });

  it('emptying the box in All logs nothing', async () => {
    await mount();
    words('snow');
    words('');
    expect(info).not.toHaveBeenCalledWith('search.scope-released', expect.anything());
  });
});
