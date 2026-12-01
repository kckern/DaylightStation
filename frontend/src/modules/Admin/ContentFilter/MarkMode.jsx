import { useEffect, useRef, useState } from 'react';
import { createAppLogger } from '../../../lib/ui/index.js';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';
import { markMode, markLabel } from './markMode.js';
import { usePendingMark } from './markStore.js';

const logger = createAppLogger('admin').child('content-filter');
const POLL_MS = 100;

/**
 * What I and O will do now, in the strip caption's left slot (markMode.js): this part's edges, a new
 * part, or the new part being marked. It reads the playhead every 100 ms and the pending mark. Not a
 * live region: it changes as the film plays, and the key bar is the page's one voice.
 * `fixed`: a mode that does not follow the playhead (a part being added keeps I / O for its own edges).
 */
export function MarkMode({ part = null, adjustable = true, index = null, ratingKey = null, fixed = null }) {
  const pending = usePendingMark();
  const [t, setT] = useState(() => previewStore.currentTime());
  useEffect(() => {
    if (fixed) return undefined;
    const timer = setInterval(() => setT(previewStore.currentTime()), POLL_MS);
    return () => clearInterval(timer);
  }, [fixed]);
  const mode = fixed || markMode({ t, part, adjustable, pending });
  const was = useRef(mode);
  useEffect(() => {
    if (was.current === mode) return;
    logger.debug('content_filter.review.mark.mode-changed', { rk: ratingKey, from: was.current, to: mode, at: t, rowId: part?.id ?? null });
    was.current = mode;
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  return <span className="cf-markmode" data-mode={mode}>{markLabel(mode, { index, pending })}</span>;
}

export default MarkMode;
