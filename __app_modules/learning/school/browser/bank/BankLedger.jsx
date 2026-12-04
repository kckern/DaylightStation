/**
 * BankLedger — the bank screen's History table, answering "how did the
 * balance get here": the bank's history grouped by day, newest first.
 * Five columns: time, description, icon (the coin or gem that moved; a conversion shows
 * both), amount (signed), and the balance after each change. There is
 * no "not yet paid" panel: a payout lands in the bank as soon as it is
 * earned. Wording and grouping are `bankScreenModel.js`'s (`historyByDay`,
 * `ledgerEntry`); nothing here words a line itself, and a line from an older
 * server without structured fields shows its sentence.
 */
import PropTypes from 'prop-types';
import CoinIcon from "../../../../../frontend/src/lib/icons/CoinIcon.jsx";
import GemIcon from "../../../../../frontend/src/lib/icons/GemIcon.jsx";
import { historyByDay, ledgerEntry } from "./bankScreenModel.js";

const CURRENCY_ICON = {
  silver: <CoinIcon className="school-bank-ledger__icon" metal="silver" />,
  gold: <CoinIcon className="school-bank-ledger__icon" metal="gold" />,
  gems: <GemIcon className="school-bank-ledger__icon" />,
};

function Row({ line }) {
  const e = ledgerEntry(line);
  return (
    <tr role="row" className="school-bank-ledger__row" data-testid="bank-ledger-row" data-source={e.source ?? undefined}>
      <td role="cell" className="school-bank-ledger__cell school-bank-ledger__cell--time">{e.time ?? ''}</td>
      <td role="cell" className="school-bank-ledger__cell school-bank-ledger__cell--what">
        {e.label}
        {e.detail && <span className="school-bank-ledger__detail">{` \u00b7 ${e.detail}`}</span>}
      </td>
      <td role="cell" className="school-bank-ledger__cell school-bank-ledger__cell--icon">
        {e.amounts.map((a) => <span key={a.currency} className="school-bank-ledger__leg">{CURRENCY_ICON[a.currency] ?? null}</span>)}
      </td>
      <td role="cell" className="school-bank-ledger__cell school-bank-ledger__cell--amount">
        {e.amounts.map((a) => (
          <span
            key={a.currency}
            className={`school-bank-ledger__leg school-bank-ledger__amount ${a.delta > 0 ? 'is-plus' : 'is-minus'}`}
            aria-label={a.text}
          >{a.figure}</span>
        ))}
      </td>
      <td role="cell" className="school-bank-ledger__cell school-bank-ledger__cell--balance">{e.balances.map((balance) => (
          <span className="school-bank-ledger__leg school-bank-ledger__balance" key={balance}>{balance}</span>
        ))}</td>
    </tr>
  );
}

export function LedgerTable({ history, now }) {
  const days = historyByDay(history ?? [], now);
  if (!days.length) return <p className="school-bank-screen__quiet">Nothing here yet.</p>;
  return (
    <table role="table" className="school-bank-ledger__table" data-testid="bank-ledger">
      <colgroup>
        <col className="school-bank-ledger__col-time" />
        <col />
        <col className="school-bank-ledger__col-icon" />
        <col className="school-bank-ledger__col-amount" />
        <col className="school-bank-ledger__col-balance" />
      </colgroup>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">Time</th>
          <th role="columnheader" scope="col">Description</th>
          <th role="columnheader" scope="col">Coin</th>
          <th role="columnheader" scope="col">Amount</th>
          <th role="columnheader" scope="col">Balance</th>
        </tr>
      </thead>
      {days.map((group) => (
        <tbody role="rowgroup" key={group.key} data-testid="bank-ledger-day">
          <tr role="row" className="school-bank-ledger__day"><th role="columnheader" scope="colgroup" colSpan={5}>{group.label}</th></tr>
          {group.lines.map((line, i) => <Row key={ledgerEntry(line).key || `${group.key}:${i}`} line={line} />)}
        </tbody>
      ))}
    </table>
  );
}

LedgerTable.propTypes = { history: PropTypes.array, now: PropTypes.number };
