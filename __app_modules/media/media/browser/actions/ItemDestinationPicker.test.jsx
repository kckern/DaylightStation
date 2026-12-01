// Play on… for several leaf items (History's ▶ when nobody has chosen a
// screen): the item action carries them all as collectionItems, in order.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';

const seen = [];
vi.mock("../cast/DispatchTargetPicker.jsx", () => ({ DispatchTargetPicker: (props) => { seen.push(props.source); return null; } }));

import { ItemDestinationPicker } from "./ItemDestinationPicker.jsx";

describe('ItemDestinationPicker with several items', () => {
  it('plays the items as one queue, replacing what plays there', () => {
    const items = [{ id: 'plex:a', title: 'A', itemType: 'leaf' }, { id: 'plex:b', title: 'B', itemType: 'leaf' }];
    render(<MantineProvider><ItemDestinationPicker action={{ kind: 'playOn', item: items[0], items, entry: { point: 'history', position: 2 } }} onClose={() => {}} /></MantineProvider>);
    const source = seen.at(-1);
    expect(source.play).toBe('plex:a');
    expect(source.itemAction.clearRest).toBe(true);
    expect(source.itemAction.collectionItems).toEqual([{ contentId: 'plex:a', title: 'A' }, { contentId: 'plex:b', title: 'B' }]);
    expect(source.itemAction.collectionPlayContext).toMatchObject({ surface: 'media', initiation: 'sent', entry: { point: 'history', position: 2 } });
  });

  it('one item stays a plain play', () => {
    const item = { id: 'plex:a', title: 'A', itemType: 'leaf' };
    render(<MantineProvider><ItemDestinationPicker action={{ kind: 'playOn', item }} onClose={() => {}} /></MantineProvider>);
    expect(seen.at(-1).itemAction.collectionItems).toBeUndefined();
    expect(seen.at(-1).itemAction.clearRest).toBe(false);
  });
});
