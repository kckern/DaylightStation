/**
 * The printable course syllabus (advocacy B10): a course's units in
 * sequence with their objectives, grade bands, and pass bars — the thing a
 * teacher hands a spouse or a co-op at planning season. Renders from unit
 * SUMMARIES (no answer keys anywhere near this).
 */
import PDFDocument from 'pdfkit';
import { documentPdfTheme } from "../documents/documentPdfTheme.mjs";
import { registerDocumentFonts } from "../documents/measure.mjs";

const PINNED_CREATION_DATE = new Date('2000-01-01T00:00:00Z');

export function createSyllabusPdfRenderer({ theme = documentPdfTheme, fontDir = undefined } = {}) {
  return function renderSyllabusPdf({ courseId, courseLabel = null, units = [] }) {
    return new Promise((resolve, reject) => {
      const out = new PDFDocument({
        size: 'letter',
        margin: theme.page.marginPt,
        autoFirstPage: false,
        bufferPages: true,
        info: { CreationDate: PINNED_CREATION_DATE },
      });
      registerDocumentFonts(out, { theme, fontDir });
      let pageCount = 0;
      out.on('pageAdded', () => { pageCount += 1; });
      out.on('error', reject);
      const chunks = [];
      out.on('data', (chunk) => chunks.push(chunk));
      out.on('end', () => resolve({ pdf: Buffer.concat(chunks), pageCount }));
      out.addPage();

      const ink = theme.ink?.text ?? '#111';
      const muted = theme.ink?.muted ?? '#666';
      out.font(theme.fonts.bold.name).fontSize(20).fillColor(ink).text('Syllabus');
      out.moveDown(0.2);
      const label = courseLabel ?? units.find((unit) => unit.courseTitle)?.courseTitle ?? String(courseId ?? '').split(/[-_.]/).filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      out.font(theme.fonts.regular.name).fontSize(12).fillColor(muted).text(label);
      out.moveDown(1);

      const { left, right, top, bottom } = out.page.margins;
      const width = out.page.width - left - right;
      const bodyHeight = out.page.height - top - bottom;
      const remaining = () => out.page.height - bottom - out.y;
      for (const unit of units) {
        const title = `${unit.sequence != null ? `${unit.sequence}. ` : ''}${unit.title ?? unit.unitId}`;
        const meta = [];
        if ((unit.grades ?? []).length) meta.push(`Grades ${unit.grades.join(', ')}`);
        if (unit.passingPercent != null) meta.push(`Pass score ${unit.passingPercent}%`);
        const metadata = meta.join(' · ');
        const objectives = (unit.objectives ?? []).map((objective) => `• ${objective}`);
        const headingHeight = out.font(theme.fonts.bold.name).fontSize(12).heightOfString(title, { width })
          + (metadata ? out.font(theme.fonts.regular.name).fontSize(9).heightOfString(metadata, { width }) : 0);
        out.font(theme.fonts.regular.name).fontSize(10);
        const heights = objectives.map((objective) => out.heightOfString(objective, { width: width - 12 }));
        const blockHeight = headingHeight + heights.reduce((sum, height) => sum + height, 0) + 8;
        const openingHeight = headingHeight + (heights[0] ?? 0) + 4;
        if ((blockHeight <= bodyHeight ? blockHeight : openingHeight) > remaining()) out.addPage();

        out.font(theme.fonts.bold.name).fontSize(12).fillColor(ink).text(title, left, out.y, { width });
        if (metadata) out.font(theme.fonts.regular.name).fontSize(9).fillColor(muted).text(metadata, left, out.y, { width });
        for (const objective of objectives) {
          out.font(theme.fonts.regular.name).fontSize(10).fillColor(ink)
            .text(objective, left + 12, out.y, { width: width - 12 });
        }
        out.x = left;
        out.moveDown(0.65);
      }
      if (!units.length) {
        out.font(theme.fonts.regular.name).fontSize(11).fillColor(muted).text('No published units for this course.');
      }
      for (let index = 1; index < pageCount; index += 1) {
        out.switchToPage(index);
        const y = top - 22;
        out.font(theme.fonts.bold.name).fontSize(9).fillColor(ink)
          .text(`Syllabus · ${label}`, left, y, { width: width - 60, height: 14, ellipsis: true })
          .text(`Page ${index + 1}`, left + width - 52, y, { width: 52, align: 'right', lineBreak: false });
      }
      out.end();
    });
  };
}
