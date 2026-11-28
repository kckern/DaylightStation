import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const recorderState = vi.hoisted(() => ({ isRecording: false }));
vi.mock('../VoiceCapture/useMediaRecorderCapture.js', () => {
  const state = recorderState;
  return {
    useMediaRecorderCapture: () => ({
      isRecording: state.isRecording,
      durationMs: 1200,
      levelRef: { current: 0 },
      error: null,
      start: vi.fn(async () => { state.isRecording = true; }),
      stop: vi.fn(async () => { state.isRecording = false; return { blob: new Blob(['x']), durationMs: 1200, mimeType: 'audio/webm' }; }),
    }),
  };
});
vi.mock('../../lib/diagnostics/feedbackApi.js', () => ({
  submitFeedback: vi.fn(async () => ({ id: 'f1', transcriptStatus: 'pending' })),
  pollFeedbackTranscript: vi.fn(async () => ({ id: 'f1', transcriptStatus: 'done', transcript: 'It stutters.' })),
  deleteFeedback: vi.fn(async () => ({ ok: true })),
  getFeedbackCooldown: vi.fn(async () => ({ locked: false, until: null, reason: null })),
}));

import { submitFeedback, pollFeedbackTranscript, deleteFeedback, getFeedbackCooldown } from '../../lib/diagnostics/feedbackApi.js';
import FeedbackOverlay from './FeedbackOverlay.jsx';

beforeEach(() => { submitFeedback.mockClear(); pollFeedbackTranscript.mockClear(); deleteFeedback.mockClear(); getFeedbackCooldown.mockClear(); recorderState.isRecording = false; });

describe('FeedbackOverlay', () => {
  it('records, submits, polls, and shows the transcript; pauses/resumes music', async () => {
    const onPauseMusic = vi.fn(); const onResumeMusic = vi.fn(); const onClose = vi.fn();
    render(<FeedbackOverlay open app="piano" onClose={onClose} onPauseMusic={onPauseMusic} onResumeMusic={onResumeMusic} />);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /record/i })); });
    expect(onPauseMusic).toHaveBeenCalledTimes(1);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /stop/i })); });
    await waitFor(() => expect(screen.getByText('It stutters.')).toBeInTheDocument());
    expect(submitFeedback).toHaveBeenCalledWith(expect.objectContaining({ app: 'piano' }));
    expect(pollFeedbackTranscript).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /keep/i }));
    expect(onResumeMusic).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('Redo deletes the saved item and returns to recording', async () => {
    render(<FeedbackOverlay open app="piano" onClose={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /record/i })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /stop/i })); });
    await waitFor(() => expect(screen.getByText('It stutters.')).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /redo/i })); });
    expect(deleteFeedback).toHaveBeenCalledWith({ app: 'piano', id: 'f1' });
  });

  it('opens paused when the screen is cooling down: no recording, says until when', async () => {
    getFeedbackCooldown.mockResolvedValueOnce({ locked: true, until: '2026-11-28T18:45:00.000Z', reason: 'silly' });
    render(<FeedbackOverlay open app="piano" onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/Recording is paused until/)).toBeInTheDocument());
    const record = screen.getByRole('button', { name: /record/i });
    expect(record).toBeDisabled();
    await act(async () => { fireEvent.click(record); });
    expect(submitFeedback).not.toHaveBeenCalled();
  });

  it('a silly verdict hides Redo and shows the pause', async () => {
    pollFeedbackTranscript.mockResolvedValueOnce({
      id: 'f1', transcriptStatus: 'done', transcript: 'blah blah',
      review: { verdict: 'silly', cooldownUntil: '2026-11-28T18:45:00.000Z' },
    });
    render(<FeedbackOverlay open app="piano" onClose={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /record/i })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /stop/i })); });
    await waitFor(() => expect(screen.getByText('blah blah')).toBeInTheDocument());
    expect(screen.getByText(/Recording is paused until/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /redo/i })).toBeNull();
  });

  it('a 429 refusal from the server shows the pause instead of an error', async () => {
    const refusal = Object.assign(new Error('HTTP 429'), { status: 429, body: { error: 'cooldown', until: '2026-11-28T18:45:00.000Z' } });
    submitFeedback.mockRejectedValueOnce(refusal);
    render(<FeedbackOverlay open app="piano" onClose={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /record/i })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /stop/i })); });
    await waitFor(() => expect(screen.getByText(/Recording is paused until/)).toBeInTheDocument());
    expect(screen.queryByText(/HTTP 429/)).toBeNull();
  });
});
