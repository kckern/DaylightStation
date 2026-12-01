import { dayReadKeys } from "../SchoolDayReadIndex.mjs";
import { NO_READ_STAGES } from "../readStages.mjs";

/** Agenda construction and PNG rendering without exposing renderers or roster ports to HTTP. */
export class SchoolLifecycleAgendaResource {
  /**
   * @param {object} deps
   * @param {object|null} [deps.previewIndex] - SchoolDayReadIndex. The preview
   *   as data (`previewData`, what the status board and the console read) is
   *   kept per learner and study day until new evidence for the learner
   *   arrives. Null computes every read.
   * @param {(() => string|null)|null} [deps.liveStudyDay] - the household's
   *   study day now, so a dayless preview is kept under the day it plans.
   */
  constructor({
    buildAgenda = null, previewAgenda = null, pngRenderer = null, roster = null,
    previewIndex = null, liveStudyDay = null, stages = NO_READ_STAGES,
  } = {}) {
    this.stages = stages;
    Object.assign(this, { buildAgenda, previewAgenda, pngRenderer, roster });
    this.previewIndex = typeof previewIndex?.read === 'function' ? previewIndex : null;
    this.liveStudyDay = typeof liveStudyDay === 'function' ? liveStudyDay : null;
  }

  previewAvailability() { return availability(this.previewAgenda, this.pngRenderer); }
  issueAvailability() { return availability(this.buildAgenda, this.pngRenderer); }
  canRender() { return Boolean(this.pngRenderer); }
  learnerName(learnerId, explicitName = null) {
    if (explicitName) return explicitName;
    return this.roster?.displayName?.(learnerId) ?? null;
  }
  /** The full dry run, document included, for rendering. Never kept. */
  preview(command) { return this.previewAgenda.execute(command); }

  /**
   * The dry run as data only — sections, day off, plan entries and errors,
   * makeup — with no document (the document holds loaded images and is only
   * for rendering). Kept in the day-read index when one is wired.
   */
  previewData(command) {
    const compute = async () => dataOf(await this.previewAgenda.execute(command));
    const learnerId = command?.learnerId;
    const day = command?.studyDay ?? this.liveStudyDay?.() ?? null;
    if (!this.previewIndex || typeof learnerId !== 'string' || !learnerId || !day) return compute();
    // Everything the answer varies by, besides the learner's evidence: the
    // day, whether it was named (a named day plans at its midpoint, a live one
    // at the clock), and the economy flag the use case was asked with.
    const key = dayReadKeys.agendaPreview(day, {
      named: command.studyDay != null, economy: command.economy !== false,
    });
    return this.previewIndex.read(learnerId, key, compute);
  }
  /**
   * The dry run rendered to PNG: `{buffer, filename}`. The bytes (never the
   * document, which holds loaded images) are kept in the day-read index under
   * the same evidence as `previewData`, plus the printed name, and with the
   * economy line in the key so a coin change re-renders it.
   */
  async previewPng(command) {
    const render = async () => {
      const result = await this.previewAgenda.execute(command);
      const buffer = await this.render(result.document);
      return { bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), filename: `${result.document.id}.png` };
    };
    const learnerId = command?.learnerId;
    const day = command?.studyDay ?? this.liveStudyDay?.() ?? null;
    const kept = !this.previewIndex || typeof learnerId !== 'string' || !learnerId || !day
      ? await render()
      : await this.previewIndex.read(learnerId, dayReadKeys.agendaPng(day, {
        named: command.studyDay != null, economy: command.economy !== false, learnerName: command.learnerName ?? '',
      }), render);
    return { buffer: Buffer.from(kept.bytes.buffer, kept.bytes.byteOffset, kept.bytes.byteLength), filename: kept.filename };
  }
  issue(command) { return this.buildAgenda.execute(command); }
  async render(document) {
    return this.stages.stage('agenda.render', async () => {
      const { canvas } = await this.pngRenderer.createCanvas(document, { tokens: {} });
      return canvas.toBuffer('image/png');
    });
  }
}

/** What the preview's JSON answer reads, and nothing it renders. */
function dataOf(result) {
  return {
    learnerId: result?.learnerId ?? null,
    sections: result?.sections ?? [],
    dayOff: result?.dayOff ?? null,
    plan: result?.plan ? { entries: result.plan.entries ?? [], errors: result.plan.errors ?? [] } : null,
    makeup: result?.makeup ?? null,
  };
}

function availability(operation, renderer) {
  if (operation && renderer) return 'ready';
  if (operation || renderer) return 'partial';
  return 'absent';
}

export default SchoolLifecycleAgendaResource;
