// A Continue row keeps its words ("Continue S2E7") and gets the same
// right-click / hold destination choice as every other row ▶.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
vi.mock("../../../../../frontend/src/lib/api.mjs", () => ({ DaylightAPI: vi.fn(async () => ({ items: [] })) }));
vi.mock("../logging/mediaLog.js", () => {
  const stub = new Proxy({}, { get: (t, k) => (t[k] ??= vi.fn()) });
  return { default: stub, mediaLog: stub };
});
vi.mock("../household/collectionContinue.js", () => ({
  useCollectionContinue: () => ({
    continueFor: (item) => (item?.id === 'plex:show' ? { label: 'Continue S2E7', contentId: 'plex:ep7', title: 'Ep 7' } : null),
  }),
}));
import { useRowLabels } from "./useRowLabels.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { CastTargetContext } from "../cast/CastTargetProvider.jsx";

const fleet = {
  devices: [{ id: 'office-tv', name: 'Office Screen', content_control: { type: 'websocket' } }], identity: { deviceId: 'browser:me' },
  store: { getEntry: () => null, subscribeAll: () => () => {} },
};
function labelsFor(item) {
  const wrapper = ({ children }) => (
    <FleetContext.Provider value={fleet}>
      <CastTargetContext.Provider value={{ targetIds: ['office-tv'], mode: 'fork' }}>{children}</CastTargetContext.Provider>
    </FleetContext.Provider>
  );
  return renderHook(() => useRowLabels(), { wrapper }).result.current.rowLabelsFor(item);
}

describe('useRowLabels: Continue rows', () => {
  it('keep their words and offer the destination choice', () => {
    const row = labelsFor({ id: 'plex:show', title: 'Bluey', type: 'show', itemType: 'container' });
    expect(row.play).toBe('Continue S2E7');
    expect(row.playIconOnly).toBe(false);
    expect(row.playChoice).toBe(true);
  });
  it('a plain row is an icon with the same choice', () => {
    const row = labelsFor({ id: 'plex:1', title: 'Hospital', type: 'episode', itemType: 'leaf' });
    expect(row.playIconOnly).toBe(true);
    expect(row.playChoice).toBe(true);
  });
});
