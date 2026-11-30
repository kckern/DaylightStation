// The household Bank inside the Fitness app (`fitness:bank`). The Bank is the
// economy module's; Fitness hands it the garage fingerprint identity and the
// household roster, mapped here so the Bank never reads Fitness's own state.
import React, { useMemo } from 'react';
import { Bank, bankManifest, BankIdentityProvider } from '../../../../../money/economy/browser/public.mjs';
import { useOptionalIdentity } from '../../identity/useIdentity.js';

export default function FitnessBank({ fitnessContext, ...props }) {
  const identity = useOptionalIdentity();
  const all = fitnessContext?.userCollections?.all;
  const roster = useMemo(() => (Array.isArray(all) ? all : [])
    .map((u) => ({ id: u?.id || u?.username || u?.slug || null, name: u?.displayName || u?.name || null }))
    .filter((u) => u.id), [all]);
  return (
    <BankIdentityProvider value={identity}>
      <Bank {...props} roster={roster} />
    </BankIdentityProvider>
  );
}

export const manifest = bankManifest;
