import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { FitnessVoiceMemoService } from "./FitnessVoiceMemoService.mjs";
import { FilesystemVoiceMemoArtifactStore } from "../../adapters/FilesystemVoiceMemoArtifactStore.mjs";
import { ARTIFACT_STATES } from "../../domain/services/voiceMemoArtifactLifecycle.mjs";

/**
 * 2026-12-02: one recording was uploaded three times within 36 seconds (the
 * review panel's Retry re-sent the stored blob). Each upload minted a new
 * artifact, paid for a new Whisper call, and appended a new memo to the ended
 * session — two of the three transcripts were hallucinations. The same bytes
 * for the same session inside the window are one memo, not three.
 */

const AUDIO = Buffer.from('the same spoken words, byte for byte');
const SESSION_ID = 'fs_20261202140623';

let dataDir, store, logs, now;

function recordingLogger(sink) {
  const push = (level) => (event, data) => sink.push({ level, event, data });
  return { info: push('info'), warn: push('warn'), error: push('error'), debug: push('debug') };
}

function endedSessions() {
  return {
    getSession: vi.fn(async () => ({ endTime: 1 })),
    appendVoiceMemo: vi.fn(async (sessionId, hid, memo) => memo),
  };
}

function makeService({ transcribeVoiceMemo, sessions = endedSessions() } = {}) {
  const service = new FitnessVoiceMemoService({
    transcription: { transcribeVoiceMemo },
    sessions,
    artifacts: store,
    clock: { now: () => now },
    logger: recordingLogger(logs),
  });
  return { service, sessions };
}

const transcriptOk = () => vi.fn(async () => ({
  transcriptRaw: 'used fifteens and tens', transcriptClean: 'Used 15s and 10s.', durationSeconds: 9,
}));

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fitness-vm-dup-'));
  logs = [];
  now = Date.parse('2026-12-02T22:41:06Z');
  store = new FilesystemVoiceMemoArtifactStore({
    configService: {
      getDataDir: () => dataDir,
      getDefaultHouseholdId: () => 'default',
      getHouseholdPath: (relative) => path.join(dataDir, 'household', relative),
    },
    clock: () => now,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  });
});

describe('an identical re-upload for the same session', () => {
  it('returns the existing memo: no new artifact, no second transcription, no second append', async () => {
    const transcribeVoiceMemo = transcriptOk();
    const { service, sessions } = makeService({ transcribeVoiceMemo });

    const first = await service.transcribe({ audioBuffer: AUDIO, mimeType: 'audio/webm', sessionId: SESSION_ID });
    now += 20_000;
    const second = await service.transcribe({ audioBuffer: Buffer.from(AUDIO), mimeType: 'audio/webm', sessionId: SESSION_ID });

    expect(first.kind).toBe('transcribed');
    expect(second.kind).toBe('transcribed');
    expect(second.memo.memoId).toBe(first.memo.memoId);
    expect(second.memo.transcriptClean).toBe('Used 15s and 10s.');
    expect(transcribeVoiceMemo).toHaveBeenCalledTimes(1);
    expect(sessions.appendVoiceMemo).toHaveBeenCalledTimes(1);
    expect(store.list(null, { sessionId: SESSION_ID })).toHaveLength(1);

    const ignored = logs.filter((entry) => entry.event === 'fitness.voice_memo.duplicate_ignored');
    expect(ignored).toHaveLength(1);
    expect(ignored[0].data).toMatchObject({ existingRef: first.memo.memoId, sessionId: SESSION_ID });
    expect(ignored[0].data.ref).toBe(first.memo.memoId);
    // Diagnostics only — never the transcript.
    expect(JSON.stringify(ignored[0].data)).not.toContain('15s');
  });

  it('re-runs a failed capture in place rather than minting a second artifact', async () => {
    let fail = true;
    const transcribeVoiceMemo = vi.fn(async () => {
      if (fail) { const error = new Error('upstream'); error.status = 503; throw error; }
      return { transcriptRaw: 'ok', transcriptClean: 'Ok.', durationSeconds: 2 };
    });
    const { service } = makeService({ transcribeVoiceMemo });

    const failed = await service.transcribe({ audioBuffer: AUDIO, mimeType: 'audio/webm', sessionId: SESSION_ID });
    expect(failed.kind).toBe('transcription_failed');
    fail = false;
    now += 30_000;
    const retried = await service.transcribe({ audioBuffer: AUDIO, mimeType: 'audio/webm', sessionId: SESSION_ID });

    expect(retried.kind).toBe('transcribed');
    expect(retried.memo.memoId).toBe(failed.artifact.ref);
    expect(store.list(null, { sessionId: SESSION_ID })).toHaveLength(1);
    expect(store.get(null, failed.artifact.ref).state).toBe(ARTIFACT_STATES.TRANSCRIBED);
  });

  it('treats the same bytes as new once the window has passed', async () => {
    const transcribeVoiceMemo = transcriptOk();
    const { service } = makeService({ transcribeVoiceMemo });

    const first = await service.transcribe({ audioBuffer: AUDIO, mimeType: 'audio/webm', sessionId: SESSION_ID });
    now += 11 * 60_000;
    const later = await service.transcribe({ audioBuffer: AUDIO, mimeType: 'audio/webm', sessionId: SESSION_ID });

    expect(later.memo.memoId).not.toBe(first.memo.memoId);
    expect(transcribeVoiceMemo).toHaveBeenCalledTimes(2);
  });

  it('does not match a different session or different bytes', async () => {
    const transcribeVoiceMemo = transcriptOk();
    const { service } = makeService({ transcribeVoiceMemo });

    const first = await service.transcribe({ audioBuffer: AUDIO, mimeType: 'audio/webm', sessionId: SESSION_ID });
    const otherSession = await service.transcribe({ audioBuffer: AUDIO, mimeType: 'audio/webm', sessionId: 'fs_other' });
    const otherBytes = await service.transcribe({ audioBuffer: Buffer.from('a new take'), mimeType: 'audio/webm', sessionId: SESSION_ID });

    const refs = new Set([first.memo.memoId, otherSession.memo.memoId, otherBytes.memo.memoId]);
    expect(refs.size).toBe(3);
    expect(transcribeVoiceMemo).toHaveBeenCalledTimes(3);
  });
});
