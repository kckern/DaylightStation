import { useState, useEffect } from 'react';
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';
import { DEFAULT_QUALITY_LADDER, normalizeQualityLadder } from '../../../../../shared/contracts/media/qualityLadder.mjs';

const DEFAULT = { preempt_seconds: 15, displace_to_queue: false };

let cached = { onDeck: DEFAULT, adaptiveQuality: DEFAULT_QUALITY_LADDER };
let request;

// A player can unmount while another one is starting. The request and its
// fallback belong to the page so both players use the same answer.
function readPlayerConfig() {
  request ??= DaylightAPI('api/v1/config/player').then(data => {
    cached = {
      onDeck: data?.on_deck || DEFAULT,
      // The automatic quality ladder; off unless the household turned it on.
      adaptiveQuality: normalizeQualityLadder(data?.adaptive_quality),
    };
    return cached;
  }, () => cached);
  return request;
}

export function usePlayerConfig() {
  const [config, setConfig] = useState(cached);

  useEffect(() => {
    let cancelled = false;
    readPlayerConfig().then(next => {
      if (!cancelled) setConfig(next);
    });
    return () => { cancelled = true; };
  }, []);

  return config;
}
