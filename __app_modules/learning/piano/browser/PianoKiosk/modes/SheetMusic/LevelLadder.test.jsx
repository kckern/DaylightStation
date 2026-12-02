import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import LevelLadder from './LevelLadder.jsx';
import { levelLadder } from './passageRail.js';

vi.mock('../../../ui/icons/Icon.jsx', () => ({ default: ({ name, className }) => <i data-icon={name} className={className} /> }));

const ladder = levelLadder({ lap: 'gold', piece: { total: 2, silver: 2, gold: 0 }, joinTotals: { total: 1, silver: 1 } });
const chevrons = () => [...document.querySelectorAll('.piano-level-ladder__chevron')].map((item) => `${item.dataset.direction}:${item.dataset.icon}`);

describe('LevelLadder chevrons and rung buttons', () => {
  it('draws a back chevron only with `back`, at the left of the word', () => {
    render(<LevelLadder ladder={ladder} variant="word" back />);
    expect(chevrons()).toEqual(['back:chevron-left']);
    expect(document.querySelector('.piano-level-ladder__count').firstElementChild).toHaveAttribute('data-direction', 'back');
  });

  it('draws a forward chevron only with `forward`, at the right of the word', () => {
    render(<LevelLadder ladder={ladder} variant="word" forward />);
    expect(chevrons()).toEqual(['forward:chevron-right']);
    expect(document.querySelector('.piano-level-ladder__count').lastElementChild).toHaveAttribute('data-direction', 'forward');
  });

  it('draws none without either, and none in the count variant', () => {
    const { unmount } = render(<LevelLadder ladder={ladder} variant="word" />);
    expect(chevrons()).toEqual([]);
    unmount();
    render(<LevelLadder ladder={ladder} back forward />);
    expect(chevrons()).toEqual([]);
  });

  it('a rung with a label is a button that calls onRung (word variant only)', () => {
    const onRung = vi.fn();
    const rungLabel = (level) => (level === 'bronze' ? 'Practice Bronze' : null);
    const { unmount } = render(<LevelLadder ladder={ladder} variant="word" onRung={onRung} rungLabel={rungLabel} />);
    const buttons = document.querySelectorAll('.piano-level-ladder__rungs button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAttribute('aria-label', 'Practice Bronze');
    fireEvent.click(buttons[0]);
    expect(onRung).toHaveBeenCalledWith('bronze', expect.objectContaining({ level: 'bronze', state: 'earned' }));
    unmount();
    render(<LevelLadder ladder={ladder} onRung={onRung} rungLabel={rungLabel} />);
    expect(document.querySelectorAll('.piano-level-ladder__rungs button')).toHaveLength(0);
  });
});
