/**
 * Config Helper for Tests
 *
 * Reads app port from system YAML (SSOT).
 * Tests only need the public-facing port - same topology as prod.
 */

import { getAppPort, getDataPath } from '../../frontend/vite.ports.mjs';

/**
 * Get test URLs based on app port
 * All URLs point to the same port - tests don't know about internal backend
 */
export function getTestUrls() {
  const appPort = getAppPort();

  return {
    frontend: `http://localhost:${appPort}`,
    backend: `http://localhost:${appPort}`,  // Same! Goes through Vite proxy in dev
    ws: `ws://localhost:${appPort}/ws`
  };
}

export { getAppPort, getDataPath };
export default { getAppPort, getTestUrls, getDataPath };
