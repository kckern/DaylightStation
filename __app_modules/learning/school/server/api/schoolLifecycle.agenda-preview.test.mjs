import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createSchoolLifecycleTestRouter as createSchoolLifecycleRouter } from "../../../../../tests/_lib/school/schoolLifecycleRouterTestSupport.mjs";
import { SchoolLifecycleAgendaResource } from "../application/services/SchoolLifecycleAgendaResource.mjs";
import { SchoolDayReadIndex } from "../application/SchoolDayReadIndex.mjs";

function appWith(previewAgenda) {
  const app = express();
  app.use('/api/v1/school/lifecycle', createSchoolLifecycleRouter({
    // One lifecycle use case is needed to mount the router. It is not called
    // by this preview route; the assertion below protects that boundary.
    buildAgenda: { execute: vi.fn() },
    previewAgenda,
    receiptPngRenderer: { createCanvas: vi.fn() },
    logger: { warn() {}, error() {} },
  }));
  return app;
}

describe('agenda preview study-day contract', () => {
  it('passes an explicit study day only to the dry-run builder and marks the response non-recording', async () => {
    const previewAgenda = { execute: vi.fn(async () => ({
      document: { id: 'agenda-learner3' }, sections: [{ subject: 'civilization' }],
      plan: { entries: [{ unitId: 'illinois' }], errors: [] },
    })) };
    const response = await request(appWith(previewAgenda))
      .get('/api/v1/school/lifecycle/learners/learner3/agenda/preview?format=json&studyDay=2026-08-25');

    expect(response.status).toBe(200);
    expect(response.headers['x-school-preview']).toBe('agenda-non-recording');
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.body).toMatchObject({ learnerId: 'learner3', studyDay: '2026-08-25' });
    // The JSON answer drops the document, so it skips the bank line's re-plan.
    expect(previewAgenda.execute).toHaveBeenCalledWith({ learnerId: 'learner3', learnerName: null, studyDay: '2026-08-25', economy: false });
    expect(response.body.dayOff).toBeNull();
  });

  it('carries the day off covering the study day', async () => {
    const previewAgenda = { execute: vi.fn(async () => ({
      document: { id: 'agenda-learner3' }, sections: [], dayOff: { tier: 'stay-home', label: 'Veterans Day' },
      plan: { entries: [], errors: [] },
    })) };
    const response = await request(appWith(previewAgenda))
      .get('/api/v1/school/lifecycle/learners/learner3/agenda/preview?format=json&studyDay=2026-11-11');
    expect(response.body.dayOff).toEqual({ tier: 'stay-home', label: 'Veterans Day' });
  });
});

describe('agenda preview and the day-read index', () => {
  // 2026-11-30 perf: the JSON preview (the status board's read) is kept until
  // new evidence for the learner; the PNG is rendered from a fresh document.
  function indexedApp(previewAgenda, index) {
    const createCanvas = vi.fn(async () => ({ canvas: { toBuffer: () => Buffer.from('png') } }));
    const app = express();
    app.use('/api/v1/school/lifecycle', createSchoolLifecycleRouter({
      buildAgenda: { execute: vi.fn() },
      lifecycleAgendaResource: new SchoolLifecycleAgendaResource({
        buildAgenda: { execute: vi.fn() }, previewAgenda, pngRenderer: { createCanvas },
        previewIndex: index, liveStudyDay: () => '2026-11-30',
      }),
      logger: { warn() {}, error() {} },
    }));
    return { app, createCanvas };
  }

  it('answers a repeated JSON read from the index, and reads again after new evidence', async () => {
    const previewAgenda = { execute: vi.fn(async () => ({
      document: { id: 'agenda-learner3' }, sections: [{ subject: 'math' }], plan: { entries: [], errors: [] },
    })) };
    const index = new SchoolDayReadIndex();
    const { app } = indexedApp(previewAgenda, index);
    const url = '/api/v1/school/lifecycle/learners/learner3/agenda/preview?format=json';
    const first = await request(app).get(url);
    const second = await request(app).get(url);
    expect(second.body).toEqual(first.body);
    expect(first.body.sections).toEqual([{ subject: 'math' }]);
    expect(previewAgenda.execute).toHaveBeenCalledTimes(1);
    index.invalidate('learner3');
    await request(app).get(url);
    expect(previewAgenda.execute).toHaveBeenCalledTimes(2);
  });

  it('keeps the rendered PNG bytes: two reads, one render; new evidence renders again', async () => {
    const previewAgenda = { execute: vi.fn(async () => ({ document: { id: 'agenda-learner3' }, sections: [] })) };
    const index = new SchoolDayReadIndex();
    const { app, createCanvas } = indexedApp(previewAgenda, index);
    const url = '/api/v1/school/lifecycle/learners/learner3/agenda/preview';
    const first = await request(app).get(url);
    const second = await request(app).get(url);
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toBe('image/png');
    expect(first.headers['content-disposition']).toBe('inline; filename="agenda-learner3.png"');
    expect(first.headers['x-school-preview']).toBe('agenda-non-recording');
    expect(Buffer.compare(first.body, second.body)).toBe(0);
    expect(previewAgenda.execute).toHaveBeenCalledTimes(1);
    expect(createCanvas).toHaveBeenCalledTimes(1);
    expect(createCanvas).toHaveBeenCalledWith({ id: 'agenda-learner3' }, { tokens: {} });
    index.invalidate('learner3');
    await request(app).get(url);
    expect(createCanvas).toHaveBeenCalledTimes(2);
    // The dry-run GET .../agenda is the same picture under the same key.
    const dryRun = await request(app).get('/api/v1/school/lifecycle/learners/learner3/agenda');
    expect(dryRun.status).toBe(200);
    expect(createCanvas).toHaveBeenCalledTimes(2);
  });
});
