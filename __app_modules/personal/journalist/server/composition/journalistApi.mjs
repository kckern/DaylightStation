import {journalistEventForUpdate} from '../adapters/JournalistEditedInput.mjs';
// __backend/src/5_composition/modules/journalistApi.mjs
// Composition wiring for Journalist API router(s). Extracted from bootstrap.mjs (Task P2.7-E).

import { JournalistInputRouter } from "../application/services/JournalistInputRouter.mjs";
import { TelegramWebhookParser } from '#adapters/telegram/TelegramWebhookParser.mjs';
import { createBotWebhookHandler } from '#adapters/telegram/createBotWebhookHandler.mjs';
import { createJournalistRouter } from "../api/journalist.mjs";
import { createJournalistServices } from "../../../../../__backend/src/5_composition/bootstrap.mjs";
import { JournalistApiService } from "../application/JournalistApiService.mjs";
import { createJournalQuickInputs } from "../application/services/journalQuickInputs.mjs";
import { quickInputLimits } from "../../../../../__capabilities/quick-input/server/public.mjs";
import { DefaultPrincipalResolver } from '#apps/common/context/DefaultPrincipalResolver.mjs';
import { InMemoryRequestDeduplicationStore } from '#adapters/http/InMemoryRequestDeduplicationStore.mjs';

/**
 * Create journalist API router
 * @param {Object} config
 * @param {Object} config.journalistServices - Services from createJournalistServices
 * @param {Object} config.configService - ConfigService for user lookup
 * @param {Object} [config.userResolver] - UserResolver for platform ID mapping
 * @param {Object} [config.secretToken] - Telegram webhook secret token
 * @param {Object} [config.logger] - Logger instance
 * @returns {express.Router}
 */
export function createJournalistApiRouter(config) {
  const {
    journalistServices,
    configService,
    userResolver,
    userIdentityService,
    telegramIdentityAdapter,
    botId,
    secretToken,
    gateway,
    aiGatewayAvailable = true,
    logger = console,
    idempotencyStore = new InMemoryRequestDeduplicationStore({ logger })
  } = config;

  // Create webhook parser and input router
  const webhookParser = botId ? new TelegramWebhookParser({ botId, logger }) : null;
  const inputRouter = new JournalistInputRouter(journalistServices.journalistContainer, {
    userResolver,
    userIdentityService,
    aiGatewayAvailable,
    knowledgeCompanion:journalistServices.journalistContainer.getKnowledgeCompanion?.(),
    workCompanion:journalistServices.journalistContainer.getWorkCompanion?.(),
    logger,
  });

  // Build webhook handler (adapter layer concern, not API layer)
  const webhookHandler = (webhookParser && inputRouter)
    ? (req,res)=>createBotWebhookHandler({
        botName: 'journalist',
        botId,
        parser: webhookParser,
        inputRouter:{route(event,responseContext){
          const journalEvent=journalistEventForUpdate(event,req.body);
          const companion=journalistServices.journalistContainer.getKnowledgeCompanion?.();
          const message=req.body?.message??req.body?.edited_message??req.body?.callback_query?.message;
          const knowledgePrincipal=companion?.capturePrincipal({event:journalEvent,webhookSecret:req.get?.('X-Telegram-Bot-Api-Secret-Token')??req.headers?.['x-telegram-bot-api-secret-token'],forwarded:!!(message?.forward_origin||message?.forward_from||message?.forward_date)});
          const work=journalistServices.journalistContainer.getWorkCompanion?.();
          const workPrincipal=work?.capturePrincipal({event:journalEvent,webhookSecret:req.get?.('X-Telegram-Bot-Api-Secret-Token')??req.headers?.['x-telegram-bot-api-secret-token'],forwarded:!!(message?.forward_origin||message?.forward_from||message?.forward_date)});
          return inputRouter.route(journalEvent,responseContext,{knowledgePrincipal,workPrincipal});
        }},
        gateway,
        logger,
      })(req,res)
    : null;

  const unavailableAiOperation = {
    execute() {
      const error = new Error('Journalist AI operation is unavailable');
      error.status = 503;
      throw error;
    },
  };
  // Quick inputs (a recording, a typed note) join the steps a Telegram message
  // of that kind takes. One ledger for both, kept in the user's Journalist folder.
  const container = journalistServices.journalistContainer;
  const journalConfig = configService?.getAppConfig?.('journalist') || {};
  const resolveConversationId = (username) => telegramIdentityAdapter.resolve('journalist', { username }).conversationIdString;
  const quickInputs = createJournalQuickInputs({
    available: aiGatewayAvailable,
    processVoiceEntry: aiGatewayAvailable ? container.getProcessVoiceEntry() : null,
    processTextEntry: aiGatewayAvailable ? container.getProcessTextEntry() : null,
    journalEntryRepository: container.getJournalEntryRepository?.() || null,
    ledgerStore: journalistServices.memoLedgerStore || null,
    // `quick_input: { daily_inputs, daily_megabytes }`; the earlier `voice_memo` keys still count.
    limits: quickInputLimits(journalConfig.quick_input, journalConfig.voice_memo),
    timezone: (username) => configService?.getHouseholdTimezone?.(configService?.getUserHouseholdId?.(username)),
    // `quick_input.journalist` (and, for voice, the earlier `voice_memo.users`) on the device's entry.
    deviceConfig: (deviceKey) => configService?.getDeviceConfig?.(deviceKey),
    resolveConversationId,
    logger,
  });

  const journalistApi = new JournalistApiService({
    exportJournal: journalistServices.journalistContainer.getExportJournalMarkdown?.() || null,
    initiatePrompt: aiGatewayAvailable
      ? journalistServices.journalistContainer.getInitiateJournalPrompt()
      : unavailableAiOperation,
    generateMorningDebrief: aiGatewayAvailable
      ? journalistServices.journalistContainer.getGenerateMorningDebrief()
      : unavailableAiOperation,
    sendMorningDebrief: aiGatewayAvailable
      ? journalistServices.journalistContainer.getSendMorningDebrief()
      : unavailableAiOperation,
    submitVoiceMemo: quickInputs.submitVoiceMemo,
    memoDeviceUsers: quickInputs.memoDeviceUsers,
    principalResolver: new DefaultPrincipalResolver({
      headOfHousehold: () => configService?.getHeadOfHousehold?.(),
      fallback: 'user_1',
    }),
    resolveConversationId,
    logger,
  });
  const router = createJournalistRouter(journalistApi, {
    webhookHandler,
    botId,
    secretToken,
    gateway,
    idempotencyStore,
    quickInput: quickInputs.endpoints,
    logger
  });
  // The text intake, for other apps that hand it a journal entry (the share router's Journal destination).
  router.quickInputTextEndpoint = quickInputs.endpoints.text;
  return router;
}
