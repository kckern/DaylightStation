import { useEffect, useMemo, useState } from 'react';
import getLogger from '../../../../../../../frontend/src/lib/logging/Logger.js';
import { DaylightAPI } from '../../../../../../../frontend/src/lib/api.mjs';
import { pieceStarted } from '../../desk/deskModel.js';

/**
 * The player's started pieces by score id, as the home strip projects them (`GET activity/desk/:userId`,
 * every piece with progress). An empty map with no player, while loading, or when the read fails: a
 * poster with no entry simply draws no rail. Re-read whenever the grid mounts, so a poster is fresh
 * after the player comes back from a score.
 */
export default function usePlayerPieces(userId) {
  const logger = useMemo(() => getLogger().child({ component: 'piano-sheetmusic' }), []);
  const [pieces, setPieces] = useState(() => new Map());
  useEffect(() => {
    setPieces(new Map());
    if (!userId) return undefined;
    let live = true;
    DaylightAPI(`api/v1/piano/activity/desk/${encodeURIComponent(userId)}`)
      .then((res) => {
        if (!live) return;
        const started = (Array.isArray(res?.pieces) ? res.pieces : []).filter(pieceStarted);
        setPieces(new Map(started.map((piece) => [piece.scoreId, piece])));
        logger.debug('piano.score-grid.progress-loaded', { userId, started: started.length });
      })
      .catch((error) => {
        if (!live) return;
        logger.warn('piano.score-grid.progress-failed', { userId, error: error?.message, status: error?.status });
      });
    return () => { live = false; };
  }, [userId, logger]);
  return pieces;
}
