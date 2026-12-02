// The TV's volume around a call: read the level it had, duck to 5, and put the
// same level back afterwards. 50 is used only when the read failed. restore()
// waits for an in-flight duck, so a call that ends before the duck write lands
// still ends on the pre-call level and a late duck can never leave the TV at 5.
const DUCK_LEVEL = 5;
const FALLBACK_LEVEL = 50;
const TOLERANCE = 2;

export function createVolumeDuck({ api, deviceId, logger }) {
  const base = `api/v1/device/${deviceId}/volume`;
  let preCallVolume = null;
  let ducking = null;
  let restored = false;

  const run = async () => {
    try {
      const reading = await api(base);
      const level = Number(reading?.level);
      if (Number.isFinite(level)) preCallVolume = level;
      else logger.warn('homeline.volume.read-failed', { deviceId, error: 'no level in reading' });
    } catch (err) {
      logger.warn('homeline.volume.read-failed', { deviceId, error: err.message });
    }
    logger.info('volume-duck', { deviceId, level: DUCK_LEVEL, preCallVolume });
    try { await api(`${base}/${DUCK_LEVEL}`); } catch (err) {
      logger.warn('volume-duck-failed', { deviceId, error: err.message });
    }
  };

  return {
    duck() { ducking ||= run(); return ducking; },
    async restore() {
      if (restored || !ducking) return; // never ducked: nothing to put back
      restored = true;
      await ducking; // the restore always lands after the duck write
      const to = preCallVolume ?? FALLBACK_LEVEL;
      try { await api(`${base}/${to}`); } catch (err) {
        logger.warn('volume-restore-failed', { deviceId, error: err.message });
        logger.info('homeline.volume.restored', { from: DUCK_LEVEL, to, confirmed: false });
        return;
      }
      let confirmed = false;
      try {
        const reading = await api(base);
        confirmed = Math.abs(Number(reading?.level) - to) <= TOLERANCE;
      } catch { confirmed = false; }
      logger.info('homeline.volume.restored', { from: DUCK_LEVEL, to, confirmed });
    },
  };
}
