/**
 * WorksheetRenderer — a quiz bank rendered as a printable worksheet PDF
 * (Letter, pdfkit). Rendering layer: pure presentation, no I/O beyond
 * producing bytes, no policy. The same bank that drives an on-screen quiz
 * becomes a paper worksheet, so a child can work away from the kiosk.
 *
 * Answers are NOT printed — this is the worksheet, not the key. Each item
 * type lays out its own answer space: multiple choice lists lettered
 * options; short-answer/cloze leave a rule; matching prints two columns with
 * blanks for lettered answers.
 *
 * @module rendering/school/WorksheetRenderer
 */
import PDFDocument from 'pdfkit';
import { seededShuffle } from '../domain/generatedBanks/distractors.mjs';
import { normalizeQuestionBankV2 } from '../domain/questionBankV2.mjs';
import { documentPdfTheme } from './documents/documentPdfTheme.mjs';
import { registerDocumentFonts } from './documents/measure.mjs';
import { HANGUL_PATTERN } from './documents/vendorFonts.mjs';

const PAGE = { width: 612, height: 792 }; // US Letter, 72dpi
const MARGIN = 54;
const CONTENT_WIDTH = PAGE.width - 2 * MARGIN;
const HANGUL_FONT = documentPdfTheme.fonts.hangul;
// Both scripts share a baseline while keeping the same top-of-row anchor.
const MATCHED_SCRIPT_BASELINE_11PT = -13;

function worksheetFont(text, base = 'Helvetica') {
  return HANGUL_PATTERN.test(text) ? HANGUL_FONT.name : base;
}

function drawHeader(doc, { title, studentName }) {
  doc.font(worksheetFont(title, 'Helvetica-Bold')).fontSize(23).fillColor('#111')
    .text(title, MARGIN, MARGIN, { width: CONTENT_WIDTH });
  doc.moveDown(0.45);
  const y = doc.y;
  const dateWidth = 145;
  const name = `Name: ${studentName || '________________________________'}`;
  const baseline = HANGUL_PATTERN.test(name) ? MATCHED_SCRIPT_BASELINE_11PT : undefined;
  doc.font(worksheetFont(name)).fontSize(11).fillColor('#444');
  doc.text(name, MARGIN, y, {
    width: CONTENT_WIDTH - dateWidth - 18,
    baseline,
  });
  const nameBottom = doc.y;
  doc.font('Helvetica').text('Date: __________________', PAGE.width - MARGIN - dateWidth, y, { width: dateWidth, align: 'right', baseline });
  const rule = Math.max(nameBottom, doc.y) + 9;
  doc.moveTo(MARGIN, rule).lineTo(PAGE.width - MARGIN, rule).strokeColor('#777').lineWidth(0.7).stroke();
  doc.y = rule + 16;
}

const CONTINUATION_TOP = MARGIN + 28;
const FOOTER_TOP = PAGE.height - MARGIN - 18;
const PAGE_BOTTOM = FOOTER_TOP - 16;
const PAGE_BODY = PAGE_BOTTOM - CONTINUATION_TOP;
const COLUMN_GAP = 24;
const COLUMN_WIDTH = (CONTENT_WIDTH - COLUMN_GAP) / 2;
const ITEM_GAP = 6;
const ROW_GAP = 6;
const QUESTION_GUTTER = 25;
const WRITING_LINE = 18;
const MATCH_HEADING_HEIGHT = 18;

function textBlock(doc, text, { size = 11, width = CONTENT_WIDTH, x = MARGIN, gap = ROW_GAP, color = '#222', baseline } = {}) {
  const font = worksheetFont(text);
  doc.font(font).fontSize(size);
  const height = doc.heightOfString(text, { width }) + gap;
  return {
    height,
    draw() {
      doc.font(font).fontSize(size).fillColor(color).text(text, x, doc.y, { width, baseline });
      doc.y += gap;
    },
  };
}

function markedBlock(doc, text, marker, { x, width, gutter, size = 11, gap = ROW_GAP,
  baseline = HANGUL_PATTERN.test(text) ? MATCHED_SCRIPT_BASELINE_11PT * size / 11 : undefined,
}) {
  const block = textBlock(doc, text, { x: x + gutter, width: width - gutter, size, gap, baseline });
  return {
    height: block.height,
    draw() {
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(size).fillColor('#222').text(marker, x, y, { lineBreak: false, baseline });
      doc.y = y;
      block.draw();
    },
  };
}

function optionLetter(index) {
  const prefix = index >= 26 ? optionLetter(Math.floor(index / 26) - 1) : '';
  return prefix + String.fromCharCode(65 + index % 26);
}

function optionGutter(doc, count, minimum) {
  doc.font('Helvetica-Bold').fontSize(11);
  let gutter = minimum;
  for (let i = 0; i < count; i += 1) gutter = Math.max(gutter, doc.widthOfString(`${optionLetter(i)}.`) + 6);
  return gutter;
}

function matchingRows(doc, pairs) {
  const rights = pairs.map((pair) => pair.right).reverse();
  const gutter = optionGutter(doc, pairs.length, 18);
  return pairs.flatMap((pair, i) => {
    const baseline = HANGUL_PATTERN.test(pair.left) || HANGUL_PATTERN.test(rights[i]) ? MATCHED_SCRIPT_BASELINE_11PT : undefined;
    const left = markedBlock(doc, pair.left, '___', { x: MARGIN, width: COLUMN_WIDTH, gutter: QUESTION_GUTTER, baseline });
    const right = markedBlock(doc, rights[i], `${optionLetter(i)}.`, {
      x: MARGIN + COLUMN_WIDTH + COLUMN_GAP, width: COLUMN_WIDTH, gutter, baseline,
    });
    const height = Math.max(left.height, right.height);
    if (height > PAGE_BODY - MATCH_HEADING_HEIGHT) {
      // Extremely long entries flow in reading order so the two columns
      // never collide across PDFKit's automatic page breaks.
      return [left, right];
    }
    return [{
      height,
      draw() {
        const y = doc.y;
        left.draw();
        doc.y = y;
        right.draw();
        doc.y = y + height;
      },
    }];
  });
}

function drawMatchingHeadings(doc, y) {
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#444');
  doc.text('Prompts', MARGIN, y, { lineBreak: false });
  doc.text('Answer choices', MARGIN + COLUMN_WIDTH + COLUMN_GAP, y, { lineBreak: false });
  doc.y = y + MATCH_HEADING_HEIGHT;
}

function itemBlocks(doc, item, number) {
  const x = MARGIN + QUESTION_GUTTER;
  const width = CONTENT_WIDTH - QUESTION_GUTTER;
  const inlineBlank = item.type === 'cloze' && /_{3,}/.test(item.prompt);
  const promptText = inlineBlank ? item.prompt.replace(/_{3,}/, '_______________') : item.prompt || '';
  const prompt = markedBlock(doc, promptText, `${number}.`, {
    x: MARGIN, width: CONTENT_WIDTH, gutter: QUESTION_GUTTER, size: 12, gap: 4,
  });
  const instruction = text => textBlock(doc, text, { x, width, size: 10, color: '#444' });
  if (['multiple_choice', 'multi_select', 'true_false'].includes(item.type)) {
    const pool = item.type === 'true_false' ? ['True', 'False'] : item.choices ?? [];
    // Normalised v2 pools put the correct choices first. In the PDF they
    // have the same typography and are shuffled independently of the learner.
    const labels = pool.some(choice => typeof choice === 'object')
      ? seededShuffle(pool.map(choice => choice.label), `print:${item.id ?? number}`)
      : pool;
    const gutter = optionGutter(doc, labels.length, 22);
    const choices = labels.map((choice, i) => markedBlock(doc, choice, `${optionLetter(i)}.`, {
      x, width, gutter, gap: 5,
    }));
    return [prompt, instruction(item.type === 'multi_select' ? 'Circle every correct answer.' : 'Circle one answer.'), ...choices];
  }
  if (item.type === 'matching') return [prompt, instruction('Write the matching letter in each blank.'), {
    height: MATCH_HEADING_HEIGHT,
    draw: () => drawMatchingHeadings(doc, doc.y),
  }, ...matchingRows(doc, item.pairs || [])];
  if (inlineBlank) return [prompt];

  const lines = item.type === 'short_answer' ? 2 : 1;
  return [prompt, {
    height: lines * WRITING_LINE + 2,
    draw() {
      for (let line = 1; line <= lines; line += 1) {
        const lineY = doc.y + WRITING_LINE * line - 3;
        doc.moveTo(x, lineY).lineTo(PAGE.width - MARGIN, lineY).strokeColor('#777').lineWidth(0.6).stroke();
      }
      doc.y += lines * WRITING_LINE + 2;
    },
  }];
}

function drawItem(doc, item, number, setActiveQuestion) {
  const blocks = itemBlocks(doc, item, number);
  const height = blocks.reduce((total, block) => total + block.height, 0);
  const firstBlockCount = item.type === 'matching' ? 4 : 3;
  const firstGroup = blocks.slice(0, firstBlockCount).reduce((total, block) => total + block.height, 0);
  const keepTogether = height <= PAGE_BODY ? height : firstGroup <= PAGE_BODY ? firstGroup : 36;
  if (doc.y + keepTogether > PAGE_BOTTOM) doc.addPage();
  blocks.forEach((block, index) => {
    const context = { number, matching: item.type === 'matching' && index >= 3 };
    if (index > 0) setActiveQuestion(context);
    if (block.height <= PAGE_BODY && doc.y + block.height > PAGE_BOTTOM) doc.addPage();
    if (index === 0) setActiveQuestion(context);
    block.draw();
  });
  setActiveQuestion(null);
  // The writing block already leaves space after its last ruled line.
  doc.y += item.type === 'short_answer' ? ITEM_GAP / 2 : ITEM_GAP;
}

function addPageFurniture(doc, { title, studentName, pageCount, continuingQuestions }) {
  for (let index = 0; index < pageCount; index += 1) {
    doc.switchToPage(index);
    if (index > 0) {
      const continuingQuestion = continuingQuestions.get(index);
      const continuationLabel = continuingQuestion ? `Question ${continuingQuestion.number} continued` : '';
      doc.font('Helvetica').fontSize(10).fillColor('#444');
      const labelWidth = continuationLabel ? doc.widthOfString(continuationLabel) + 16 : 0;
      if (continuationLabel) doc.text(continuationLabel, PAGE.width - MARGIN - doc.widthOfString(continuationLabel), MARGIN, { lineBreak: false });
      doc.font(worksheetFont(title, 'Helvetica-Bold')).fontSize(11).fillColor('#444').text(`${title} (continued)`, MARGIN, MARGIN, {
        width: CONTENT_WIDTH - labelWidth, height: 15, ellipsis: true,
      });
      doc.moveTo(MARGIN, MARGIN + 19).lineTo(PAGE.width - MARGIN, MARGIN + 19).strokeColor('#999').lineWidth(0.6).stroke();
      if (continuingQuestion?.matching) drawMatchingHeadings(doc, CONTINUATION_TOP);
    }
    const label = `Page ${index + 1} of ${pageCount}`;
    doc.font('Helvetica').fontSize(9).fillColor('#444');
    const pageLabelWidth = doc.widthOfString(label);
    const bodyMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = MARGIN;
    const baseline = -7;
    doc.text(label, PAGE.width - MARGIN - pageLabelWidth, FOOTER_TOP, { lineBreak: false, baseline });
    if (index > 0 && studentName) {
      const name = `Name: ${studentName}`;
      doc.font(worksheetFont(name)).text(name, MARGIN, FOOTER_TOP, {
        width: CONTENT_WIDTH - pageLabelWidth - 16, height: 14, ellipsis: true, baseline,
      });
    }
    doc.page.margins.bottom = bodyMargin;
  }
}

/**
 * Render a bank to a worksheet PDF.
 *
 * @param {{title:string, items:Array}} bank - validated question bank
 * @param {{studentName?:string}} [opts]
 * @returns {Promise<{pdf:Buffer, pageCount:number}>}
 */
export function renderBankWorksheet(bank, { studentName = null, vendorFontDir } = {}) {
  return new Promise((resolve, reject) => {
    try {
      const title = bank.title || 'Worksheet';
      const items = bank.schema === 'school.question-bank/v2' && bank.items?.some(item => !item.choices)
        ? normalizeQuestionBankV2(bank).items
        : bank.items ?? [];
      const doc = new PDFDocument({
        size: 'letter', bufferPages: true,
        margins: { top: CONTINUATION_TOP, right: MARGIN, bottom: PAGE.height - PAGE_BOTTOM, left: MARGIN },
      });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('error', reject);

      const texts = [title, studentName, ...items.flatMap(item => [
        item.prompt,
        ...(item.choices ?? []).map(choice => typeof choice === 'string' ? choice : choice.label),
        ...(item.pairs ?? []).flatMap(({ left, right }) => [left, right]),
      ])];
      if (texts.some(text => HANGUL_PATTERN.test(text))) {
        registerDocumentFonts(doc, { theme: { fonts: { hangul: HANGUL_FONT } }, vendorFontDir });
      }
      drawHeader(doc, { title, studentName });
      let activeQuestion = null;
      const continuingQuestions = new Map();
      doc.on('pageAdded', () => {
        if (activeQuestion !== null) {
          continuingQuestions.set(doc.bufferedPageRange().count - 1, activeQuestion);
          if (activeQuestion.matching) doc.y += MATCH_HEADING_HEIGHT;
        }
      });
      const setActiveQuestion = (question) => { activeQuestion = question; };
      items.forEach((item, i) => drawItem(doc, item, i + 1, setActiveQuestion));

      const pageCount = doc.bufferedPageRange().count;
      addPageFurniture(doc, { title, studentName, pageCount, continuingQuestions });
      doc.on('end', () => resolve({ pdf: Buffer.concat(chunks), pageCount }));
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

export default { renderBankWorksheet };
