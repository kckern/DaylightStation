import { expect, it } from 'vitest';
import { createDocumentReceiptRenderer } from './DocumentReceiptRenderer.mjs';
import { resultDocument } from '../../domain/documents/receipts.mjs';

const result = {
  sessionId: 'fixture',
  learnerName: 'Alexandria Montgomery',
  unitTitle: 'Sentence meanings',
  result: 'needs_remediation',
  correctCount: 5,
  totalCount: 6,
  hints: ['3: Review the time cue.'],
};

it('puts finish-code instructions ahead of optional review and omits the unrelated personal-card scan', () => {
  const document = resultDocument({ ...result, companionGate: { status: 'blank' } });
  const [summary, title, score, instruction, review] = document.blocks;
  expect(summary.headline).toBe('CODE NEEDED');
  expect(title.md).toBe('## Finish Read Along');
  expect(summary).not.toHaveProperty('reviewHints');
  expect(score.md).toBe('Your answers were good enough to pass.');
  expect(instruction.md).toMatch(/scan this sheet again/i);
  expect(review.md).toBe('Worth a second look');
  expect(document.blocks.some(block => /Scan your card to see/.test(block.md ?? ''))).toBe(false);
});

it('sends a held learner to a grown-up instead of another scan', () => {
  const { blocks } = resultDocument({ ...result, teacherHold: { retries: 3 } });
  expect(blocks[0].headline).toBe('ASK FOR HELP');
  expect(blocks[1].md).toMatch(/a grown-up will sit down with you/);
  expect(blocks.some(block => /Scan your card to see/.test(block.md ?? ''))).toBe(false);
});

it('renders question numbers only when all question marks are available', async () => {
  const renderer = createDocumentReceiptRenderer();
  const render = async (questionStart, marks) => {
    const { canvas } = await renderer.createCanvas(resultDocument({ ...result, questionStart, marks }));
    return canvas.toBuffer('image/png');
  };
  const partial = [true, false];
  const complete = [true, true, false, true, true, true];
  expect(await render(1, partial)).toEqual(await render(11, partial));
  expect(await render(1, complete)).not.toEqual(await render(11, complete));
});
