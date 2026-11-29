// Public browser entry of the economy module: what other owners may import.
export { default as Bank, manifest as bankManifest } from './bank/index.jsx';
export { BankIdentityProvider } from './bank/identityContext.js';
export { marketApi, waitForIntent } from './market/marketApi.js';
export { useMarketIntent } from './market/useMarketIntent.js';
export { createGrantMeter } from './market/grantMeter.js';
