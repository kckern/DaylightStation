// The household Bank inside the Fitness app (`fitness:bank`). The Bank is the
// economy module's; Fitness hands it the garage fingerprint identity.
import React from 'react';
import { Bank, bankManifest, BankIdentityProvider } from '../../../../../money/economy/browser/public.mjs';
import { useOptionalIdentity } from '../../identity/useIdentity.js';

export default function FitnessBank(props) {
  const identity = useOptionalIdentity();
  return (
    <BankIdentityProvider value={identity}>
      <Bank {...props} />
    </BankIdentityProvider>
  );
}

export const manifest = bankManifest;
