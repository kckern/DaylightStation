import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { companyPicture } from './companyPictures.jsx';

const pic = (asset) => render(<>{companyPicture(asset)}</>).container.querySelector('svg')?.getAttribute('data-pic');

describe('company pictures', () => {
  it('draws what a company makes, from its own words', () => {
    expect(pic({ id: 'nintendo', name: 'Nintendo', blurb: 'Mario, Zelda, Pokémon and the Switch.' })).toBe('console');
    expect(pic({ id: 'mcd', name: "McDonald's", blurb: 'Burgers and fries all over the world.' })).toBe('burger');
  });
  it('reads the name before the blurb, which names other companies', () => {
    expect(pic({ id: 'japan', name: 'Japan', blurb: 'Big companies in Japan, like Toyota and Sony.' })).toBe('flag jp');
    expect(pic({ id: 'nasdaq', name: 'The 100 big tech-heavy companies', blurb: 'Apple, Microsoft, Google, Amazon and more.' })).toBe('skyline');
  });
  it('falls back by group, never to a letter', () => {
    expect(pic({ id: 'x', name: 'Something new', group: 'Around the world' })).toBe('globe');
    expect(companyPicture({ id: 'x', name: 'Something new' })).toBeNull();
  });
});
