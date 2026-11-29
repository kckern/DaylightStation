import { createContext, useContext } from 'react';

/**
 * The fingerprint identity the Bank uses (registerIdentify, clearUnlock,
 * unlockState). The host app provides it: the Fitness app passes its identity
 * provider in, so the economy never imports the Fitness module.
 */
export const BankIdentityContext = createContext(null);
export const BankIdentityProvider = BankIdentityContext.Provider;
export const useBankIdentity = () => useContext(BankIdentityContext);
