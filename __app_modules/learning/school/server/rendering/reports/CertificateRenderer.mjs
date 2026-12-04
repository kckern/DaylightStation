/**
 * The course-completion certificate (teacher-console spec C2): one landscape
 * Letter page. Wave-9 ceremony (design audit #9): a certificate is THEATRE — a
 * double border rule, content vertically centered on the page (not crammed
 * into the top half), the learner's name at display size, a humane date,
 * and a real signature line above "Teacher". A child should want this on
 * the wall. Same theme/fonts/pinned-CreationDate posture as its report
 * siblings; the caller still decides eligibility (no fabricated diplomas).
 */
import PDFDocument from 'pdfkit';
import { documentPdfTheme } from "../documents/documentPdfTheme.mjs";
import { registerDocumentFonts } from "../documents/measure.mjs";

const PINNED_CREATION_DATE = new Date('2000-01-01T00:00:00Z');

export function createCertificatePdfRenderer({ theme = documentPdfTheme, fontDir = undefined } = {}) {
  return function renderCertificatePdf({
    learnerName, courseId, courseLabel = null, percent = null, periodLabel = null, issuedOn, issuedBy = null,
  }) {
    return new Promise((resolve, reject) => {
      const out = new PDFDocument({
        size: 'letter',
        layout: 'landscape',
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
      const pageW = 792; const pageH = 612; // US Letter landscape, points
      const m = theme.page.marginPt;

      // The frame: a double border rule — outer heavy, inner hairline.
      out.save();
      out.lineWidth(2).strokeColor(ink).rect(m, m, pageW - 2 * m, pageH - 2 * m).stroke();
      out.lineWidth(0.5).strokeColor(muted).rect(m + 8, m + 8, pageW - 2 * (m + 8), pageH - 2 * (m + 8)).stroke();
      out.restore();

      const humaneDate = (() => {
        const d = new Date(issuedOn);
        if (!Number.isFinite(d.valueOf())) return issuedOn ?? '';
        const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
      })();

      const course = courseLabel ?? String(courseId ?? '').split(/[-_]/).filter(Boolean)
        .map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
      const sigW = 300;
      const sigX = (pageW - sigW) / 2;
      const sigY = pageH - m - 95;
      const left = m + 36;
      const width = pageW - 2 * left;
      const contentTop = m + 28;
      const maxHeight = sigY - 22 - contentTop;
      const lines = [
        { text: 'Certificate of Completion', size: 30, bold: true, gap: 26 },
        { text: 'This certifies that', size: 13, gap: 10 },
        { text: learnerName, size: 40, bold: true, gap: 14 },
        { text: 'has completed', size: 13, gap: 8 },
        { text: course, size: 22, bold: true, gap: 9 },
        ...(Number.isFinite(percent) ? [{ text: `with a course grade of ${Math.round(percent)}%`, size: 13, gap: 12 }] : []),
        { text: [periodLabel, humaneDate].filter(Boolean).join(' · '), size: 12, gap: 0 },
      ].filter((line) => line.text);
      const style = (line, scale) => out.font(theme.fonts[line.bold ? 'bold' : 'regular'].name)
        .fontSize(line.size * scale).fillColor(line.bold ? ink : muted);
      const height = (scale) => lines.reduce((sum, line) =>
        sum + style(line, scale).heightOfString(line.text, { width }) + line.gap * scale, 0);
      let scale = 1;
      while (height(scale) > maxHeight) scale *= 0.95;
      out.y = contentTop + (maxHeight - height(scale)) / 2;
      for (const line of lines) {
        style(line, scale).text(line.text, left, out.y, { width, align: 'center' });
        out.y += line.gap * scale;
      }

      out.save().lineWidth(0.75).strokeColor(ink)
        .moveTo(sigX, sigY).lineTo(sigX + sigW, sigY).stroke().restore();
      if (issuedBy) {
        const signature = { bold: false, size: 12 };
        let signatureScale = 1;
        while (style(signature, signatureScale).heightOfString(issuedBy, { width: sigW }) > 35) signatureScale *= 0.95;
        style(signature, signatureScale).fillColor(ink).text(issuedBy, sigX, sigY + 7, { width: sigW, align: 'center' });
      } else {
        out.y = sigY + 7;
      }
      out.font(theme.fonts.regular.name).fontSize(9).fillColor(muted)
        .text('Teacher', sigX, out.y + 5, { width: sigW, align: 'center' });
      out.end();
    });
  };
}
