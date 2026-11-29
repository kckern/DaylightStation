// Renders the real Bank (economy module) with a stand-in for the garage
// reader: window.__touch(userId) resolves the Bank's identify locks the way the
// Fitness IdentityProvider would, and tells the market API (the relay) too.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Bank, BankIdentityProvider } from '../../../__app_modules/money/economy/browser/public.mjs';
import { installRootTokens } from '../../../frontend/src/lib/theme/installRootTokens.js';

installRootTokens(); // what the app's main.jsx does: the design-system tokens on :root

const pending = new Set();
const identity = {
  unlockState: 'scanning',
  registerIdentify: () => new Promise((resolve) => { pending.add(resolve); }),
  clearUnlock: () => { for (const r of pending) r({ matched: false, reason: 'cancelled' }); pending.clear(); },
};
window.__touch = async (userId) => {
  // The backend relay first (intents waiting for this finger), then the page's locks.
  const r = await fetch('/__touch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }) }).then((x) => x.json());
  const waiting = [...pending]; pending.clear();
  for (const resolve of waiting) resolve({ matched: true, userId });
  return r;
};

createRoot(document.getElementById('root')).render(
  <BankIdentityProvider value={identity}>
    <Bank config={{ people: ['kid-one', 'kid-two'], screens: [{ id: 'livingroom-tv', label: 'Living room TV' }, { id: 'garage-tv', label: 'Garage' }] }} deviceId="garage-tv" />
  </BankIdentityProvider>,
);
