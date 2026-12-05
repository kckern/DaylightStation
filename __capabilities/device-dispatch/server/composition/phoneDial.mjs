/**
 * Connects each phone reader that declares `listen` to the trigger dispatcher.
 * @module composition/phoneDial
 */
import { PhoneDialAdapter } from '#adapters/hardware/phone-dial/PhoneDialAdapter.mjs';

export function startPhoneDialInputs({ triggerConfig, triggerDispatchService, logger = console,
  createAdapter = (options) => new PhoneDialAdapter(options) }) {
  return Object.entries(triggerConfig?.phone?.locations || {})
    .filter(([, reader]) => reader.listen)
    .map(([location, reader]) => {
      const adapter = createAdapter({
        ...reader.listen,
        logger,
        onCode: (code) => triggerDispatchService.handleTrigger(location, 'phone', code),
      });
      adapter.start();
      return adapter;
    });
}
