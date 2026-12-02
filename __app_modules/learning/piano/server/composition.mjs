import {YamlComposerSongStore as ComposerSongStore} from './adapters/persistence/yaml/YamlComposerSongStore.mjs';
import {YamlPianoGameBudgetStore} from './adapters/persistence/YamlPianoGameBudgetStore.mjs';
import {getCurriculumIndex,mergeSeason,configureCurriculumDir,curriculumDirFor} from './adapters/plex-curriculum/CurriculumIndex.mjs';
import {join} from "node:path";
import { createPianoRouter } from "./api/piano.mjs";
import { PianoContainer } from "./application/PianoContainer.mjs";
import { PianoGameBudgetService } from "./application/PianoGameBudgetService.mjs";
import { PianoChallengeProfileService } from "./application/PianoChallengeProfileService.mjs";
import { SchoolPianoChallengeCompletionService } from "./application/SchoolPianoChallengeCompletionService.mjs";
import { YamlPianoStudioDatastore } from "./adapters/YamlPianoStudioDatastore.mjs";
import { YamlPianoAttemptStore } from "./adapters/persistence/YamlPianoAttemptStore.mjs";
import { YamlPianoLearningStore } from "./adapters/persistence/YamlPianoLearningStore.mjs";
import { YamlExerciseBank } from "./adapters/YamlExerciseBank.mjs";
import { PianoScaleChallengePolicy } from "./application/PianoScaleChallengePolicy.mjs";
import { BankChallengePolicy } from "./application/BankChallengePolicy.mjs";
import { PianoLearningService } from "./application/PianoLearningService.mjs";
import { PianoLearnCoachService } from './application/PianoLearnCoachService.mjs';
import { createPianoPieceLog } from './composition/pieceLog.mjs';
import { createLearnSegmentsReader } from './composition/learnSegments.mjs';
import { PianoPolishReward } from './application/PianoPolishReward.mjs';
import { YamlPianoLearnCoachStore } from './adapters/persistence/YamlPianoLearnCoachStore.mjs';
import { JudgeNoteBurst } from './application/JudgeNoteBurst.mjs';
import { NodeAsyncScheduler } from '#adapters/scheduling/NodeAsyncScheduler.mjs';
import { createSheetMusicAdminService, createSheetMusicScoreSha } from './composition/sheetMusicAdmin.mjs';

/** Installed Piano assembly; callers supply cross-product contracts explicitly. */
export async function createPianoModule({configService, userService, rootLogger, contentRegistry, householdId, contentPath, fitnessPlayableService, contentServices, eventBus, shortId, pianoBoardGameDayService, schoolLearnerDirectory, PianoConfigProjection, legitDecisionGateway = null, segmentDecisionGateway = null, onEvidenceChanged = null}) {
  const pianoStudioDatastore = new YamlPianoStudioDatastore({
    configService,
    userService,
    logger: rootLogger.child({ module: 'piano-datastore' })
  });
  const composerSongStore = new ComposerSongStore({
    configService,
    logger: rootLogger.child({ module: 'composer-store' })
  });
  // Minimal Plex children seam for the piano activity strip (collection →
  // shows). Same contract as schoolPlexClient.children below: thumbs come
  // back app-proxied.
  const pianoPlexAdapter = contentRegistry?.get('plex') || null;
  const pianoPlexClient = pianoPlexAdapter ? {
    children: async (ratingKey) => {
      if (!pianoPlexAdapter?.client) return [];
      // Collections MUST list via /library/collections/{id}/items — the
      // generic /children endpoint returns WRONG contents for some
      // collections (observed live: 675686's "children" were another
      // collection's shows, doubling six courses and dropping two).
      const data = await pianoPlexAdapter.client.getContainer(`/library/collections/${ratingKey}/items`);
      const items = data?.MediaContainer?.Metadata || [];
      const proxyPath = pianoPlexAdapter.proxyPath;
      return items.map((item) => {
        const rewritten = { ...item };
        if (typeof rewritten.thumb === 'string' && rewritten.thumb.startsWith('/')) {
          rewritten.thumb = `${proxyPath}${rewritten.thumb}`;
        }
        return rewritten;
      });
    },
    // One item's own metadata — for lesson shows that live in NO collection
    // (config `shows:` entries). Same thumb proxy-rewrite contract.
    metadata: async (ratingKey) => {
      if (!pianoPlexAdapter?.client) return null;
      const data = await pianoPlexAdapter.client.getContainer(`/library/metadata/${ratingKey}`);
      const item = data?.MediaContainer?.Metadata?.[0];
      if (!item) return null;
      const rewritten = { ...item };
      const proxyPath = pianoPlexAdapter.proxyPath;
      if (typeof rewritten.thumb === 'string' && rewritten.thumb.startsWith('/')) {
        rewritten.thumb = `${proxyPath}${rewritten.thumb}`;
      }
      return rewritten;
    },
  } : null;
  // Piano program assignments are edited from the existing Teacher console, so
  // they use that console's one authorization predicate rather than inventing a
  // second grown-up interpretation in the piano bounded context.
  const { createTeacherAuthorization } = await import("../../school/server/teacher-runtime.mjs");
  const { gate: schoolTeacherGate } = createTeacherAuthorization({
    configService, userService, householdId,
    logger: rootLogger.child({ module: 'school-teacher-gate' }),
  });
  // onEvidenceChanged: the economy's late-bound hook. A challenge attempt, a
  // piece entry or a Polish award drops the Gem Board's kept board.
  const pianoAttemptStore = new YamlPianoAttemptStore({
    usersDir: join(configService.getDataDir(), 'users'),
    onEvidenceChanged,
  });
  // Dated whole-piece Silver/Gold and Polish gem/diamond, read by the gem
  // economy's `piano-piece`, `piano-polish-gem` and `piano-polish-diamond` milestones.
  const pianoPieceLog = createPianoPieceLog({ configService, logger: rootLogger.child({ module: 'piano-learn-coach' }), onEvidenceChanged });
  // The segments the kiosk teaches (a household override, else the admin-approved
  // Learn file), so the home strip and the Polish reward follow a new
  // segmentation at once rather than at each child's next take.
  const pianoLearnSegments = createLearnSegmentsReader({
    datastore: pianoStudioDatastore,
    // Read per call, so a config reload's segment override reaches the desk at once.
    pianoConfig: () => configService.getHouseholdAppConfig?.(null, 'piano') ?? null,
    logger: rootLogger.child({ module: 'piano-learn-segments' }),
  });
  const pianoPolishReward = new PianoPolishReward({ pieceLog: pianoPieceLog, learnSegments: pianoLearnSegments, logger: rootLogger.child({ module: 'piano-polish-reward' }) });
  const pianoConfigProjection = new PianoConfigProjection({ configService });
  const pianoLearnCoachService = new PianoLearnCoachService({
    datastore: pianoStudioDatastore,
    receiptStore: new YamlPianoLearnCoachStore({ usersDir: join(configService.getDataDir(), 'users') }),
    attemptStore: pianoAttemptStore, clock: () => new Date(), timezone: configService.getTimezone?.() ?? null,
    logger: rootLogger.child({ module: 'piano-learn-coach' }),
    pieceLog: pianoPieceLog,
    // Which Learn steps a child may start (strict | open-to-silver | open), read per event.
    skipping: () => pianoConfigProjection.raw()?.sheetmusic?.learn?.skipping,
  });
  // Exercise bank: seeds at data/content/music/, instances computed on demand.
  const exerciseBank = new YamlExerciseBank({ contentDir: contentPath });
  const pianoLearningStore = new YamlPianoLearningStore({
    usersDir: join(configService.getDataDir(), 'users'),
    assignmentsDir: configService.getHouseholdPath('piano/program-assignments'),
  });
  const pianoLearningService = new PianoLearningService({
    exerciseBank,
    attemptStore: pianoAttemptStore,
    learningStore: pianoLearningStore,
    studioDatastore: pianoStudioDatastore,
    teacherGate: schoolTeacherGate,
    logger: rootLogger.child({ module: 'piano-learning' }),
  });
  // School's learner assignments, read by Piano's `GetPlayableUnits` for one
  // decision only: whether a co-progress lockout is standing in front of the
  // lesson School assigned today, which pacing must never block. Its own
  // instance for the same reason `flashcardAssignments` has one — the store is
  // a stateless reader of parent-editable YAML, and School's lifecycle is built
  // later in this file (it consumes the piano use case, so piano cannot wait
  // on it).
  const { createLearnerAssignmentReader } = await import("../../school/server/learner-assignments.mjs");
  const pianoSchoolAssignments = createLearnerAssignmentReader({
    configService, logger: rootLogger.child({ module: 'piano-school-assignments' }),
  });
  configureCurriculumDir(curriculumDirFor(configService.getDataDir()));
  const pianoContainer = new PianoContainer({
    // D1: the use case receives the Plex curriculum reader, never imports it.
    curriculumIndex: { getCurriculumIndex, mergeSeason },
    schoolAssignments: pianoSchoolAssignments,
    pieceLog: pianoPieceLog,
    learnSegments: pianoLearnSegments,
    studioDatastore: pianoStudioDatastore,
    timezone: configService.getTimezone?.() ?? null,
    fitnessPlayableService,
    userVideoProgressStore: contentServices.userVideoProgressStore,
    composerSongStore,
    configProjection: pianoConfigProjection,
    plexClient: pianoPlexClient,
    learningService: pianoLearningService,
    logger: rootLogger.child({ module: 'piano-api' })
  });
  // Game-time budget (design 2026-08-27): layer-2 YAML store (a balance, not
  // a ledger — see the store's header) behind the pure orchestration service.
  // Both get a real child logger here so budget.opened/settled/depleted/
  // config-invalid events actually reach the log store — until wired they
  // silently defaulted to console.
  //
  // historyRoot goes through configService.getHouseholdPath, NOT a hardcoded
  // `path.join(dataDir, 'household/...')` — the comment above (household
  // domain-path resolution, ~line 744) exists specifically to keep storage
  // layout (household vs household-{hid}) out of the application layer.
  // Identical output today (single-household); wrong the moment a second
  // household exists.
  const pianoGameBudgetStore = new YamlPianoGameBudgetStore({
    historyRoot: configService.getHouseholdPath('history/piano-games', householdId),
    logger: rootLogger.child({ component: 'piano-game-budget' }),
  });
  const pianoGameBudgetService = new PianoGameBudgetService({
    store: pianoGameBudgetStore,
    config: () => configService.getHouseholdAppConfig(null, 'piano')?.gameLimit,
    // Same accessor School's own composition uses (schoolLifecycle.mjs) —
    // NOT getHouseholdAppConfig(null,'school')?.timezone. A wrong timezone
    // here silently moves the 4am study-day boundary (D6).
    timezone: configService.getTimezone?.() || null,
    logger: rootLogger.child({ component: 'piano-game-budget' }),
  });
  // One learner's piano study day, for School's teacher digest (Home rows):
  // exercises attempted / passed in the study window, and game seconds from
  // the budget's own day file. Read only.
  const pianoDayActivity = {
    forLearnerDay({ learnerId, studyDay, fromMs, toMs }) {
      const attempts = pianoAttemptStore.listRecent(learnerId, { limit: 400, shared: true })
        .filter((attempt) => {
          const at = Date.parse(attempt?.created_at ?? attempt?.createdAt ?? '');
          return Number.isFinite(at) && at >= fromMs && at < toMs
            && (attempt.status === 'completed' || attempt.status === 'timeout');
        });
      let gameSeconds = null;
      try { gameSeconds = pianoGameBudgetStore.loadDay(studyDay)?.learners?.[learnerId]?.totalSeconds ?? 0; } catch { gameSeconds = null; }
      return {
        exercises: attempts.length,
        passed: attempts.filter((attempt) => attempt?.verdict?.passed === true).length,
        gameSeconds,
      };
    },
  };
  const pianoChallengeProfileService = new PianoChallengeProfileService({
    datastore: pianoStudioDatastore,
  });
  const schoolPianoChallengeCompletionService = new SchoolPianoChallengeCompletionService({
    datastore: pianoStudioDatastore,
    config: () => configService.getHouseholdAppConfig(null, 'piano')?.pianoChallenge ?? {},
    timezone: configService.getTimezone?.() || null,
  });
  // Legitimacy judge (advisory, async; off until videos.practice.legit_model).
  // `legitDecisionGateway` arrives scoped to { app: 'piano', feature: 'lesson-legit-notes' }.
  const judgeNoteBurst = contentServices?.legitJudgements ? new JudgeNoteBurst({
    decisionGateway: legitDecisionGateway,
    cache: contentServices.legitJudgements,
    enabled: () => configService.getHouseholdAppConfig?.(null, 'piano')?.videos?.practice?.legit_model === true,
    timeoutMs: 8000,
    scheduler: new NodeAsyncScheduler(),
    logger: rootLogger.child({ module: 'piano-lesson-legit' }),
  }) : null;
  const router = createPianoRouter({
    pianoContainer,
    // LATE-BOUND on purpose. `schoolLearnerDirectory` is constructed a little
    // below this line (School is wired after Piano), and the roster route only
    // calls this on a request, long after both exist. A forward reference in a
    // thunk keeps the two subsystems in their current order instead of
    // reshuffling the composition root around one field.
    schoolLearnerDirectory: { listLearners: () => schoolLearnerDirectory.listLearners() },
    pianoAttemptStore,
    pianoLearnCoachService,
    pianoPolishReward,
    pianoLearningService,
    pianoGameBudgetService,
    pianoBoardGameDayService,
    pianoChallengeProfileService,
    schoolPianoChallengeCompletionService,
    eventBus,
    idFactory: shortId,
    producerRecords: await import('./application/producerRecords.mjs'),
    pianoChallengePolicy: exerciseBank.available()
      ? new BankChallengePolicy({ exerciseBank, attemptStore: pianoAttemptStore })
      : new PianoScaleChallengePolicy({ attemptStore: pianoAttemptStore }),
    exerciseBank,
    lessonSittingLog: contentServices?.lessonSittingLog ?? null,
    judgeNoteBurst,
    // The score's current sha, so stale fingerings never reach the kiosk.
    sheetMusicScoreSha: createSheetMusicScoreSha({ configService }),
    logger: rootLogger.child({ module: 'piano-api' })
  });

  // `segmentDecisionGateway` arrives scoped to { app: 'piano', feature: 'sheetmusic-segments' }.
  const sheetMusicAdminService = createSheetMusicAdminService({ configService, pianoStudioDatastore, rootLogger, segmentDecisionGateway });

  // The attempt store and piece log go out too, so the gem economy's piano
  // achievements share their parse caches instead of building their own.
  return {router, sheetMusicAdminService, pianoStudioDatastore, composerSongStore, pianoContainer, pianoGameBudgetService, pianoDayActivity, pianoChallengeProfileService, schoolPianoChallengeCompletionService, schoolTeacherGate, pianoAttemptStore, pianoPieceLog};
}
