/** Quick-input HTTP surface published to the bots' routers. */
export { parseClientFeatures } from './api/clientFeatures.mjs';
export {
  quickInputRoute, quickInputPreflight, isQuickInputRequest, isCrossOriginRequest, isCrossSiteFetch,
  QUICK_INPUT_KINDS,
} from './api/quickInputRoute.mjs';
