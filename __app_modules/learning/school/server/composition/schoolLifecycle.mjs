import { ReceiptRendererAdapter } from "../../../../../__capabilities/printing/server/receipt-artifact.mjs";
import { PracticeAssessmentService } from "../application/PracticeAssessmentService.mjs";
// __backend/src/5_composition/modules/schoolLifecycle.mjs
//
// Composition wiring for the School physical console (spec §2, §6.2, §9).
//
// This is the only file that names concrete adapters for the lifecycle: the use
// cases take ports, and the choice between a real printer and a double belongs
// here (decision D1). It returns everything `app.mjs` needs — the scan handler
// for the relay branch, the reporter for the parent board, and the routers.
//
// FAIL CLOSED, TWICE:
//
//  1. The virtual devices are wired ONLY when `school.yml` says
//     `virtualDevices: true` (default false). A production deployment must not
//     be able to reach "make the printer fail", even by guessing a path.
//  2. The lifecycle needs a document renderer, which is a `1_rendering` module
//     the application layer may not import. If that module is not present, the
//     whole lifecycle stays unwired and says so at boot — rather than mounting
//     routes that would fail at the moment a child scans a card.
//
// The doubles are constructed ONCE and shared between the lifecycle use cases
// and the virtual device console. Two instances would mean the console showing
// an empty tray while `IssueDocument` printed happily into a different one.
//
// WHERE ARTWORK LIVES: `<dataDir>/content/assets/<ref>.svg`.
//
// A document's `asset` block carries a bare ref (`school/math/fraction-strips`)
// and nothing about where it is — that is deployment knowledge, and it is
// resolved here. Refs are already namespaced by subsystem, which is why the root
// is `content/assets` and not `content/school/assets`: one tree, and the ref's
// first segment says whose it is. Curriculum YAML sits beside it under
// `content/school/<subject>/<course>/`.
//
// Shipping with NO resolver (which is what this file used to do) meant the
// renderer's default one threw on every sheet carrying a diagram, `IssueDocument`
// recorded a failure, and the child was handed a slip saying the printer was not
// answering — false, and no amount of retrying could clear it.

import path from 'path';
import { DocumentRendererAdapter } from "../adapters/documents/DocumentRendererAdapter.mjs";
import { RetainedReceiptPrinter } from "../adapters/documents/RetainedReceiptPrinter.mjs";
import { ReceiptPngArtifactRenderer } from "../adapters/documents/ReceiptPngArtifactRenderer.mjs";
import { UnavailableSchoolMediaDispatcher } from "../adapters/UnavailableSchoolMediaDispatcher.mjs";
import { SchoolServiceBankReader } from "../adapters/SchoolServiceBankReader.mjs";
import { NodeApplicationScheduler } from "#adapters/scheduling/NodeApplicationScheduler.mjs";
import { createAgendaEconomyPort } from "./agendaEconomy.mjs";
import { SchoolTeacherConfigSource } from "../adapters/SchoolTeacherConfigSource.mjs";
import { HouseholdSchoolRoster } from "../adapters/HouseholdSchoolRoster.mjs";
import { YamlCurriculumDatastore } from "../adapters/persistence/YamlCurriculumDatastore.mjs";
import { YamlFitnessCourseProjectionStore } from "../adapters/persistence/YamlFitnessCourseProjectionStore.mjs";
import { YamlWorkSessionDatastore } from "../adapters/persistence/YamlWorkSessionDatastore.mjs";
import { YamlTokenRegistry } from "../adapters/persistence/YamlTokenRegistry.mjs";
import { YamlAssignmentStore } from "../adapters/persistence/YamlAssignmentStore.mjs";
import { YamlSyllabusStore } from "../adapters/persistence/YamlSyllabusStore.mjs";
import { YamlTimingAnchorStore } from "../adapters/persistence/YamlTimingAnchorStore.mjs";
import { YamlFormMapStore } from "../adapters/persistence/YamlFormMapStore.mjs";
import { YamlWorksheetInstanceStore } from "../adapters/persistence/YamlWorksheetInstanceStore.mjs";
import { YamlLessonCompanionStore } from "../adapters/persistence/YamlLessonCompanionStore.mjs";
import { YamlCompanionCodeStore } from "../adapters/persistence/YamlCompanionCodeStore.mjs";
import { YamlIssuedArtifactStore } from "../adapters/persistence/YamlIssuedArtifactStore.mjs";
import { YamlReviewQueue } from "../adapters/persistence/YamlReviewQueue.mjs";
import { YamlAgendaCooldownStore } from "../adapters/persistence/YamlAgendaCooldownStore.mjs";
import { YamlReadingLogStore } from "../adapters/persistence/YamlReadingLogStore.mjs";
import { YamlBookLogStore } from "../adapters/persistence/YamlBookLogStore.mjs";
import { YamlTeacherActionReceiptStore } from "../adapters/persistence/YamlTeacherActionReceiptStore.mjs";
import { YamlPrintDocumentRepository } from "../adapters/documents/YamlPrintDocumentRepository.mjs";
import { YamlAllocationStore } from "../adapters/documents/YamlAllocationStore.mjs";
import { YamlOmrBaselineStore } from "../adapters/documents/YamlOmrBaselineStore.mjs";
import { YamlHeldCardScanStore } from "../adapters/documents/YamlHeldCardScanStore.mjs";
import { RenderPrintDocument } from "../application/documents/RenderPrintDocument.mjs";
import { RenderIssuedWorksheetArtifact } from "../application/documents/RenderIssuedWorksheetArtifact.mjs";
import { ResolveCardScan } from "../application/documents/ResolveCardScan.mjs";
import { ReviewHeldCardScan } from "../application/documents/ReviewHeldCardScan.mjs";
import { createYamlBankReader } from "../adapters/documents/YamlBankReader.mjs";
import { CurriculumAccess } from "../application/CurriculumAccess.mjs";
import { PlanProjection } from "../application/PlanProjection.mjs";
import { PastDayStatusMemo } from "../application/PastDayStatusMemo.mjs";
import { FitnessCourseCurriculumCatalog } from "../application/FitnessCourseCurriculumCatalog.mjs";
import { FitnessSchoolAssessmentBridge } from "../application/FitnessSchoolAssessmentBridge.mjs";
import { EventBusSchoolRealtimeAdapter } from "../adapters/eventbus/EventBusSchoolRealtimeAdapter.mjs";
import { GrownUpGate } from "../application/GrownUpGate.mjs";
import { ReceiptPrinting, receiptGuardFromConfig } from "../../../../../__capabilities/printing/server/receipt.mjs";
import { SentenceLadderProgramLauncher } from "../application/SentenceLadderProgramLauncher.mjs";
import { LanguageReelsProgramLauncher } from "../application/LanguageReelsProgramLauncher.mjs";
import { FlashcardProgramLauncher } from "../application/FlashcardProgramLauncher.mjs";
import { CardLadderDoorLauncher } from "../application/CardLadderDoorLauncher.mjs";
import { RubiksCubeProgramLauncher } from "../application/RubiksCubeProgramLauncher.mjs";
import { RUBIKS_CUBE_COURSE_ID } from "../application/rubiksCube/courseCatalog.mjs";
import { createSchoolProgramEnrollmentValidators } from "../application/SchoolProgramEnrollmentValidators.mjs";
import { SchoolSurfaceValidatorCatalog } from "../application/SchoolSurfaceValidatorCatalog.mjs";
import { createSchoolSessionId } from "../application/SchoolSessionIdentityPolicy.mjs";
import { PreviewSchoolSessionStore, PreviewSchoolTokenRegistry } from "../application/PreviewSchoolStores.mjs";
import { SyllabusManagementService } from "../application/SyllabusManagementService.mjs";
import { SurfaceProgramLauncher } from "../application/SurfaceProgramLauncher.mjs";
import { StoryTimeProgramLauncher } from "../application/StoryTimeProgramLauncher.mjs";
import { PrintedActivityProgramLauncher } from "../application/PrintedActivityProgramLauncher.mjs";
import { RecordPrintedActivityScan } from "../application/usecases/RecordPrintedActivityScan.mjs";
import { YamlPrintedActivityStore } from "../adapters/persistence/YamlPrintedActivityStore.mjs";
import { PRINTED_ACTIVITY_PROGRAM_ID } from "../domain/printedActivity.mjs";
import { YamlGratitudeStore } from '../adapters/persistence/YamlGratitudeStore.mjs';
import { GratitudeProgramLauncher } from '../application/GratitudeProgramLauncher.mjs';
import { YamlDebriefStore } from "../adapters/persistence/YamlDebriefStore.mjs";
import { SchoolDebriefProgramLauncher } from "../application/SchoolDebriefProgramLauncher.mjs";
import { SCHOOL_DEBRIEF_PROGRAM_ID, debriefConfigOf } from "../domain/schoolDebrief.mjs";
import { BookLogProgramLauncher } from "../application/BookLogProgramLauncher.mjs";
import { PianoCourseProgramLauncher } from "../application/PianoCourseProgramLauncher.mjs";
import { PianoLessonCeremonyBridge } from "../application/PianoLessonCeremonyBridge.mjs";
import { DoNowSchoolBridge } from "../application/DoNowSchoolBridge.mjs";
import { CloseLanguageDay } from "../application/CloseLanguageDay.mjs";
import { GetLearnerDayCompletion } from "../application/GetLearnerDayCompletion.mjs";
import { SchoolCompletionBridge } from "../application/SchoolCompletionBridge.mjs";
import { WorkSessionReporter } from "../application/WorkSessionReporter.mjs";
import { BuildAgenda } from "../application/usecases/BuildAgenda.mjs";
import { TeacherAgendaDispatch } from "../application/usecases/TeacherAgendaDispatch.mjs";
import { ListLearnerSessions } from "../application/usecases/ListLearnerSessions.mjs";
import { ListPrintableWorksheetSessions } from "../application/usecases/ListPrintableWorksheetSessions.mjs";
import { GetBookShelf } from "../application/usecases/GetBookShelf.mjs";
import { OpenBookShelfItem } from "../application/usecases/OpenBookShelfItem.mjs";
import { RecordBookProgress } from "../application/usecases/RecordBookProgress.mjs";
import { makeTeacherGate } from "../application/TeacherGate.mjs";
import { YamlPassOverrideStore } from "../adapters/persistence/YamlPassOverrideStore.mjs";
import { YamlAttestationLog } from "../adapters/persistence/YamlAttestationLog.mjs";
import { YamlTeacherNotes } from "../adapters/persistence/YamlTeacherNotes.mjs";
import { IssueDocument } from "../application/usecases/IssueDocument.mjs";
import { PublishPrintDocument } from "../application/documents/PublishPrintDocument.mjs";
import { lintTex } from "../rendering/documents/texLint.mjs";
import { IssueComposedWorksheet } from "../application/usecases/IssueComposedWorksheet.mjs";
import { DispatchMedia } from "../application/usecases/DispatchMedia.mjs";
import { RecordMediaCompletion } from "../application/usecases/RecordMediaCompletion.mjs";
import { SubmitPaperWork } from "../application/usecases/SubmitPaperWork.mjs";
import { GradeSubmission } from "../application/usecases/GradeSubmission.mjs";
import { CloseSessionOutcome } from "../application/usecases/CloseSessionOutcome.mjs";
import { CaptureResultReceiptArtifact } from "../application/usecases/CaptureResultReceiptArtifact.mjs";
import { ReprintResultReceiptArtifact } from "../application/usecases/ReprintResultReceiptArtifact.mjs";
import { IssueCorrectedResultReceipt } from "../application/usecases/IssueCorrectedResultReceipt.mjs";
import { OpenRemediation } from "../application/usecases/OpenRemediation.mjs";
import { ReplaceRemediation } from "../application/usecases/ReplaceRemediation.mjs";
import { InvalidateSessionEvidence } from "../application/usecases/InvalidateSessionEvidence.mjs";
import { RecoverMisattributedWorksheet } from "../application/usecases/RecoverMisattributedWorksheet.mjs";
import { ResolvePersonalCard } from "../application/usecases/ResolvePersonalCard.mjs";
import { ResolveScanAction } from "../application/usecases/ResolveScanAction.mjs";
import { ResolveSubjectNext } from "../application/usecases/ResolveSubjectNext.mjs";
import { GetMakeupWork } from "../application/usecases/GetMakeupWork.mjs";
import { ClaimMakeupLesson } from "../application/usecases/ClaimMakeupLesson.mjs";
import { PrintMakeupAgenda } from "../application/usecases/PrintMakeupAgenda.mjs";
import { ResolveAccessCode } from "../application/usecases/ResolveAccessCode.mjs";
import { createTokenBucket } from '#system/utils/tokenBucket.mjs';
import { HmacSchoolMountReceiptIssuer } from '../adapters/actions/HmacSchoolMountReceiptIssuer.mjs';
import { AcknowledgeSelfServiceMount } from '../application/usecases/AcknowledgeSelfServiceMount.mjs';
import { RunSelfServiceAction } from "../application/usecases/RunSelfServiceAction.mjs";
import { IssueSubjectNext } from "../application/usecases/IssueSubjectNext.mjs";
import { RecordLessonCompanionProgress } from "../application/usecases/RecordLessonCompanionProgress.mjs";
import { GetCompanionFinishCode } from "../application/usecases/GetCompanionFinishCode.mjs";
import { ReadPrinterHealth } from "../application/usecases/ReadPrinterHealth.mjs";
import { LessonCompanionHandlers, ReadalongLessonCompanionHandler } from "../application/companions/LessonCompanionHandlers.mjs";
import { ResolveReviewItem } from "../application/usecases/ResolveReviewItem.mjs";
import { SetAssignments } from "../application/usecases/SetAssignments.mjs";
import { MarkSessionAbandoned } from "../application/usecases/MarkSessionAbandoned.mjs";
import { SweepAnswerSheets } from "../application/usecases/SweepAnswerSheets.mjs";
import { ReplaceLostAnswerSheet } from "../application/usecases/ReplaceLostAnswerSheet.mjs";
import { CreateLostAnswerSheetTicket } from "../application/usecases/CreateLostAnswerSheetTicket.mjs";
import { EnrollLearner } from "../application/usecases/EnrollLearner.mjs";
import { UnenrollLearner } from "../application/usecases/UnenrollLearner.mjs";
import { STORY_TIME_PROGRAM_ID } from "../domain/storyTime.mjs";
import { BOOK_LOG_PROGRAM_ID } from "../domain/bookLog.mjs";
import { studyDayForInstant } from "../domain/studyDay.mjs";
import { validateFitnessActivityDescriptor } from "../domain/fitnessCourse.mjs";
import { isSchoolToken } from "../domain/sessions/tokens.mjs";
import { createSchoolLifecycleRouter } from "../api/schoolLifecycle.mjs";
import { SchoolLifecycleAgendaResource } from "../application/services/SchoolLifecycleAgendaResource.mjs";
import { SchoolLifecycleReadService } from "../application/services/SchoolLifecycleReadService.mjs";
import { SchoolLifecycleSyllabusService } from "../application/services/SchoolLifecycleSyllabusService.mjs";
import { EarningsQuoteClient } from "../application/services/EarningsQuoteClient.mjs";
import { VirtualSchoolDeviceConsole } from "../application/services/VirtualSchoolDeviceConsole.mjs";
import { createSchoolVirtualDevicesRouter } from "../api/schoolVirtualDevices.mjs";
import { createSchoolSelfServiceRouter } from "../api/school.selfservice.mjs";
import { IssueDirectLaunch } from "../application/usecases/IssueDirectLaunch.mjs";
import { IssueSubjectCode } from "../application/usecases/IssueSubjectCode.mjs";
import { validateSchedule } from "../domain/schoolCalendar.mjs";
import { LiveHouseholdCalendar } from "../application/LiveHouseholdCalendar.mjs";
import { SchoolDayReadIndex } from "../application/SchoolDayReadIndex.mjs";
import { createAsyncReadStageTimer } from "../adapters/observability/AsyncReadStageTimer.mjs";
import { checkDayOffCalendar, readDayOffPolicy } from "../domain/dayOffPolicy.mjs";
import { readMakeupPolicy } from "../domain/makeup.mjs";
import { YamlTermVerdictCache } from "../adapters/persistence/YamlTermVerdictCache.mjs";
import { TermVerdictService } from "../application/TermVerdictService.mjs";
import { GetLearnerTerm } from "../application/usecases/GetLearnerTerm.mjs";
import { RebuildLearnerTerm } from "../application/usecases/RebuildLearnerTerm.mjs";
import { studentDisplayName } from "./studentNames.mjs";
import { vendorFontDirFor, setDefaultVendorFontDir } from "../rendering/documents/vendorFonts.mjs";
import { remediationHoldAfterStudyDays, remediationMaxRounds } from "../domain/sessions/remediationLineage.mjs";

/** Backstop for the term grid's today/yesterday rows; invalidation is the real freshness. */
const TERM_LIVE_ROW_FRESH_MS = 15 * 60_000;

/**
 * Tokens are printed and carried around a house; a predictable stream would let
 * one child's ticket be guessed from another's. `crypto.randomUUID` is seeded
 * from the platform CSPRNG, so this draw is too — and it stays an injected
 * function, which is what keeps the domain pure and the tests deterministic.
 */
function cryptoRng(crypto) {
  return () => {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] / 2 ** 32;
  };
}

/**
 * @param {object} deps
 * @param {object} deps.configService
 * @param {string|null} [deps.householdId]
 * @param {object} deps.schoolService - the existing grading engine + bank reader
 * @param {object} [deps.economyService] - also the source of the agenda's
 *   economy line: `peekBalance(userId).silver`, the unspent silver in the
 *   bank, read without writing (`agendaEconomy.mjs`). Read through duck typing
 *   only; School imports no economy code.
 * @param {(() => string)|null} [deps.economyMode] - the economy catalog's mode,
 *   read per print: the agenda's economy line prints only while it is `live`.
 * @param {object} [deps.userService]
 * @param {object} [deps.languageStudyService] - the sentence-ladder program (Task 8/12).
 *   Present means the `language` program is a live launcher, reachable from a
 *   `subject_next` ticket the same as any curriculum unit; absent means the
 *   `launchers` map stays empty and no program entry can ever resolve.
 * @param {object} [deps.eventBus]
 * @param {object} [deps.thermalPrinterRegistry] - the house receipt-printer registry
 * @param {object} [deps.playbackAdapter] - an already-built playback target.
 *   Normally absent: with `wakeScreen` and at least one configured
 *   `media.targets` entry this module builds the real `ScreenPlaybackAdapter`
 *   itself (§8). Passing one overrides that — the seam a test or a future
 *   headset target uses to substitute its own.
 * @param {(a: {target: string, location: string}) => Promise<{ok: boolean}>} [deps.wakeScreen]
 *   - power a room's display on and bring the kiosk forward, and nothing else.
 *   The SAME closure the reading path is wired with (`app.mjs`), deliberately:
 *   it is NOT `WakeAndLoadService`, because that ends in a content load and a
 *   content load reloads the page, dropping the WebSocket the lesson is about
 *   to be announced on. School does not wake screens itself; it hands this to
 *   `ScreenPlaybackAdapter`. Absent means no real playback target, and the
 *   media leg degrades as it always has.
 * @param {object} [deps.donow] - the REAL, household-level `DoNowService`
 *   (Task 13's own `5_composition/modules/donow.mjs`, constructed in
 *   `app.mjs` AFTER the seams every surface needs — `wakeAndLoadService`,
 *   home-automation adapters, the playback-hub container). School is one
 *   CONSUMER of it, like any other caller — this file builds no DoNowService
 *   of its own. Absent (a test harness, or app.mjs's own donow wiring
 *   failing) degrades every `launch:`/`program:` path to "Ask a grown-up to
 *   set this up." rather than throwing (ResolveScanAction/SurfaceProgramLauncher's
 *   own optional-degrading design).
 * @param {Map<string, object>} [deps.donowSurfaces] - the SAME surface-id ->
 *   adapter Map `donow` dispatches through, so curriculum `launch:` blocks
 *   validate against the real registered adapters (`CurriculumAccess`'s
 *   `surfaceValidators`) rather than a separately-derived one that could drift.
 * @param {object} [deps.donowDatastore] - `donow`'s own `YamlDoNowDatastore`
 *   (`listDispatches({dayStamp})`) — `SurfaceProgramLauncher.status()`'s
 *   evidence source, shared rather than a second store pointed at the same files.
 * @param {() => Date} [deps.clock] - the ONE clock the whole lifecycle reads.
 *   Grace windows, token expiry and the UTC day boundary of a payout are all
 *   decided from it, so nothing downstream calls `Date.now()` and a test states
 *   the time rather than waiting for it. Defaults to the wall clock.
 * @param {() => number} [deps.rng] - draws in [0,1) for token minting and the
 *   printed-activity page pick. Defaults to the platform CSPRNG; a caller
 *   passes a seeded one only to make a run reproducible.
 * @param {Map<string, object>} [deps.worksheetPlatforms] - platform id →
 *   `IWorksheetPlatform` (e.g. `beeloo`), the printed-activity program's page
 *   source. Empty: the program still registers and its ticket answers
 *   "Worksheets are unavailable", and a worksheet scan still credits a page
 *   already issued.
 * @param {object} [deps.logger]
 * @param {object} [deps.tokenRegistry] shared School token registry
 * @param {object} [deps.schoolCalcActionResolver] device-bound lesson-action resolver
 * @param {object} [deps.schoolCalcStudies] Adaptive Study issuance service
 * @returns {Promise<{
 *   wired: boolean, reason: string|null,
 *   handlesCode: (code: string) => boolean,
 *   handleScan: ((args: {code: string, device?: string}) => Promise<object>)|null,
 *   handleWorksheetScan: ((args: {platform: string, externalId: string, device?: string|null})
 *     => Promise<{status: string, ok: boolean, message: string, printed: boolean}>)|null,
 *   reporter: object|null, router: object|null, devicesRouter: object|null,
 *   useCases: object, stores: object, devices: object, renderers: object,
 * }>}
 */
export async function createSchoolLifecycle({
  authorizeKioskAction = null, mountReceiptKey = null,
  configService, householdId = null, schoolService,
  attemptDatastore = null,
  economyService = null, economyMode = null, userService = null, eventBus = null, realtime = null,
  thermalPrinterRegistry = null, playbackAdapter = null, wakeScreen = null,
  startReadingSession = null,
  // The household's story books, `() => [{contentId, title}] | null` — what a
  // refused story-time book suggests instead. Null: the learner's history.
  storyCorpus = null,
  // Worksheet platforms for the printed-activity program, `Map<id, IWorksheetPlatform>`.
  worksheetPlatforms = new Map(),
  languageStudyService = null,
  studyGrants = null,
  languageReelService = null,
  languageReelGrants = null,
  launchPreviewTokens = null,
  // Late-bound getter for the economy earnings preview (composed after School).
  getEarningsPreview = () => null,
  // Piano's `GetPlayableUnits` use case, injected so the piano-course program
  // reads the SAME course/progress/lock projection the kiosk itself renders.
  // Null in a composition without Piano: the program simply never registers.
  pianoPlayableUnits = null,
  // Durable alternate evidence for configured School PianoChallenges. It is
  // injected from Piano's application layer; School only consumes its port.
  schoolPianoChallengeCompletionService = null,
  fitnessPlayableService = null,
  fitnessSchoolCourseService = null,
  learningEvidenceRepository = null,
  learnerDirectory = null,
  // `SchoolGradingHookAdapter` bound to `piano_lesson_hook`; null with no HA.
  pianoLessonHook = null,
  flashcardStudyService = null,
  cardLadderStudyService = null,
  rubiksCubeService = null,
  rubiksCubeGrants = null,
  // The reading shelf. `bookGrants` signs the panel's launch target; the
  // Books domain's resolver and repository come from `booksApi.mjs`. Null for
  // any of them degrades: the launcher still registers (an enrollment with no
  // obligation is complete on its own), only the shelf use cases are skipped.
  bookGrants = null, debriefGrants = null, gratitudeGrants = null, resolveBook = null, bookRepository = null, bookCoverUrlFor = null,
  donow = null, donowSurfaces = null, donowDatastore = null,
  tokenRegistry = null, schoolCalcActionResolver = null, schoolCalcStudies = null,
  // Kiosk unsupervised-input friction tracker (kiosk-friction-detection Task
  // 3/4): a rejected access code is the panel's own first signal source. Null
  // in a composition without it — `ResolveAccessCode` degrades exactly like
  // it does with no `attemptLimiter`: rejections are simply not counted.
  kioskFrictionTracker = null,
  // A THUNK returning every `learner_action` the household's trigger sources
  // declare (or `null` when they could not be read). A function, not a value,
  // because this module is composed before the trigger API that owns the
  // parsed sources — see `PlanProjection#resolveDeclaredEntryActions`. Omitted
  // means the reachability question is not asked at all, which is the
  // behaviour every composition had before 2026-08-26.
  declaredEntryActions = undefined,
  // The household's academic periods (`YamlAcademicPeriodStore`, composed in
  // app.mjs). The term grid's term IS one of these; null leaves the term
  // read model unwired rather than inventing a calendar of its own.
  academicPeriods = null,
  // `({learnerId, unit}) => Promise<{silver?, gems?}|null>` — the reward label
  // for "print my next sheet" (`GET .../next`). Owned by the economy, injected
  // so School never imports it. Null shows no reward; a throw is swallowed.
  rewardFor = null,
  clock = () => new Date(), rng = null, logger = console,
} = {}) {
  const schoolRealtime = realtime ?? (eventBus ? new EventBusSchoolRealtimeAdapter({ eventBus }) : null);
  cardLadderStudyService?.configureRealtime?.(schoolRealtime);
  const realtimeSubscriptionsAvailable = realtime != null || typeof eventBus?.subscribe === 'function';
  const cfg = configService.getHouseholdAppConfig?.(householdId, 'school') || {};
  const lifecycleCfg = cfg.lifecycle || {};
  // Failure policy: how many fresh sheets a child may be handed for one unit,
  // and how many school days a failure may sit unretried, before it becomes a
  // teacher hold. Read once, here; every surface that decides (planner, scan,
  // panel, receipt, teacher dashboard) gets these values.
  const remediationRounds = remediationMaxRounds(lifecycleCfg.remediation?.maxRounds ?? 2);
  const remediationHoldAfter = remediationHoldAfterStudyDays(lifecycleCfg.remediation?.holdAfterStudyDays ?? 3);
  const dataDir = configService.getDataDir();

  const inert = (reason) => {
    logger.info?.('school.lifecycle.unwired', { reason });
    return {
      wired: false, reason, handlesCode: () => false, handleScan: null, handleWorksheetScan: null,
      reporter: null, router: null, devicesRouter: null, selfServiceRouter: null,
      useCases: {}, stores: {}, devices: {}, renderers: {}, launchers: new Map(),
      donowSchoolBridge: null, coinsChangedRelay: null, grownUps: null, teacherGate: null, passOverrides: null,
    };
  };

  if (lifecycleCfg.enabled !== true) return inert('lifecycle.enabled is not true in school.yml');

  // --- hardware --------------------------------------------------------------
  const useVirtual = (cfg.virtualDevices ?? lifecycleCfg.virtualDevices) === true;
  const captureRoot = configService.getHouseholdPath('school/artifacts/captures');

  // --- rendering (the one dependency the application layer cannot import) ----
  // Korean print documents need <media>/vendor/fonts. Say once, at composition, when
  // there is no media dir to find them in (the render would otherwise fail much later).
  const mediaDir = configService.getMediaDir?.();
  if (!mediaDir) {
    logger.warn?.('school.lifecycle.no-media-dir', { hint: 'vendor fonts unavailable; Korean documents will not render. Set the media dir and run `npm run install:assets`.' });
  }
  let documentRenderer = null;
  let printDocumentRendering = null;
  let receiptRenderer = null;
  let schoolAssetResolver = null;
  try {
    const { createDocumentPdfRenderer } = await import("../rendering/documents/DocumentPdfRenderer.mjs");
    // Noto Sans KR is installed under <media>/vendor/fonts (npm run install:assets),
    // the same media dir the /vendor route serves. Set as the process default too:
    // measurement and report renderers reach the same fonts without each being wired.
    const vendorFontDir = vendorFontDirFor(mediaDir);
    // Process-global, and safe: one media dir per process (same value every call).
    setDefaultVendorFontDir(vendorFontDir);
    const { createSchoolAssetResolver } = await import("../adapters/documents/FilesystemSchoolAssetResolver.mjs");
    const { createPrintDocumentRendering } = await import("../rendering/documents/PrintDocumentRendering.mjs");
    const resolveAsset = createSchoolAssetResolver({
      rootDir: cfg.assets?.dir || path.join(dataDir, 'content', 'assets'),
      logger,
    });
    schoolAssetResolver = resolveAsset;
    printDocumentRendering = createPrintDocumentRendering({ resolveAsset });
    // Already the `IDocumentRenderer` shape: `render(document, opts)` →
    // `{pdf, pageCount, formMap}`. No adaptation needed, and none invented.
    documentRenderer = new DocumentRendererAdapter({
      renderer: createDocumentPdfRenderer({
        resolveAsset,
        vendorFontDir,
      }),
    });
  } catch (err) {
    // No renderer, no console. Mounting routes that would fail at the moment a
    // child scans a card is worse than not mounting them.
    return inert(`document renderer unavailable: ${err.message}`);
  }

  try {
    // The text/barcode receipt renderer. It no longer reaches paper directly
    // for the three receipts this console prints (see `receiptPrintRenderer`
    // below) — it now backs the raster path, as the source of the operator
    // transcript and as the fallback when rasterizing fails.
    //
    // THIS USED TO BE THE PRIMARY PATH, on the reasoning that the canvas
    // renderer's receipt drew an empty square where the code belonged. That
    // was true when the symbology was Code128 and false the moment
    // `DocumentReceiptRenderer` grew a real QR encoder (`scanCodes:'qr'`,
    // which the raster path below always requests): the canvas has drawn a
    // genuinely scannable code for a while, and printing plain text items
    // instead was solving a problem that no longer existed while leaving the
    // designed receipt layout — the one the print-design system exists to
    // produce — permanently unreached. The one part of that old reasoning
    // that was never stale is that an ESC/POS `{type:'image'}` item carries
    // no decodable text of its own, so a pure raster job leaves the printer's
    // operator transcript empty. That is solved below by running THIS
    // renderer alongside the raster one (never printed) purely to harvest its
    // words as `transcript`/`codes` — see `DocumentReceiptRasterRenderer.mjs`
    // for the full accounting.
    const { createDocumentEscPosRenderer } = await import("../../../../../__capabilities/printing/server/esc-pos.mjs");
    // QR, not Code128: the school console's tickets are minted and re-derived
    // through this one renderer, and a QR is what a phone-shaped scanner in a
    // household reads back reliably at receipt-tape width.
    receiptRenderer = createDocumentEscPosRenderer({ symbology: 'QR' });
  } catch (err) {
    // A missing receipt renderer is survivable: worksheets still print, and
    // `ReceiptPrinting` reports every receipt as unprinted rather than lying.
    logger.warn?.('school.lifecycle.no-receipt-renderer', { error: err.message });
  }

  // The designed receipt: `DocumentReceiptRenderer`'s canvas, rasterized to
  // the ESC/POS image job `receipts` (below) actually prints — the SAME
  // renderer the `.../agenda/preview` route uses, so a parent previewing an
  // agenda and a child holding the printed one see the identical layout.
  // Built here, ABOVE `receipts`'s construction, because `ReceiptPrinting`
  // takes its renderer at construction time: this was a real ordering bug,
  // not a style preference — `receiptPngRenderer` used to exist only after
  // `receipts` did, which made wiring it in structurally impossible without
  // moving this block. Optional like `receiptRenderer` above: a missing
  // `qrcode`/`canvas`/`resvg` dependency degrades the receipt/preview surface,
  // not the whole console.
  let receiptPngRenderer = null;
  try {
    const { createDocumentReceiptRenderer } = await import("../rendering/documents/DocumentReceiptRenderer.mjs");
    receiptPngRenderer = createDocumentReceiptRenderer({
      scanCodes: 'qr',
      vendorFontDir: vendorFontDirFor(mediaDir),
      resolveSubjectIcon: schoolAssetResolver,
    });
  } catch (err) {
    logger.warn?.('school.lifecycle.no-receipt-png-renderer', { error: err.message });
  }

  // `ReceiptPrinting`'s actual renderer: the raster receipt when it can be
  // built, wrapping `receiptRenderer` for its transcript/fallback duties (see
  // `DocumentReceiptRasterRenderer.mjs`); otherwise `receiptRenderer` alone,
  // the same text-only behaviour this console shipped with before this PNG
  // wiring existed. `null` only when BOTH renderer imports failed, which
  // leaves `receipts.wired` false and every receipt reporting `not_wired`
  // rather than throwing (`ReceiptPrinting`'s own contract).
  let receiptPrintRenderer = receiptRenderer;
  if (receiptPngRenderer) {
    const { createDocumentReceiptRasterRenderer } = await import("../adapters/documents/DocumentReceiptRasterAdapter.mjs");
    receiptPrintRenderer = createDocumentReceiptRasterRenderer({
      canvasRenderer: receiptPngRenderer,
      escPosRenderer: receiptRenderer,
      logger,
    });
  }
  if (receiptPrintRenderer) {
    receiptPrintRenderer = new ReceiptRendererAdapter({ renderer: receiptPrintRenderer });
  }

  const devices = {};
  let laserPrinter = null;
  let receiptPrinter = null;
  let playback = null;

  if (useVirtual) {
    const [
      { VirtualLaserPrinterAdapter }, { VirtualThermalPrinterAdapter },
      { VirtualScannerAdapter }, { VirtualPlaybackAdapter }, { VirtualOmrReader },
    ] = await Promise.all([
      import('#adapters/hardware/laser-printer/VirtualLaserPrinterAdapter.mjs'),
      import('#adapters/hardware/thermal-printer/VirtualThermalPrinterAdapter.mjs'),
      import('#adapters/hardware/scanner/VirtualScannerAdapter.mjs'),
      import('#adapters/hardware/playback/VirtualPlaybackAdapter.mjs'),
      import('#adapters/hardware/omr/VirtualOmrReader.mjs'),
    ]);
    devices.laserPrinter = new VirtualLaserPrinterAdapter({
      captureDir: path.join(captureRoot, 'laser'), logger,
      // Same two knobs, same defaults as the real adapter below — a
      // `duplex: false` deployment must be reproducible against the double,
      // or the captures tell a story the paper would not.
      duplex: cfg.printing?.duplex ?? true,
      binding: cfg.printing?.binding || 'LONGEDGE',
    });
    devices.thermalPrinter = new VirtualThermalPrinterAdapter(
      { captureDir: path.join(captureRoot, 'thermal') }, { logger },
    );
    if (eventBus) {
      devices.scanner = new VirtualScannerAdapter({ eventBus, logger });
      devices.playback = new VirtualPlaybackAdapter({
        eventBus, targets: (lifecycleCfg.media?.targets || []).map((t) => t.id).filter(Boolean), logger,
      });
    }
    devices.omrReader = new VirtualOmrReader({ eventBus, logger });
    laserPrinter = devices.laserPrinter;
    receiptPrinter = devices.thermalPrinter;
    playback = devices.playback;
    logger.warn?.('school.lifecycle.virtual-devices', { captureRoot, devices: Object.keys(devices) });
  } else {
    const { LaserPrinterAdapter } = await import('#adapters/hardware/laser-printer/LaserPrinterAdapter.mjs');
    const printerHost = cfg.printing?.host || configService.getDeviceConfig?.('kitchen-printer')?.host || null;
    if (!printerHost) return inert('no laser printer host configured (school.yml printing.host)');
    laserPrinter = new LaserPrinterAdapter({
      host: printerHost,
      port: cfg.printing?.port || 631,
      path: cfg.printing?.path || '/ipp/print',
      // Resolved IDENTICALLY to app.mjs's PrintService adapter (the other
      // construction site). This is the adapter `IssueDocument` and
      // `ReplaceLostAnswerSheet` print through — i.e. every tracked worksheet
      // and quiz — so a `printing.duplex: false` that reached only the other
      // site would leave the paper path an operator actually cares about
      // untouched, with nothing logged to say so.
      duplex: cfg.printing?.duplex ?? true,
      binding: cfg.printing?.binding || 'LONGEDGE',
      logger,
    });
    // The thermal registry is built elsewhere in the composition root, so the
    // lifecycle asks it for whichever printer `school.yml` names rather than
    // standing up a second adapter against the same host. With no receipt
    // printer the console still runs: worksheets print, and every receipt
    // reports itself unprinted instead of pretending.
    const receiptLocation = lifecycleCfg.receiptPrinter ?? null;
    if (thermalPrinterRegistry) {
      try {
        receiptPrinter = thermalPrinterRegistry.resolve(receiptLocation ?? undefined);
      } catch (err) {
        logger.warn?.('school.lifecycle.no-receipt-printer', { location: receiptLocation, error: err.message });
      }
    }
    // Real playback dispatch (§8). An explicitly injected `playbackAdapter`
    // always wins — that is the seam a future headset target substitutes
    // through. Otherwise, if the house can wake a screen and school.yml names
    // any media target, build the real screen adapter here: it is the ONE
    // place that holds both the configured targets and the bus the screens
    // listen on. Still injected rather than read from YAML in the sense that
    // matters — `wakeScreen` is a function and comes from the composition
    // root; a `playbackAdapter:` key in school.yml could only ever have been
    // dead text.
    playback = playbackAdapter;
    if (!playback) {
      const configuredTargets = lifecycleCfg.media?.targets || [];
      if (!eventBus || typeof wakeScreen !== 'function' || !configuredTargets.length) {
        // Named, not silent: "the media action prints but nothing plays" is
        // otherwise a mystery with three possible causes.
        logger.info?.('school.lifecycle.no-playback-target', {
          hasEventBus: Boolean(eventBus),
          hasWakeScreen: typeof wakeScreen === 'function',
          targets: configuredTargets.length,
        });
      } else {
        const { ScreenPlaybackAdapter } = await import('#adapters/hardware/playback/ScreenPlaybackAdapter.mjs');
        playback = new ScreenPlaybackAdapter({
          eventBus,
          wakeScreen,
          // The whole `media.targets` list, not a screens-only subset: a target
          // missing its `location:` then refuses BY NAME ("add `location:` to
          // its media.targets entry") instead of reporting itself unknown.
          screens: configuredTargets,
          logger,
        });
        // Parked on `devices` for observability and for the wiring test. Safe:
        // `devices` only ever feeds `createSchoolVirtualDevicesRouter`, which
        // is built on the `useVirtual` branch alone — the mutually exclusive
        // one — so a real adapter here can never be driven from a browser.
        devices.playback = playback;
        logger.info?.('school.lifecycle.screen-playback', {
          targets: playback.targets().map((t) => t.id),
        });
      }
    }
  }

  // --- persistence -----------------------------------------------------------
  // One read stage timer for every cold School read (see readStages.mjs). Made
  // before the stores: the session store shares one household scan across the
  // listings of a single cold read scope (see YamlWorkSessionDatastore).
  const readStages = createAsyncReadStageTimer({ logger });
  const baseCatalog = new YamlCurriculumDatastore({ configService });
  const stores = {
    catalog: new FitnessCourseCurriculumCatalog({
      baseCatalog, sourceProvider: fitnessPlayableService,
      projectionStore: new YamlFitnessCourseProjectionStore({ configService, logger }),
      logger,
    }),
    sessions: new YamlWorkSessionDatastore({ configService, logger, readScope: readStages }),
    tokens: tokenRegistry ?? new YamlTokenRegistry({ configService, logger }),
    assignments: new YamlAssignmentStore({ configService, logger }),
    formMaps: new YamlFormMapStore({ configService }),
    reviewQueue: new YamlReviewQueue({ configService, logger }),
    // Slice G (2026-08-22-omr-grading-integrity): per-learner "last agenda
    // printed" record, so a repeat card tap inside `agenda.cooldownMinutes`
    // does not put a second identical slip in the tray.
    agendaCooldown: new YamlAgendaCooldownStore({ configService, logger }),
    // Story-time evidence: durable `records/`, sharded by the household's own
    // study day so the launcher's "how many today" is one file read.
    readingLog: new YamlReadingLogStore({ configService, logger }),
    debriefs: new YamlDebriefStore({ configService, logger }),
    gratitudes: new YamlGratitudeStore({ configService, logger }),
    // Book-log evidence: the learner-sharded reading shelf (`records/`), one
    // file per learner, read by the launcher for "how much today/this week".
    // The household's study-day rule, so a v1 shelf file read through this
    // store maps its instants to the SAME days the launcher measures with.
    bookLog: new YamlBookLogStore({
      configService,
      logger,
      clock,
      dayOf: (iso) => studyDayForInstant(Date.parse(iso), { timezone: configService.getTimezone?.() || null }),
    }),
    teacherActionReceipts: new YamlTeacherActionReceiptStore({ configService }),
    // Printed-activity issuances: which page went to which child, open until a
    // grown-up scans its QR. The launcher and the scan use case share it.
    printedActivities: new YamlPrintedActivityStore({ configService, logger, clock }),
  };
  // Long-expired token files are dead weight (a pruned scan resolves to the
  // "unknown ticket" slip, which is what week-old paper deserves). Swept at
  // boot and after mints; fire-and-forget so a slow disk never delays boot.
  stores.tokens.prune().catch((error) => {
    logger.warn?.('school.tokens.prune-failed', { error: error?.message });
  });

  // --- program launchers (Task 8/12/13) ---------------------------------------
  // The same IANA zone `SentenceLadderService` reads its 4am study-day boundary
  // against (`app.mjs`) — one source, so the agenda's "done today" and the
  // program's own idea of "today" can never drift apart.
  const timezone = configService.getTimezone?.() || null;
  // The lifecycle's one source of randomness (token minting, the printed-
  // activity page pick). Drawn up here because a launcher needs it at
  // registration.
  const draw = rng ?? cryptoRng(globalThis.crypto);
  // `school.yml → calendar`: the house's own days off, in the same shape a
  // course's `schedule` takes (`except` / `also`; `daysOfWeek` permitted but
  // absent — weekends are ordinary days). Applied INSIDE `planDailyAgenda`, so
  // the printed agenda and the term grid can never disagree about a vacation.
  // Fails open with a warn, like every schedule: a typo must not excuse a term.
  // Validated once, here, because the debrief launcher needs it at registration
  // and the agenda/grid read it further down.
  const { errors: calendarErrors, schedule: householdSchedule } = validateSchedule(cfg.calendar);
  if (calendarErrors.length) logger.warn?.('school.calendar.invalid', { errors: calendarErrors });
  // `school.yml → dayOffTiers`: what a stay-home / enrichment / major-holiday
  // day still asks for. A bad block falls back to the domain defaults (never
  // to "keep everything") and says so.
  const { errors: dayOffPolicyErrors, policy: dayOffPolicy } = readDayOffPolicy(cfg.dayOffTiers);
  if (dayOffPolicyErrors.length) logger.warn?.('school.day-off-policy.invalid', { errors: dayOffPolicyErrors });
  // `school.yml → makeup` (`domain/makeup.mjs`): missed work made up later in
  // the same week, through the deadline weekday, credits the missed day. A bad
  // block turns makeup off and says so. Boot-cached like the rest of the file.
  const { errors: makeupErrors, policy: makeupPolicy } = readMakeupPolicy(cfg.makeup);
  if (makeupErrors.length) logger.warn?.('school.makeup-policy.invalid', { errors: makeupErrors });
  const { untiered: untieredBreaks } = checkDayOffCalendar({ schedule: householdSchedule });
  if (untieredBreaks.length) logger.warn?.('school.calendar.untiered', { labels: untieredBreaks });
  // The two as ONE swappable value: every consumer below takes the getters and
  // reads per call, so the teacher console's calendar save (SetHouseholdCalendar)
  // is live at once instead of after a restart.
  const liveCalendar = new LiveHouseholdCalendar({ schedule: householdSchedule, policy: dayOffPolicy });
  // `donow` is INJECTED now (Task 13) — the real, household-level DoNowService
  // built once in `app.mjs`'s own `5_composition/modules/donow.mjs`, after the
  // seams every surface needs exist. This file used to stand up a minimal,
  // portal-only stopgap service (Task 12) so `SentenceLadderProgramLauncher` and the
  // bank hand-off had SOMETHING occupancy-aware to call before the real
  // registry existed — that stopgap is gone; a missing `donow` here now means
  // exactly what it means everywhere else in this file: every launch/program
  // path degrades to "Ask a grown-up to set this up." rather than throwing.
  //
  // Present only when the caller wired a language-study service: no service,
  // no launcher, and a program-typed unit degrades to "not answering" rather
  // than throwing (CurriculumAccess/ResolveSubjectNext's own try/catch).
  const launchers = new Map();
  if (languageStudyService) {
    const sentenceLadder = new SentenceLadderProgramLauncher({
      languageStudyService, donow, studyGrants, logger,
    });
    launchers.set('sentence-ladder', sentenceLadder);
    launchers.set('language', sentenceLadder); // persisted assignment compatibility
  }
  if (languageReelService && languageReelGrants) {
    launchers.set('language-reels', new LanguageReelsProgramLauncher({
      service: languageReelService, grants: languageReelGrants, donow,
    }));
  }
  if (flashcardStudyService) {
    launchers.set('flashcards', new FlashcardProgramLauncher({
      studyService: flashcardStudyService, assignments: stores.assignments, donow,
      cardLadder: cardLadderStudyService,
    }));
  }
  // The learner door `/school/go/<learner>/card-ladder[/<package>]` (word
  // ladder spec §8 Door): resolves the learner's CURRENT card-ladder
  // enrollment and mints the ordinary flashcards target — no new authority.
  if (cardLadderStudyService) {
    launchers.set('card-ladder', new CardLadderDoorLauncher({
      assignments: stores.assignments,
      packageOf: (deckId) => cardLadderStudyService.packageOf(deckId),
    }));
  }
  // RUBIKS_CUBE_COURSE_ID is null when course.yml hasn't been authored yet
  // (courseCatalog.mjs degrades rather than throwing at import) — the
  // service and grants are still constructed unconditionally upstream
  // (app.mjs), so this guard is the actual point where "no course" turns
  // into "no launcher" instead of a registered program that fails on use.
  if (rubiksCubeService && rubiksCubeGrants && RUBIKS_CUBE_COURSE_ID) {
    launchers.set('rubiks-cube', new RubiksCubeProgramLauncher({ service: rubiksCubeService, grants: rubiksCubeGrants, donow }));
  }
  // Parent day-bypass ledger. Constructed BEFORE the launcher because the
  // launcher consumes it: a bypass has to settle `status()` itself, which is
  // what makes the kiosk gate, the agenda card and the completion ceremony
  // agree about an excused day without any of them knowing the others exist.
  const { YamlProgramDayBypassStore } = await import("../adapters/persistence/YamlProgramDayBypassStore.mjs");
  const programDayBypassStore = new YamlProgramDayBypassStore({ configService });

  // Registered BEFORE the `school.yml` `programs:` loop below, so a config
  // entry that reuses this id trips that loop's collision check rather than
  // silently replacing an evidence-backed launcher with an honour-system one.
  let pianoCourseLauncher = null;
  if (pianoPlayableUnits) {
    pianoCourseLauncher = new PianoCourseProgramLauncher({
      getPlayableUnits: pianoPlayableUnits, donow, dayBypasses: programDayBypassStore,
      challengeCompletion: schoolPianoChallengeCompletionService, timezone, clock, logger,
      // The enrollment's explicit follow-on courses. Read per call — the
      // assignment store re-reads the plan file every time — so adding `then:`
      // to a learner's plan takes effect on the next status read, no restart.
      courseSequence: async ({ learnerId, courseId }) => {
        const assignment = await stores.assignments.get(learnerId);
        const row = (assignment?.programs ?? []).find((program) => program?.programId === 'piano-course'
          && (program.courseId ?? program.corpusId) === courseId);
        return Array.isArray(row?.then) ? row.then : [];
      },
    });
    launchers.set(pianoCourseLauncher.id, pianoCourseLauncher);
  } else {
    logger.warn?.('school.lifecycle.piano-course-unwired', { reason: 'no pianoPlayableUnits' });
  }

  // The piano kiosk's menu gate — "does this learner owe a lesson right now?".
  // Null without a launcher, which makes the lifecycle router skip the route
  // and the kiosk hook fail open to the ordinary menu.
  // `realtime` is what keeps its per-learner memo honest; `.start()` happens
  // below, with the other subscriptions, so a bus that cannot subscribe never
  // reaches it (see `realtimeSubscriptionsAvailable`).
  const { GetPianoLessonGate } = await import("../application/usecases/GetPianoLessonGate.mjs");
  const getPianoLessonGate = pianoCourseLauncher
    ? new GetPianoLessonGate({
      assignments: stores.assignments, launcher: pianoCourseLauncher,
      realtime: schoolRealtime, clock, logger,
    })
    : null;

  // Story time — a daily obligation with no course behind it. Unconditional:
  // its only dependencies are a YAML store and the assignments store, both of
  // which always exist, so unlike the service-backed launchers above there is
  // no degraded composition in which this should silently vanish. Registered
  // before the `school.yml` `programs:` loop for the same reason piano-course
  // is: a config entry reusing the id must trip that loop's collision check.
  launchers.set(STORY_TIME_PROGRAM_ID, new StoryTimeProgramLauncher({
    readingLog: stores.readingLog, assignments: stores.assignments, timezone, clock, logger, startReadingSession, storyCorpus,
  }));

  // Printed activities — a page from a worksheet platform, done on paper,
  // counted by a grown-up's scan of the page's own QR. Registered before the
  // `programs:` loop so a config entry reusing the id trips the collision check.
  // The reprint cooldown reads the same `printing.printCooldownMinutes` that
  // debounces a re-scanned session ticket in IssueDocument: the launcher prints
  // with `printPdf` directly, so this is the only brake on a repeated ticket.
  const printedActivityCooldownMinutes = cfg.printing?.printCooldownMinutes;
  launchers.set(PRINTED_ACTIVITY_PROGRAM_ID, new PrintedActivityProgramLauncher({ realtime: schoolRealtime,
    assignments: stores.assignments, store: stores.printedActivities, platforms: worksheetPlatforms,
    printer: laserPrinter, timezone, clock, rng: draw, logger,
    ...(printedActivityCooldownMinutes == null ? {} : { reprintCooldownMs: printedActivityCooldownMinutes * 60_000 }),
  }));

  // The reading shelf. Unconditional like story-time: an enrollment with no
  // obligation is complete on its own, so no service has to exist first.
  // `grants` may be null in a degraded boot; the launcher then refuses to
  // issue a target and /act answers "Ask a grown-up", which is honest.
  // `bookRepository` is for the PRINTED CARD only (`featuredBook`), never for
  // `status()` — it is what turns an ISBN into a title, and it may be null
  // here, in which case the agenda still prints a reading card without one.
  const bookLogLauncher = new BookLogProgramLauncher({
    bookLog: stores.bookLog, assignments: stores.assignments, timezone, clock, logger, grants: bookGrants,
    bookRepository,
  });
  launchers.set(BOOK_LOG_PROGRAM_ID, bookLogLauncher);

  const debriefLauncher = new SchoolDebriefProgramLauncher({
    debriefs: stores.debriefs, assignments: stores.assignments, grants: debriefGrants,
    householdSchedule: liveCalendar.schedule, dayOffPolicy: liveCalendar.policy, timezone, clock, logger, donow,
  });
  launchers.set(SCHOOL_DEBRIEF_PROGRAM_ID, debriefLauncher);
  const gratitudeLauncher = new GratitudeProgramLauncher({store:stores.gratitudes,assignments:stores.assignments,grants:gratitudeGrants,timezone,clock,logger,donow});
  launchers.set('gratitude',gratitudeLauncher);

  // `school.yml` `programs:` — one `SurfaceProgramLauncher` per entry, config
  // selecting from the closed DoNow surface vocabulary (spec §6 "Surface
  // programs — how daily PE actually exists"). A program id colliding with a
  // CODE-registered launcher (`sentence-ladder`, including its `language`
  // compatibility alias) is a boot-time error REGARDLESS of
  // whether `donow` itself happens to be wired — a config mistake should
  // surface immediately, not only on deployments where DoNow is healthy. A
  // non-colliding entry that CANNOT be constructed (no `donow`/`donowDatastore`
  // — a degraded composition) is skipped with a loud warning instead: it
  // simply never resolves as a program, the same "unknown program" rejection
  // an unregistered id already gets everywhere else in this file.
  const configPrograms = Array.isArray(cfg.programs) ? cfg.programs : [];
  for (const entry of configPrograms) {
    const id = entry?.id;
    if (!id || !entry?.surface) {
      logger.warn?.('school.lifecycle.program-config-invalid', { entry });
      continue;
    }
    if (launchers.has(id)) {
      throw new Error(`school.yml programs: '${id}' collides with a code-registered launcher`);
    }
    if (!donow || !donowDatastore) {
      logger.warn?.('school.lifecycle.program-config-unwired', { id, reason: 'donow not wired' });
      continue;
    }
    launchers.set(id, new SurfaceProgramLauncher({
      id,
      label: entry.label ?? null,
      surface: entry.surface,
      action: entry.action ?? {},
      subject: entry.subject ?? null,
      // Author-supplied wording for "where does this send a child" (e.g.
      // `'in the garage'` for a `garage-fitness` program) — mirrors a
      // `launch:` unit's own `labelHint`. Unconfigured (`null`) degrades to a
      // generic phrase in BuildAgenda/ResolveScanAction rather than the
      // Portal default, which is only ever true for the Portal surface.
      locationHint: entry.locationHint ?? null,
      donow,
      datastore: donowDatastore,
      timezone,
      clock,
      logger,
    }));
  }

  // Surface id -> that surface's own `validateAction`, so a `launch:` unit
  // validates against the REAL registered adapter (Task 11's
  // `unitValidation.mjs` `launch:` composition) rather than a separately
  // built, possibly-drifted set. Function-wrapped and re-derived on every
  // call (matching `bankIds`/`programIds` above): `donowSurfaces` is read,
  // never captured, so a surface registered after this file's boot (there
  // isn't one today, but the shape is the same for-free consistency) would
  // still be seen. Absent `donowSurfaces` -> empty Map, matching
  // `CurriculumAccess`'s own default -> no unit can carry a `launch:` block.
  const surfaceValidators = new SchoolSurfaceValidatorCatalog({ surfaces: donowSurfaces });

  // --- collaborators ---------------------------------------------------------
  // Shared by BuildAgenda and ResolveSubjectNext so a curriculum entry opened
  // by either one gets the same shape of session id.
  // LOWERCASE, and 10 chars rather than 8. `slugify` lowercases session ids to
  // build document ids, so a mixed-case mint spelled one session two ways
  // across the tree (`ses_hmSsHlJR` vs `ws-ses-hmsshljr`) and made that fold
  // lossy. A lowercase alphabet makes it the identity, and 10 chars keeps the
  // entropy above what the mixed-case 8 gave. Existing ids stay valid.
  const newSessionId = () => createSchoolSessionId();
  const bankReader = new SchoolServiceBankReader({ schoolService });
  const curriculum = new CurriculumAccess({
    stages: readStages,
    catalog: stores.catalog,
    // Read per call, never captured: banks warm asynchronously after boot, and
    // a set snapshotted at construction would be empty for the first minute.
    bankIds: bankReader.listIds,
    // Same read-per-call rule: a launcher registered after boot (or one that
    // never showed up) must be reflected immediately, not frozen at construction.
    programIds: () => [...launchers.keys()],
    surfaceValidators: surfaceValidators.read,
    activityValidators: () => new Map([['fitness', validateFitnessActivityDescriptor]]),
    logger,
  });
  // An enrichment / major-holiday break names a date-bound unit; check, once
  // the catalog has loaded, that it exists and covers the break. A missing
  // one degrades the day to stay-home, which works but loses the special.
  if (householdSchedule?.except?.some((span) => span.assignment || ['enrichment', 'major-holiday'].includes(span.tier))) {
    curriculum.listUnits().then((units) => {
      checkDayOffCalendar({ schedule: householdSchedule, units }).missingAssignments
        .forEach((missing) => logger.warn?.('school.calendar.assignment-missing', missing));
    }).catch((error) => logger.warn?.('school.calendar.assignment-check-failed', { error: error?.message }));
  }
  // Notice slips are throttled (repeat + hourly cap); `lifecycle.receiptGuard`
  // in school.yml tunes it. See ReceiptPrinting.
  const receipts = new ReceiptPrinting({
    renderer: receiptPrintRenderer, printer: receiptPrinter, logger,
    guard: receiptGuardFromConfig(lifecycleCfg.receiptGuard),
  });
  // Who may act for a child. Read through `userService` per call, never
  // snapshotted: a member added after boot is a member. With no user service at
  // all, nobody is a grown-up and every parent-only write is refused — the
  // console still teaches and prints, it just cannot be signed off, which is the
  // right way round for a household with an unreadable roster.
  const schoolRoster = new HouseholdSchoolRoster({ userService });
  // A grown-up's scan of a worksheet's own QR (the house scanner's `worksheet`
  // handler). The child comes from the open issuance; the slip names them
  // through the same live roster the grown-up gate reads.
  const recordPrintedActivityScan = new RecordPrintedActivityScan({
    store: stores.printedActivities, assignments: stores.assignments, receipts,
    learnerName: schoolRoster.displayName, timezone, clock, logger, realtime: schoolRealtime,
  });
  const grownUps = new GrownUpGate({
    roster: schoolRoster.list,
    clock,
    logger,
  });

  // The console write predicate (teacher-console spec §1): role over the
  // same live-roster adult rule, via the one shared factory so the
  // config accessors cannot drift between composition sites.
  const teacherConfig = new SchoolTeacherConfigSource({ configService });
  const teacherGate = makeTeacherGate({
    loadTeachers: teacherConfig.teachers,
    userService, clock, logger,
  });
  const { YamlCurriculumExceptionStore } = await import("../adapters/persistence/YamlCurriculumExceptionStore.mjs");
  const { ManageCurriculumException } = await import("../application/usecases/ManageCurriculumException.mjs");
  const curriculumExceptionStore = new YamlCurriculumExceptionStore({ configService });
  const manageCurriculumException = new ManageCurriculumException({ realtime: schoolRealtime, store: curriculumExceptionStore, curriculum, teacherGate, clock });
  // The Teacher Console's write side of the day-bypass ledger the piano
  // launcher already reads (constructed above). `eventBus` is optional here
  // for the same reason it is everywhere else in this file: no bus means no
  // live push to the kiosk, and the kiosk's own poll still catches up.
  const { ManageProgramDayBypass } = await import("../application/usecases/ManageProgramDayBypass.mjs");
  const manageProgramDayBypass = new ManageProgramDayBypass({
    store: programDayBypassStore, assignments: stores.assignments, teacherGate,
    realtime: schoolRealtime, timezone, clock, logger,
  });
  // Mid-period pass-criteria overrides (W3-2): read at grade time, one
  // consumption point (CloseSessionOutcome).
  const passOverrides = new YamlPassOverrideStore({ configService, logger });
  // Repair-wave sources (spec D2/D3): same files app.mjs's route instances
  // read — stateless per-call reads, so two instances cannot drift.
  const attestations = new YamlAttestationLog({ configService, logger });
  const teacherNotes = new YamlTeacherNotes({ configService, logger });

  // ONE assembler for "what's next", shared by every surface that answers the
  // question. Before this, six call sites hand-built the planner's inputs with
  // six slightly different recipes, and the printed agenda, the scanned ticket
  // and the panel code could genuinely disagree about what a child was allowed
  // to do next. They now cannot: there is one recipe, and a surface that wants
  // a narrower one (`getLearnerDayCompletion`) says so in flags a reader can
  // see rather than by omitting lines nobody notices.
  //
  // Two instances stay separate, both deliberately:
  //   - `previewPlanProjection` below reads through the dry-run session store
  //     and logs under the preview's child logger.
  //   - `closeSessionOutcome` keeps its own (built inside the use case): it is
  //     wired with no launchers and defaults `timezone` to UTC rather than
  //     null, and a receipt is not the place to discover that those differ.
  const practiceAssessments = cardLadderStudyService ? new PracticeAssessmentService({
    curriculum, assignments: stores.assignments, sessions: stores.sessions, cardLadder: cardLadderStudyService, clock, newSessionId,
    attestations, curriculumExceptions: curriculumExceptionStore,
  }) : null;
  if (practiceAssessments) cardLadderStudyService.configureCourseAccess?.({
    getAssessment: (args) => practiceAssessments.forDeck(args),
  });
  // A replayed PAST day's program status (weekly fold, Saturday catch-up,
  // term-grid replays), shared by both projections below and asked once per
  // learner evidence generation. Today's and day-less statuses never go
  // through it. Invalidated HERE, before any other subscriber is wired, so
  // the completion bridge's recompute on the same fact never reads a stale
  // past day; the School router's write hook drops it too
  // (`lifecycle-runtime.mjs`).
  const pastDayStatuses = new PastDayStatusMemo({
    liveStudyDay: () => studyDayForInstant(clock().getTime(), { timezone }),
    logger,
  });
  if (realtimeSubscriptionsAvailable && typeof schoolRealtime?.onCompletionInputChanged === 'function') {
    schoolRealtime.onCompletionInputChanged((fact) => (
      fact?.learnerId ? pastDayStatuses.invalidate(fact.learnerId) : pastDayStatuses.invalidateAll()
    ));
  }
  if (realtimeSubscriptionsAvailable && typeof schoolRealtime?.onDayReadInputChanged === 'function') {
    // Coins never change a launcher's status: an economy fact keeps them.
    schoolRealtime.onDayReadInputChanged(({ learnerId = null, scope = null } = {}) => {
      if (scope === 'economy') return;
      if (learnerId) pastDayStatuses.invalidate(learnerId); else pastDayStatuses.invalidateAll();
    });
  }
  const planProjection = new PlanProjection({
    stages: readStages, pastDayStatuses,
    curriculum, assignments: stores.assignments, sessions: stores.sessions,
    attestations, curriculumExceptions: curriculumExceptionStore,
    launchers, timezone, clock, logger,
    declaredEntryActions, householdSchedule: liveCalendar.schedule, dayOffPolicy: liveCalendar.policy,
    dayBypasses: programDayBypassStore, practiceAssessments,
    remediationMaxRounds: remediationRounds, remediationHoldAfterStudyDays: remediationHoldAfter,
  });

  practiceAssessments?.configureProjection?.(planProjection);

  // --- use cases -------------------------------------------------------------
  // The agenda's economy line ("In the bank: 7 silver · Next: Math"), printed
  // only while the economy mode is live; see `agendaEconomy.mjs`. `issueSubjectNext` is composed further down, so the
  // thunk reads it when an agenda prints, never here.
  const agendaEconomy = createAgendaEconomyPort({
    economyService,
    economyMode,
    previewNext: (learnerId) => issueSubjectNext.preview({ learnerId }),
    logger,
  });
  // Bounds the economy line's read (2 s, BuildAgenda's default): the
  // application layer holds no timers of its own.
  const agendaScheduler = new NodeApplicationScheduler();
  // MAKEUP WORK: what is still owed from earlier this week, read off the term
  // verdicts. `termVerdicts` is built further down (it needs the completion
  // use case), so this takes a getter; nothing calls it during composition.
  const getMakeupWork = new GetMakeupWork({
    termVerdicts: () => termVerdicts, makeupPolicy, logger,
  });
  // Pins work opened from a makeup-sheet ticket to the missed day it was
  // printed for, so it is not counted as today's (2026-11-19).
  const claimMakeupLesson = new ClaimMakeupLesson({
    sessions: stores.sessions, getMakeupWork, clock, logger,
  });
  const buildAgenda = new BuildAgenda({
    stages: readStages,
    planProjection,
    attestations, teacherNotes,
    curriculum, assignments: stores.assignments, sessions: stores.sessions, tokens: stores.tokens,
    launchers, languageReelService, timezone, clock, rng: draw, newSessionId,
    // Optional knob; BuildAgenda's own default (168h) applies when unset.
    subjectTokenTtlHours: lifecycleCfg.subjectTokenTtlHours,
    // Read-only: the "Notes for you" section (spec R7) reads a learner's
    // resolved review items, never writes one.
    reviewQueue: stores.reviewQueue, logger,
    schoolCalcStudies,
    schoolCalcMode: schoolCalcStudies ? 'issue' : 'off',
    curriculumExceptions: curriculumExceptionStore,
    // `school.yml`'s own `selfService` block, passed through untouched. Off (or
    // absent) means BuildAgenda mints no panel codes and the receipt is exactly
    // what it printed before the feature existed.
    selfService: cfg.selfService,
    economy: agendaEconomy, scheduler: agendaScheduler,
    getMakeupWork,
  });
  const resolveSubjectNext = new ResolveSubjectNext({
    planProjection,
    attestations,
    curriculum, assignments: stores.assignments, sessions: stores.sessions,
    launchers, timezone, clock, newSessionId, curriculumExceptions: curriculumExceptionStore, logger,
  });
  // The makeup sheet a `makeup_print` scan or typed code prints: one
  // continue-today ticket per subject still owed, through the same receipts
  // printer as the agenda.
  const printMakeupAgenda = new PrintMakeupAgenda({
    getMakeupWork, tokens: stores.tokens, receipts, resolveSubjectNext, roster: schoolRoster,
    selfService: cfg.selfService, timezone, clock, rng: draw, logger,
  });
  // Read-only twin of `buildAgenda`'s planning path (design
  // 2026-08-23-student-completion-state-machine): "is this learner done for
  // today?", derived on demand, no session or token side effects.
  const getLearnerDayCompletion = new GetLearnerDayCompletion({
    // The SAME projection the agenda plans from — asked for a NARROWER view
    // (no attested passes, no exceptions). Assigned programs ARE included as
    // of 2026-08-28: excluding them made the day of a programs-only learner
    // project to zero sections, which reads `no_work_today` and unlocks games.
    // That is a completion-semantics decision and it lives in the use case,
    // stated, not in this wiring — but `launchers` below is what makes it
    // possible, so it must keep being passed.
    planProjection,
    curriculum, assignments: stores.assignments, sessions: stores.sessions,
    launchers, timezone, clock, logger, stages: readStages,
  });

  // --- dry-run agenda preview (DoNow + Agenda Preview plan, Task 2) ---------
  // A parent-facing "what would print right now" view. It runs the exact same
  // algorithm as `buildAgenda` above — same curriculum, same planner, same
  // program launchers — but against dry-run stand-ins for sessions and tokens,
  // so a preview can never open a real work session or mint/display a
  // scannable ticket. `appendEvent` is a no-op because `ensureSession` only needs to
  // REDUCE a session's events to decide what is next; it never has to persist
  // one for a preview to be accurate.
  const previewSessions = new PreviewSchoolSessionStore({ sessions: stores.sessions });
  const previewPlanProjection = new PlanProjection({
    stages: readStages, pastDayStatuses,
    curriculum, assignments: stores.assignments, sessions: previewSessions,
    attestations, curriculumExceptions: curriculumExceptionStore,
    launchers, timezone, clock, householdSchedule: liveCalendar.schedule, dayOffPolicy: liveCalendar.policy,
    dayBypasses: programDayBypassStore,
    practiceAssessments, remediationMaxRounds: remediationRounds,
    remediationHoldAfterStudyDays: remediationHoldAfter,
    // The live projection already logs a hold as it forms; a dry run must not
    // report the same one a second time.
    logHolds: false,
    planErrorEvent: 'school.agenda.plan-errors',
    launcherFailedEvent: 'school.agenda.launcher-failed',
    logger: logger.child ? logger.child({ preview: true }) : logger,
  });
  const previewAgenda = new BuildAgenda({
    stages: readStages,
    planProjection: previewPlanProjection,
    attestations, teacherNotes,
    curriculum, assignments: stores.assignments, sessions: previewSessions,
    // Write path stubbed, READ path real: a preview must never persist a
    // ticket, but it must see the codes that are already live, or it would
    // show a parent a code that belongs to a different child's lesson.
    tokens: new PreviewSchoolTokenRegistry({ tokens: stores.tokens }),
    launchers, languageReelService, timezone, clock, rng: draw, newSessionId,
    subjectTokenTtlHours: lifecycleCfg.subjectTokenTtlHours,
    // Same real, read-only review queue as `buildAgenda` — a preview showing
    // no notes when the real print would have some is a preview that lies.
    reviewQueue: stores.reviewQueue,
    schoolCalcStudies,
    schoolCalcMode: schoolCalcStudies ? 'preview' : 'off',
    selfService: cfg.selfService,
    // Teacher planning is a non-recording view.  Its document must not carry
    // a token or panel code that resembles an issued agenda ticket.
    previewOnly: true,
    // Read-only: the preview shows the makeup card (inert) and its JSON
    // carries `makeup`, which the status board reads.
    getMakeupWork,
    // Read-only, like the review queue: `peekBalance` writes no wallet and the
    // next-item preview opens no session. A preview without the line the real
    // print carries would show a parent a different sheet.
    economy: agendaEconomy, scheduler: agendaScheduler,
    curriculumExceptions: curriculumExceptionStore,
    logger: logger.child ? logger.child({ preview: true }) : logger,
  });
  const teacherAgendaDispatch = new TeacherAgendaDispatch({
    previewAgenda, buildAgenda, receipts, teacherGate, receiptStore: stores.teacherActionReceipts, clock, logger,
  });
  // `receiptPngRenderer` (the canvas renderer) is already built above,
  // before `receipts` — it backs BOTH the printed receipt (via
  // `receiptPrintRenderer`) and this preview route, so a parent previewing an
  // agenda and a child holding the printed one are always looking at the
  // output of the same renderer instance.
  // --- print documents (Task 7, spec §9): tracked quizzes through IssueDocument ---
  // Rooted at the SAME content root `school.mjs docs` defaults to
  // (`<dataDir>/household/school/artifacts/print`) — a unit
  // authored/published via the CLI is exactly what a child's scan resolves
  // against here. These are machine-written artifacts, so they live with the
  // rest of School's household state rather than on the authored content
  // mount, which holds only abstract coursework. Cheap
  // to construct (no I/O at construction time — both stores read/write
  // lazily), and only ever exercised when a unit's `document` actually names
  // a `print/<id>@<rev>` reference (`IssueDocument`'s own prefix branch), so
  // wiring them unconditionally costs a legacy-only deployment nothing.
  const printDocumentsRoot = configService.getHouseholdPath('school/artifacts/print');
  // Hand-authored SOURCES are a different kind of thing from the artifacts
  // above — a document CLASS, not a published object. The artifacts are machine
  // written and live with School's household state; the sources are authored and
  // stay on the content mount, on the learning-catalog shelf beside the
  // `school.learning-document/v1` files — the same mount `createSchoolCatalog`
  // resolves as `documentDirectories` (`catalog.content.document_directories`,
  // default `<contentRoot>/documents`). Resolved here directly because
  // `resolveDirectoryList`/`resolveFromData` are module-private to
  // `schoolCatalog.mjs` and this module has no handle on the catalog wiring;
  // if that mount ever becomes configurable for print sources too, both should
  // move behind one shared helper rather than growing a second convention.
  const printSourceRoot = path.join(dataDir, 'content/school/learning-catalog/documents');
  const printDocuments = new YamlPrintDocumentRepository({
    directory: printDocumentsRoot,
    sourceDirectory: printSourceRoot,
  });
  const allocationStore = new YamlAllocationStore({ directory: printDocumentsRoot, timeZone: timezone, logger });
  const heldCardScans = new YamlHeldCardScanStore({ directory: printDocumentsRoot });
  const resolveCardScan = new ResolveCardScan({
    sessions: stores.sessions,
    baselineStore: new YamlOmrBaselineStore({ directory: printDocumentsRoot }),
    allocationStore,
    repository: printDocuments,
    banks: createYamlBankReader({ dataDir }),
    heldScanStore: heldCardScans,
    protectionMode: cfg.answer_sheets?.scan_protection?.mode ?? 'off',
    // school.yml scan.*: absent -> defaults ('review', 5); invalid values are
    // warned about and defaulted inside ResolveCardScan.
    ambiguousFallback: cfg.scan?.ambiguousFallback ?? 'review',
    leniencyRowsPerCredit: cfg.scan?.leniencyRowsPerCredit ?? 5,
    logger,
  });
  const reviewHeldCardScan = new ReviewHeldCardScan({
    heldScanStore: heldCardScans,
    allocationStore,
    repository: printDocuments,
    resolveCardScan,
    teacherGate,
    clock,
    logger,
  });
  const worksheetInstances = new YamlWorksheetInstanceStore({ configService, logger });
  const companions = new YamlLessonCompanionStore({ configService, logger });
  // One finish code per (household, lesson, lessonDay), shared across the
  // household's children — constructed HERE and injected, never imported by the
  // use case (D1: an application may not reach for an adapter).
  const companionCodes = new YamlCompanionCodeStore({ configService, logger });
  // The SAME code-store instance `IssueDocument` mints against, deliberately:
  // the record the print binds is the record the read-along satisfies, and a
  // second instance over the same directory would only be a second way to
  // describe one file.
  const companionHandlers = new LessonCompanionHandlers([
    new ReadalongLessonCompanionHandler({ companions, companionCodes, clock, logger }),
  ]);
  const issuedArtifacts = new YamlIssuedArtifactStore({ configService });
  // Capture the same canvas the thermal raster path draws. The application
  // receives a small port returning immutable PNG bytes, never a renderer.
  const receiptArtifactRenderer = receiptPngRenderer
    ? new ReceiptPngArtifactRenderer({ renderer: receiptPngRenderer })
    : null;
  const receiptCapture = receiptArtifactRenderer ? new CaptureResultReceiptArtifact({
    issuedArtifacts,
    renderReceipt: receiptArtifactRenderer.render,
    logger,
  }) : null;
  const receiptArtifactPrinter = receiptPrinter
    ? new RetainedReceiptPrinter({ printer: receiptPrinter, textRenderer: receiptRenderer, logger })
    : null;
  const renderPrintDocument = new RenderPrintDocument({
    rendering: printDocumentRendering,
    repository: printDocuments,
    banks: createYamlBankReader({ dataDir }),
    allocationStore,
  });
  const renderIssuedArtifact = new RenderIssuedWorksheetArtifact({
    issuedArtifacts, renderPrintDocument, printDocuments, curriculum,
  });
  // ONE publish use case for every issue path, and it renders each inline
  // `$…$` through MathJax BEFORE the write — so a bank's TeX error is a
  // refusal here, ahead of card allocation, not a failure at the printer
  // after the learner's rows are already claimed (2026-09-15).
  const publishPrintDocument = new PublishPrintDocument({ repository: printDocuments, texLint: lintTex });

  // Paper's prices (the worksheet's worth line, the result receipt's coin
  // lines): the same sheet-reward port the Portal reads, plus the economy's
  // uncached preview, priced only while coins are live.
  const earningsQuote = new EarningsQuoteClient({
    getService: getEarningsPreview, rewardFor,
    isLive: () => (typeof economyMode === 'function' ? economyMode() === 'live' : false),
    logger,
  });

  const issueDocument = new IssueDocument({
    practiceAssessments,
    curriculum, sessions: stores.sessions, tokens: stores.tokens,
    renderer: documentRenderer, printer: laserPrinter, formMaps: stores.formMaps,
    printDocuments, renderPrintDocument, allocationStore, publishPrintDocument,
    assignments: stores.assignments, worksheetInstances, companions, passOverrides,
    // `householdId` is the first third of a finish code's scope — the reason
    // two houses on the same published lesson never share a code.
    companionCodes, householdId,
    issuedArtifacts, renderIssuedArtifact,
    realtime: schoolRealtime,
    answerSheetPolicy: cfg.answer_sheets ?? null,
    // Same `printing:` block the laser host/port/path and the page-quota
    // policy keys already live in (see the printer construction above and
    // `PrintService`'s `#policy` getter) — one block, one place a grown-up
    // edits the household's whole print posture from.
    printCooldownMinutes: cfg.printing?.printCooldownMinutes ?? null,
    bankReader, clock, rng: draw, timezone, logger,
    curriculumExceptions: curriculumExceptionStore,
    // A bank worksheet's header prints what it is worth ("Worth 2 silver"),
    // priced at print time; the plan says whether it would finish the day.
    earningsQuote, planProjection,
  });
  const issueComposedWorksheet = new IssueComposedWorksheet({
    curriculum, sessions: stores.sessions, assignments: stores.assignments,
    worksheetInstances, bankReader, printDocuments, renderPrintDocument, publishPrintDocument,
    allocationStore, printer: laserPrinter, issuedArtifacts, answerSheetPolicy: cfg.answer_sheets ?? null,
    teacherGate, passOverrides, clock, logger,
  });
  const { ReprintIssuedArtifact } = await import("../application/usecases/ReprintIssuedArtifact.mjs");
  const reprintIssuedArtifact = new ReprintIssuedArtifact({
    issuedArtifacts, sessions: stores.sessions, printer: laserPrinter, teacherGate,
    renderIssuedArtifact, curriculumExceptions: curriculumExceptionStore, clock, logger,
  });
  const reprintResultReceiptArtifact = receiptArtifactPrinter ? new ReprintResultReceiptArtifact({
    issuedArtifacts, sessions: stores.sessions, teacherGate, receiptArtifactPrinter, clock,
  }) : null;
  const issueCorrectedResultReceipt = receiptCapture ? new IssueCorrectedResultReceipt({
    sessions: stores.sessions, curriculum, worksheetInstances, receiptCapture, clock, timezone,
  }) : null;
  const dispatchMedia = playback
    ? new DispatchMedia({
      curriculum, sessions: stores.sessions, playback,
      targets: lifecycleCfg.media?.targets || [], clock, logger,
    })
    : null;
  const recordMediaCompletion = new RecordMediaCompletion({
    curriculum, sessions: stores.sessions, clock,
    graceSec: lifecycleCfg.media?.graceSec ?? 600, logger, realtime: schoolRealtime,
  });
  // `worksheetInstances` reaches BOTH paper use cases read-only, for one
  // reason: a unit with a `bank` and no `document` prints a SAMPLED subset of
  // that bank, and the instance is the only record of which questions the child
  // was actually asked. Without it here, both used the live bank as the roster —
  // grading a ten-question sheet out of the whole bank and demanding a grown-up
  // mark the questions the sampler never printed.
  const submitPaperWork = new SubmitPaperWork({
    curriculum, sessions: stores.sessions, formMaps: stores.formMaps,
    reviewQueue: stores.reviewQueue, bankReader, worksheetInstances, clock, logger,
  });
  const gradeSubmission = new GradeSubmission({
    curriculum, sessions: stores.sessions, reviewQueue: stores.reviewQueue,
    grader: schoolService, bankReader, worksheetInstances,
    grownUps, teacherGate, passOverrides, assignments: stores.assignments, clock, logger,
  });
  const closeSessionOutcome = new CloseSessionOutcome({
    practiceAssessments,
    curriculum, sessions: stores.sessions, tokens: stores.tokens, assignments: stores.assignments,
    passOverrides,
    worksheetInstances,
    timezone,
    // The result receipt is where a FAILED attempt's retry barcode reaches the
    // child's hand. Without this the close-out returned JSON and the loop
    // dead-ended.
    receipts,
    receiptCapture,
    receiptArtifactPrinter,
    economy: economyService,
    economyAction: lifecycleCfg.economy?.action || 'school-unit-complete',
    economyEnabled: lifecycleCfg.economy?.enabled === true,
    grownUps,
    teacherGate,
    // Read-only: this session's own resolved-item notes on the result receipt
    // (spec R7) — the same store `gradeSubmission`/`resolveReviewItem` write.
    reviewQueue: stores.reviewQueue,
    // The SAME `school.yml` block `buildAgenda` mints codes from (Slice H,
    // 2026-08-22): without this, the "next up" QR on a result receipt never
    // got a panel code even on a household with self-service on — the QR
    // `resultDocument` had no code parameter for at all until this slice.
    selfService: cfg.selfService,
    // Receipts must use precisely the completion view that governs Piano
    // Games: programs count, attestations and exceptions do not.
    planProjection,
    // Every settle publishes `school.session.outcome-recorded` (design
    // 2026-08-23-student-completion-state-machine) for `schoolCompletionBridge`
    // below — optional, so an install with no eventBus settles exactly as
    // it did before that feature existed.
    realtime: schoolRealtime,
    remediationMaxRounds: remediationRounds,
    clock, rng: draw, earningsQuote, logger,
  });
  const closeLanguageDay = languageStudyService && schoolRealtime
    ? new CloseLanguageDay({
      assignments: stores.assignments, curriculum, sessions: stores.sessions,
      closeSessionOutcome, realtime: schoolRealtime, clock, logger,
    })
    : null;
  const openRemediation = new OpenRemediation({ curriculum, sessions: stores.sessions, practiceAssessments,
    curriculumExceptions: curriculumExceptionStore, remediationMaxRounds: remediationRounds, timezone, clock, logger });
  practiceAssessments?.configurePrinting({ issueDocument, openRemediation, printDocuments });
  const replaceRemediation = new ReplaceRemediation({
    curriculum, sessions: stores.sessions, teacherGate, clock, newSessionId, timezone, logger,
  });
  // One name lookup for everything that prints a learner's name — the card
  // scan AND the agenda routes, so tape and preview show the same header.
  // A card tap prints every `printOnCardTap` sheet owed today instead of the
  // agenda (a child who cannot read). Absent launcher: agenda taps only.
  const printedActivityLauncher = launchers.get(PRINTED_ACTIVITY_PROGRAM_ID) ?? null;
  const resolvePersonalCard = new ResolvePersonalCard({
    buildAgenda, receipts,
    cardTapSheets: printedActivityLauncher ? {
      picks: ({ learnerId }) => printedActivityLauncher.cardTapPicks({ userId: learnerId }),
      launch: ({ learnerId, corpusId }) => printedActivityLauncher.launch({ userId: learnerId, corpusId }),
    } : null,
    // The SAME capture port the result-receipt path uses — one canvas renderer,
    // one artifact store, two `kind`s. The agenda leg was simply never wired,
    // so every printed agenda was rendered and thrown away while result
    // receipts had been archived all along.
    captureAgenda: receiptCapture,
    roster: schoolRoster,
    // Slice G: the SAME `school.yml` top level `agenda:` block a household
    // edits alongside `printing:`/`selfService:` — `cooldownMinutes: 0`
    // disables the cooldown outright; unset falls through to
    // ResolvePersonalCard's own 15-minute default.
    cooldown: stores.agendaCooldown,
    cooldownMinutes: cfg.agenda?.cooldownMinutes,
    // L-5: a suppressed tap still built an agenda, which mints a live access
    // code — this hands it back to the registry instead of leaving it live
    // for a receipt nobody holds.
    tokens: stores.tokens,
    clock,
    logger,
  });
  // The media leg is optional (a household with no playback target still prints
  // worksheets), but the scan resolver is not — so a no-op stand-in keeps the
  // single entry point whole rather than making every caller check.
  const mediaOrNothing = dispatchMedia ?? new UnavailableSchoolMediaDispatcher();
  const replaceLostAnswerSheet = new ReplaceLostAnswerSheet({
    allocationStore, printDocuments, renderPrintDocument, printer: laserPrinter,
    teacherGate, clock, logger,
  });
  const createLostAnswerSheetTicket = new CreateLostAnswerSheetTicket({
    tokens: stores.tokens, teacherGate, clock, rng: draw, logger,
    ttlMinutes: cfg.answer_sheets?.lost_ticket_ttl_minutes ?? 15,
  });
  const resolveScanAction = new ResolveScanAction({
    tokens: stores.tokens, sessions: stores.sessions, curriculum,
    resolvePersonalCard, issueDocument, dispatchMedia: mediaOrNothing, openRemediation,
    receipts, resolveSubjectNext, launchers,
    // No `portal` here anymore — `PortalDispatch` (Task 12's un-occupancy-
    // checked stopgap) is deleted; `#onScreen`'s legacy fallback branch is
    // still defensively present in `ResolveScanAction` (never actually reached
    // from this composition now that `donow` is unconditionally wired), but
    // this file constructs nothing to feed it.
    donow, closeSessionOutcome, clock, logger,
    externalActivityProvider: fitnessSchoolCourseService,
    resolveLearningAction: schoolCalcActionResolver,
    replaceLostAnswerSheet,
    printMakeupAgenda,
    claimMakeupLesson,
  });

  // The pending->approved half of the launch-unit loop (spec §6 "the approval
  // gap"): `ResolveScanAction#dispatchLaunch` handles the SYNCHRONOUS
  // dispatched case inline; a request that PENDS is approved later, out of
  // band, by a grown-up working the DoNow approvals queue — nobody is
  // scanning a card at that moment for `ResolveScanAction` to answer. This
  // bridge subscribes to the shared `donow` eventBus topic and closes the
  // loop when that happens. Only constructible with a real `eventBus`
  // (`DoNowSchoolBridge`'s own constructor guard) — absent, a pending launch
  // unit simply never gets its honor-close on approval (still visible/
  // resolvable via a fresh scan), rather than this file throwing.
  let donowSchoolBridge = null;
  let fitnessSchoolAssessmentBridge = null;
  if (realtimeSubscriptionsAvailable && schoolRealtime?.onApprovedLaunchDispatched) {
    donowSchoolBridge = new DoNowSchoolBridge({
      realtime: schoolRealtime, sessions: stores.sessions, closeSessionOutcome, clock, logger,
    });
    donowSchoolBridge.start();
    if (fitnessSchoolCourseService) {
      fitnessSchoolAssessmentBridge = new FitnessSchoolAssessmentBridge({
        realtime: schoolRealtime, sessions: stores.sessions, curriculum, closeSessionOutcome,
        evidenceRepository: learningEvidenceRepository, clock, logger,
      });
      fitnessSchoolAssessmentBridge.start();
    }
  } else {
    logger.warn?.('school.lifecycle.donow-bridge-unwired', { reason: 'no eventBus' });
  }

  // Pushes `school.completion.state-observed` on an actual learner-day
  // completion transition (design 2026-08-23-student-completion-state-machine)
  // after any authoritative completion input changes.
  // Absent an eventBus, completion is still readable directly via
  // `getLearnerDayCompletion`; only the push notification is unavailable.
  let schoolCompletionBridge = null;
  let pianoLessonCeremonyBridge = null;
  if (realtimeSubscriptionsAvailable && (schoolRealtime?.onCompletionInputChanged || schoolRealtime?.onSessionOutcomeRecorded)) {
    schoolCompletionBridge = new SchoolCompletionBridge({
      realtime: schoolRealtime, getLearnerDayCompletion, clock, logger,
    });
    schoolCompletionBridge.start();
    // The daily piano requirement's own announcement — distinct from the
    // day-completion bridge above, which fires when the WHOLE day settles.
    // Constructible only with both a launcher and a bus; the HA limb is
    // optional (a household with no Home Assistant still gets the Portal
    // banner).
    if (pianoCourseLauncher) {
      pianoLessonCeremonyBridge = new PianoLessonCeremonyBridge({
        realtime: schoolRealtime,
        assignments: stores.assignments,
        launcher: pianoCourseLauncher,
        evidenceRepository: learningEvidenceRepository,
        hook: pianoLessonHook,
        resolveStudent: studentDisplayName(configService),
        timezone, clock, logger,
      });
      pianoLessonCeremonyBridge.start();
    }
    // The kiosk gate's memo listens to the same completion inputs. Started
    // here rather than at construction so it shares this guard: without a
    // subscribable bus the memo still expires on its own TTL.
    getPianoLessonGate?.start();
  } else {
    logger.warn?.('school.lifecycle.completion-bridge-unwired', { reason: 'no eventBus' });
  }

  // The Portal's bank strip hears about coins on the `school` topic it already
  // subscribes to: the economy publishes `economy.coins-changed` internally
  // and this forwards it. A topic string, not an import. `{stop}` is returned
  // below so app.mjs can unsubscribe it on shutdown; null when unwired.
  let coinsChangedRelay = null;
  if (realtimeSubscriptionsAvailable && typeof schoolRealtime?.relayCoinsChanged === 'function') {
    const unsubscribe = schoolRealtime.relayCoinsChanged();
    coinsChangedRelay = { stop: () => { if (typeof unsubscribe === 'function') unsubscribe(); } };
  }

  // The two parent-only writes. They are use cases rather than raw store calls
  // because the router may not be the place a child's sign-off is checked.
  const resolveReviewItem = new ResolveReviewItem({
    reviewQueue: stores.reviewQueue, grownUps, teacherGate, clock, logger,
    // The review loop CLOSES ITSELF (student-advocacy A1): when the last
    // pending item of a session gets its verdict, the same act grades and
    // settles the session — receipt, coins, unlock — instead of holding a
    // child's finished work hostage to an out-of-band actor.
    gradeSubmission, closeSessionOutcome,
  });
  // Stale-sweep roster (admin advocacy A5): the School learner directory the
  // runtime injects. Null here means listStale sees nobody and the nightly
  // sweep closes nothing — `lifecycle-runtime.mjs` must pass it.
  // OMR card hygiene: vacates windows a failed attempt left behind (nightly,
  // and the moment a session is abandoned) so the child's card has no gaps.
  const sweepAnswerSheets = new SweepAnswerSheets({
    allocationStore, sessions: stores.sessions, issuedArtifacts, teacherGate, clock, logger,
  });
  const markSessionAbandoned = new MarkSessionAbandoned({ realtime: schoolRealtime,
    sessions: stores.sessions, teacherGate, learnerDirectory, answerSheets: sweepAnswerSheets, clock, logger,
  });
  const worksheetRecoveryAuthority = Object.freeze({ kind: 'worksheet-attribution-recovery' });
  const invalidateSessionEvidence = attemptDatastore ? new InvalidateSessionEvidence({ realtime: schoolRealtime,
    sessions: stores.sessions,
    datastore: attemptDatastore,
    teacherGate,
    trustedAuthority: worksheetRecoveryAuthority,
    clock,
    logger,
  }) : null;
  const recoverMisattributedWorksheet = invalidateSessionEvidence
    ? new RecoverMisattributedWorksheet({
      sessions: stores.sessions,
      allocationStore,
      teacherGate,
      invalidateSessionEvidence,
      submitPaperWork,
      gradeSubmission,
      closeSessionOutcome,
      markSessionAbandoned,
      issueDocument,
      invalidationAuthority: worksheetRecoveryAuthority,
      clock,
      newSessionId,
      logger,
    })
    : null;
  const setAssignments = new SetAssignments({
    assignments: stores.assignments, grownUps, teacherGate, curriculum,
    programValidators: createSchoolProgramEnrollmentValidators({
      languageStudyService,
      languageReelService,
      flashcardStudyService,
      pianoCourseLauncher,
      rubiksCubeService,
      rubiksCubeCourseId: RUBIKS_CUBE_COURSE_ID,
    }),
    roster: () => userService?.getHouseholdRoster?.() ?? [],
    realtime: schoolRealtime, clock, logger,
  });

  // --- syllabi + enrollment (spec: __docs/reference/school/enrollment.md) ------
  const syllabusStore = new YamlSyllabusStore({ configService, logger });
  const timingAnchorStore = new YamlTimingAnchorStore({ configService, logger });
  // The store is dumb; validation and the teacher gate belong to the write,
  // not to persistence — the same split SetAssignments/YamlAssignmentStore use.
  const syllabi = new SyllabusManagementService({
    store: syllabusStore,
    teacherGate,
    curriculum,
    clock,
  });

  const enrollLearner = new EnrollLearner({
    syllabi: syllabusStore, assignments: stores.assignments, curriculum,
    sessions: stores.sessions, timingAnchors: timingAnchorStore, teacherGate, realtime: schoolRealtime, clock, timezone, logger,
  });
  const unenrollLearner = new UnenrollLearner({
    assignments: stores.assignments, curriculum, sessions: stores.sessions,
    teacherGate, realtime: schoolRealtime, clock, logger,
  });

  // --- the school-room panel's keypad (self-service access codes, §4) -------
  // The READ half only: six digits in, a launch card out. It shares every
  // collaborator with `resolveSubjectNext` above — same curriculum instance,
  // same session repository, same launcher map — but computes the plan without
  // ensuring a session, so a child typing a sibling's code cannot open work in
  // that sibling's history. `issueDocument` is handed over for exactly one
  // synchronous question (`canIssueBank`), which is the print-or-screen call
  // the pure card builder is deliberately not allowed to make for itself.
  //
  // `cfg.selfService` is the SAME `school.yml` block `buildAgenda` mints codes
  // from, passed through untouched — one config path, so the room a video goes
  // to and the codes that reach it can never come from two different readings.
  // Wrong-code throttle for the panel keypad. Small on purpose: five wrong
  // codes is already far past a mistyped digit, and the 3/min refill means a
  // child who pauses is never held. Built HERE rather than inside the use case
  // so the bucket is one per process and survives across requests.
  const accessCodeAttemptLimiter = createTokenBucket({
    capacity: 5, refillPerMinute: 3, maxBuckets: 64,
  });

  const resolveAccessCode = new ResolveAccessCode({
    planProjection,
    tokens: stores.tokens,
    attemptLimiter: accessCodeAttemptLimiter,
    kioskFrictionTracker,
    curriculum,
    assignments: stores.assignments,
    sessions: stores.sessions,
    launchers,
    attestations,
    curriculumExceptions: curriculumExceptionStore,
    issueDocument,
    companions,
    roster: schoolRoster,
    selfService: cfg.selfService,
    timezone,
    clock,
    logger,
    launchPreviewTokens,
    getMakeupWork,
  });

  // The WRITE half. `/act` is where a button press earns a real session — the
  // `ensureSession` that `resolveAccessCode` above deliberately does not do —
  // so it takes the SAME session repository and the SAME `newSessionId` the
  // agenda builder opens sessions with, and the same use-case instances the
  // scan path acts through (`issueDocument`, `mediaOrNothing`,
  // `openRemediation`, `donow`, `closeSessionOutcome`). Deliberately NOT
  // routed through `ResolveScanAction` (design D7): every exit from that file
  // prints a thermal slip, and a keypad tap must not put paper in the tray.
  // Boot-cached opt-in: deploy browser support before enabling this flag.
  const mountAcknowledgements = cfg.selfService?.mountAcknowledgements === true;
  let mountReceiptIssuer = null;
  try { mountReceiptIssuer = new HmacSchoolMountReceiptIssuer({ key: mountReceiptKey, householdId, clock: () => clock().getTime() }); }
  catch { if (mountAcknowledgements) logger.error?.('school.selfservice.mount-signing-unavailable', {}); }
  const acknowledgeSelfServiceMount = new AcknowledgeSelfServiceMount({ tokens: stores.tokens, mountReceiptIssuer, clock, logger });
  const runSelfServiceAction = new RunSelfServiceAction({
    mountAcknowledgements, mountReceiptIssuer,
    resolveAccessCode,
    sessions: stores.sessions,
    // The same registry `/resolve` reads the cap from, so a use is counted
    // against the very record it is checked against.
    tokens: stores.tokens,
    issueDocument,
    dispatchMedia: mediaOrNothing,
    openRemediation,
    donow,
    closeSessionOutcome,
    // The SAME launcher map `resolveScanAction` and `resolveAccessCode` get.
    // Without it the panel cannot tell a Portal program (which really does
    // open on this screen) from a `garage-fitness` one, and would tell every
    // child their work was opening in front of them.
    launchers,
    companions, companionHandlers,
    printMakeupAgenda,
    claimMakeupLesson,
    newSessionId,
    clock,
    logger,
  });
  // "Print my next sheet" with no code — the Portal bank strip and the piano
  // kiosk. The SAME resolver the scan path asks, the SAME projection, and the
  // SAME `issueDocument` the keypad's `print` button reaches through the
  // shared `printSessionSheet` helper, so a sheet printed from here is the
  // sheet a scanned subject ticket would have printed.
  const issueSubjectNext = new IssueSubjectNext({
    resolveSubjectNext,
    getLearnerDayCompletion,
    issueDocument,
    // A failed attempt's "Print a fresh sheet" opens its retry through the
    // SAME instance the keypad and the scan path use.
    openRemediation,
    roster: () => schoolRoster.list(),
    rewardFor,
    clock,
    logger,
  });
  const recordLessonCompanionProgress = new RecordLessonCompanionProgress({ companions, handlers: companionHandlers });
  // The escape hatch for a companion whose media is broken: a grown-up reads
  // the finish code out. Built HERE because the code store and `householdId`
  // are here — the same two things `issueDocument` mints against, deliberately
  // the SAME INSTANCE, so the record a reveal reads is the record a print
  // created and a read-along satisfies. The use case never imports the adapter
  // (D1); it is handed one.
  const getCompanionFinishCode = new GetCompanionFinishCode({
    sessions: stores.sessions, curriculum, companionCodes, teacherGate, householdId, clock, logger,
  });
  // The SAME `laserPrinter` every tracked worksheet and receipt prints
  // through, so "is the printer OK?" is asked of the device the child's paper
  // was actually sent to — not a second, separately-configured one that could
  // be healthy while the real one sits jammed.
  const readPrinterHealth = new ReadPrinterHealth({ printer: laserPrinter, logger });

  const listLearnerSessions = new ListLearnerSessions({ sessions: stores.sessions, timezone, clock });
  const listPrintableWorksheetSessions = new ListPrintableWorksheetSessions({ listLearnerSessions, curriculum });

  // The shelf's own use cases need the Books domain (resolver + repository);
  // without them the launcher still answers the agenda, and `/school/books`
  // is simply not mounted (app.mjs guards on `useCases.getBookShelf`).
  const bookShelfUseCases = resolveBook && bookRepository
    ? {
      getBookShelf: new GetBookShelf({ bookLog: stores.bookLog, bookRepository, bookLogLauncher, coverUrlFor: bookCoverUrlFor, clock, logger }),
      // The launcher's dayOf: the write use cases judge "not in the future" on
      // the same study day GetBookShelf counts with (review m1).
      openBookShelfItem: new OpenBookShelfItem({ bookLog: stores.bookLog, resolveBook, clock, dayOf: (iso) => bookLogLauncher.dayOf(iso), logger }),
      recordBookProgress: new RecordBookProgress({ bookLog: stores.bookLog, clock, dayOf: (iso) => bookLogLauncher.dayOf(iso), logger }),
    }
    : {};
  if (!bookShelfUseCases.getBookShelf) {
    logger.warn?.('school.lifecycle.book-shelf-unwired', {
      resolveBook: Boolean(resolveBook), bookRepository: Boolean(bookRepository),
    });
  }

  // The code-free admin door (see IssueDirectLaunch). Deliberately NOT behind
  // `selfService.enabled`: that flag governs the child-facing keypad, and an
  // operator who switches the keypad off needs this MORE, not less.
  const issueDirectLaunch = new IssueDirectLaunch({
    launchers: () => launchers,
    roster: () => schoolRoster.list(),
    logger,
  });
  // The browser's testing door onto the day board: one subject's code,
  // minted exactly as the printed agenda mints it, without the paper.
  const issueSubjectCode = new IssueSubjectCode({
    tokens: stores.tokens, rng: draw, clock, timezone,
    subjectTokenTtlHours: lifecycleCfg.subjectTokenTtlHours ?? 168,
    roster: () => schoolRoster.list(),
    logger,
  });

  // --- the term grid (plan 2026-09-09: school board + reading surfaces) -----
  // One verdict per study day since the term began, replayed honestly through
  // `getLearnerDayCompletion.execute({studyDay})` and cached as derived,
  // disposable rows. Unwired without academic periods: a grid needs a term.
  let termVerdicts = null;
  let getLearnerTerm = null;
  let rebuildLearnerTerm = null;
  if (academicPeriods) {
    termVerdicts = new TermVerdictService({
      stages: readStages,
      getLearnerDayCompletion,
      cache: new YamlTermVerdictCache({ configService, logger }),
      academicPeriods,
      // `lifecycle.board.term: {from, to}` narrows the period for the grid —
      // the Fall semester starts 1 August on paper; the board shows from
      // 1 September. Never widens.
      window: lifecycleCfg.board?.term ?? null,
      timezone, clock, logger, householdSchedule: liveCalendar.schedule,
      makeupPolicy,
      // Freshness comes from invalidation (completion inputs and every School
      // fact, below); this is only the backstop for what nothing announces.
      // At 60 s every 5-minute board poll replayed today and yesterday for
      // each learner (~2 s a read under load, 2026-12-01).
      freshMs: TERM_LIVE_ROW_FRESH_MS,
    });
    // Any completion input makes today's cached row out of date at once, so a
    // payout settled seconds later reads the day as it now is.
    if (realtimeSubscriptionsAvailable && schoolRealtime?.onCompletionInputChanged) {
      schoolRealtime.onCompletionInputChanged((fact) => termVerdicts.invalidate(fact?.learnerId));
    }
    getLearnerTerm = new GetLearnerTerm({ termVerdicts });
    rebuildLearnerTerm = new RebuildLearnerTerm({ termVerdicts, teacherGate, clock, logger });
  } else {
    logger.info?.('school.term-verdicts.unwired', { reason: 'no academicPeriods' });
  }

  const useCases = {
    buildAgenda, issueDocument, issueComposedWorksheet, dispatchMedia, recordMediaCompletion,
    submitPaperWork, gradeSubmission, closeSessionOutcome, openRemediation, replaceRemediation,
    resolvePersonalCard, resolveScanAction, resolveReviewItem, resolveCardScan, reviewHeldCardScan,
    setAssignments, closeLanguageDay,
    previewAgenda, markSessionAbandoned, sweepAnswerSheets, replaceLostAnswerSheet, createLostAnswerSheetTicket,
    invalidateSessionEvidence, recoverMisattributedWorksheet,
    enrollLearner, unenrollLearner, resolveAccessCode, runSelfServiceAction, acknowledgeSelfServiceMount, issueSubjectNext, recordLessonCompanionProgress,
    getLearnerDayCompletion, teacherAgendaDispatch, reprintIssuedArtifact, reprintResultReceiptArtifact, issueCorrectedResultReceipt, manageCurriculumException,
    getPianoLessonGate, manageProgramDayBypass, getCompanionFinishCode, issueDirectLaunch, issueSubjectCode,
    getLearnerTerm, rebuildLearnerTerm,
    ...bookShelfUseCases,
  };

  // The day-read index (SchoolDayReadIndex): the status board's and teacher
  // console's per-learner day answers (the agenda preview here, the teacher
  // day in lifecycle-runtime), kept until new evidence for the learner. Fed by
  // every School fact on the bus; the School router also drops answers on
  // every successful write (`lifecycle-runtime.mjs`). Display reads only:
  // gates, scans and the printed agenda compute their own answers.
  const dayReadIndex = new SchoolDayReadIndex({ logger, stages: readStages });
  if (realtimeSubscriptionsAvailable && typeof schoolRealtime?.onDayReadInputChanged === 'function') {
    schoolRealtime.onDayReadInputChanged(({ learnerId = null, scope = null } = {}) => (
      learnerId ? dayReadIndex.invalidate(learnerId, { scope }) : dayReadIndex.invalidateAll()
    ));
    // The same facts make the term grid's live cells out of date.
    if (termVerdicts) {
      schoolRealtime.onDayReadInputChanged(({ learnerId = null } = {}) => (
        learnerId ? termVerdicts.invalidate(learnerId) : termVerdicts.invalidateAll()
      ));
    }
  }
  const lifecycleAgendaResource = new SchoolLifecycleAgendaResource({
    buildAgenda, previewAgenda, pngRenderer: receiptPngRenderer, roster: schoolRoster,
    previewIndex: dayReadIndex,
    stages: readStages,
    liveStudyDay: () => studyDayForInstant(clock().getTime(), { timezone }),
  });
  const lifecycleReadService = new SchoolLifecycleReadService({
    sessions: stores.sessions,
    listLearnerSessions,
    listPrintableWorksheetSessions,
    reviewQueue: stores.reviewQueue,
    curriculum,
    assignments: stores.assignments,
  });
  const lifecycleSyllabusService = new SchoolLifecycleSyllabusService({ syllabi });
  const router = createSchoolLifecycleRouter({
    practiceAssessments,
    ...useCases,
    lifecycleAgendaResource,
    lifecycleReadService,
    lifecycleSyllabusService,
    logger,
  });

  // Mounted at `/api/v1/school/self-service` by app.mjs, inside this same
  // `lifecycle.enabled` gate — a panel configured `mode: locked` against a
  // disabled lifecycle would otherwise show a keypad whose /resolve 404s, and
  // per-screen lock config ships independently of `school.yml`.
  //
  // `selfService.enabled` GATES THE ROUTER, not just minting. `BuildAgenda`
  // reads the same flag to decide whether to print a code beside a lesson, but
  // codes already on paper stay live until `accessCodeExpiresAt` — up to a
  // whole study day. Without this gate, an operator who switches the feature
  // off because something is wrong keeps serving the thing they just switched
  // off, for every sheet already in a child's hands. A 404 here is a contract
  // the panel already handles: it shows the degraded sentence and a retry, so
  // the child gets words and a way forward rather than a dead keypad.
  //
  // Household app config is cached in memory at startup, so flipping this in
  // `school.yml` needs a restart to take effect.
  const selfServiceEnabled = cfg.selfService?.enabled === true;
  const selfServiceRouter = selfServiceEnabled
    ? createSchoolSelfServiceRouter({
      resolveCompanionLearner:async id=>(await companions.get(id))?.learnerId??null,
      authorizeKioskAction,
      resolveAccessCode,
      runSelfServiceAction,
      acknowledgeSelfServiceMount, mountReceiptIssuer,
      recordLessonCompanionProgress,
      readPrinterHealth,
      curriculum,
      // "Print my next sheet" lives on the panel's sanctioned surface, so the
      // locked panel still never calls /lifecycle.
      issueSubjectNext,
    })
    : null;
  if (!selfServiceEnabled) {
    logger.info?.('school.lifecycle.self-service-off', { reason: 'selfService.enabled is not true' });
  }

  // Only when the doubles exist; the factory itself also refuses to register a
  // route for a device it was not handed.
  const devicesRouter = useVirtual
    ? createSchoolVirtualDevicesRouter({
      consoleOperations: new VirtualSchoolDeviceConsole({
        ...devices,
        getFormMap: (formId) => stores.formMaps.get(formId),
      }),
      logger,
    })
    : null;

  logger.info?.('school.lifecycle.ready', {
    virtualDevices: useVirtual,
    media: Boolean(dispatchMedia),
    receipts: receipts.wired,
    economy: lifecycleCfg.economy?.enabled === true,
    launchers: [...launchers.keys()],
  });

  return {
    wired: true,
    // The cold-read stage timer (Task 2's marks inside the projections use it).
    readStages,
    // The live plan projection, for consumers composed outside this module:
    // the teacher day digest (`lifecycle-runtime.mjs`) reads teacher holds off
    // the same plan the agenda prints from.
    planProjection,
    // The day-read index, for the teacher day digest and the School router's
    // write hook (`lifecycle-runtime.mjs`).
    dayReadIndex,
    // The past-day program status memo, for the same write hook.
    pastDayStatuses,
    // The agenda resource, for the post-start warm-up of the board's previews.
    agendaResource: lifecycleAgendaResource,
    // The thermal notice printer, for the scan consumer's per-feed slips
    // (`app.mjs` wires that consumer against this module's own stores).
    receipts,
    reason: null,
    handlesCode: (code) => isSchoolToken(code),
    handleScan: ({ code, device = null }) => resolveScanAction.execute({ code, device }),
    handleWorksheetScan: ({ platform, externalId, device = null }) => recordPrintedActivityScan.execute({ platform, externalId, device }),
    reporter: new WorkSessionReporter({
      curriculum, sessions: stores.sessions, assignments: stores.assignments,
      reviewQueue: stores.reviewQueue, clock, logger,
    }),
    router,
    devicesRouter,
    selfServiceRouter,
    useCases,
    // `curriculum` is the read model every use case above shares — the same
    // cache, so a caller reading a unit sees exactly what the console saw.
    // `printDocuments`/`allocationStore` are the SAME instances `issueDocument`
    // writes through (Task 7, spec §9) — exposed so app.mjs's scan-consumption
    // wiring (`ResolveCardScan`) reads/writes the identical allocation records
    // rather than a second store pointed at a directory that could drift.
    stores: {
      ...stores, curriculum, printDocuments, allocationStore, heldCardScans, worksheetInstances, companions, issuedArtifacts, curriculumExceptionStore,
      programDayBypassStore, bookRepository,
    },
    // The `RenderPrintDocument` instance the print-document pipeline shares
    // between `issueDocument`'s tracked-quiz path and any other caller (proof
    // renders from a future admin surface) — exposed for the same reuse
    // reason as `stores.printDocuments`/`stores.allocationStore` above.
    renderPrintDocument,
    renderIssuedArtifact,
    // The program launchers, exposed so a caller can ask each one how it is
    // ENTERED (`entryAction`) without re-deriving the registry. app.mjs uses
    // this for the startup reachability report — the fast signal that pairs
    // with the per-projection fault.
    launchers,
    devices,
    // The renderers this console built, exposed for inspection. `receipt` is
    // the ESC/POS text renderer (fallback + transcript source now, not the
    // print path); `receiptPng` is the raw canvas renderer the preview route
    // draws with; `receiptPrint` is what `receipts` actually prints through —
    // the raster-with-fallback wrapper when built, `receipt` alone otherwise.
    // None of the three is reachable any other way, and a caller that wants
    // to know whether a document can be drawn on 58mm tape should ask the one
    // that will draw it.
    renderers: {
      document: documentRenderer, receipt: receiptRenderer,
      receiptPng: receiptPngRenderer, receiptPrint: receiptPrintRenderer,
    },
    renderReceiptArtifact: receiptArtifactRenderer?.render ?? null,
    // Null when no eventBus was wired (see above) — `app.mjs` calls
    // `schoolLifecycle.donowSchoolBridge?.stop()` on shutdown, same
    // conditional-on-existence pattern as its other graceful-shutdown hooks.
    donowSchoolBridge,
    fitnessSchoolAssessmentBridge,
    closeLanguageDay,
    // Read-only completion status ("is this learner done for today?") and
    // its push-on-transition bridge — same null-when-unwired,
    // optional-chained-on-shutdown convention as `donowSchoolBridge` above.
    getLearnerDayCompletion,
    termVerdicts,
    // A learner's work sessions (the earnings preview's per-unit evidence).
    listLearnerSessions,
    // The house's own days off, validated once above and shared. Every surface
    // that asks "was anyone asked to work that day?" answers from THIS value —
    // the agenda, the term grid, and now the reading wall — so a vacation
    // cannot be in force on one and absent from another. Exposed rather than
    // left to each caller to re-read `cfg.calendar` for itself, which is how
    // two surfaces come to disagree about Christmas. `householdSchedule` is the
    // value as of now (a getter); a consumer built once reads
    // `liveCalendar.schedule` per call instead, so a console edit reaches it.
    get householdSchedule() { return liveCalendar.schedule(); },
    liveCalendar,
    realtime: schoolRealtime,
    bookLogLauncher,
    gratitudeLauncher,
    gratitudeStore: stores.gratitudes,
    gratitudeAssignments: stores.assignments,
    debriefLauncher,
    debriefStore: stores.debriefs,
    debriefConfig: debriefConfigOf(cfg),
    schoolCompletionBridge,
    pianoLessonCeremonyBridge,
    // The economy's coins-changed forwarded to the Portal; null when unwired.
    coinsChangedRelay,
    // The story-time launcher by name, for the living-room reading session.
    // Exposed rather than reached for through `launchers` because two callers
    // need DIFFERENT things off it and both must have the SAME instance: the
    // interceptor asks `status()` to derive the assignment/browsing mode, and
    // `RecordStoryRead` takes `studyDay()` as its shard key. A second launcher
    // wired with its own timezone would file a 10pm read under tomorrow while
    // this one still read today — the count would never rise and nothing would
    // error. One instance is what makes that impossible.
    storyTimeLauncher: launchers.get(STORY_TIME_PROGRAM_ID) ?? null,
    // The book-log launcher by name, for the same "one instance" reason as
    // `storyTimeLauncher` above. The teacher's reading verbs need it to answer
    // ONE question — what window does this child's obligation count over — so
    // that re-dating a day out of the counted week can be recognised as making
    // the record smaller. A second launcher with its own timezone would draw
    // that window a day off, and the child would be told about a correction
    // that changed nothing (or, worse, not told about one that did).
    bookLogLauncher,
    // The SAME gate `gradeSubmission`/`closeSessionOutcome`/`resolveReviewItem`/
    // `setAssignments` already assert through — exposed so `app.mjs` can wire
    // Task 6's `CloseAcademicPeriod` (a parent-only write, same rule) without
    // constructing a second `GrownUpGate` against a possibly-stale roster read.
    grownUps,
    // The console write predicate — exposed for the same reason as grownUps:
    // app.mjs wires CloseAcademicPeriod and PrintService with THIS instance.
    teacherGate,
    // The same override store CloseSessionOutcome grades against — the
    // routes read/write THIS instance so a PUT is live at the next close.
    passOverrides,
    // The guarded save/archiveGuarded wrapper the router calls (never the raw
    // `YamlSyllabusStore`) — exposed for the same "same instance, not a second
    // one" reason as `passOverrides` above.
    syllabi,
  };
}

export default createSchoolLifecycle;
