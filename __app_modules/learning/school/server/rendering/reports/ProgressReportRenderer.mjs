/**
 * The printable progress report (teacher-console spec C2/C5): period-to-date
 * course grades, PACED milestones (a behind-but-enrichment-covered target
 * prints "excused", never delinquency), and the enrichment entries as their
 * own credit section. Same bespoke-pdfkit posture, theme, fonts, and
 * pinned-CreationDate determinism as its sibling ReportCardRenderer.
 *
 * Consumes `school.progress-report/v1` (GetProgressReport) verbatim.
 */
import PDFDocument from 'pdfkit';
import { documentPdfTheme } from "../documents/documentPdfTheme.mjs";
import { registerDocumentFonts } from "../documents/measure.mjs";

const PINNED_CREATION_DATE = new Date('2000-01-01T00:00:00Z');
const pct = (v) => (typeof v === 'number' ? `${Math.round(v)}%` : '—');

function drawProgressReport(out, theme, report, learnerName) {
  const ink = theme.ink?.text ?? '#111';
  const muted = theme.ink?.muted ?? '#666';
  const { left, right, bottom } = out.page.margins;
  const width = out.page.width - left - right;
  const context = [learnerName ?? report.learnerName ?? report.learnerId, report.period?.label ?? report.period?.periodId]
    .filter(Boolean).join(' · ');
  let page = 1;
  const textStyle = (size = 11, bold = false, color = ink) => out
    .font(bold ? theme.fonts.bold.name : theme.fonts.regular.name).fontSize(size).fillColor(color);
  const remaining = () => out.page.height - bottom - out.y;
  const write = (text, size = 11, bold = false, color = ink) =>
    textStyle(size, bold, color).text(text, left, out.y, { width });
  const measure = (text, size = 11, bold = false) => textStyle(size, bold).heightOfString(text, { width });

  function nextPage() {
    out.addPage();
    page += 1;
    const y = out.y;
    textStyle(10, true).text(`Page ${page}`, left + width - 64, y, { width: 64, align: 'right', lineBreak: false });
    textStyle(10, true).text(`Progress Report · ${context}`, left, y, { width: width - 72 });
    out.moveDown(0.9);
  }

  function section(title, rows, empty) {
    const entries = rows.length ? rows : [{ title: empty, quiet: true }];
    const heading = (suffix = '') => {
      write(`${title}${suffix}`, 13, true);
      out.moveDown(0.35);
    };
    const rowHeight = (row) => measure(row.title, 11, !row.quiet)
      + (row.detail ? measure(row.detail, 10) : 0)
      + (row.note ? measure(row.note, 10) : 0) + 8;
    if (measure(title, 13, true) + rowHeight(entries[0]) + 6 > remaining()) nextPage();
    heading();
    entries.forEach((row, index) => {
      if (index > 0 && rowHeight(row) > remaining()) {
        nextPage();
        heading(' (continued)');
      }
      write(row.title, 11, !row.quiet, row.quiet ? muted : ink);
      if (row.detail) write(row.detail, 10);
      if (row.note) write(row.note, 10);
      out.moveDown(0.45);
    });
    out.moveDown(0.7);
  }

  write('Progress Report', 20, true);
  out.moveDown(0.25);
  write(context, 11, false, muted);
  write(`${report.activeDays?.total ?? 0} active instructional days this period`, 10, false, muted);
  out.moveDown(1);

  section('Courses', (report.courses ?? []).map((course) => ({
    title: course.courseTitle ?? course.courseId,
    detail: `Grade: ${pct(course.coursePercent)}`,
  })), 'Nothing graded this period yet.');

  section('Milestones', (report.milestones ?? []).map((m) => {
    const status = m.effectiveStatus === 'excused'
      ? `Excused (${m.excusedDays} enrichment day${m.excusedDays === 1 ? '' : 's'})`
      : m.effectiveStatus === 'behind'
        ? `Behind by ${m.overdueDays} day${m.overdueDays === 1 ? '' : 's'}${m.excusedDays ? ` (${m.excusedDays} excused)` : ''}`
        : String(m.effectiveStatus ?? 'Status unavailable').replace(/^./, (first) => first.toUpperCase());
    return { title: m.label ?? m.unitId, detail: `${status} · Due ${m.dueBy}` };
  }), 'No milestones set for this learner.');

  section('Enrichment / experiential learning', (report.enrichment?.entries ?? []).map((e) => {
    const dates = e.to && e.to !== e.from ? `${e.from} to ${e.to}` : e.from;
    return { title: e.title, detail: [dates, ...(e.subjectIds ?? [])].filter(Boolean).join(' · '), note: e.note };
  }), 'No enrichment recorded this period.');
  const absenceDays = report.enrichment?.absenceDaysInPeriod ?? 0;
  if (absenceDays > 0) {
    const note = `${absenceDays} excused-absence day${absenceDays === 1 ? '' : 's'} this period (excused from pacing; not credit).`;
    if (measure(note, 10) > remaining()) nextPage();
    write(note, 10, false, muted);
  }
}

export function createProgressReportPdfRenderer({ theme = documentPdfTheme, fontDir = undefined } = {}) {
  return function renderProgressReportPdf(report, { learnerName = null } = {}) {
    if (!report || typeof report !== 'object') {
      throw new TypeError('renderProgressReportPdf requires a school.progress-report/v1 report');
    }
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
      drawProgressReport(out, theme, report, learnerName);
      out.end();
    });
  };
}
