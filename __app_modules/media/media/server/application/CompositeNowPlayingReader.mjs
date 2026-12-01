/**
 * CompositeNowPlayingReader — one "what is on each screen now" view from
 * several sources: fleet device-state (LivenessNowPlayingReader) first, then
 * play/log-reporting sessions (PlayLedgerRecorder.nowPlaying), which are the
 * only live signal for browsers and kiosks. The first reader to name a device
 * wins, with every row it gives for that device (one per player session).
 * A failing reader is skipped; only when all fail does list() throw, so
 * the caller can say it does not know.
 */
export class CompositeNowPlayingReader {
  #readers;

  /** @param {Array<{list: Function}>} readers */
  constructor(readers) {
    this.#readers = (readers || []).filter((r) => typeof r?.list === 'function');
  }

  async list() {
    const seen = new Set();
    const out = [];
    let failures = 0;
    for (const reader of this.#readers) {
      let rows;
      try {
        rows = (await reader.list()) || [];
      } catch {
        failures += 1;
        continue;
      }
      // A reader may list several rows for one device (two player sessions on a
      // phone): all of them are kept, newest first as the reader gave them. A
      // later reader adds nothing for a device an earlier one named.
      const named = new Set();
      for (const row of rows) {
        if (!row?.deviceId || seen.has(row.deviceId)) continue;
        named.add(row.deviceId);
        out.push(row);
      }
      for (const deviceId of named) seen.add(deviceId);
    }
    if (this.#readers.length && failures === this.#readers.length) {
      throw new Error('no now-playing source could be read');
    }
    return out;
  }
}

export default CompositeNowPlayingReader;
