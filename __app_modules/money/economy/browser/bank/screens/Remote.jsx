/**
 * "Play on another screen": pick the screen, confirm by finger, and that
 * screen's arcade opens the child's game time when the game starts there
 * (the server arms a remote-start intent for that device for 15 minutes).
 * Screens come from `config.screens` ([{id, label}] or ids).
 */
import { useState } from 'react';
import { ScreenHead, Empty, Choices } from '../components.jsx';
import { minutesText } from '../bankFormat.js';
import { Button } from '@/lib/ui/Button.jsx';

export default function Remote({ bank, person, screens, confirm, onBack }) {
  const [device, setDevice] = useState(screens[0]?.id || null);
  const time = bank.products?.['game-time'];
  const label = (id) => screens.find((s) => s.id === id)?.label || id;

  const go = () => confirm({
    request: { owner: person, action: 'remote-start', details: { product: 'game-time', device } },
    title: `Play on ${label(device)}?`,
    lines: [`Your game time will be ready on ${label(device)}.`, 'It starts counting when the game opens there.'],
    confirmLabel: 'Yes, get it ready',
    renderResult: (r) => (
      <>
        {r?.code && <p className="bank-code" aria-label="Your code">{r.code}</p>}
        <p className="bank-sheet__line">Go to {label(r?.device || device)} and open a game. Your time starts counting when the game opens on that screen.</p>
      </>
    ),
  });

  return (
    <div className="bank-screen">
      <ScreenHead title="Play on another screen" onBack={onBack} />
      {time && <p className="bank-time">{time.label || 'Game time'} left: <strong>{minutesText(time.available)}</strong></p>}
      {screens.length === 0
        ? <Empty>No other screens are set up for games yet.</Empty>
        : (
          <>
            <h3 className="bank-ask">Which screen?</h3>
            <Choices label="Screen" value={device} onChange={setDevice} options={screens.map((s) => ({ value: s.id, label: s.label }))} />
            <div className="bank-main-actions">
              <Button variant="primary" className="bank-big" disabled={!device || !(time?.available > 0)} onClick={go}>Get it ready</Button>
            </div>
            {!(time?.available > 0) && <p className="bank-card__why">You have no game time left. Buy some first.</p>}
          </>
        )}
    </div>
  );
}

