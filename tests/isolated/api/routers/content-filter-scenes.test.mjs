import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import yaml from 'js-yaml';
import { createContentFilterRouter } from "../../../../__app_modules/media/media/server/api/contentFilter.mjs";
import { GetContentFilter } from "../../../../__app_modules/media/media/server/application/content-filter/usecases/GetContentFilter.mjs";
import { ContentFilterScenes } from "../../../../__app_modules/media/media/server/application/content-filter/usecases/ContentFilterScenes.mjs";
import { FilesystemContentFilterRepository } from "../../../../__app_modules/media/media/server/adapters/persistence/FilesystemContentFilterRepository.mjs";

/** Scene review routes over the real filesystem repository: list, draft cards, rule. */
describe('content-filter scenes routes', () => {
  let tmpRoot; let householdDir; let mediaDir; let app;
  const quiet = { info() {}, warn() {}, child() { return quiet; } };

  beforeAll(() => {
    tmpRoot = mkdtempSync(path.join(tmpdir(), 'content-filter-scenes-'));
    householdDir = path.join(tmpRoot, 'household');
    mediaDir = path.join(tmpRoot, 'media');
    for (const d of ['profiles', 'overrides']) mkdirSync(path.join(householdDir, 'content-filter', d), { recursive: true });
    for (const d of ['edl', 'refined', 'refine/77']) mkdirSync(path.join(mediaDir, 'content-filter', d), { recursive: true });
    writeFileSync(path.join(mediaDir, 'content-filter/edl/77.edl.yml'), yaml.dump({ sourceRef: { workId: 5, tagSetId: 6 }, cues: [] }));
    writeFileSync(path.join(mediaDir, 'content-filter/refined/5-6.edl.yml'), yaml.dump({
      title: 'Film', timebase: { clock: 'vidangel' }, sceneCalibration: { situation: 'trusted', picture: 'trusted' },
      cues: [{ id: 'va1', label: 'A man is shot.' }],
      scenes: [{ id: 'sc-va1', in: 100, out: 150, cues: ['va1'], groups: ['violence_blood_gore'], level: { violence_blood_gore: { situation: 2, picture: 2 } } }],
    }));
    writeFileSync(path.join(mediaDir, 'content-filter/refine/77/words-9.json'), JSON.stringify({ segments: [{ s: 165, e: 170, text: 'We made it.' }] }));
    writeFileSync(path.join(householdDir, 'content-filter/profiles/family.yml'), yaml.dump({ scenes: { violence_blood_gore: { blackout: { picture: 2 } } } }));
    writeFileSync(path.join(householdDir, 'content-filter/overrides/77.yml'), yaml.dump({ sync: { scale: 1, offsetSec: 10, part: '9' } }));
    // A film whose EDL came from another source (VideoSkip): no VidAngel work, so no refined EDL.
    writeFileSync(path.join(mediaDir, 'content-filter/edl/88.edl.yml'), yaml.dump({
      source: 'videoskip', sourceRef: { skipFileId: 362 }, cues: [{ id: 'vs362-01', in: 247.78, out: 249.03, category: 'language/profanity' }],
    }));

    const repo = new FilesystemContentFilterRepository({ householdDir, mediaDir, logger: quiet });
    app = express();
    app.use(express.json());
    app.use('/cf', createContentFilterRouter({
      getContentFilter: new GetContentFilter({ contentFilterRepository: repo }),
      contentFilterScenes: new ContentFilterScenes({ contentFilterRepository: repo, aiGateway: { chat: async () => 'They get away.' }, logger: quiet }),
      logger: quiet,
    }));
  });
  afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

  test('lists scenes with the profile effect', async () => {
    const res = await request(app).get('/cf/77/scenes');
    expect(res.status).toBe(200);
    expect(res.body.scenes[0]).toMatchObject({ id: 'sc-va1', effect: 'blackout', tags: ['A man is shot.'], localIn: 110 });
  });

  test('drafts a card into the refined EDL, then approves it into the override', async () => {
    expect((await request(app).post('/cf/77/scenes/cards').send({})).body).toEqual({ drafted: 1, scenes: 1 });
    const refined = yaml.load(readFileSync(path.join(mediaDir, 'content-filter/refined/5-6.edl.yml'), 'utf8'));
    expect(refined.scenes[0].card.text).toBe('They get away.');

    const put = await request(app).put('/cf/77/scenes/sc-va1').send({ card: { approve: true }, effect: 'skip', by: 'parent' });
    expect(put.status).toBe(200);
    const override = yaml.load(readFileSync(path.join(householdDir, 'content-filter/overrides/77.yml'), 'utf8'));
    expect(override.sceneOverrides['sc-va1']).toMatchObject({ effect: 'skip', card: { text: 'They get away.', approvedBy: 'parent' } });
    expect(override.sync.part).toBe('9');
  });

  test('rejects a cue or scene id that is not clean (e.g. a measured va123#0) with 400', async () => {
    expect((await request(app).put('/cf/77/cues/va123%230').send({ effect: 'mute' })).status).toBe(400);
    expect((await request(app).put('/cf/77/scenes/sc-va1%230').send({ effect: 'off' })).status).toBe(400);
    expect((await request(app).post('/cf/77/scenes/sc-va1%230/card').send({})).status).toBe(400);
  });

  test('rejects a bad effect and an unknown scene', async () => {
    expect((await request(app).put('/cf/77/scenes/sc-va1').send({ effect: 'explode' })).status).toBe(400);
    expect((await request(app).put('/cf/77/scenes/sc-nope').send({ effect: 'off' })).status).toBe(404);
  });
  test('redrafts one scene card, 404 for an unknown scene', async () => {
    const ok = await request(app).post('/cf/77/scenes/sc-va1/card').send({});
    expect(ok.status).toBe(200);
    expect(ok.body.card.text).toBe('They get away.');
    expect((await request(app).post('/cf/77/scenes/sc-nope/card').send({})).status).toBe(404);
  });

  test('rules a cue: 200, 400 on a bad effect, 404 unknown', async () => {
    const ok = await request(app).put('/cf/77/cues/va1').send({ effect: 'bleep' });
    expect(ok.status).toBe(200);
    expect(ok.body.ruling).toEqual({ effect: 'bleep' });
    const override = yaml.load(readFileSync(path.join(householdDir, 'content-filter/overrides/77.yml'), 'utf8'));
    expect(override.cueOverrides.va1).toEqual({ effect: 'bleep' });
    expect((await request(app).put('/cf/77/cues/va1').send({ effect: 'explode' })).status).toBe(400);
    expect((await request(app).put('/cf/77/cues/zzz').send({ effect: 'mute' })).status).toBe(404);
  });

  test('drafts a cue card (unapproved), approves it, withdraws it; 404/400 as for scenes', async () => {
    const d = await request(app).post('/cf/77/cues/va1/card').send({});
    expect(d.status).toBe(200);
    expect(d.body.cardDraft.text).toBe('They get away.');
    const read = () => yaml.load(readFileSync(path.join(householdDir, 'content-filter/overrides/77.yml'), 'utf8')).cueOverrides.va1;
    expect(read().card).toBeUndefined();
    expect((await request(app).put('/cf/77/cues/va1').send({ card: { approve: true }, by: 'parent' })).status).toBe(200);
    expect(read().card).toMatchObject({ text: 'They get away.', approvedBy: 'parent' });
    expect((await request(app).put('/cf/77/cues/va1').send({ card: null })).status).toBe(200);
    expect(read().card).toBeUndefined();
    expect(read().cardDraft.text).toBe('They get away.');
    expect((await request(app).post('/cf/77/cues/zzz/card').send({})).status).toBe(404);
    expect((await request(app).post('/cf/77/cues/va1%230/card').send({})).status).toBe(400);
  });

  test('rules a cue on a film with only a rough EDL from another source (VideoSkip)', async () => {
    const ok = await request(app).put('/cf/88/cues/vs362-01').send({ effect: 'bleep' });
    expect(ok.status).toBe(200);
    expect(ok.body.ruling).toEqual({ effect: 'bleep' });
    const override = yaml.load(readFileSync(path.join(householdDir, 'content-filter/overrides/88.yml'), 'utf8'));
    expect(override).toMatchObject({ contentId: 'plex:88', cueOverrides: { 'vs362-01': { effect: 'bleep' } } });
    expect((await request(app).put('/cf/88/cues/vs362-99').send({ effect: 'mute' })).status).toBe(404);
  });

  test('a film with a refined EDL rules only its refined cues, not rough ones', async () => {
    writeFileSync(path.join(mediaDir, 'content-filter/edl/77.edl.yml'), yaml.dump({ sourceRef: { workId: 5, tagSetId: 6 }, cues: [{ id: 'va-rough-only' }] }));
    expect((await request(app).put('/cf/77/cues/va-rough-only').send({ effect: 'mute' })).status).toBe(404);
  });

  test('a VideoSkip film with a refined EDL is served it, and rules its refined cues', async () => {
    writeFileSync(path.join(mediaDir, 'content-filter/edl/90.edl.yml'), yaml.dump({
      source: 'videoskip', sourceRef: { skipFileId: 400 }, cues: [{ id: 'vs400-01', in: 248, out: 249, category: 'language/profanity' }],
    }));
    writeFileSync(path.join(mediaDir, 'content-filter/refined/videoskip-400.edl.yml'), yaml.dump({
      timebase: { clock: 'videoskip' }, cues: [{ id: 'vs400-01', in: 248.2, out: 248.6, precision: 'ms', category: 'language/profanity' }],
    }));
    const served = await request(app).get('/cf/90');
    expect(served.status).toBe(200);
    expect(served.body.edl.timebase.clock).toBe('videoskip');
    expect((await request(app).put('/cf/90/cues/vs400-01').send({ effect: 'mute' })).status).toBe(200);
  });

  test('a film whose EDL has no source id still serves its rough cues', async () => {
    writeFileSync(path.join(mediaDir, 'content-filter/edl/89.edl.yml'), yaml.dump({ cues: [{ id: 'x1', in: 1, out: 2 }] }));
    const served = await request(app).get('/cf/89');
    expect(served.status).toBe(200);
    expect(served.body.edl.cues[0].id).toBe('x1');
  });
});
