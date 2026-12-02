/**
 * Whisper treats its prompt as the transcript that came before the audio, and
 * now and then it carries on reading it aloud. 2026-12-02: a workout memo came
 * back as "<participant>. Additional terms. YUVI. I think I did lighter weight…"
 * and the cleanup pass kept the echo. The echo must never reach a saved memo.
 */
import { describe, it, expect } from 'vitest';
import { buildTranscriptionContext, stripPromptEcho, fitnessTranscriptionProfile } from './fitness.mjs';

const CONTEXT = {
  currentShow: 'Strength Series', currentEpisode: 'Upper Body',
  householdMembers: ['Test Rider', 'Second Rider'],
  activeUsers: ['Test Rider'],
};
const PROMPT = buildTranscriptionContext(CONTEXT);

describe('stripPromptEcho', () => {
  it('the profile exposes it, so the transcription service applies it', () => {
    expect(fitnessTranscriptionProfile.stripPromptEcho).toBe(stripPromptEcho);
  });

  it('removes the observed leading echo of the prompt', () => {
    const raw = 'Test Rider. Additional terms. YUVI. I think I did lighter weight or body weight for most of these.';
    expect(stripPromptEcho(raw, PROMPT)).toBe('I think I did lighter weight or body weight for most of these.');
  });

  it('removes an echo of the scaffold labels in any case and punctuation', () => {
    const raw = 'additional terms: Yuvi, cadence, heart rate. Participants present in this session, Test Rider. Legs were done.';
    expect(stripPromptEcho(raw, PROMPT)).toBe('Legs were done.');
  });

  it('returns empty when the whole transcript is the echo', () => {
    expect(stripPromptEcho('Additional terms. YUVI, Cadence.', PROMPT)).toBe('');
  });

  it('keeps a memo that merely starts with a vocabulary word', () => {
    // No scaffold label in the leading run: this is the rider talking.
    const raw = 'Cadence. I held ninety the whole climb.';
    expect(stripPromptEcho(raw, PROMPT)).toBe(raw);
    const named = 'Test Rider, great job on the sprint.';
    expect(stripPromptEcho(named, PROMPT)).toBe(named);
  });

  it('leaves an ordinary memo and non-string input untouched', () => {
    const raw = 'I used 15s, 15s and 10s for most of what I did.';
    expect(stripPromptEcho(raw, PROMPT)).toBe(raw);
    expect(stripPromptEcho('', PROMPT)).toBe('');
    expect(stripPromptEcho(null, PROMPT)).toBe(null);
    expect(stripPromptEcho(raw, '')).toBe(raw);
  });
});
