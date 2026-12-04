import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import LearningContentReader from './LearningContentReader.jsx';

it('renders authored note blocks and exposes the lesson continuation', () => {
  const onExit = vi.fn();
  render(<LearningContentReader onExit={onExit} module={{
    type: 'lecture_notes',
    document: {
      title: 'Unit rates',
      blocks: [
        { blockId: 'definition-heading', type: 'heading', level: 1, text: 'Key idea' },
        { blockId: 'definition', type: 'definition', term: 'Unit rate', definition: 'A rate per one unit.' },
        { blockId: 'example', type: 'worked_example', prompt: 'Find the price', steps: ['Divide six by three.'], result: '$2 per apple' },
      ],
    },
  }} />);
  expect(screen.getByRole('heading', { name: 'Unit rates', level: 1 })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Key idea', level: 2 })).toBeInTheDocument();
  expect(screen.getByText('A rate per one unit.')).toBeInTheDocument();
  expect(screen.getByText('$2 per apple')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Continue lesson' }));
  expect(onExit).toHaveBeenCalledOnce();
});

it('keeps each example and its ordered steps together', () => {
  render(<LearningContentReader module={{
    type: 'examples',
    examples: [{ exampleId: 'pages', prompt: 'How many pages per day?', steps: ['Divide 18 by 3.', 'Write the units.'], answer: '6 pages per day' }],
  }} />);
  const example = screen.getByRole('heading', { name: 'How many pages per day?' }).closest('section');
  expect(within(example).getByRole('list').tagName).toBe('OL');
  expect(within(example).getByText('6 pages per day')).toBeInTheDocument();
});
