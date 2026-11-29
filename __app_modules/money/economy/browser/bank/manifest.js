// Fitness widget manifest for the kid-facing Bank. Not category 'games' and
// not id 'emulator', so the Fitness registry does not wrap it in the Sunday
// game gate: a child can always see their coins and buy time.
import React from 'react';
import CoinIcon from '@/lib/icons/CoinIcon.jsx';

export default {
  id: 'bank',
  name: 'Bank',
  icon: React.createElement(CoinIcon, { metal: 'gold' }),
  description: 'Your coins: buy game time, give, save and cash out.',
};
