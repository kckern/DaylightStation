import { ConfigurationError } from '#system/utils/errors/index.mjs';
import { YamlSecretsProvider } from './YamlSecretsProvider.mjs';
import { EncryptedYamlSecretsProvider } from './EncryptedYamlSecretsProvider.mjs';
import { VaultSecretsProvider } from './VaultSecretsProvider.mjs';
import { InfisicalClient, isAllowedInfisicalDomain } from './InfisicalClient.mjs';
import { InfisicalOverlaySecretsProvider } from './InfisicalOverlaySecretsProvider.mjs';

function createFileProvider(dataDir, systemConfig) {
  const providerType = systemConfig.secrets?.provider ?? 'yaml';
  switch (providerType) {
    case 'yaml': return new YamlSecretsProvider(dataDir);
    case 'encrypted': return new EncryptedYamlSecretsProvider(dataDir);
    case 'vault': return new VaultSecretsProvider(systemConfig.secrets?.vault);
    default:
      throw new ConfigurationError(`Unknown secrets provider: ${providerType}`, {
        code: 'UNKNOWN_SECRETS_PROVIDER', key: 'secrets.provider', value: providerType,
      });
  }
}

/**
 * Infisical connection settings. Credentials come only from the environment;
 * the project id and environment may also sit in system config
 * (`secrets.infisical.projectId` / `.environment`), the env var wins.
 * @returns {{configured: boolean, missing: string[], settings?: object}}
 */
export function resolveInfisicalSettings(env = {}, infisicalConfig = {}) {
  const settings = {
    domain: env.INFISICAL_DOMAIN || null,
    clientId: env.INFISICAL_CLIENT_ID || null,
    clientSecret: env.INFISICAL_CLIENT_SECRET || null,
    projectId: env.INFISICAL_PROJECT_ID || infisicalConfig?.projectId || null,
    environment: env.INFISICAL_ENVIRONMENT || infisicalConfig?.environment || 'prod',
  };
  const missing = [
    ['INFISICAL_DOMAIN', settings.domain],
    ['INFISICAL_CLIENT_ID', settings.clientId],
    ['INFISICAL_CLIENT_SECRET', settings.clientSecret],
    ['INFISICAL_PROJECT_ID', settings.projectId],
  ].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) return { configured: false, missing, invalid: [] };
  const invalid = isAllowedInfisicalDomain(settings.domain) ? [] : ['INFISICAL_DOMAIN'];
  return invalid.length ? { configured: false, missing, invalid } : { configured: true, missing, invalid, settings };
}

/**
 * Select the configured external secrets persistence implementation.
 *
 * With `options.env` (the server passes process.env), household auth names
 * listed in `secrets.infisical.householdAuth` are read from Infisical at boot
 * and the file provider stays the fallback. Without it (CLI, tests) the file
 * provider is returned as before.
 *
 * @param {string} dataDir
 * @param {object} systemConfig
 * @param {object} [options]
 * @param {object} [options.env]
 * @param {object} [options.logger]
 * @param {Function} [options.fetch]
 * @param {number} [options.bootTimeoutMs]
 * @param {number} [options.retryDelayMs]
 * @param {Function} [options.setTimer]
 */
export function createSecretsProvider(dataDir, systemConfig, options = {}) {
  const base = createFileProvider(dataDir, systemConfig);
  const { env, logger } = options;
  if (!env) return base;

  const infisicalConfig = systemConfig.secrets?.infisical ?? {};
  const resolved = resolveInfisicalSettings(env, infisicalConfig);
  if (resolved.invalid?.length) {
    // Never send credentials over plain HTTP (loopback excepted).
    logger?.error?.('secrets.infisical.config_invalid', {
      invalid: resolved.invalid, reason: 'INFISICAL_DOMAIN must be https (http only for localhost)', source: 'yaml',
    });
    return base;
  }
  if (!resolved.configured) {
    logger?.info?.('secrets.infisical.not_configured', { missing: resolved.missing, source: 'yaml' });
    return base;
  }

  const mappings = infisicalConfig.householdAuth ?? {};
  if (Object.keys(mappings).length === 0) {
    logger?.warn?.('secrets.infisical.no_mappings', {
      hint: 'add secrets.infisical.householdAuth to system config', source: 'yaml',
    });
    return base;
  }

  const client = options.client ?? new InfisicalClient({ ...resolved.settings, fetch: options.fetch });
  logger?.info?.('secrets.infisical.configured', {
    domain: resolved.settings.domain,
    environment: resolved.settings.environment,
    names: Object.keys(mappings),
  });
  return new InfisicalOverlaySecretsProvider({
    inner: base,
    client,
    mappings,
    householdId: systemConfig.defaultHouseholdId ?? 'default',
    logger,
    bootTimeoutMs: options.bootTimeoutMs,
    retryDelayMs: options.retryDelayMs,
    setTimer: options.setTimer,
    refreshIntervalMs: options.refreshIntervalMs,
    now: options.now,
  });
}

export default createSecretsProvider;
