/**
 * Give coins to someone in the household. Two fingers: the giver confirms,
 * then the receiver. The preview line is the server's word on whether the
 * gift is allowed before anyone touches the reader.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/lib/ui/Button.jsx';
import { marketApi } from '../../market/marketApi.js';
import { Amount, Choices, Empty, Face, ScreenHead, Stepper } from '../components.jsx';
import { amountText, currencyList, currencyName, wholeCoins } from '../bankFormat.js';

export const NOTES = ['Thank you!', 'Happy birthday!', 'For sharing', 'Just because'];

export default function Give({ bank, person, targets, nameOf, confirm, onBack }) {
  const currencies = currencyList(bank).filter((c) => wholeCoins(bank.balances?.[c] ?? 0) > 0);
  const [to, setTo] = useState(targets[0] || null);
  const [currency, setCurrency] = useState(currencies[0] || null);
  const [amount, setAmount] = useState(1);
  const [note, setNote] = useState(null);
  const [preview, setPreview] = useState(null);
  const max = wholeCoins(bank.balances?.[currency] ?? 0);

  useEffect(() => { if (amount > max) setAmount(Math.max(1, max)); }, [max, amount]);
  useEffect(() => {
    if (!to || !currency || amount < 1) { setPreview(null); return undefined; }
    let live = true;
    const t = setTimeout(async () => {
      const r = await marketApi.previewTransfer({ from: person, to, currency, amount });
      if (live) setPreview(r.ok ? r.value : { outcome: 'refuse', message: r.message });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [person, to, currency, amount]);

  if (!targets.length) return <div className="bank-screen"><ScreenHead title="Give" onBack={onBack} /><Empty>There is no one to give to here.</Empty></div>;
  if (!currencies.length) return <div className="bank-screen"><ScreenHead title="Give" onBack={onBack} /><Empty>You have no coins to give yet.</Empty></div>;

  const refused = preview?.outcome === 'refuse' || preview?.outcome === 'quote-only';
  const go = () => confirm({
    request: { owner: person, action: 'transfer', details: { to, currency, amount, ...(note ? { note } : {}) } },
    title: `Give ${amountText(bank, currency, amount)} to ${nameOf(to)}?`,
    lines: [`${nameOf(person)} touches the reader first, then ${nameOf(to)}.`, ...(note ? [`Note: ${note}`] : [])],
    confirmLabel: 'Yes, give it',
    renderResult: () => <p className="bank-sheet__line">{nameOf(to)} got {amountText(bank, currency, amount)}.</p>,
  });

  return (
    <div className="bank-screen">
      <ScreenHead title="Give" onBack={onBack} />
      <h3 className="bank-ask">To who?</h3>
      <Choices label="Give to" value={to} onChange={setTo}
        options={targets.map((id) => ({ value: id, aria: nameOf(id), label: <><Face id={id} name={nameOf(id)} size="sm" /> {nameOf(id)}</> }))} />
      <h3 className="bank-ask">Which coins?</h3>
      <Choices label="Currency" value={currency} onChange={setCurrency}
        options={currencies.map((c) => ({ value: c, aria: currencyName(bank, c), label: <Amount currency={c} n={wholeCoins(bank.balances[c])} name={currencyName(bank, c)} /> }))} />
      <h3 className="bank-ask">How many?</h3>
      <Stepper label="Amount" value={amount} min={1} max={max} onChange={setAmount} />
      <h3 className="bank-ask">Add a note</h3>
      <Choices label="Note" value={note} onChange={(v) => setNote(v === note ? null : v)} options={NOTES.map((n) => ({ value: n, label: n }))} />
      {preview?.message && <p className={`bank-preview${refused ? ' is-refused' : ''}`} role="status">{preview.message}</p>}
      <div className="bank-main-actions">
        <Button variant="primary" className="bank-primary" disabled={refused || amount < 1 || !to} onClick={go}>Give</Button>
      </div>
    </div>
  );
}
