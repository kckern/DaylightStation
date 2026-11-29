import { describe, it, expect, beforeAll } from 'vitest';
import { getDataPath } from '../../../_lib/configHelper.mjs';

// Plex connectivity smoke check against the configured household. It talks to
// the real Plex server, so it fails (never skips) when Plex is not configured:
// a missing URL or token is the thing this file exists to catch.
describe('Plex connectivity', () => {
  let plexUrl;
  let plexToken;

  beforeAll(async () => {
    const { createConfigService } = await import('#backend/src/0_system/config/index.mjs');
    const { createSecretsProvider } = await import('#adapters/secrets/createSecretsProvider.mjs');

    // Data path from the config helper (SSOT), loaded the way the server
    // loads it (serverMain.mjs); throws if the path is unset or unreadable.
    const configService = await createConfigService(getDataPath(), { secretsProviderFactory: createSecretsProvider });

    // Plex URL from the services map, token from household auth; or the environment
    const plexAuth = configService.getHouseholdAuth('plex');
    plexUrl = configService.resolveServiceUrl('plex') || plexAuth?.url || process.env.PLEX_URL;
    plexToken = plexAuth?.token || process.env.PLEX_TOKEN;
  });

  it('has a Plex URL configured', () => {
    expect(plexUrl, 'Plex URL missing: no services.yml entry for this DAYLIGHT_ENV, no household auth url, no PLEX_URL').toBeTruthy();
  });

  it('has a Plex token configured', () => {
    expect(plexToken, 'Plex token missing from household auth and PLEX_TOKEN').toBeTruthy();
  });

  it('can reach Plex server identity endpoint', async () => {
    expect(plexUrl && plexToken, 'Plex not configured').toBeTruthy();
    const response = await fetch(`${plexUrl}/identity`, {
      headers: { 'X-Plex-Token': plexToken }
    });
    expect(response.ok).toBe(true);
  });
});
