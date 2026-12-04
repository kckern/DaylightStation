import { useSchoolCommands } from '../../../portal/useSchoolCommands.js';
import { noteKeyEvent } from './inputVia.js';

/** F2 replays audio even in an answer field. Tab belongs to native focus traversal. */
export function useCardLadderKeys(map, options = {}) {
  const commands = Object.fromEntries(Object.entries(map)
    .filter(([key, action]) => key !== 'tab' && typeof action === 'function')
    .map(([key, action]) => [key, event => {
      noteKeyEvent(event);
      action();
    }]));
  useSchoolCommands(commands, { ...options, preserveNativeActivation: true, allowInInput: key => key === 'f2' });
}
export default useCardLadderKeys;
