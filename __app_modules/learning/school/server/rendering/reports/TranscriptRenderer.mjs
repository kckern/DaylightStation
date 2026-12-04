/**
 * The printable transcript (advocacy B11): one Letter PDF, every frozen
 * period in order with its course grades — the audit-season answer. Same
 * theme/fonts/pinned-CreationDate posture as its report siblings.
 */
import PDFDocument from 'pdfkit';
import { documentPdfTheme } from "../documents/documentPdfTheme.mjs";
import { registerDocumentFonts } from "../documents/measure.mjs";

const PINNED_CREATION_DATE = new Date('2000-01-01T00:00:00Z');
const pct = (v) => (typeof v === 'number' ? `${Math.round(v)}%` : '—');

export function createTranscriptPdfRenderer({ theme = documentPdfTheme, fontDir = undefined } = {}) {
  return function renderTranscriptPdf(transcript, { learnerName = null } = {}) {
    return new Promise((resolve, reject) => {
      const out = new PDFDocument({
        size: 'letter',
        margin: theme.page.marginPt,
        autoFirstPage: false,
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
      out.font(theme.fonts.bold.name).fontSize(20).fillColor(ink).text('Transcript');
      out.moveDown(0.2);
      out.font(theme.fonts.regular.name).fontSize(11).fillColor(muted)
        .text(learnerName ?? transcript.learnerId);
      out.moveDown(1);

      if (!(transcript.periods ?? []).length) {
        out.font(theme.fonts.regular.name).fontSize(11).fillColor(muted)
          .text('No closed terms yet. When a term is closed, its final grades are recorded here permanently — one section per term.');
      }
      const { left, right, bottom } = out.page.margins;
      const width = out.page.width - left - right;
      const courseWidth = width - 68;
      const nextPage = () => {
        out.addPage();
        const y = out.y;
        out.font(theme.fonts.bold.name).fontSize(10).fillColor(ink)
          .text(`Page ${pageCount}`, left + courseWidth, y, { width: width - courseWidth, align: 'right', lineBreak: false });
        out.text(`Transcript · ${learnerName ?? transcript.learnerId}`, left, y, { width: courseWidth });
        out.moveDown(0.8);
      };
      const available = () => out.page.height - bottom - out.y;
      const bodyFont = () => out.font(theme.fonts.regular.name).fontSize(11).fillColor(ink);

      for (const period of transcript.periods ?? []) {
        const label = period.label;
        const metadata = `Closed ${String(period.closedAt ?? '').slice(0, 10)} by ${period.closedBy ?? 'unknown'} · ${period.activeDays} active days`;
        const heading = (continued = false) => {
          out.font(theme.fonts.bold.name).fontSize(13).fillColor(ink)
            .text(continued ? `${label} (continued)` : label, left, out.y, { width });
          out.font(theme.fonts.regular.name).fontSize(9).fillColor(muted).text(metadata, left, out.y, { width });
          out.moveDown(0.45);
        };
        const height = out.font(theme.fonts.bold.name).fontSize(13).heightOfString(label, { width })
          + out.font(theme.fonts.regular.name).fontSize(9).heightOfString(metadata, { width });
        const firstCourse = period.courses[0]?.courseId ?? 'Nothing graded this period.';
        if (height + bodyFont().heightOfString(firstCourse, { width: courseWidth }) + 12 > available()) nextPage();
        heading();

        for (const course of period.courses) {
          const title = course.courseId;
          const rowHeight = bodyFont().heightOfString(title, { width: courseWidth }) + 4;
          if (rowHeight > available()) {
            nextPage();
            heading(true);
          }
          const y = out.y;
          out.font(theme.fonts.bold.name).fontSize(11).fillColor(ink)
            .text(pct(course.coursePercent), left + courseWidth, y, {
              width: width - courseWidth, align: 'right', lineBreak: false,
            });
          bodyFont().text(title, left, y, { width: courseWidth });
          out.x = left;
          out.y += 4;
        }
        if (!period.courses.length) {
          bodyFont().fillColor(muted).text('Nothing graded this period.');
        }
        out.moveDown(0.8);
      }
      out.end();
    });
  };
}
