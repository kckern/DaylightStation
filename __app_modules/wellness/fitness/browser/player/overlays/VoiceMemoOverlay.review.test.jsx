// The review panel after a fresh recording (2026-12-02 incident). A
// "Retry Transcription" button sat beside Redo with a near-identical circular
// arrow. Pressed twice in place of Redo, it re-POSTed the SAME captured blob to
// the capture endpoint each time: one recording became three memos with
// identical bytes, two of them Whisper hallucinations, all appended to the
// session. A memo in review already has its transcript; nothing on this panel
// may send the captured audio again, and every panel action must be logged.
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, act } from '@testing-library/react';

const noop = () => {};
const recorder = vi.hoisted(() => ({ retryTranscription: null }));
const logs = vi.hoisted(() => ({ playbackLog: null }));

vi.mock('@/lib/logging/singleton.js', () => {
  const make = () => ({ log: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, sampled: () => {}, child: () => make() });
  return { getDaylightLogger: () => make() };
});
vi.mock('../../../../../../__capabilities/playback/browser/contracts.mjs', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, playbackLog: (...args) => logs.playbackLog(...args) };
});
vi.mock('../../context/FitnessContext.jsx', () => ({
  __esModule: true,
  useFitnessContext: () => ({ pauseMusicPlayer: () => {}, resumeMusicPlayer: () => {} }),
  useFitness: () => ({ pauseMusicPlayer: () => {}, resumeMusicPlayer: () => {} }),
}));
vi.mock('../panels/hooks/useVoiceMemoRecorder.js', () => ({
  __esModule: true,
  default: () => ({
    isRecording: false, recordingDuration: 0, uploading: false, error: null, setError: () => {},
    startRecording: () => {}, stopRecording: () => {}, cancelUpload: () => {},
    retryTranscription: (...args) => recorder.retryTranscription(...args),
    // The captured payload was still stashed after a successful upload.
    hasAudioBlob: true, savedArtifact: null,
  }),
}));
vi.mock('../../shared/index.js', () => ({ MicLevelIndicator: () => null }));

import VoiceMemoOverlay from './VoiceMemoOverlay.jsx';

const MEMO = { memoId: 'memo-1', transcriptClean: 'Used 15s and 10s today.', transcriptRaw: 'Used 15s and 10s today.',
  createdAt: Date.now() - 5000, sessionElapsedSeconds: 1845 };

function renderReview(overrides = {}) {
  const props = {
    overlayState: { open: true, mode: 'review', memoId: 'memo-1', autoAccept: true, startedAt: Date.now() },
    voiceMemos: [MEMO],
    onClose: vi.fn(), onOpenReview: noop, onOpenList: noop, onOpenRedo: vi.fn(),
    onRemoveMemo: vi.fn(), onAddMemo: noop, onReplaceMemo: vi.fn(),
    sessionId: 'session-fixture', playerRef: { current: null },
    ...overrides,
  };
  render(<VoiceMemoOverlay {...props} />);
  return props;
}

const reviewEvents = () => logs.playbackLog.mock.calls
  .map(([, payload]) => payload)
  .filter((payload) => payload?.event === 'review-action');

describe('VoiceMemoOverlay review panel', () => {
  beforeEach(() => {
    recorder.retryTranscription = vi.fn(async () => ({ memoId: 'dup' }));
    logs.playbackLog = vi.fn();
  });
  afterEach(() => cleanup());

  it('offers no action that re-sends the already-transcribed capture', () => {
    const props = renderReview({ overlayState: { open: true, mode: 'review', memoId: 'memo-1', autoAccept: false, startedAt: Date.now() } });
    const actions = document.body.querySelector('.voice-memo-overlay__actions');
    expect(actions).not.toBeNull();
    expect(actions.querySelector('.voice-memo-overlay__icon-btn--retry')).toBeNull();
    for (const button of actions.querySelectorAll('button')) fireEvent.click(button);
    expect(recorder.retryTranscription).not.toHaveBeenCalled();
    expect(props.onReplaceMemo).not.toHaveBeenCalled();
  });

  it('logs Keep, Redo, Delete and Close as review actions', () => {
    for (const selector of [
      '.voice-memo-overlay__icon-btn--keep',
      '.voice-memo-overlay__actions .voice-memo-overlay__icon-btn--redo',
      '.voice-memo-overlay__actions .voice-memo-overlay__icon-btn--delete',
      '.voice-memo-overlay__close',
    ]) {
      renderReview();
      fireEvent.click(document.body.querySelector(selector));
      cleanup();
    }
    const events = reviewEvents();
    expect(events.map((payload) => payload.action)).toEqual(['keep', 'redo', 'delete', 'close']);
    for (const payload of events) {
      expect(payload.memoId).toBe('memo-1');
      expect(typeof payload.msSinceOpen).toBe('number');
    }
  });

  it('logs the auto-accept firing as its own review action', () => {
    vi.useFakeTimers();
    try {
      const props = renderReview();
      act(() => { vi.advanceTimersByTime(8200); });
      expect(props.onClose).toHaveBeenCalled();
      expect(reviewEvents().map((payload) => payload.action)).toEqual(['auto-accept']);
    } finally {
      vi.useRealTimers();
    }
  });
});
