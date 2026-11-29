import { randomUUID, randomBytes, createHash, createHmac } from 'node:crypto';
import { FilesystemEmulatorCheckpointRepository } from '../adapters/FilesystemEmulatorCheckpointRepository.mjs';
import { EmulatorCheckpointService } from '../application/EmulatorCheckpointService.mjs';
import path from 'node:path';
import { loadEmulatorConfig } from "../application/loadEmulatorConfig.mjs";
import { FilesystemEmulatorConfigRepository } from "../adapters/FilesystemEmulatorConfigRepository.mjs";
import { EmulatorResourceService } from "../application/EmulatorResourceService.mjs";
import { FilesystemEmulatorAssetRepository } from "../adapters/FilesystemEmulatorAssetRepository.mjs";
import { FilesystemEmulatorSaveRepository } from "../adapters/FilesystemEmulatorSaveRepository.mjs";
import { EmulatorLibraryService } from "../application/EmulatorLibraryService.mjs";
import { buildCatalog, resolveGameRules } from "../application/EmulatorCatalog.mjs";
import { createEmulatorRouter } from "../api/emulator.mjs";
import { EmulatorEffectService } from "../application/EmulatorEffectService.mjs";
import { FilesystemEmulatorEffectStateRepository } from "../adapters/FilesystemEmulatorEffectStateRepository.mjs";
import { EmulatorAccessPolicy, createPlayerVerification } from "../application/EmulatorAccessPolicy.mjs";
import { createRomTickets } from "../application/romTickets.mjs";
import { FilesystemEmulatorVerifiedPlayersRepository } from "../adapters/FilesystemEmulatorVerifiedPlayersRepository.mjs";

// The house fingerprint reader's matched scans (identityRelay rebroadcasts them).
const IDENTITY_TOPIC = 'fitness.identity.detected';

/**
 * A reader of the emulator's settings.yml (as written, not resolved), for
 * other modules that only need to know a switch, e.g. the economy Admin's
 * rollout checklist reading `paidPlay`. Reads the file on every call.
 */
export function emulatorSettingsReader({ configService }) {
  const configRepository = new FilesystemEmulatorConfigRepository({ emulationDir: path.join(configService.getMediaDir(), 'emulation') });
  return () => configRepository.readSettingsConfig();
}

/**
 * @param {object} deps
 * @param {object} [deps.haGateway]     Home Assistant gateway for registry effects (lights, scenes).
 * @param {object} [deps.lightingHold]  { hold, release } — the fitness zone LED controller, so a
 *                                      game effect owns the garage strips while it is entered.
 * @param {string} [deps.ticketSecret]  stable secret for ROM tickets (the auth JWT secret);
 *                                      absent = a per-process one (tickets die on restart).
 */
export function createEmulatorRuntime({configService,rootLogger,eventBus,haGateway = null,lightingHold = null,ticketSecret = null}) {
    const emulationDir = path.join(configService.getMediaDir(), 'emulation');
    const engineDir = path.join(emulationDir, '_engine');
    const emuLogger = rootLogger.child({ module: 'emulator-api' });
    const configRepository = new FilesystemEmulatorConfigRepository({ emulationDir });
    const loadConfig = () => loadEmulatorConfig({ emulationDir, configRepository, logger: emuLogger });
    const assetRepository = new FilesystemEmulatorAssetRepository({ emulationDir, engineDir, loadCatalog: loadConfig });
    const saveRepository = new FilesystemEmulatorSaveRepository({ emulationDir });
    const checkpointService = new EmulatorCheckpointService({
      checkpointRepository: new FilesystemEmulatorCheckpointRepository({ emulationDir }),
      assetRepository, saveRepository, loadConfig, makeId: randomUUID,
    });
    const emulatorResources = new EmulatorResourceService({
      assetRepository,
      saveRepository,
      loadConfig,
      resolveGameRules,
      // handheld.yml: emulator apps + settings a handheld sets itself up from.
      readHandheldConfig: () => configRepository.readHandheldConfig(),
      logger: emuLogger,
    });
    const emulatorLibrary = new EmulatorLibraryService({ loadConfig, buildCatalog, resolveGameRules, logger: emuLogger });
    // Household effects a game's memory state can enter/exit (effects.yml).
    const effectService = new EmulatorEffectService({
      readRegistry: () => configRepository.readEffectsConfig(),
      haGateway,
      lightingHold,
      logger: rootLogger.child({ module: 'emulator-effects' }),
      // Coalescing waits and max-duration exits; unref so they never hold the process.
      setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
      clearTimer: (t) => clearTimeout(t),
      // Entered effects survive a restart (a deploy mid-battle must not strand the lights).
      stateRepository: new FilesystemEmulatorEffectStateRepository({ emulationDir }),
    });
    effectService.resume();

    // Who may fetch ROMs, run effects and touch saves (EmulatorAccessPolicy).
    const accessLogger = rootLogger.child({ module: 'emulator-access' });
    const verification = createPlayerVerification({
      store: new FilesystemEmulatorVerifiedPlayersRepository({ emulationDir }),
      logger: accessLogger,
    });
    if (typeof eventBus?.subscribe === 'function') {
      eventBus.subscribe(IDENTITY_TOPIC, (payload) => {
        if (payload?.matched === true && payload.userId) {
          verification.recordScan(payload.userId);
          accessLogger.debug('emulator.access.player_verified', { user: payload.userId });
        }
      });
    } else {
      accessLogger.warn('emulator.access.no_identity_feed', {});
    }
    const access = new EmulatorAccessPolicy({
      verification,
      effectScreens: () => effectService.allowedScreens(),
      identityScreens: () => loadConfig().settings?.identityScreens ?? [],
      logger: accessLogger,
    });
    let secret = ticketSecret;
    if (!secret) {
      accessLogger.warn('emulator.access.ticket_secret_missing', { effect: 'rom tickets end at restart' });
      secret = randomBytes(32);
    } else {
      // Derived, so the auth secret itself never signs anything but sessions.
      secret = createHash('sha256').update(`daylight-emulator-rom-tickets:${secret}`).digest();
    }
    const romTickets = createRomTickets({ sign: (text) => createHmac('sha256', secret).update(text).digest('base64url') });

    const router = createEmulatorRouter({
      access,
      romTickets,
      effectService,
      logger: emuLogger,
      emulatorResources,
      emulatorLibrary,
      checkpointService,
      // Broadcasts the bt.pair.request bus topic the garage fitness bridge
      // listens for (puts the box into controller-pairing mode without SSH).
      // eventBus is already constructed (above) and in scope here.
      publishBtPair: (payload) => eventBus.broadcast('bt.pair.request', { topic: 'bt.pair.request', ...payload }),
    });
    return router;
}
