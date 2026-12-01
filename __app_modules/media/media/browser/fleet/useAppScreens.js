// The app screens (fleet/appScreens.js) as served in the media config. The
// same read SearchProvider makes for its scopes, so the request is shared.
import { useMemo } from 'react';
import { useApiResource } from "../../../../../frontend/src/lib/hooks/useApiResource.js";
import { appScreensFrom } from "./appScreens.js";

// `status`: 'loading' until the config answers, then 'loaded' or 'failed'
// (a failed read leaves the app screens unknowable, so nothing is let go).
export function useAppScreens() {
  const { data, error } = useApiResource('api/v1/media/config', { label: 'Media search scopes' });
  const status = data ? 'loaded' : error ? 'failed' : 'loading';
  const appScreens = useMemo(() => appScreensFrom(data), [data]);
  return useMemo(() => ({ appScreens, status }), [appScreens, status]);
}

export default useAppScreens;
