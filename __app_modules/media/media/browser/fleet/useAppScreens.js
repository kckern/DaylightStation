// The app screens (fleet/appScreens.js) as served in the media config. The
// same read SearchProvider makes for its scopes, so the request is shared.
import { useMemo } from 'react';
import { useApiResource } from "../../../../../frontend/src/lib/hooks/useApiResource.js";
import { appScreensFrom } from "./appScreens.js";

export function useAppScreens() {
  const { data } = useApiResource('api/v1/media/config', { label: 'Media search scopes' });
  return useMemo(() => appScreensFrom(data), [data]);
}

export default useAppScreens;
