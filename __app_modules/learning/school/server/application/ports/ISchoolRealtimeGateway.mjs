/**
 * Semantic realtime boundary used by School workflows.
 *
 * Topic names, event-bus method names, and wire payload decoding belong to
 * the adapter. School applications only describe facts they observe or
 * announcements they need to make.
 */
export class ISchoolRealtimeGateway {
  bookScanAvailable(_intent) { throw new Error('bookScanAvailable not implemented'); }
  onLanguageDayCompleted(_handler) { throw new Error('onLanguageDayCompleted must be implemented'); }
  onApprovedLaunchDispatched(_handler) { throw new Error('onApprovedLaunchDispatched must be implemented'); }
  onFitnessActivityAccepted(_handler) { throw new Error('onFitnessActivityAccepted must be implemented'); }
  onFitnessActivityAssessed(_handler) { throw new Error('onFitnessActivityAssessed must be implemented'); }
  onPianoLessonCompleted(_handler) { throw new Error('onPianoLessonCompleted must be implemented'); }
  onPianoChallengeCompleted(_handler) { throw new Error('onPianoChallengeCompleted must be implemented'); }
  onSessionOutcomeRecorded(_handler) { throw new Error('onSessionOutcomeRecorded must be implemented'); }
  onCompletionInputChanged(_handler) { throw new Error('onCompletionInputChanged must be implemented'); }
  onCompletionStateObserved(_handler) { throw new Error('onCompletionStateObserved must be implemented'); }
  /**
   * Anything that can change what a learner's day reads like on the status
   * board: `{learnerId}`, or `{learnerId: null}` for the whole household.
   * Optional; returns the unsubscribe.
   */
  onDayReadInputChanged(_handler) { return () => {}; }
  /** A learner's coins changed (the economy's fact). Optional. */
  onCoinsChanged(_handler) { return () => {}; }
  onPrintSheet(_readerConfig, _handler) { throw new Error('onPrintSheet must be implemented'); }
  languageDayCompleted(_fact) { throw new Error('languageDayCompleted must be implemented'); }
  cardPracticeDayCompleted(_fact) { /* optional */ }
  sessionOutcomeRecorded(_fact) { throw new Error('sessionOutcomeRecorded must be implemented'); }
  sessionGradeChanged(_fact) { throw new Error('sessionGradeChanged must be implemented'); }
  /** A sheet was printed for a session — the board's disc turns amber on this. Optional. */
  sessionIssued(_fact) { /* optional */ }
  assignmentsChanged(_fact) { throw new Error('assignmentsChanged must be implemented'); }
  completionStateObserved(_fact) { throw new Error('completionStateObserved must be implemented'); }
  schoolCeremony(_announcement) { throw new Error('schoolCeremony must be implemented'); }
  programDayBypassChanged(_announcement) { throw new Error('programDayBypassChanged must be implemented'); }
  /** Tell the Portal a learner's coins changed. Optional. */
  coinsChanged(_announcement) { /* optional */ }
  /** Forward `onCoinsChanged` to `coinsChanged`. Optional; returns the unsubscribe. */
  relayCoinsChanged() { return () => {}; }
  storyReadRecorded(_announcement) { throw new Error('storyReadRecorded must be implemented'); }
  printedActivityScanned(_announcement) { /* optional */ }
  workCompleted(_announcement) { /* optional */ }
  mediaLessonCompleted(_announcement) { /* optional */ }
  recordChanged(_change) { /* optional */ }
  readingRoomChanged(_location, _announcement) { throw new Error('readingRoomChanged must be implemented'); }
  printAgendaReady(_announcement) { throw new Error('printAgendaReady must be implemented'); }
  cardPrinted(_announcement) { /* optional */ }
  printScanResolved(_announcement) { throw new Error('printScanResolved must be implemented'); }
}

export default ISchoolRealtimeGateway;
