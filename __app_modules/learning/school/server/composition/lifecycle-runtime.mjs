/** Existing school lifecycle runtime assembly; preserves construction order. */
import { createGratitudeRuntime } from './gratitude-runtime.mjs';
import { declaredEntryActions as declaredEntryActions } from "../domain/reachability.mjs";
import { resolveBookScanTarget as resolveBookScanTarget } from "./schoolBookScans.mjs";
import { storyBooksFromContentTags } from "./storyBookCorpus.mjs";
import { PrepareBookScan as PrepareBookScan } from "../application/usecases/PrepareBookScan.mjs";
import { FileBookPile } from "../application/usecases/FileBookPile.mjs";
import { ReplaceUnreadableCard } from "../application/usecases/ReplaceUnreadableCard.mjs";
import crypto from "node:crypto";
import { OpenBookShelfAtPanel as OpenBookShelfAtPanel } from "../application/usecases/OpenBookShelfAtPanel.mjs";
import { OpenBankAtPanel as OpenBankAtPanel } from "../application/usecases/OpenBankAtPanel.mjs";
import { renderSessionResultPng as renderSessionResultPng } from "../rendering/documents/SessionResultRenderer.mjs";
import { studyDayForInstant as studyDayForInstant } from "../domain/studyDay.mjs";
import { GetSchoolReport as GetSchoolReport } from "../application/GetSchoolReport.mjs";
import { YamlConceptRegistry as YamlConceptRegistry } from "../adapters/progress/index.mjs";
import { PrintService as PrintService } from "../application/PrintService.mjs";
import { renderBankWorksheet as renderBankWorksheet } from "../rendering/WorksheetRenderer.mjs";
import { FilesystemWorksheetPdfReader as FilesystemWorksheetPdfReader } from "../adapters/documents/FilesystemWorksheetPdfReader.mjs";
import path from "path";
import { createSchoolRouter as createSchoolRouter } from "../api/school.mjs";
import { createSchoolApiServices as createSchoolApiServices } from "./schoolApi.mjs";
import * as schoolErrors from "../domain/errors.mjs";
import { RegradeBankAttempts as RegradeBankAttempts } from "../application/usecases/RegradeBankAttempts.mjs";
import { AdjustSessionGrade as AdjustSessionGrade } from "../application/usecases/AdjustSessionGrade.mjs";
import { GetTeacherSession as GetTeacherSession } from "../application/usecases/GetTeacherSession.mjs";
import { PreviewTeacherLessonMaterial as PreviewTeacherLessonMaterial } from "../application/usecases/PreviewTeacherLessonMaterial.mjs";
import { GetLearnerTimeline as GetLearnerTimeline } from "../application/usecases/GetTeacherSession.mjs";
import { RetractSessionGradeAdjustment as RetractSessionGradeAdjustment } from "../application/usecases/AdjustSessionGrade.mjs";
import { createArtifactPostviewRenderer as createArtifactPostviewRenderer } from "../rendering/documents/ArtifactPostviewRenderer.mjs";
import { renderPdfFirstPagePng as renderPdfFirstPagePng } from "../rendering/documents/ArtifactPostviewRenderer.mjs";
import { GetLearnerRecord as GetLearnerRecord } from "../application/usecases/GetLearnerRecord.mjs";
import { createSentenceLadderRouter as createSentenceLadderRouter } from "../api/sentenceLadder.mjs";
import { createLanguageReelsRouter as createLanguageReelsRouter } from "../api/languageReels.mjs";
import { createRubiksCubeRouter as createRubiksCubeRouter } from "../api/rubiksCube.mjs";
import { RUBIKS_CUBE_REVISION as RUBIKS_CUBE_REVISION } from "../application/rubiksCube/courseCatalog.mjs";
import { createSchoolBookScansRouter as createSchoolBookScansRouter } from "../api/schoolBookScans.mjs";
import { createSchoolBooksRouter as createSchoolBooksRouter } from "../api/schoolBooks.mjs";
import { BookEntryPolicy as BookEntryPolicy } from "../application/BookEntryPolicy.mjs";
import { SchoolDebriefService } from "../application/debrief/SchoolDebriefService.mjs";
import { composeSchoolPush } from "../domain/notifications/schoolPush.mjs";
import { DebriefQuestioner } from "../application/debrief/DebriefQuestioner.mjs";
import { DebriefAnswerJudge } from "../application/debrief/DebriefAnswerJudge.mjs";
import { debriefConfigOf } from "../domain/schoolDebrief.mjs";
import { createSchoolDebriefRouter } from "../api/schoolDebrief.mjs";
import { FilesystemDebriefAudio } from "../adapters/debrief/FilesystemDebriefAudio.mjs";

/**
 * The worksheet platforms the printed-activity program prints from, keyed by
 * platform id. Beeloo's address is `services.yml` → `beeloo`; with none (or an
 * adapter that will not load) the map is empty and the reason is logged as
 * `school.worksheets.unwired`, so a missing page source is visible at boot
 * rather than first noticed when a child's ticket prints nothing.
 *
 * `loadAdapter` is the test seam for the dynamic import; production passes
 * nothing and gets the real Beeloo adapter class.
 */
const loadBeelooAdapter = async () => (await import('#adapters/worksheets/BeelooWorksheetPlatformAdapter.mjs')).BeelooWorksheetPlatformAdapter;

export async function buildWorksheetPlatforms({ configService, rootLogger, logger, loadAdapter = loadBeelooAdapter }) {
  const baseUrl = configService.resolveServiceUrl?.('beeloo') ?? null;
  if (!baseUrl) {
    logger.warn('school.worksheets.unwired', { platform: 'beeloo', reason: 'no services.yml beeloo url' });
    return new Map();
  }
  try {
    const Adapter = await loadAdapter();
    const adapter = new Adapter({ baseUrl, logger: rootLogger.child({ module: 'worksheets-beeloo' }) });
    logger.info('school.worksheets.wired', { platform: 'beeloo' });
    return new Map([[adapter.id, adapter]]);
  } catch (err) {
    logger.warn('school.worksheets.unwired', { platform: 'beeloo', reason: err?.message ?? String(err) });
    return new Map();
  }
}

export async function createSchoolLifecycleRuntime(dependencies) {
  const { nfcLocationsForReachability, configService, householdId, schoolService, schoolAcademicPeriods, schoolDatastore, economyApi, userService, eventBus, printerRegistry, wakeScreenForBroadcast, languageStudyService, languageReelService, pianoContainer, schoolPianoChallengeCompletionService, fitnessPlayableService, v1Routers, schoolLearningEvidence, flashcardStudy, cardLadderStudy, rubiksCubeService, books, kioskFrictionTracker, schoolLifecycleLogger, getSchoolScreenConfig, schoolLearnerDirectory, stateGatesModule, schoolStateGatesPrincipal, stateGatesProducerScheduler, rootLogger, schoolTeacherGate, schoolSessionResultArtifacts, homeAutomationAdapters, learnerDisplayName, notificationService, omrReadersConfig, NodeAsyncScheduler, dataDir, getLearningProgress, fitnessServices, schoolFullConfig, LaserPrinterAdapter, schoolSurfaces, schoolEnrichmentLog, schoolMilestoneStore, cardLadderTest, cardLadderConfig, flashcardAssets, schoolMaterialProgressStore, getInstructionalInsights, schoolCatalog, openCatalogLearningSession, recordLearningReflection, schoolLearningLoop, offerCatalogQuizRemediation, mediaBasePath, languageTranscription, createBooksApiRouter } = dependencies;
  const { SetAcademicPeriods: SetAcademicPeriods } = await import("../application/usecases/SetAcademicPeriods.mjs");
  const { SetPassOverride: SetPassOverride } = await import("../application/usecases/SetPassOverride.mjs");
  const { SetMilestones: SetMilestones } = await import("../application/usecases/SetMilestones.mjs");
  const { GetMilestoneStatuses: GetMilestoneStatuses } = await import("../application/usecases/GetMilestoneStatuses.mjs");
  const { RecordEnrichment: RecordEnrichment } = await import("../application/usecases/RecordEnrichment.mjs");
  // Returned too: learner work renders a printed activity's solved page from
  // the same platform adapters the program prints from.
  let worksheetPlatforms = new Map();
try {
    const { createSchoolLifecycle } = await import("./schoolLifecycle.mjs");
    worksheetPlatforms = await buildWorksheetPlatforms({ configService, rootLogger, logger: schoolLifecycleLogger });
    dependencies.schoolLifecycle = await createSchoolLifecycle({
      authorizeKioskAction: dependencies.authorizeKioskAction ?? null,
      mountReceiptKey: dependencies.mountReceiptKey ?? null,
      // The printed-activity program's page sources. Empty when unconfigured:
      // the program still registers and answers "Worksheets are unavailable".
      worksheetPlatforms,
      // Deliberately a THUNK: the trigger API that owns the parsed sources is
      // composed further down this file, so there is no value to read yet. It
      // resolves per projection, which also means a reloaded trigger config is
      // picked up without restarting School.
      declaredEntryActions: () => declaredEntryActions(nfcLocationsForReachability()),
      configService,
      householdId,
      schoolService,
      // The term grid's term is one of the household's academic periods —
      // the same instance the report cards and `/periods` read.
      academicPeriods: schoolAcademicPeriods,
      attemptDatastore: schoolDatastore,
      economyService: economyApi.economyService,
      // The agenda's economy line prints only while coins are live.
      economyMode: () => economyApi.configProjection?.catalog?.().mode ?? 'off',
      // What "print my next sheet" is worth (`GET .../next`). A late-bound
      // thunk: the earnings runtime that answers it is built after School.
      rewardFor: economyApi.rewardFor ?? null,
      // The printed papers' pricing (the worksheet's day bonus, the result
      // receipt's coin lines). Late-bound the same way.
      getEarningsPreview: () => economyApi.earningsQuote?.() ?? null,
      userService,
      eventBus,
      thermalPrinterRegistry: printerRegistry,
      // §8's real playback target: School builds a `ScreenPlaybackAdapter`
      // around this rather than waking a TV itself.
      //
      // NOT `wakeAndLoadService`. That service ends in a content load, and on
      // the living-room Shield a content load is an unconditional FKB
      // `loadURL` — a page load, which drops the very WebSocket the lesson is
      // about to be announced on. `wakeScreenForBroadcast` is the reading
      // path's seam and is shared with it verbatim, one room, one way to wake
      // a screen that a mounted widget is about to be told something on.
      wakeScreen: wakeScreenForBroadcast,
      startReadingSession: (args) => dependencies.startReadingSession?.(args) ?? { status: 'reading_session_failed', message: 'Story time is still starting up.' },
      // The NFC book stickers, asked of the trigger owner on every refusal so
      // a sticker added after boot is suggested without a restart. Null until
      // the trigger API exists.
      storyCorpus: () => storyBooksFromContentTags(dependencies.contentTagsForStoryTime?.() ?? null),
      languageStudyService,
      studyGrants: dependencies.schoolStudyGrants,
      languageReelService,
      languageReelGrants: dependencies.schoolReelGrants,
      launchPreviewTokens: dependencies.schoolLaunchPreviewTokens,
      // Piano's own use case, so School's piano-course program reads exactly
      // what the kiosk reads (progress, sequential gating, co-progress lock)
      // instead of a second implementation that could disagree with it.
      pianoPlayableUnits: pianoContainer?.getPlayableUnits?.() ?? null,
      schoolPianoChallengeCompletionService,
      fitnessPlayableService,
      fitnessSchoolCourseService: v1Routers.fitness?.fitnessSchoolCourseService ?? null,
      learningEvidenceRepository: schoolLearningEvidence,
      // The stale sweep's roster. Without it `MarkSessionAbandoned.listStale`
      // sees no learners, and the nightly `school-stale-sweep` job reports
      // `swept: 0` while issued-and-never-graded work reprints forever.
      learnerDirectory: schoolLearnerDirectory,
      // Same adapter class the grading hook uses, pointed at its own
      // `school.yml` block. Guarded on the HA gateway exactly as the grading
      // hook is: no Home Assistant means the Portal banner still fires and
      // only the chime is absent.
      pianoLessonHook: dependencies.pianoLessonHook,
      flashcardStudyService: flashcardStudy,
      cardLadderStudyService: cardLadderStudy,
      rubiksCubeService,
      rubiksCubeGrants: dependencies.schoolCubeGrants,
      // The reading shelf (book-log program): grants for the panel's /act
      // target, the Books domain's resolver and repository for the shelf.
      bookGrants: dependencies.schoolBookGrants,
      debriefGrants: dependencies.schoolDebriefGrants,
      gratitudeGrants: dependencies.schoolGratitudeGrants,
      resolveBook: books.resolveBook,
      bookRepository: books.bookRepository,
      // Shelf and teacher views render covers from OUR address, never the
      // provider's — see `4_api/v1/routers/books.mjs#bookCoverPath`.
      bookCoverUrlFor: books.coverUrlFor,
      donow: dependencies.donowModule?.service ?? null,
      donowSurfaces: dependencies.donowModule?.surfaces ?? null,
      donowDatastore: dependencies.donowModule?.datastore ?? null,
      tokenRegistry: dependencies.schoolCalc.tokenRegistry ?? null,
      schoolCalcActionResolver: dependencies.schoolCalc.actionResolver ?? null,
      schoolCalcStudies: dependencies.schoolCalc.wired ? dependencies.schoolCalc.studySessions : null,
      // Same instance Task 3's router reads — a rejected panel code is the
      // first real friction signal source (see the `kioskFrictionTracker`
      // construction above, alongside `kioskFrictionStateGatesPrincipal`).
      kioskFrictionTracker,
      logger: schoolLifecycleLogger
    });
  } catch (err) {
    // A console that cannot be built must not stop the house from booting: the
    // rest of School (banks, materials, language) is untouched by its absence.
    schoolLifecycleLogger.error('school.lifecycle.wiring-failed', { error: err.message });
  }
  let schoolStateGatesProducer = null;
  const bookScanTarget = resolveBookScanTarget({ configService, householdId, getScreenConfig: getSchoolScreenConfig });
  // The pile files a scanned book straight onto a shelf, through the shelf's
  // own write use cases. Absent those, scans still work; filing refuses (503).
  const pileUseCases = dependencies.schoolLifecycle.useCases ?? {};
  const bookPileFiler = dependencies.schoolLifecycle.bookLogLauncher && dependencies.schoolLifecycle.stores?.bookLog
    && pileUseCases.openBookShelfItem && pileUseCases.recordBookProgress
    ? new FileBookPile({
      bookLog: dependencies.schoolLifecycle.stores.bookLog,
      openBookShelfItem: pileUseCases.openBookShelfItem,
      recordBookProgress: pileUseCases.recordBookProgress,
      dayOf: (iso) => dependencies.schoolLifecycle.bookLogLauncher.dayOf(iso),
      logger: schoolLifecycleLogger,
    })
    : null;
  if (!bookPileFiler) schoolLifecycleLogger.warn('school.book-pile.unwired', {});
  const bookScans = dependencies.schoolLifecycle.bookLogLauncher && dependencies.schoolLifecycle.realtime ? new PrepareBookScan({
    // The scan target is always a School panel surface, and every panel
    // surface mounts the pile (`SchoolApp` passes `pile` to BookScanEntry):
    // its waiting scans drain first in, first out (final review I1).
    pile: true,
    // The timer for an intent's expiry notice; unref'd so a pending notice
    // never holds the process open.
    schedule: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; },
    filer: bookPileFiler,
    dayOf: bookPileFiler ? (iso) => dependencies.schoolLifecycle.bookLogLauncher.dayOf(iso) : null,
    mintId: () => crypto.randomBytes(32).toString('base64url'),
    resolveBook: books.resolveBook,
    roster: () => schoolLearnerDirectory.listLearners(),
    issueLaunchTarget: args => dependencies.schoolLifecycle.bookLogLauncher.issueLaunchTarget(args),
    wake: args => wakeScreenForBroadcast({ ...args, prepareOnly: bookScanTarget?.prepareOnly === true }),
    notifications: dependencies.schoolLifecycle.realtime,
    target: bookScanTarget,
    logger: schoolLifecycleLogger,
  }) : null;
  // The second door: a learner tapped on the panel, no code and no barcode.
  // It needs no realtime — nothing is broadcast and nothing waits.
  const openBookShelfAtPanel = dependencies.schoolLifecycle.bookLogLauncher && dependencies.schoolBookPanelGrants && bookScanTarget
    ? new OpenBookShelfAtPanel({
      roster: () => schoolLearnerDirectory.listLearners(),
      issueLaunchTarget: ({ userId }) => ({
        kind: 'program',
        program: dependencies.schoolLifecycle.bookLogLauncher.id,
        learnerId: userId,
        bookGrant: dependencies.schoolBookPanelGrants.issue({ learnerId: userId }),
      }),
      target: bookScanTarget,
      logger: schoolLifecycleLogger,
    })
    : null;
  // A missing door is invisible on the panel — the icon simply is not drawn —
  // so say which piece was absent rather than leaving it to be rediscovered.
  if (!openBookShelfAtPanel) {
    schoolLifecycleLogger.warn('school.book-shelf.panel-door-unavailable', {
      launcher: Boolean(dependencies.schoolLifecycle.bookLogLauncher),
      grants: Boolean(dependencies.schoolBookPanelGrants),
      target: Boolean(bookScanTarget),
    });
  }

  // The coin bank's door on the same panel (economy slice 1, C3): the shelf
  // door's two checks (roster, a configured panel) and nothing minted. The
  // bank is a screen, not a program run, so it needs no lifecycle launcher.
  const openBankAtPanel = bookScanTarget
    ? new OpenBankAtPanel({
      roster: () => schoolLearnerDirectory.listLearners(),
      target: bookScanTarget,
      logger: schoolLifecycleLogger,
    })
    : null;
  if (!openBankAtPanel) {
    schoolLifecycleLogger.warn('school.bank.panel-door-unavailable', { target: false });
  }

  if (dependencies.schoolLifecycle.wired && dependencies.schoolLifecycle.realtime && dependencies.schoolLifecycle.getLearnerDayCompletion) {
    try {
      const { SchoolStateGatesProducer } = await import("../application/SchoolStateGatesProducer.mjs");
      schoolStateGatesProducer = new SchoolStateGatesProducer({
        realtime: dependencies.schoolLifecycle.realtime,
        getLearnerDayCompletion: dependencies.schoolLifecycle.getLearnerDayCompletion,
        learners: () => schoolLearnerDirectory.listLearners(),
        publishAssertion: (assertion) => stateGatesModule.ingress.observe(
          householdId, schoolStateGatesPrincipal, assertion,
        ),
        retractAssertion: (command) => stateGatesModule.ingress.retract(
          householdId, schoolStateGatesPrincipal, command,
        ),
        timezone: configService.getHouseholdTimezone?.(householdId) || 'UTC',
        scheduler: stateGatesProducerScheduler,
        logger: rootLogger.child({ module: 'state-gates-school-producer' }),
      });
      await schoolStateGatesProducer.start();
    } catch (err) {
      schoolStateGatesProducer?.stop();
      schoolStateGatesProducer = null;
      schoolLifecycleLogger.error('school.state-gates-producer.wiring-failed', { error: err.message });
    }
  }
  // Presence hook: same adapter, `presence_hook` block of school.yml. Same
  // guard and its own try/catch for the same reason as above.
  // Exposed from the runtime so the card-tap handler and the HTTP sources share it.
  let presenceHook = null;
  if (homeAutomationAdapters.haGateway) {
    try {
      const { SchoolGradingHookAdapter } = await import("../adapters/SchoolGradingHookAdapter.mjs");
      presenceHook = new SchoolGradingHookAdapter({
        gateway: homeAutomationAdapters.haGateway,
        loadSchoolConfig: () => configService.getHouseholdAppConfig(null, 'school') || {},
        resolveStudent: learnerDisplayName,
        configKey: 'presence_hook',
        logger: rootLogger.child({ module: 'school-presence-hook' }),
      });
    } catch (err) {
      presenceHook = null;
      schoolLifecycleLogger.warn('school.presence_hook.wiring-failed', { error: err.message });
    }
  }
  // Print-document scan-back (Task 7, spec §9): ResolveCardScan joins the
  // SAME decoded-scan stream createQuizScanRecorder (wired much earlier,
  // above) already persists — see schoolPrintScanConsumer.mjs's own header.
  // Reuses schoolLifecycle's OWN allocationStore/printDocuments repository
  // instances (not fresh ones) so a live scan resolves against exactly what
  // IssueDocument's tracked-quiz path just wrote — two YamlAllocationStore
  // instances pointed at the same directory would each serialize their OWN
  // writes but not against each other, a real read-modify-write race this
  // avoids by construction. Wired only once the lifecycle itself is (no
  // lifecycle, no allocationStore/repository to resolve against either).
  if (dependencies.schoolLifecycle.wired && dependencies.schoolLifecycle.stores?.allocationStore && dependencies.schoolLifecycle.stores?.printDocuments) {
    try {
      const { createSchoolPrintScanConsumer } = await import("./schoolPrintScanConsumer.mjs");
      const resolveCardScan = dependencies.schoolLifecycle.useCases?.resolveCardScan;
      if (!resolveCardScan) throw new Error('school lifecycle did not expose resolveCardScan');
      // B1 (review wave): graded scans become durable evidence — per-learner
      // attempt records through the SAME datastore the on-screen quiz engine
      // writes, plus the session bridge (submitted → graded) for cards whose
      // allocation record carries its issuing session.
      const { RecordCardScanOutcome } = await import("../application/documents/RecordCardScanOutcome.mjs");
      const recordCardScanOutcome = new RecordCardScanOutcome({
        datastore: schoolDatastore,
        sessions: dependencies.schoolLifecycle.stores.sessions ?? null,
        reviewQueue: dependencies.schoolLifecycle.stores.reviewQueue ?? null,
        resultArtifacts: schoolSessionResultArtifacts,
        renderMachineResult: renderSessionResultPng,
        openRemediation: dependencies.schoolLifecycle.useCases?.openRemediation ?? null,
        logger: rootLogger.child({ module: 'school-print-scan-record' }),
      });
      dependencies.schoolLifecycle.useCases?.reviewHeldCardScan?.bindOutcomeRecorder(recordCardScanOutcome);
      // Grading hook (Task 4, spec §grading-hook): fires one HA script per
      // terminal scan outcome. Guarded on `homeAutomationAdapters.haGateway`
      // the SAME way `homeApi.mjs`'s `callHomeAssistantService` is — a
      // household with no Home Assistant configured gets `gradingHook: null`
      // and boots exactly as it did before this task existed.
      //
      // Own try/catch, deliberately separate from the outer one wrapping this
      // whole block (final review Fix 2): the outer catch's job is "the print
      // scan-back consumer failed to wire, skip it" — but this construction
      // used to run BEFORE `createSchoolPrintScanConsumer` inside that SAME
      // outer try, so a broken import or constructor here (home automation's
      // problem) would trip the outer catch and take the entire scan-back
      // consumer down with it: no scan resolves, nothing is recorded, for the
      // whole process lifetime. Home automation must never be able to do
      // that, so a failure here degrades to `gradingHook: null` and the
      // consumer below is still created.
      let gradingHook = null;
      if (homeAutomationAdapters.haGateway) {
        try {
          const { SchoolGradingHookAdapter } = await import("../adapters/SchoolGradingHookAdapter.mjs");
          gradingHook = new SchoolGradingHookAdapter({
            gateway: homeAutomationAdapters.haGateway,
            // The household-id arg is accepted for the adapter's contract but
            // this module always resolves `school.yml` against `null`.
            loadSchoolConfig: () => configService.getHouseholdAppConfig(null, 'school') || {},
            resolveStudent: learnerDisplayName,
            logger: rootLogger.child({ module: 'school-grading-hook' }),
          });
        } catch (err) {
          gradingHook = null;
          schoolLifecycleLogger.warn('school.grading_hook.wiring-failed', { error: err.message });
        }
      }
      createSchoolPrintScanConsumer({
        eventBus,
        config: omrReadersConfig,
        resolveCardScan,
        recordCardScanOutcome,
        closeSessionOutcome: dependencies.schoolLifecycle.useCases?.closeSessionOutcome ?? null,
        // An answer card the reader cannot read the same way twice is replaced
        // like a lost one, then retired (failure policy, 2026-11-04).
        replaceUnreadableCard: (() => {
          const { useCases = {}, stores = {} } = dependencies.schoolLifecycle;
          return useCases.replaceLostAnswerSheet && stores.allocationStore?.retireCard
            ? new ReplaceUnreadableCard({
              replaceLostAnswerSheet: useCases.replaceLostAnswerSheet,
              allocationStore: stores.allocationStore,
              logger: schoolLifecycleLogger,
            })
            : null;
        })(),
        gradingHook,
        presenceHook,
        // Every non-graded feed prints a notice slip through the same
        // thermal printer the result receipts use (2026-09-15).
        receipts: dependencies.schoolLifecycle.receipts ?? null,
        printDocuments: dependencies.schoolLifecycle.stores.printDocuments,
        // Phone-copy labels (2026-09-22 push redesign): course short titles
        // from the catalog, display names, and today's study day so late
        // work can say which day it was for.
        curriculum: dependencies.schoolLifecycle.stores.curriculum ?? null,
        studentName: learnerDisplayName,
        // Same zone school's study days use (schoolLifecycle's `timezone`, fed
        // to CloseSessionOutcome and the piano bridge), so on-time work near
        // the 4 AM boundary never reads as late.
        today: () => studyDayForInstant(Date.now(), { timezone: configService.getTimezone?.() || null }),
        // Bounds the label lookups (default 2s) so a hung catalog/name read can
        // never withhold the hook and, with it, the room siren.
        scheduler: new NodeAsyncScheduler(),
        logger: rootLogger.child({ module: 'school-print-scan' }),
      });
    } catch (err) {
      schoolLifecycleLogger.error('school.print.scan-consumer-wiring-failed', { error: err.message });
    }
  }

  const getSchoolReport = new GetSchoolReport({
    // The lifecycle reporter is filtered out by GetSchoolReport itself when it
    // is null, so an unwired console simply does not appear on the board.
    reporters: [schoolService, languageStudyService, dependencies.schoolLifecycle.reporter],
    userService,
    cohortDirectory: schoolLearnerDirectory,
    logger: rootLogger.child({ module: 'school-report' })
  });

  // Concept registry (Task 10, R8) — household concept labels for the report
  // card's `concepts` facet (`data/content/school/concepts.yml`). Its own
  // narrow try/catch, independent of the report-card gate below: a
  // missing file degrades to an empty registry inside the adapter itself
  // (never throws), but a PRESENT, malformed one does throw at construction
  // — and that must disable only concept LABELING, never the report card
  // (or the rest of School) entirely. `GetReportCard` already falls back to
  // the raw conceptId as its own label whenever `conceptRegistry` is null.
  let schoolConceptRegistry = null;
  try {
    schoolConceptRegistry = new YamlConceptRegistry({ dataDir });
  } catch (err) {
    schoolLifecycleLogger.error('school.concept-registry.wiring-failed', { error: err.message });
  }

  // Report cards, period close, teacher digest (Task 6, spec R5b). Needs the
  // lifecycle's shared curriculum/sessions/assignments stores AND the SAME
  // grown-up gate every other parent-only write already asserts through
  // (`schoolLifecycle.grownUps`) — tolerant of an unwired lifecycle exactly
  // like the print-scan consumer above: no sessions store, no report cards,
  // rather than a half-built feature reaching for a store that isn't there.
  let getReportCard = null;
  let closeAcademicPeriod = null;
  let getTeacherToday = null;
  if (dependencies.schoolLifecycle.wired && dependencies.schoolLifecycle.stores?.sessions && dependencies.schoolLifecycle.stores?.assignments
      && dependencies.schoolLifecycle.stores?.curriculum && dependencies.schoolLifecycle.grownUps) {
    try {
      const { GetReportCard } = await import("../application/usecases/GetReportCard.mjs");
      const { CloseAcademicPeriod } = await import("../application/usecases/CloseAcademicPeriod.mjs");
      const { GetTeacherToday } = await import("../application/usecases/GetTeacherToday.mjs");
      getReportCard = new GetReportCard({
        curriculum: dependencies.schoolLifecycle.stores.curriculum,
        assignments: dependencies.schoolLifecycle.stores.assignments,
        sessions: dependencies.schoolLifecycle.stores.sessions,
        datastore: schoolDatastore,
        academicPeriods: schoolAcademicPeriods,
        getMaterialProgressSummary: dependencies.getMaterialProgressSummary,
        getLearningProgress,
        reviewQueue: dependencies.schoolLifecycle.stores.reviewQueue ?? null,
        conceptRegistry: schoolConceptRegistry,
        logger: rootLogger.child({ module: 'school-report-card' })
      });
      closeAcademicPeriod = new CloseAcademicPeriod({
        teacherGate: dependencies.schoolLifecycle.teacherGate ?? null,
        getReportCard,
        datastore: schoolDatastore,
        grownUps: dependencies.schoolLifecycle.grownUps,
        logger: rootLogger.child({ module: 'school-report-card' })
      });
      getTeacherToday = new GetTeacherToday({
        stages: dependencies.schoolLifecycle.readStages,
        learnerDirectory: schoolLearnerDirectory,
        datastore: schoolDatastore,
        sessions: dependencies.schoolLifecycle.stores.sessions,
        reviewQueue: dependencies.schoolLifecycle.stores.reviewQueue ?? null,
        evidenceRepository: schoolLearningEvidence ?? null,
        curriculum: dependencies.schoolLifecycle.stores.curriculum,
        bookLog: dependencies.schoolLifecycle.stores.bookLog ?? null,
        // Physical-education credit on the day board. The same session
        // summaries the weekly ring measure reads, so the disc and the ring
        // chip can never disagree about a workout.
        fitnessSessions: {
          listSessionsInRange: (from, to) => fitnessServices.sessionService
            .listSessionsInRange(from, to, householdId),
        },
        // The piano beside the plan (Home rows): exercises and game minutes.
        pianoDayActivity: dependencies.pianoDayActivity ?? null,
        timezone: configService.getTimezone?.() || null,
        planProjection: dependencies.schoolLifecycle.planProjection ?? null,
        getLearnerDayCompletion: dependencies.schoolLifecycle.getLearnerDayCompletion ?? null,
        // Each learner's evidence row is kept until new evidence arrives.
        dayReadIndex: dependencies.schoolLifecycle.dayReadIndex ?? null,
        logger: rootLogger.child({ module: 'school-teacher-today' })
      });
    } catch (err) {
      schoolLifecycleLogger.error('school.report-card.wiring-failed', { error: err.message });
    }
  }

  // Warm the status board's answers once after a start (WarmSchoolDayReads):
  // each learner's teacher day and agenda preview (data and PNG), one read at
  // a time, a minute after boot, so the first board refresh after a deploy
  // reads kept answers instead of four cold projections at once. Off with
  // DAYLIGHT_SCHOOL_WARM_READS=off; the timer never holds the process open.
  const agendaResource = dependencies.schoolLifecycle?.agendaResource ?? null;
  if (dependencies.schoolLifecycle?.dayReadIndex && (getTeacherToday || agendaResource)
    && process.env.DAYLIGHT_SCHOOL_WARM_READS !== 'off') {
    const { WarmSchoolDayReads } = await import("../application/usecases/WarmSchoolDayReads.mjs");
    const liveDay = () => agendaResource?.liveStudyDay?.() ?? null;
    const termVerdicts = dependencies.schoolLifecycle?.termVerdicts ?? null;
    const warm = new WarmSchoolDayReads({
      // Let requests run between reads: one event-loop turn each.
      yieldTurn: () => new Promise((resolve) => setImmediate(resolve)),
      listLearners: () => schoolLearnerDirectory.listLearners(),
      reads: [
        getTeacherToday && { name: 'teacher-day', read: (learnerId) => getTeacherToday.execute({ version: 'v2', learnerId }) },
        agendaResource?.previewData && { name: 'agenda-preview', read: (learnerId) => agendaResource.previewData({
          learnerId, learnerName: agendaResource.learnerName(learnerId), studyDay: liveDay(), economy: false,
        }) },
        // The term grid: the learner's whole term. At 04:00 this replays the
        // day that just closed and writes its row to the term's file cache,
        // the run's lasting effect; the live rows it holds age out after
        // 15 min unless a board keeps reading them.
        termVerdicts?.read && { name: 'term', read: (learnerId) => termVerdicts.read(learnerId) },
        agendaResource?.previewPng && agendaResource.canRender() && { name: 'agenda-png', read: (learnerId) => agendaResource.previewPng({
          learnerId, learnerName: agendaResource.learnerName(learnerId), studyDay: null, economy: true,
        }) },
      ].filter(Boolean),
      logger: schoolLifecycleLogger,
    });
    setTimeout(() => { warm.run().catch(() => {}); }, 60_000).unref?.();
    // And again 30 s after each 04:00 study-day boundary: the study day is in
    // every key, so the new day's first board poll would otherwise be cold.
    // That is all it buys for the board: the Portal polls through the night,
    // which keeps its answers watched and refreshed anyway, so the 04:00 run
    // only gets ahead of the first poll after the rollover. Warmed answers
    // age out (30 min day reads, 15 min term rows) unless a board keeps
    // reading them. Its durable effect is the term backfill of the day that
    // just closed.
    const { scheduleAtStudyDayBoundary: scheduleWarm } = await import("./studyDayBoundaryScheduler.mjs");
    scheduleWarm({
      timezone: configService.getTimezone?.() || null,
      offsetMs: 30_000,
      run: () => warm.run(),
      logger: schoolLifecycleLogger,
    });
  }

  // Opt-in CPU profile of the 04:00 study-day rollover
  // (DAYLIGHT_SCHOOL_ROLLOVER_PROFILE=on): recording starts 10 s before the
  // boundary and is written 60 s after it to
  // <media>/logs/school/profiles/rollover-<weekday>.cpuprofile.
  if (process.env.DAYLIGHT_SCHOOL_ROLLOVER_PROFILE === 'on') {
    const { scheduleAtStudyDayBoundary } = await import("./studyDayBoundaryScheduler.mjs");
    const { createRolloverProfiler } = await import("./rolloverProfiler.mjs");
    const fsp = await import("node:fs/promises");
    const { Session } = await import("node:inspector/promises");
    const profiler = createRolloverProfiler({
      openSession: async () => { const session = new Session(); session.connect(); return session; },
      writeFile: async (file, body) => {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, body);
      },
      mediaDir: configService.getMediaDir(),
      logger: schoolLifecycleLogger,
    });
    const timezone = configService.getTimezone?.() || null;
    scheduleAtStudyDayBoundary({ timezone, offsetMs: -10_000, run: () => profiler.start(), logger: schoolLifecycleLogger });
    scheduleAtStudyDayBoundary({ timezone, offsetMs: 60_000, run: (day) => profiler.stop(day), logger: schoolLifecycleLogger });
  }

  // Recompute a learner's board answers the moment new evidence drops them
  // (SchoolDayReadPrefetch): the index hears the event before the Portal
  // does, so the board's re-read joins a computation already running. Only
  // the live day's teacher-day row and JSON preview, and only answers someone
  // was reading. Off with DAYLIGHT_SCHOOL_DAY_READ_PREFETCH=off (which also
  // turns off the backstop refresh below).
  if (dependencies.schoolLifecycle?.dayReadIndex && (getTeacherToday || agendaResource?.previewData)
    && process.env.DAYLIGHT_SCHOOL_DAY_READ_PREFETCH !== 'off') {
    const { SchoolDayReadPrefetch } = await import("../application/SchoolDayReadPrefetch.mjs");
    const { dayReadKeys } = await import("../application/SchoolDayReadIndex.mjs");
    const liveDay = () => agendaResource?.liveStudyDay?.() ?? null;
    const preview = (named) => ({
      name: named ? 'agenda-preview' : 'agenda-preview-live',
      keys: (day) => [dayReadKeys.agendaPreview(day, { named, economy: false })],
      read: (learnerId) => agendaResource.previewData({
        learnerId, learnerName: agendaResource.learnerName(learnerId), studyDay: named ? liveDay() : null, economy: false,
      }),
    });
    new SchoolDayReadPrefetch({
      index: dependencies.schoolLifecycle.dayReadIndex,
      liveStudyDay: liveDay,
      reads: [
        getTeacherToday && {
          name: 'teacher-day',
          keys: (day) => [dayReadKeys.teacherDay(day)],
          // The evidence row only: the board's own read does the live
          // activity reads (book log, piano, fitness), which are never kept.
          read: (learnerId) => getTeacherToday.prepare({ learnerId }),
        },
        // The board names the day it shows; the console's Today reads it live.
        agendaResource?.previewData && preview(true),
        agendaResource?.previewData && preview(false),
      ].filter(Boolean),
      // Past the publisher's turn, before the Portal's request can arrive.
      schedule: (run) => { setImmediate(run); },
      // Watched answers near the 30-minute backstop are refreshed in the
      // background, one learner at a time, so the board never reads one cold.
      // Off with DAYLIGHT_SCHOOL_DAY_READ_REFRESH=off.
      ...(process.env.DAYLIGHT_SCHOOL_DAY_READ_REFRESH === 'off' ? { sweepEveryMs: 0 } : {}),
      logger: schoolLifecycleLogger,
    }).start();
  }

  // Printable report card (Task 7, spec R5b adequacy MUST 2) — a bespoke
  // pdfkit renderer under `1_rendering/school/reportcard/`, sharing the
  // `documents/` theme's fonts but none of the block-pipeline machinery.
  // Unlike the three use cases just above, this has no lifecycle store
  // dependency at all — constructed unconditionally, so `format=pdf` works
  // on any wired report-card route regardless of the (independent) lifecycle
  // gate those routes' own use cases are behind.
  let renderReportCardPdf = null;
  try {
    const { createReportCardPdfRenderer } = await import("../rendering/reportcard/ReportCardRenderer.mjs");
    renderReportCardPdf = createReportCardPdfRenderer();
  } catch (err) {
    schoolLifecycleLogger.error('school.report-card.pdf-wiring-failed', { error: err.message });
  }

  // Printing (worksheets → kitchen laser printer). Wired only when the school
  // config declares a `printer` host — no printer, no print feature (the
  // router serves inert). The printer host defaults to the `kitchen-printer`
  // device entry so config need only opt in.
  let schoolPrintService = null;
  const printerHost = schoolFullConfig.printing?.host
    || configService.getDeviceConfig?.('kitchen-printer')?.host
    || null;
  if (printerHost && (schoolFullConfig.printables?.length || schoolFullConfig.printing)) {
    const laserPrinter = new LaserPrinterAdapter({
      host: printerHost,
      port: schoolFullConfig.printing?.port || 631,
      path: schoolFullConfig.printing?.path || '/ipp/print',
      // Double-sided by default; `school.yml` printing.duplex/.binding override.
      duplex: schoolFullConfig.printing?.duplex ?? true,
      binding: schoolFullConfig.printing?.binding || 'LONGEDGE',
      // Renders at most this many pages of a document. Distinct from
      // `maxPagesPerJob`, which REFUSES an oversized job — this one TRIMS, so a
      // supervised hardware test can ask for exactly one page and still get a
      // real print rather than a refusal. Unset in normal operation.
      renderPageLimit: schoolFullConfig.printing?.renderPageLimit ?? null,
      logger: rootLogger.child({ module: 'school-print' })
    });
    // Paper-certification gate (Task 15, spec §9/§11): a `bank` printable is
    // offered only if AT LEAST ONE paper surface profile can render it —
    // built straight from the surfaces registry's family:'paper' ports/
    // profiles rather than through GetSurfaceCertification, which certifies
    // whole lessons, not standalone banks. `schoolSurfaces.registry` is null
    // whenever the School Catalog itself is not wired; no paper profile
    // authored yields the same `null` — PrintService then falls back to its
    // legacy, ungated `listPrintables()` byte-for-byte.
    const paperProfiles = schoolSurfaces.registry
      ? schoolSurfaces.registry.list().filter((profile) => profile.family === 'paper')
      : [];
    const paperCertifyBank = paperProfiles.length
      ? (bank) => {
        const results = paperProfiles.map((profile) => schoolSurfaces.registry.portFor(profile).certifyBank(bank, profile));
        if (results.some((r) => r.verdict === 'render')) return { verdict: 'render', reasons: [] };
        return { verdict: 'incompatible', reasons: results.flatMap((r) => r.reasons || []) };
      }
      : null;
    schoolPrintService = new PrintService({
      config: schoolFullConfig,
      datastore: schoolDatastore,
      printerAdapter: laserPrinter,
      worksheetRenderer: { renderBankWorksheet },
      // getBank throws on miss; PrintService wants null-on-miss.
      bankReader: { getBank: (id) => { try { return schoolService.getBank(id); } catch { return null; } } },
      pdfReader: new FilesystemWorksheetPdfReader({ rootDir: path.join(configService.getDataDir(), 'household', 'content', 'worksheets') }),
      userService,
      paperCertifyBank,
      teacherGate: dependencies.schoolLifecycle.teacherGate ?? null,
      logger: rootLogger.child({ module: 'school-print' })
    });
    rootLogger.child({ module: 'school-print' }).info?.('school.print.ready', { host: printerHost, printables: schoolFullConfig.printables?.length || 0, paperCertified: paperProfiles.length > 0 });
  }

  // Teacher console picker (teacher-console spec §4.7.1): config-declared
  // `teachers:` ids resolved against the LIVE roster per request — never a
  // boot-time snapshot, and only {id, name} ever leaves. Deliberately NOT
  // lifecycle-gated: the teachers read works on any install.
  const { GetTeachers } = await import("../application/usecases/GetTeachers.mjs");
  const getTeachers = new GetTeachers({
    teachers: () => (configService.getHouseholdAppConfig(null, 'school') || {}).teachers,
    roster: () => userService.getHouseholdRoster(householdId) ?? [],
    logger: rootLogger.child({ module: 'school-teachers' }),
  });

  // Wave-5 repair stores + gated writes (spec D1/D2/D3).
  const { YamlAttestationLog } = await import("../adapters/persistence/YamlAttestationLog.mjs");
  const { YamlTeacherNotes } = await import("../adapters/persistence/YamlTeacherNotes.mjs");
  const { RecordAttestation } = await import("../application/usecases/RecordAttestation.mjs");
  const { ManageEarnRules } = await import("../application/usecases/ManageEarnRules.mjs");
  const { RecordTeacherNote } = await import("../application/usecases/RecordTeacherNote.mjs");
  const { ReassignEvidence } = await import("../application/usecases/ReassignEvidence.mjs");
  const { YamlReassignmentLog } = await import("../adapters/persistence/YamlReassignmentLog.mjs");
  const schoolAttestations = new YamlAttestationLog({ configService, logger: rootLogger.child({ module: 'school-attestations' }) });
  const schoolTeacherNotes = new YamlTeacherNotes({ configService, logger: rootLogger.child({ module: 'school-teacher-notes' }) });
  const recordAttestation = new RecordAttestation({ realtime: dependencies.schoolLifecycle.realtime ?? null, log: schoolAttestations, teacherGate: schoolTeacherGate, notes: schoolTeacherNotes });
  const recordTeacherNote = new RecordTeacherNote({ notes: schoolTeacherNotes, teacherGate: schoolTeacherGate, logger: rootLogger.child({ module: 'school-planning' }) });
  // The grown-up's reading verbs (teacher reading admin design §3). Wired
  // only where the shelf itself is: without a book log there is nothing to
  // correct, and every route answers an honest 404 rather than half-working.
  // `bookLogLauncher` comes from the lifecycle module by name so the window a
  // re-dated day is judged against is the same one the agenda counts with.
  const teacherReadingUseCases = dependencies.schoolLifecycle.stores?.bookLog && schoolTeacherGate
    ? await (async () => {
      const [
        { GetLearnerReadings }, { UpdateReading }, { AddReadingEntry }, { UpdateReadingEntry },
        { DeleteReadingEntry }, { AddReadingForLearner }, { MoveReading }, { DeleteReading },
        { UndoReadingRevision }, { GetBookReaders },
      ] = await Promise.all([
        import("../application/usecases/teacher/GetLearnerReadings.mjs"),
        import("../application/usecases/teacher/UpdateReading.mjs"),
        import("../application/usecases/teacher/AddReadingEntry.mjs"),
        import("../application/usecases/teacher/UpdateReadingEntry.mjs"),
        import("../application/usecases/teacher/DeleteReadingEntry.mjs"),
        import("../application/usecases/teacher/AddReadingForLearner.mjs"),
        import("../application/usecases/teacher/MoveReading.mjs"),
        import("../application/usecases/teacher/DeleteReading.mjs"),
        import("../application/usecases/teacher/UndoReadingRevision.mjs"),
        import("../application/usecases/teacher/GetBookReaders.mjs"),
      ]);
      const shared = {
        bookLog: dependencies.schoolLifecycle.stores.bookLog,
        teacherGate: schoolTeacherGate,
        recordTeacherNote,
        bookRepository: dependencies.schoolLifecycle.stores?.bookRepository ?? null,
        bookLogLauncher: dependencies.schoolLifecycle.bookLogLauncher ?? null,
        // One cover address for both surfaces: what the grown-up sees in the
        // console is byte-for-byte what the child sees on the panel.
        coverUrlFor: books.coverUrlFor,
        logger: rootLogger.child({ module: 'school-teacher-reading' }),
      };
      return {
        getLearnerReadings: new GetLearnerReadings(shared),
        updateReading: new UpdateReading(shared),
        addReadingEntry: new AddReadingEntry(shared),
        updateReadingEntry: new UpdateReadingEntry(shared),
        deleteReadingEntry: new DeleteReadingEntry(shared),
        addReadingForLearner: new AddReadingForLearner(shared),
        moveReading: new MoveReading(shared),
        deleteReading: new DeleteReading(shared),
        undoReadingRevision: new UndoReadingRevision(shared),
        // The quick-log sheet's read: one book against every enrolled learner.
        getBookReaders: new GetBookReaders({ ...shared, roster: () => schoolLearnerDirectory.listLearners() }),
      };
    })()
    : {};

  // Task 12 (debt M5): reassignments write their own audit trail — a
  // best-effort append that never blocks or unwinds the move itself.
  const schoolReassignmentLog = new YamlReassignmentLog({ configService, logger: rootLogger.child({ module: 'school-reassignments' }) });
  const reassignEvidence = new ReassignEvidence({ realtime: dependencies.schoolLifecycle.realtime ?? null,
    datastore: schoolDatastore, teacherGate: schoolTeacherGate, notes: schoolTeacherNotes,
    auditLog: schoolReassignmentLog, logger: rootLogger.child({ module: 'school-reassignments' }),
  });
  // Its session-level twin (plan 4.1) — the repair for work with no machine
  // attempts to move. Shares the ONE audit-log instance above deliberately: a
  // second `YamlReassignmentLog` would race that instance's append chain.
  // Null when the lifecycle is unwired (no sessions repo, nothing to move),
  // which 404s the route rather than half-answering it.
  const { ReassignSession } = await import("../application/usecases/ReassignSession.mjs");
  const schoolSessionsRepo = dependencies.schoolLifecycle.stores?.sessions ?? null;
  const reassignSession = schoolSessionsRepo
    ? new ReassignSession({ realtime: dependencies.schoolLifecycle.realtime ?? null,
      sessions: schoolSessionsRepo, teacherGate: schoolTeacherGate, notes: schoolTeacherNotes,
      auditLog: schoolReassignmentLog, logger: rootLogger.child({ module: 'school-reassignments' }),
    })
    : null;
  const { RetractTeacherRecord } = await import("../application/usecases/RetractTeacherRecord.mjs");
  const retractTeacherRecord = new RetractTeacherRecord({ realtime: dependencies.schoolLifecycle.realtime ?? null,
    stores: { enrichment: schoolEnrichmentLog, attestation: schoolAttestations, note: schoolTeacherNotes },
    teacherGate: schoolTeacherGate,
    notes: schoolTeacherNotes,
    logger: rootLogger.child({ module: 'school-planning' }),
  });
  const { GetTranscript } = await import("../application/usecases/GetTranscript.mjs");
  const getTranscript = new GetTranscript({ reportCardsStore: schoolDatastore });
  const { createTranscriptPdfRenderer } = await import("../rendering/reports/TranscriptRenderer.mjs");
  const { createSyllabusPdfRenderer } = await import("../rendering/reports/SyllabusRenderer.mjs");
  // Wave-3 gated planning writes — constructed HERE because they borrow the
  // lifecycle's pass-override store and sessions repo (both null-safe when
  // the lifecycle is unwired).
  const setAcademicPeriods = new SetAcademicPeriods({
    store: schoolAcademicPeriods,
    teacherGate: schoolTeacherGate,
    logger: rootLogger.child({ module: 'school-planning' }),
    // Frozen-card guard (admin advocacy #15): the roster-wide set of periodIds
    // holding a FROZEN card — removing/renaming one of those ids is refused.
    frozenPeriodIds: async () => {
      const roster = userService.getHouseholdRoster?.() ?? [];
      const ids = [];
      for (const member of roster) {
        try {
          (schoolDatastore.listReportCards(member.id) ?? []).forEach((r) => { if (r?.periodId) ids.push(r.periodId); });
        } catch { /* one unreadable shard must not lock period edits */ }
      }
      return ids;
    },
  });
  // The household calendar editor (teacher console "Days off"). Writes
  // `school.yml → calendar.except` / `dayOffTiers` and the holiday activity
  // units, then swaps the lifecycle's live calendar — no restart.
  const { SetHouseholdCalendar } = await import("../application/usecases/SetHouseholdCalendar.mjs");
  const { GetHouseholdCalendar } = await import("../application/usecases/GetHouseholdCalendar.mjs");
  const { YamlSchoolCalendarStore } = await import("../adapters/persistence/YamlSchoolCalendarStore.mjs");
  const { YamlHolidayActivityStore } = await import("../adapters/persistence/YamlHolidayActivityStore.mjs");
  const schoolConfigPath = configService.getHouseholdAppConfigPath?.(null, 'school') ?? null;
  const schoolCalendarStore = schoolConfigPath ? new YamlSchoolCalendarStore({
    filePath: schoolConfigPath,
    backupDir: configService.getHouseholdPath('school/backups'),
    historyPath: path.join(configService.getHouseholdPath('school/plans'), 'calendar-history.yml'),
  }) : null;
  const holidayActivities = new YamlHolidayActivityStore({ contentRoot: path.join(configService.getDataDir(), 'content', 'school') });
  const liveSchoolCalendar = dependencies.schoolLifecycle.liveCalendar ?? null;
  const schoolCurriculum = dependencies.schoolLifecycle.stores?.curriculum ?? null;
  const getHouseholdCalendar = schoolCalendarStore ? new GetHouseholdCalendar({
    store: schoolCalendarStore, activities: holidayActivities, curriculum: schoolCurriculum,
    programIds: () => [...(dependencies.schoolLifecycle.launchers?.keys?.() ?? [])],
    timezone: configService.getTimezone?.() || null,
  }) : null;
  const setHouseholdCalendar = schoolCalendarStore && liveSchoolCalendar ? new SetHouseholdCalendar({ realtime: dependencies.schoolLifecycle.realtime ?? null,
    store: schoolCalendarStore, activities: holidayActivities,
    assignments: dependencies.schoolLifecycle.stores?.assignments ?? null,
    teacherGate: schoolTeacherGate, liveCalendar: liveSchoolCalendar, curriculum: schoolCurriculum,
    reloadConfig: () => configService.reloadHouseholdAppConfig?.(null, 'school'),
    // Today's (and yesterday's) term-grid rows are recomputed within a minute
    // anyway; telling the service makes the edit show on the next read.
    onUpdated: () => (userService?.getHouseholdRoster?.() ?? [])
      .forEach((member) => dependencies.schoolLifecycle.termVerdicts?.invalidate?.(member.id)),
    timezone: configService.getTimezone?.() || null,
    logger: rootLogger.child({ module: 'school-calendar' }),
  }) : null;
  const setPassOverride = dependencies.schoolLifecycle.passOverrides
    ? new SetPassOverride({ realtime: dependencies.schoolLifecycle.realtime ?? null, store: dependencies.schoolLifecycle.passOverrides, teacherGate: schoolTeacherGate, logger: rootLogger.child({ module: 'school-planning' }) })
    : null;
  const setMilestones = new SetMilestones({ store: schoolMilestoneStore, teacherGate: schoolTeacherGate, logger: rootLogger.child({ module: 'school-planning' }) });
  const milestoneStatuses = new GetMilestoneStatuses({
    store: schoolMilestoneStore, sessions: dependencies.schoolLifecycle.stores?.sessions ?? null,
    attestations: schoolAttestations,
    timezone: configService.getTimezone?.() || null,
  });
  const recordEnrichment = new RecordEnrichment({ realtime: dependencies.schoolLifecycle.realtime ?? null, log: schoolEnrichmentLog, teacherGate: schoolTeacherGate, logger: rootLogger.child({ module: 'school-planning' }) });
  // Wave-4 records: the progress-report read model + the two renderers.
  let getProgressReport = null;
  if (getReportCard) {
    const { GetProgressReport } = await import("../application/usecases/GetProgressReport.mjs");
    getProgressReport = new GetProgressReport({
      getReportCard,
      milestoneStatuses,
      enrichmentLog: schoolEnrichmentLog,
      timezone: configService.getTimezone?.() || null,
    });
  }
  const { offsetMinutesFor: schoolOffsetMinutesFor } = await import("../domain/studyDay.mjs");
  const { createProgressReportPdfRenderer } = await import("../rendering/reports/ProgressReportRenderer.mjs");
  const { createCertificatePdfRenderer } = await import("../rendering/reports/CertificateRenderer.mjs");

  // Presence: mounted first on the school router. Null without HA.
  const { createPresenceMiddleware } = await import("../api/presenceMiddleware.mjs");
  const presenceMiddleware = presenceHook
    ? createPresenceMiddleware({
      presenceHook,
      loadConfig: () => configService.getHouseholdAppConfig(null, 'school') || {},
      logger: rootLogger.child({ module: 'school-presence' }),
    })
    : null;
  const dayReadIndex = dependencies.schoolLifecycle?.dayReadIndex ?? null;
  let dayReadWriteObserver = null;
  if (dayReadIndex) {
    const { createDayReadWriteObserver } = await import("../api/dayReadWriteObserver.mjs");
    // The term grid's live rows are out of date after the same writes.
    const termVerdicts = dependencies.schoolLifecycle?.termVerdicts ?? null;
    // And so are a learner's remembered past-day program statuses.
    const pastDayStatuses = dependencies.schoolLifecycle?.pastDayStatuses ?? null;
    dayReadWriteObserver = createDayReadWriteObserver({
      index: {
        // Past-day statuses FIRST: dropping the day-read can start a prefetch
        // on the next turn, and its projection must not find the old replays.
        invalidate: (learnerId) => {
          pastDayStatuses?.invalidate?.(learnerId); dayReadIndex.invalidate(learnerId); termVerdicts?.invalidate?.(learnerId);
        },
        invalidateAll: () => { pastDayStatuses?.invalidateAll?.(); dayReadIndex.invalidateAll(); termVerdicts?.invalidateAll?.(); },
      },
    });
  }
  v1Routers.school = createSchoolRouter(createSchoolApiServices({
    writeObserver: dayReadWriteObserver,
    resolveSupervisionLearner:async req=>{
      const sessionId=req.params.sessionId,quizLearner=schoolService.sessionLearner?.(sessionId);if(quizLearner)return quizLearner;
      const events=await dependencies.schoolLifecycle.stores?.sessions?.readEvents?.(sessionId);
      return events?.find(event=>event.type==='created')?.learnerId??null;
    },
    authorizeKioskAction: dependencies.authorizeKioskAction ?? null,
    presenceMiddleware,
    schoolErrors,
    openBankAtPanel,
    schoolService,
    flashcardStudy,
    cardLadderStudy,
    cardLadderTest,
    cardLadderTuning: dependencies.cardLadderTuning?.service ?? null,
    cardLadderStageScreen: cardLadderConfig.stage?.screen ?? null,
    flashcardAssets,
    getMaterialCatalog: dependencies.getMaterialCatalog,
    getMaterialUnits: dependencies.getMaterialUnits,
    getMaterialProgressSummary: dependencies.getMaterialProgressSummary,
    materialProgressStore: schoolMaterialProgressStore,
    getSchoolReport,
    getLearningProgress,
    getInstructionalInsights,
    learningCatalog: schoolCatalog.query,
    issueContinuationCode: dependencies.issueContinuationCode,
    openCatalogLearningSession,
    recordLearningReflection,
    recordLearningProbeInteraction: schoolLearningLoop.probeInteractions,
    remediationTutor: schoolLearningLoop.tutor,
    offerCatalogQuizRemediation,
    learnerDirectory: schoolLearnerDirectory,
    printService: schoolPrintService,
    academicPeriodStore: schoolAcademicPeriods,
    schoolDatastore,
    regradeBankAttempts: schoolTeacherGate ? new RegradeBankAttempts({
      datastore: schoolDatastore,
      bankReader: schoolService,
      teacherGate: schoolTeacherGate,
      learnerDirectory: schoolLearnerDirectory,
      sessions: dependencies.schoolLifecycle.stores?.sessions ?? null,
      worksheetInstances: dependencies.schoolLifecycle.stores?.worksheetInstances ?? null,
      // A systematic bank correction must update the session's effective
      // grade through the same append-only, reward-aware path as a one-off
      // teacher adjustment. That path also creates the corrected receipt
      // artifact; regrading attempts alone must never pretend history changed.
      sessionCorrection: dependencies.schoolLifecycle.stores?.sessions ? async (args) => new AdjustSessionGrade({
        realtime: dependencies.schoolLifecycle.realtime,
        sessions: dependencies.schoolLifecycle.stores.sessions,
        teacherGate: schoolTeacherGate,
        passOverrides: dependencies.schoolLifecycle.passOverrides ?? null,
        assignments: dependencies.schoolLifecycle.stores.assignments ?? null,
        worksheetInstances: dependencies.schoolLifecycle.stores.worksheetInstances ?? null,
        reviewQueue: dependencies.schoolLifecycle.stores.reviewQueue ?? null,
        curriculum: dependencies.schoolLifecycle.stores.curriculum ?? null,
        economy: economyApi.economyService,
        economyEnabled: schoolFullConfig.lifecycle?.economy?.enabled === true,
        receiptIssuer: dependencies.schoolLifecycle.useCases?.issueCorrectedResultReceipt ?? null,
        logger: rootLogger.child({ module: 'school-systematic-regrade' }),
      }).execute(args) : null,
      logger: rootLogger.child({ module: 'school-regrade' }),
    }) : null,
    getTeacherSession: dependencies.schoolLifecycle.stores?.sessions
      ? new GetTeacherSession({
        sessions: dependencies.schoolLifecycle.stores.sessions,
        curriculum: dependencies.schoolLifecycle.stores.curriculum ?? null,
        issuedArtifacts: dependencies.schoolLifecycle.stores.issuedArtifacts ?? null,
        reviewQueue: dependencies.schoolLifecycle.stores.reviewQueue ?? null,
        allocationStore: dependencies.schoolLifecycle.stores.allocationStore ?? null,
        worksheetInstances: dependencies.schoolLifecycle.stores.worksheetInstances ?? null,
        curriculumExceptions: dependencies.schoolLifecycle.stores.curriculumExceptionStore ?? null,
        printDocuments: dependencies.schoolLifecycle.stores.printDocuments ?? null,
        // Built only where a receipt printer is wired; without it a receipt
        // reprint is a dead button (reprint_unconfigured).
        receiptReprints: Boolean(dependencies.schoolLifecycle.useCases?.reprintResultReceiptArtifact),
      }) : null,
    launchPreviewTokens: dependencies.schoolLaunchPreviewTokens,
    // Built inside the lifecycle module, where the companion code store and the
    // household id live — never re-constructed here over a second store
    // instance, which would be a second way to describe one file.
    getCompanionFinishCode: dependencies.schoolLifecycle.useCases?.getCompanionFinishCode ?? null,
    previewTeacherLessonMaterial: dependencies.schoolLifecycle.stores?.curriculum && dependencies.schoolLifecycle.stores?.printDocuments && dependencies.schoolLifecycle.renderPrintDocument
      ? new PreviewTeacherLessonMaterial({
        curriculum: dependencies.schoolLifecycle.stores.curriculum,
        printDocuments: dependencies.schoolLifecycle.stores.printDocuments,
        renderPrintDocument: dependencies.schoolLifecycle.renderPrintDocument,
      }) : null,
    getLearnerTimeline: dependencies.schoolLifecycle.stores?.sessions
      ? new GetLearnerTimeline({ sessions: dependencies.schoolLifecycle.stores.sessions, curriculum: dependencies.schoolLifecycle.stores.curriculum ?? null }) : null,
    // The very instance the child's shelf panel reads through (built in the
    // lifecycle module, over the one book log). Null in a composition without
    // the Books deps, which the teacher route answers as an honest 404.
    getBookShelf: dependencies.schoolLifecycle.useCases?.getBookShelf ?? null,
    // The teacher's reading workspace (design §3, §5). Built over the SAME
    // book log the child's panel writes through and the SAME notes path every
    // other teacher verb delivers on — there is no shadow teacher copy of a
    // child's shelf, and no second way to reach a child's feed.
    ...teacherReadingUseCases,
    adjustSessionGrade: dependencies.schoolLifecycle.stores?.sessions && schoolTeacherGate
      ? new AdjustSessionGrade({
        realtime: dependencies.schoolLifecycle.realtime,
        sessions: dependencies.schoolLifecycle.stores.sessions,
        teacherGate: schoolTeacherGate,
        passOverrides: dependencies.schoolLifecycle.passOverrides ?? null,
        assignments: dependencies.schoolLifecycle.stores.assignments ?? null,
        worksheetInstances: dependencies.schoolLifecycle.stores.worksheetInstances ?? null,
        reviewQueue: dependencies.schoolLifecycle.stores.reviewQueue ?? null,
        curriculum: dependencies.schoolLifecycle.stores.curriculum ?? null,
        economy: economyApi.economyService,
        economyEnabled: schoolFullConfig.lifecycle?.economy?.enabled === true,
        receiptIssuer: dependencies.schoolLifecycle.useCases?.issueCorrectedResultReceipt ?? null,
        logger: rootLogger.child({ module: 'school-grade-adjustment' }),
      }) : null,
    retractSessionGradeAdjustment: dependencies.schoolLifecycle.stores?.sessions && schoolTeacherGate
      ? new RetractSessionGradeAdjustment({
        realtime: dependencies.schoolLifecycle.realtime,
        sessions: dependencies.schoolLifecycle.stores.sessions,
        teacherGate: schoolTeacherGate,
        curriculum: dependencies.schoolLifecycle.stores.curriculum ?? null,
        economy: economyApi.economyService,
        economyEnabled: schoolFullConfig.lifecycle?.economy?.enabled === true,
        receiptIssuer: dependencies.schoolLifecycle.useCases?.issueCorrectedResultReceipt ?? null,
        logger: rootLogger.child({ module: 'school-grade-adjustment' }),
      }) : null,
    invalidateSessionEvidence: dependencies.schoolLifecycle.useCases?.invalidateSessionEvidence ?? null,
    issuedArtifactStore: dependencies.schoolLifecycle.stores?.issuedArtifacts ?? null,
    renderIssuedArtifact: dependencies.schoolLifecycle.renderIssuedArtifact ?? null,
    teacherAgendaDispatch: dependencies.schoolLifecycle.useCases?.teacherAgendaDispatch ?? null,
    reprintIssuedArtifact: dependencies.schoolLifecycle.useCases?.reprintIssuedArtifact ?? null,
    reprintResultReceiptArtifact: dependencies.schoolLifecycle.useCases?.reprintResultReceiptArtifact ?? null,
    manageCurriculumException: dependencies.schoolLifecycle.useCases?.manageCurriculumException ?? null,
    manageProgramDayBypass: dependencies.schoolLifecycle.useCases?.manageProgramDayBypass ?? null,
    // What school work pays: the economy's earn rules, edited from the
    // teacher console behind the TeacherGate (reads: /api/v1/earnings).
    manageEarnRules: new ManageEarnRules({
      teacherGate: schoolTeacherGate,
      earnRules: economyApi.earnRulesService,
      learnerIds: async () => (await schoolLearnerDirectory.listLearners()).map((l) => l.id ?? l.learnerId).filter(Boolean),
      logger: rootLogger.child({ module: 'school-earn-rules' }),
    }),
    teacherGate: schoolTeacherGate,
    openRemediation: dependencies.schoolLifecycle.useCases?.openRemediation ?? null,
    closeSessionOutcome: dependencies.schoolLifecycle.useCases?.closeSessionOutcome ?? null,
    renderArtifactPostview: createArtifactPostviewRenderer(),
    renderWorksheetThumbnail: renderPdfFirstPagePng,
    milestoneStore: schoolMilestoneStore,
    assignmentsStore: dependencies.schoolLifecycle.stores?.assignments ?? null,
    getLearnerRecord: new GetLearnerRecord({
      teacherNotes: schoolTeacherNotes,
      reviewQueue: dependencies.schoolLifecycle.stores?.reviewQueue ?? null,
      attestations: schoolAttestations,
      enrichment: schoolEnrichmentLog,
      quizRequests: () => schoolService.listQuizRequests(),
      printRequests: (learnerId) => schoolPrintService?.listRequestsFor?.(learnerId) ?? [],
      logger: rootLogger.child({ module: 'school-learner-record' }),
    }),
    schoolCalcRouter: dependencies.schoolCalc.router,
    surfaceCertification: schoolSurfaces.certification,
    surfaceRegistry: schoolSurfaces.registry,
    getScreenConfig: getSchoolScreenConfig,
    // The SAME render pipeline + repository the tracked-quiz path uses (spec
    // §9 shared-instance rule) — GET /print/:id renders through the identical
    // allocation store, so a freshCard render here is a real card allocation.
    renderPrintDocument: dependencies.schoolLifecycle.renderPrintDocument ?? null,
    printDocumentsRepo: dependencies.schoolLifecycle.stores?.printDocuments ?? null,
    printAllocationStore: dependencies.schoolLifecycle.stores?.allocationStore ?? null,
    // Report cards, period close, teacher digest (Task 6, spec R5b).
    getReportCard,
    closeAcademicPeriod,
    getTeacherToday,
    getTeachers,
    setAcademicPeriods,
    getHouseholdCalendar,
    setHouseholdCalendar,
    calendarStore: schoolCalendarStore,
    passOverrideStore: dependencies.schoolLifecycle.passOverrides ?? null,
    setPassOverride,
    milestoneStatuses,
    setMilestones,
    enrichmentLog: schoolEnrichmentLog,
    recordEnrichment,
    getProgressReport,
    renderProgressReportPdf: createProgressReportPdfRenderer(),
    renderCertificatePdf: createCertificatePdfRenderer(),
    getHouseholdOffsetMinutes: (nowMs) => schoolOffsetMinutesFor(configService.getTimezone?.() || null, nowMs),
    attestationLog: schoolAttestations,
    recordAttestation,
    teacherNotesStore: schoolTeacherNotes,
    recordTeacherNote,
    reassignEvidence,
    reassignSession,
    reassignmentLog: schoolReassignmentLog,
    attemptsStore: schoolDatastore,
    retractTeacherRecord,
    getTranscript,
    renderTranscriptPdf: createTranscriptPdfRenderer(),
    renderSyllabusPdf: createSyllabusPdfRenderer(),
    curriculumForSyllabus: dependencies.schoolLifecycle.stores?.curriculum ?? null,
    // Frozen-record reads work off `schoolDatastore` alone (no lifecycle
    // stores needed), so this is wired unconditionally.
    reportCardsStore: schoolDatastore,
    // Printable report card PDF (Task 7) — also wired unconditionally.
    renderReportCardPdf,
    // Feedback delivery + kid-visible standing (Task 9, spec R7 / adequacy
    // SHOULD 9) — the SAME review-queue store and academic-period source
    // `getReportCard` already reads above, reused rather than rebuilt.
    reviewQueue: dependencies.schoolLifecycle.stores?.reviewQueue ?? null,
    academicPeriods: schoolAcademicPeriods,
    logger: rootLogger.child({ module: 'school-api' })
  }));

  const { LanguageAudioResource } = await import("../application/LanguageAudioResource.mjs");
  const { FilesystemLanguageAudioRepository } = await import("../adapters/media/FilesystemLanguageAudioRepository.mjs");
  const languageAudioResource = new LanguageAudioResource({
    languageAudioRepository: new FilesystemLanguageAudioRepository({
      mediaDir: mediaBasePath,
      userExists: (userId) => Boolean(configService.getUserProfile(userId)),
    }),
    languageStudyService,
    // school.yml `sentence_ladder.cues.{role}: file` — files under media/school/_ux/.
    cues: configService.getHouseholdAppConfig(null, 'school')?.sentence_ladder?.cues || {},
  });
  const sentenceLadderRouter = createSentenceLadderRouter({ schoolErrors,
    languageStudyService,
    languageAudioResource,
    // The same instance the study service was given above — see there.
    languageTranscription,
    studyGrants: dependencies.schoolStudyGrants,
    // The console's grown-up read of a child's history (`/teacher/*`).
    teacherGate: schoolTeacherGate,
    logger: rootLogger.child({ module: 'school-language-api' })
  });
  v1Routers.school.use('/sentence-ladder', sentenceLadderRouter);
  // Compatibility alias for deployed clients and bookmarks. No removal in
  // this migration; legacy traffic is logged by the shared router.
  v1Routers.school.use('/language', sentenceLadderRouter);
  v1Routers.school.use('/language-reels', createLanguageReelsRouter({
    service: languageReelService, grants: dependencies.schoolReelGrants,
    logger: rootLogger.child({ module: 'school-language-reels-api' }),
  }));
  v1Routers.school.use('/rubiks-cube', createRubiksCubeRouter({
    service: rubiksCubeService, grants: dependencies.schoolCubeGrants, revision: RUBIKS_CUBE_REVISION,
    logger: rootLogger.child({ module: 'school-rubiks-cube-api' }),
  }));
  // Household-wide book resolution (`/api/v1/books/resolve`). `v1Routers` is
  // keyed by path segment, so a top-level router is a property, not a `.use`.
  v1Routers.books = createBooksApiRouter({
    resolveBook: books.resolveBook,
    resolveBookCover: books.resolveBookCover,
    logger: rootLogger.child({ module: 'books-api' }),
  });
  // The School reading shelf. Needs the lifecycle's shelf use cases (absent in
  // a composition without the Books domain deps) and a grant issuer.
  if (dependencies.schoolLifecycle.wired && dependencies.schoolBookGrants && dependencies.schoolLifecycle.useCases?.getBookShelf) {
    if (bookScans) v1Routers.school.use('/book-scans', createSchoolBookScansRouter({ bookScans, openAtPanel: openBookShelfAtPanel }));
    v1Routers.school.use('/books', createSchoolBooksRouter({
      grants: dependencies.schoolBookGrants,
      getBookShelf: dependencies.schoolLifecycle.useCases.getBookShelf,
      openBookShelfItem: dependencies.schoolLifecycle.useCases.openBookShelfItem,
      recordBookProgress: dependencies.schoolLifecycle.useCases.recordBookProgress,
      onBookLogChanged: (payload) => eventBus.broadcast('school', payload),
      // school.yml `books.manualEntry: false` makes the child's add door
      // scan-only; see BookEntryPolicy for why.
      entryPolicy: new BookEntryPolicy({
        manualEntryAllowed: () => configService.getHouseholdAppConfig(null, 'school')?.books?.manualEntry !== false,
        scanned: (args) => bookScans?.hasScanned(args) ?? false,
        logger: rootLogger.child({ module: 'school-books-api' }),
      }),
      logger: rootLogger.child({ module: 'school-books-api' }),
    }));
  }

  if (dependencies.schoolLifecycle.wired && dependencies.schoolLifecycle.gratitudeLauncher && dependencies.schoolGratitudeGrants) {
    const lifecycle = dependencies.schoolLifecycle;
    const logger = rootLogger.child({module:'school-gratitude'});
    const runtime = createGratitudeRuntime({configService,store:lifecycle.gratitudeStore,assignments:lifecycle.gratitudeAssignments,grants:dependencies.schoolGratitudeGrants,teacherGate:schoolTeacherGate,
      aiGateway:dependencies.scopedGateway?.(dependencies.sharedAiGateway,{app:'school',feature:'gratitude'}),
      decisionGateway:dependencies.scopedGateway?.(dependencies.decisionGateway,{app:'school',feature:'gratitude'}),
      scheduler:new NodeAsyncScheduler(),timezone:configService.getTimezone?.()??null,householdSchedule:()=>lifecycle.householdSchedule,dayOffPolicy:()=>lifecycle.liveCalendar?.policy?.()??null,logger,
      publish:body=>dependencies.gratitudeServices.publishSchoolGratitude({...body,householdId}),
      notify:async body=>{let userName=body.learnerId;try{userName=await learnerDisplayName(body.learnerId)||userName;}catch{}; dependencies.broadcastGratitude?.({topic:'gratitude',action:'item_added',source:'school',persisted:true,category:'gratitude',userId:body.learnerId,userName,items:[{id:body.selectionId,text:body.subject}]});},
    });
    v1Routers.school.use('/gratitude',runtime.router);
  }

  // After-school debrief (spec 2026-10-21-school-debrief-design).
  const debriefLauncher = dependencies.schoolLifecycle.debriefLauncher ?? null;
  if (dependencies.schoolLifecycle.wired && debriefLauncher && dependencies.schoolDebriefGrants) {
    const debriefConfig = dependencies.schoolLifecycle.debriefConfig ?? debriefConfigOf(configService.getHouseholdAppConfig(null, 'school') || {});
    const debriefAi = dependencies.scopedGateway?.(dependencies.sharedAiGateway, { app: 'school', feature: 'debrief' }) ?? null;
    if (!debriefAi?.chatStructured) rootLogger.warn('school.debrief.ai-unavailable', {});
    const debriefLogger = rootLogger.child({ module: 'school-debrief' });
    const debriefAudio = new FilesystemDebriefAudio({ rootDir: path.join(configService.getMediaDir(), 'school/debriefs') });
    // Low-priority conversation starter for each teacher when a child finishes.
    // Throws when nobody is configured or delivery fails; the service logs it.
    const notifyDebriefHook = notificationService?.send ? async ({ learnerId, day, hook }) => {
      let child = null;
      try { child = (await learnerDisplayName(learnerId)) || null; } catch { child = null; }
      const push = composeSchoolPush({ kind: 'debrief-hook', learnerId, child, studyDay: day, hook });
      if (!push) { debriefLogger.info('school.debrief.hook-skipped', { learnerId, day }); return; }
      const usernames = (configService.getHouseholdAppConfig(null, 'school') || {}).teachers ?? [];
      if (!usernames.length) throw new Error('no teachers configured');
      for (const username of usernames) {
        // eslint-disable-next-line no-await-in-loop
        await notificationService.send({
          title: push.title,
          body: push.message,
          category: 'school',
          urgency: 'low',
          actions: [{ label: 'Open the console', action: 'open', data: { url: '/school/teacher' } }],
          metadata: { username, pushData: push.data },
          dedupeKey: `debrief-hook:${username}:${learnerId}:${day}`,
        });
      }
    } : null;
    const debriefService = new SchoolDebriefService({
      notify: notifyDebriefHook,
      debriefs: dependencies.schoolLifecycle.debriefStore,
      launcher: debriefLauncher,
      questioner: new DebriefQuestioner({ aiGateway: debriefAi, model: debriefConfig.questioner.model, timeoutMs: debriefConfig.questioner.timeoutMs, logger: debriefLogger }),
      judge: new DebriefAnswerJudge({ aiGateway: debriefAi, decisionGateway: dependencies.scopedGateway?.(dependencies.decisionGateway, { app: 'school', feature: 'debrief' }) ?? null, model: debriefConfig.judge.model, timeoutMs: debriefConfig.judge.timeoutMs, logger: debriefLogger }),
      transcribe: debriefAi?.transcribe ? (buffer, opts) => debriefAi.transcribe(buffer, opts) : null,
      saveAudio: (args) => debriefAudio.save(args), // served by GET /debrief/teacher/:learnerId/audio/:file
      config: debriefConfig, logger: debriefLogger,
    });
    v1Routers.school.use('/debrief', createSchoolDebriefRouter({ service: debriefService, grants: dependencies.schoolDebriefGrants, teacherGate: dependencies.schoolTeacherGate, audioStore: debriefAudio, logger: debriefLogger }));
  }

  if (dependencies.schoolLifecycle.router) {
    v1Routers.school.use('/lifecycle', dependencies.schoolLifecycle.router);
  }
  // Only when the doubles were actually constructed (school.yml
  // `virtualDevices: true`). A production deployment never mounts a surface that
  // can knock a printer offline.
  if (dependencies.schoolLifecycle.devicesRouter) {
    v1Routers.school.use('/devices', dependencies.schoolLifecycle.devicesRouter);
  }
  // The school-room wall panel's keypad. Built inside the same
  // `lifecycle.enabled` gate as everything else above, so a locked panel
  // configured against a disabled lifecycle 404s here rather than answering
  // half a card.
  if (dependencies.schoolLifecycle.selfServiceRouter) {
    v1Routers.school.use('/self-service', dependencies.schoolLifecycle.selfServiceRouter);
  }
  return { schoolStateGatesProducer, bookScans, schoolPrintService, schoolTeacherNotes, presenceHook, worksheetPlatforms };
}
