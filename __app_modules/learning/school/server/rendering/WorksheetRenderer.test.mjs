import { expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { renderBankWorksheet } from './WorksheetRenderer.mjs';
import { makeStandInVendorFontDir } from '../../../../../tests/_lib/school/vendorFontStandIn.mjs';

async function readPages(bank, options) {
  const { pdf, pageCount } = await renderBankWorksheet(bank, options);
  const task = getDocument({ data: new Uint8Array(pdf), useSystemFonts: true });
  try {
    const document = await task.promise;
    expect(document.numPages).toBe(pageCount);
    return await Promise.all(Array.from({ length: document.numPages }, async (_, index) => {
      const page = await document.getPage(index + 1);
      const { items } = await page.getTextContent();
      return items;
    }));
  } finally {
    await task.destroy();
  }
}

it('places the next matching row below the last wrapped line of the previous row', async () => {
  const [page] = await readPages({
    title: 'Matching worksheet',
    items: [{
      type: 'matching', prompt: 'Match the items.',
      pairs: [
        { left: 'This description has enough words to wrap across several lines inside the matching column. End marker one.', right: 'First match' },
        { left: 'Start marker two.', right: 'Second match' },
      ],
    }],
  });
  const firstLine = page.find(({ str }) => str.startsWith('This description'));
  const end = page.find(({ str }) => str.includes('End marker one.'));
  const start = page.find(({ str }) => str.includes('Start marker two.'));
  expect(end.transform[0]).toBeCloseTo(firstLine.transform[0]);
  expect(end.transform[5] - start.transform[5]).toBeGreaterThanOrEqual(11);
});

it('identifies continuation pages and keeps a question with its options when they fit together', async () => {
  const pages = await readPages({
    title: 'Reading worksheet',
    items: [
      ...Array.from({ length: 12 }, () => ({ type: 'short_answer', prompt: 'Write one sentence.' })),
      { type: 'multiple_choice', prompt: 'Which statement is correct?', choices: Array.from({ length: 8 }, (_, i) => `Option ${i + 1}`) },
    ],
  }, { studentName: 'Alexandria Montgomery-Washington' });
  const texts = pages.map((page) => page.map(({ str }) => str).join(' '));
  expect(texts).toHaveLength(2);
  expect(texts[0]).toContain('Page 1 of 2');
  expect(texts[1]).toContain('Page 2 of 2');
  const name = pages[1].find(({ str }) => str === 'Name: Alexandria Montgomery-Washington');
  const pageNumber = pages[1].find(({ str }) => str === 'Page 2 of 2');
  expect(name.transform[5]).toBeCloseTo(pageNumber.transform[5], 1);
  expect(name.transform[4] + name.width).toBeLessThan(pageNumber.transform[4]);
  expect(texts[1]).toContain('Reading worksheet (continued)');
  const question = texts.find((page) => page.includes('Which statement is correct?'));
  expect(question).toContain('Option 1');
  expect(question).toContain('Option 8');
  expect(question).not.toContain('Question 13 continued');
});

it('identifies the question when matching rows continue onto another sheet', async () => {
  const pages = await readPages({
    title: 'Vocabulary practice',
    items: [{
      type: 'matching', prompt: 'Match the vocabulary.',
      pairs: Array.from({ length: 42 }, (_, i) => ({
        left: `Vocabulary term ${i + 1}`,
        right: `Description ${i + 1} contains enough text to wrap at least once in the answer column.`,
      })),
    }],
  });
  const text = page => page.map(({ str }) => str).join(' ');
  expect(pages.length).toBeGreaterThan(1);
  expect(text(pages[0])).toMatch(/Prompts.*Answer choices/);
  for (const page of pages.slice(1)) {
    expect(text(page)).toContain('Question 1 continued');
    expect(text(page)).toMatch(/Prompts.*Answer choices/);
  }
  const labelPage = pages.find(page => page.some(({ str }) => str.trim() === 'AA.'));
  const labelIndex = labelPage.findIndex(({ str }) => str.trim() === 'AA.');
  const label = labelPage[labelIndex];
  const answer = labelPage.slice(labelIndex + 1).find(({ str }) => str.trim());
  expect(answer.str.trim()).toMatch(/^Description/);
  expect(answer.transform[5]).toBeCloseTo(label.transform[5], 1);
  expect(answer.transform[4] - (label.transform[4] + label.width)).toBeGreaterThanOrEqual(5);
  expect(text(pages.at(-1))).toContain('Vocabulary term 42');
});

it('sets out readable choice labels and gives a cloze its writing space inline', async () => {
  const [page] = await readPages({
    title: 'Water and weather',
    items: [
      { type: 'true_false', prompt: 'Water can freeze.' },
      { type: 'multi_select', prompt: 'Which are forms of precipitation?',
        choices: [{ label: 'Snow', correct: true }, { label: 'Rain', correct: true }, { label: 'Wind', correct: false }] },
      { type: 'cloze', prompt: 'Water turns into ___ when it freezes.' },
    ],
  }, { studentName: 'Alexandria Montgomery-Washington' });
  const text = page.map(({ str }) => str).join(' ');
  expect(text).toContain('Name: Alexandria Montgomery-Washington');
  expect(text).toContain('True');
  expect(text).toContain('False');
  expect(text).toContain('Circle every correct answer.');
  for (const label of ['Snow', 'Rain', 'Wind']) expect(text).toContain(label);
  expect(text).not.toContain('[object Object]');
  expect(text).toContain('Water turns into _______________ when it freezes.');
});

it('uses the installed Hangul face for visible text and requires it only when needed', async () => {
  const bank = {
    title: 'Korean vocabulary',
    items: [{ type: 'short_answer', prompt: 'Translate 학교 into English.', answer: 'School' }],
  };
  await expect(renderBankWorksheet(bank, { vendorFontDir: null })).rejects.toThrow('NotoSansKR-Regular.otf');
  const pages = await readPages(bank, { studentName: '김민지', vendorFontDir: makeStandInVendorFontDir() });
  expect(pages[0].map(({ str }) => str).join(' ')).toContain('into English.');
  await expect(renderBankWorksheet({
    ...bank, items: [{ type: 'short_answer', prompt: 'Write the Korean word for school.', answer: '학교' }],
  }, { vendorFontDir: null })).resolves.toMatchObject({ pageCount: 1 });
});
