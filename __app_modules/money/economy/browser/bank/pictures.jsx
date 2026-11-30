/**
 * The bank's pictures: a child reads a picture before a word. Each is a small
 * inline SVG drawn from the data it shows (a clock filled to the minutes, a jar
 * holding the coins being saved, a bill with the dollars), so it can never
 * disagree with the number beside it. Coins are drawn one way everywhere: the
 * household CoinIcon's metal palettes (`COIN_PALETTES`), seen from the side
 * as a stack, or as the CoinIcon itself.
 * Design: ops:docs/superpowers/specs/2026-11-29-garage-bank-deslopify-design.md (v4)
 */
import { COIN_PALETTES } from '@/lib/icons/CoinIcon.jsx';
import TicketIcon from '@/lib/icons/TicketIcon.jsx';
import { CurrencyIcon } from './components.jsx';
import { companyPicture } from './companyPictures.jsx';

const GEM = { rim: '#5b3fc0', face: '#b79cff', highlight: '#ece6fb', inner: '#8f6cf0', light: '#d3c4ff' };
/** The palette a currency's coins are drawn in. */
export const metalOf = (currency) => (currency === 'gems' || currency === 'gem' ? GEM : COIN_PALETTES[currency] || COIN_PALETTES.gold);

/** Game time's own colour: never gold (money) or blue (do this). */
const TIME = '#5ee0c8';

const WEDGE_R = 19; const WEDGE_C = 2 * Math.PI * WEDGE_R;

/**
 * One clock face with `frac` of the hour filled in. The fill is a thick stroke
 * round the centre, so it can sweep in (CSS animates its dash) when the time
 * arrives.
 */
function Clock({ frac, x = 0 }) {
  const f = Math.max(0, Math.min(1, frac));
  return (
    <g transform={`translate(${x} 0)`}>
      <circle cx="50" cy="50" r="46" fill="#0d1015" stroke="#eef2f6" strokeWidth="5" />
      {f > 0 && (
        <circle className="bank-pic__wedge" cx="50" cy="50" r={WEDGE_R} fill="none" stroke={TIME} strokeWidth={WEDGE_R * 2}
          strokeDasharray={`${(f * WEDGE_C).toFixed(2)} ${WEDGE_C.toFixed(2)}`} transform="rotate(-90 50 50)" />
      )}
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x="48" y="7" width="4" height="9" rx="2" fill="#eef2f6" transform={`rotate(${i * 90} 50 50)`} />
      ))}
      <circle cx="50" cy="50" r="4.5" fill="#eef2f6" />
    </g>
  );
}

/**
 * Game time as clocks: 15 minutes is a quarter of a face, 60 a whole one,
 * 2 hours two whole faces side by side (at most three are drawn).
 */
export function ClockPic({ minutes = 0, className = '' }) {
  const m = Math.max(0, Number(minutes) || 0);
  const faces = Math.min(3, Math.max(1, Math.ceil(m / 60)));
  const fracs = Array.from({ length: faces }, (_, i) => Math.max(0, Math.min(1, (m - i * 60) / 60)));
  const w = 100 + (faces - 1) * 106;
  return (
    <svg className={`bank-pic bank-pic--clock ${className}`} viewBox={`0 0 ${w} 100`} aria-hidden="true">
      {fracs.map((f, i) => <Clock key={i} frac={f} x={i * 106} />)}
    </svg>
  );
}

export function IceCream() {
  return (
    <svg className="bank-pic bank-pic--treat" viewBox="0 0 100 100" aria-hidden="true">
      <path d="M30 46 L50 96 L70 46 Z" fill="#d99a52" stroke="#8a5a22" strokeWidth="3" strokeLinejoin="round" />
      <path d="M36 56 L62 52 M40 68 L59 64 M44 80 L55 77 M40 48 L58 86 M54 48 L46 70" stroke="#8a5a22" strokeWidth="2.5" />
      <circle cx="38" cy="40" r="15" fill="#ff8fab" />
      <circle cx="62" cy="40" r="15" fill="#fff3e0" />
      <circle cx="50" cy="24" r="15" fill="#8b5a3c" />
      <circle cx="50" cy="9" r="5" fill="#e53950" />
    </svg>
  );
}

export function Popcorn() {
  return (
    <svg className="bank-pic bank-pic--treat" viewBox="0 0 100 100" aria-hidden="true">
      {[[30, 30], [44, 22], [58, 26], [70, 34], [38, 38], [52, 34], [64, 40], [26, 42]].map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="11" fill="#fff6d8" stroke="#e8c66a" strokeWidth="2" />
      ))}
      <path d="M20 42 L80 42 L72 96 L28 96 Z" fill="#fff" />
      {[0, 1, 2].map((i) => <path key={i} d={`M${26 + i * 20} 42 L${36 + i * 20} 42 L${33.5 + i * 16} 96 L${26 + i * 16 + (i ? 4 : 2)} 96 Z`} fill="#e53950" />)}
      <path d="M20 42 L80 42 L72 96 L28 96 Z" fill="none" stroke="#a81f33" strokeWidth="3" strokeLinejoin="round" />
    </svg>
  );
}

/** What a catalogue item gets you, as a picture: clocks for time, a treat, a ticket. */
export function OfferPic({ item }) {
  const words = `${item.offer || ''} ${item.product || ''} ${item.label || ''}`.toLowerCase();
  if (Number.isFinite(item.units?.minutes)) return <ClockPic minutes={item.units.minutes} />;
  if (/dessert|treat|ice|cake|sweet/.test(words)) return <IceCream />;
  if (/movie|film|cinema/.test(words)) return <Popcorn />;
  return <TicketIcon size="100%" />;
}

/** A side-on stack of `n` coin discs in a currency's metal, bottom at `y`. */
function Stack({ n, x, y, w = 46, h = 7, currency }) {
  const m = metalOf(currency);
  return (
    <g>
      {Array.from({ length: n }, (_, i) => (
        <g key={i}>
          <rect x={x} y={y - (i + 1) * h} width={w} height={h} rx={h / 2} fill={m.face} stroke={m.rim} strokeWidth="1.6" />
          <rect x={x + 5} y={y - (i + 1) * h + 1.6} width={w - 10} height="1.6" rx="0.8" fill={m.highlight} opacity="0.8" />
        </g>
      ))}
    </g>
  );
}

/** How many discs a picture draws for an amount: a few always, never hundreds. */
export const discsFor = (n, most = 9) => (n <= 0 ? 0 : Math.max(1, Math.min(most, Math.round(Math.sqrt(n) * 1.6))));

/** The household coin (CoinIcon, or the gem) placed inside a drawing, centred on cx, cy. */
function CoinAt({ cx, cy, r, currency }) {
  return <g transform={`translate(${cx - r} ${cy - r})`}><CurrencyIcon currency={currency} size={r * 2} /></g>;
}

/**
 * Savings: a glass jar holding the coins being put away in columns that fill
 * its width, and the extra coins it pays back drawn full size above it,
 * dropping in. `fillTo` (0..1) marks a goal line (a shared jar's target).
 * `resting` (the Home tile): the extra coin sits still on the lid, no loop.
 * With no extra coin the drawing has no headroom, so the jar fills its box.
 */
export function JarPic({ amount = 0, extra = 0, currency = 'gold', fillTo = null, resting = false }) {
  const discs = discsFor(amount, 24);
  const cols = discs > 12 ? 3 : discs > 5 ? 2 : 1;
  const per = Math.ceil(discs / cols);
  const colW = 64 / cols;
  const more = extra > 0 ? Math.min(3, Math.max(1, Math.round(extra))) : 0;
  const top = resting ? -18 : more > 0 ? -44 : 8;
  // The goal line sits inside the glass, below the lid, so a full goal never reads as a seam.
  const goalY = fillTo != null ? (118 - 80 * Math.min(1, fillTo)).toFixed(1) : null;
  return (
    <svg className="bank-pic bank-pic--jar" viewBox={`0 ${top} 120 ${130 - top}`} aria-hidden="true">
      {more > 0 && !resting && (
        <g className="bank-pic__drop">
          {Array.from({ length: more }, (_, i) => <CoinAt key={i} cx={60 + (i - (more - 1) / 2) * 30} cy={-22} r={16} currency={currency} />)}
        </g>
      )}
      <path d="M30 22 Q26 22 26 30 L22 112 Q22 124 34 124 L86 124 Q98 124 98 112 L94 30 Q94 22 90 22 Z" fill="rgba(124,196,255,0.10)" stroke="#a3c8e8" strokeWidth="3" />
      {Array.from({ length: cols }, (_, c) => (
        <Stack key={c} n={Math.max(0, Math.min(per, discs - c * per))} x={28 + c * colW + 2} y={118} w={colW - 4} h={7} currency={currency} />
      ))}
      {goalY && <path d={`M27 ${goalY} L93 ${goalY}`} stroke="#ffd24a" strokeWidth="3" strokeDasharray="6 5" />}
      <rect x="30" y="12" width="60" height="13" rx="4" fill="#b88a2e" stroke="#7a5a18" strokeWidth="2" />
      <path d="M34 34 L32 100" stroke="#fff" strokeOpacity="0.35" strokeWidth="4" strokeLinecap="round" />
      {resting && more > 0 && <CoinAt cx={60} cy={-2} r={15} currency={currency} />}
    </svg>
  );
}

/** "Could grow, or shrink": a coin with a green arrow up and a red arrow down. */
export function GrowShrinkPic({ currency = 'gold' }) {
  return (
    <svg className="bank-pic bank-pic--updown" viewBox="0 0 100 60" aria-hidden="true">
      <path d="M14 34 L24 14 L34 34 Z" fill="#43c46b" stroke="#1b5e33" strokeWidth="2.5" strokeLinejoin="round" />
      <rect x="20" y="32" width="8" height="16" rx="2" fill="#43c46b" />
      <CoinAt cx={50} cy={30} r={18} currency={currency} />
      <path d="M66 26 L86 26 L76 46 Z" fill="#ff7b6e" stroke="#7a2a22" strokeWidth="2.5" strokeLinejoin="round" />
      <rect x="72" y="12" width="8" height="16" rx="2" fill="#ff7b6e" />
    </svg>
  );
}

/** Coins to dollars: a stack of the coins going, and the bill they become. */
export function BillPic({ usd = 0 }) {
  const dollars = Number(usd) || 0;
  const label = dollars >= 10 ? `$${Math.round(dollars)}` : `$${dollars.toFixed(2)}`;
  return (
    <svg className="bank-pic bank-pic--bill" viewBox="0 0 160 84" aria-hidden="true">
      <rect x="2" y="2" width="156" height="80" rx="8" fill="#2f7d4f" stroke="#1d5435" strokeWidth="3" />
      <rect x="10" y="10" width="140" height="64" rx="5" fill="none" stroke="#9fd8b3" strokeWidth="2" />
      <ellipse cx="80" cy="42" rx="22" ry="26" fill="#9fd8b3" />
      <text x="80" y="53" textAnchor="middle" fontSize="30" fontWeight="700" fill="#1d5435">$</text>
      <text x="16" y="30" fontSize="16" fontWeight="700" fill="#e7f6ec">{label}</text>
      <text x="144" y="68" fontSize="16" fontWeight="700" fill="#e7f6ec" textAnchor="end">{label}</text>
    </svg>
  );
}

/**
 * Coins on their own (the left side of a trade): up to three are drawn as the
 * coins themselves; more as a stack seen from the side.
 */
export function StackPic({ amount = 0, currency = 'gold', most = 9 }) {
  if (amount > 0 && amount <= 3) {
    return (
      <span className="bank-coin-row" aria-hidden="true">
        {Array.from({ length: amount }, (_, i) => <CurrencyIcon key={i} currency={currency} size="1.6em" />)}
      </span>
    );
  }
  const n = discsFor(amount, most);
  return (
    <svg className="bank-pic bank-pic--stack" viewBox="0 0 60 80" aria-hidden="true">
      <Stack n={n} x={7} y={76} currency={currency} />
    </svg>
  );
}

/**
 * The finger scanner: a fingertip pressing a glowing pad. `state` 'denied'
 * shakes it; 'preparing' dims it. The pulse rings say "do this now".
 */
export function FingerPic({ state = null }) {
  return (
    <svg className={`bank-pic bank-pic--finger${state ? ` is-${state}` : ''}`} viewBox="0 0 120 140" aria-hidden="true">
      <circle className="bank-pic__pulse" cx="60" cy="106" r="30" fill="none" stroke="#7cc4ff" strokeWidth="3" />
      <circle className="bank-pic__pulse bank-pic__pulse--late" cx="60" cy="106" r="30" fill="none" stroke="#7cc4ff" strokeWidth="3" />
      <rect x="22" y="92" width="76" height="34" rx="10" fill="#0d1015" stroke="#3a4a5c" strokeWidth="3" />
      <rect x="34" y="100" width="52" height="18" rx="6" fill="#1b3550" stroke="#7cc4ff" strokeWidth="2" />
      <g className="bank-pic__tip">
        <path d="M44 100 L44 38 Q44 20 60 20 Q76 20 76 38 L76 100 Z" fill="#f2c9a6" stroke="#b9876a" strokeWidth="3" />
        <path d="M50 42 Q60 30 70 42 M50 52 Q60 40 70 52 M50 62 Q60 50 70 62" fill="none" stroke="#c9967a" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M48 30 Q60 18 72 30 L72 34 Q60 26 48 34 Z" fill="#fbe6d6" />
      </g>
    </svg>
  );
}

/**
 * An asset's picture: the object its company makes, its place's flag, or its
 * fund's skyline (companyPictures.jsx), on a plate tinted by its group. Never a
 * letter on a square; a coin stack only when nothing at all matches.
 */
const GROUP_HUES = { 'Lots of companies at once': '#3f7fd8', 'Around the world': '#2fa39a', 'Kinds of business': '#c9773a', 'One company': '#8a57d6' };
export function AssetPic({ asset }) {
  const hue = GROUP_HUES[asset.group] || '#5a6b80';
  return <span className="bank-asset-pic" style={{ '--asset-hue': hue }}>{companyPicture(asset) || <StackPic amount={9} currency={asset.currency || 'gold'} />}</span>;
}

/** Shorten a rule label for a child: "Piano (each day done)" → "Piano". */
export const shortWhat = (what) => String(what || '').replace(/\s*\([^)]*\)\s*$/, '').trim();

/**
 * Where a history line's coins came from, as small filled drawings in the
 * bank's own palette (no thin stroke icons): one 100-unit box each.
 */
const K = { stroke: '#1b2129', strokeWidth: 5, strokeLinejoin: 'round' };
const SOURCE_PICS = {
  piano: () => (<>
    <rect x="8" y="22" width="84" height="60" rx="6" fill="#eef2f6" {...K} />
    {[24, 40, 56, 72].map((x) => <path key={x} d={`M${x} 22 L${x} 82`} stroke="#1b2129" strokeWidth="4" />)}
    {[18, 34, 58, 74].map((x) => <rect key={x} x={x} y="22" width="10" height="34" fill="#1b2129" />)}
  </>),
  pencil: () => (<>
    <path d="M18 70 L64 24 L80 40 L34 86 L14 90 Z" fill="#ffd24a" {...K} />
    <path d="M64 24 L72 16 Q76 12 80 16 L88 24 Q92 28 88 32 L80 40 Z" fill="#ff8fab" {...K} />
    <path d="M14 90 L18 70 L34 86 Z" fill="#f2c9a6" {...K} />
  </>),
  book: () => (<>
    <path d="M50 26 Q30 14 10 20 L10 80 Q30 74 50 86 Z" fill="#7cc4ff" {...K} />
    <path d="M50 26 Q70 14 90 20 L90 80 Q70 74 50 86 Z" fill="#a9d8ff" {...K} />
  </>),
  card: () => (<>
    <rect x="12" y="20" width="64" height="48" rx="6" fill="#b79cff" {...K} />
    <rect x="26" y="34" width="64" height="48" rx="6" fill="#eef2f6" {...K} />
    <path d="M42 48 L54 48 L50 66 M62 46 L62 70 M62 56 L70 56" fill="none" stroke="#1b2129" strokeWidth="5" strokeLinecap="round" />
  </>),
  bike: () => (<>
    <circle cx="24" cy="66" r="16" fill="none" stroke="#eef2f6" strokeWidth="7" />
    <circle cx="76" cy="66" r="16" fill="none" stroke="#eef2f6" strokeWidth="7" />
    <path d="M24 66 L42 36 L70 36 L76 66 M42 36 L54 66 L70 36 M38 26 L50 26" fill="none" stroke="#ff7b6e" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
  </>),
  leaf: () => (<>
    <path d="M18 84 Q14 30 84 16 Q88 76 18 84 Z" fill="#6fd17d" {...K} />
    <path d="M22 80 Q46 54 70 30" fill="none" stroke="#1d5435" strokeWidth="5" strokeLinecap="round" />
  </>),
  trophy: () => (<>
    <path d="M28 14 L72 14 L70 44 Q68 62 50 62 Q32 62 30 44 Z" fill="#ffd24a" {...K} />
    <path d="M28 22 Q10 22 14 38 Q18 48 30 48 M72 22 Q90 22 86 38 Q82 48 70 48" fill="none" stroke="#ffd24a" strokeWidth="7" />
    <rect x="44" y="60" width="12" height="16" fill="#b88400" />
    <rect x="28" y="76" width="44" height="12" rx="3" fill="#b88a2e" {...K} />
  </>),
  star: () => <path d="M50 8 L62 36 L92 38 L68 58 L76 88 L50 72 L24 88 L32 58 L8 38 L38 36 Z" fill="#ffd24a" {...K} />,
  exchange: () => (<>
    <path d="M14 34 L70 34 L70 20 L90 40 L70 60 L70 46 L14 46 Z" fill="#5ee0c8" {...K} />
    <path d="M86 66 L30 66 L30 52 L10 72 L30 92 L30 78 L86 78 Z" fill="#ffd24a" {...K} />
  </>),
};
const SOURCES = [
  [/piano|piece|passage|polish/, 'piano'], [/worksheet|quiz|sheet/, 'pencil'], [/read|book/, 'book'],
  [/korean|flashcard|card|word/, 'card'], [/ring|workout|ride|bike|fitness/, 'bike'], [/green/, 'leaf'],
  [/turned into|exchange|conversion/, 'exchange'], [/bought|time|minutes/, 'clock'],
  [/gave|gift|got .* from/, 'gift'], [/interest|saved|saving/, 'coin'], [/won|trophy|best/, 'trophy'],
];
/** The picture for where a history line's coins came from. */
export function SourceIcon({ what }) {
  const w = String(what || '').toLowerCase();
  const kind = SOURCES.find(([re]) => re.test(w))?.[1] || 'star';
  if (kind === 'clock') return <span className="bank-source-icon"><ClockPic minutes={45} /></span>;
  if (kind === 'gift') return <span className="bank-source-icon"><GiftPic /></span>;
  if (kind === 'coin') return <span className="bank-source-icon"><CurrencyIcon currency="gold" size="100%" /></span>;
  return <svg className="bank-source-icon" viewBox="0 0 100 100" aria-hidden="true" data-source={kind}>{SOURCE_PICS[kind]()}</svg>;
}

/** A gift box (the Give tile). */
export function GiftPic() {
  return (
    <svg className="bank-pic bank-pic--tile" viewBox="0 0 100 100" aria-hidden="true">
      <rect x="14" y="40" width="72" height="52" rx="5" fill="#ff8fab" stroke="#a83a59" strokeWidth="3" />
      <rect x="8" y="28" width="84" height="16" rx="4" fill="#ffb3c6" stroke="#a83a59" strokeWidth="3" />
      <rect x="44" y="28" width="12" height="64" fill="#ffd24a" />
      <path d="M50 28 Q34 6 26 18 Q22 28 50 28 Q66 6 74 18 Q78 28 50 28 Z" fill="#ffd24a" stroke="#b88400" strokeWidth="3" strokeLinejoin="round" />
    </svg>
  );
}

/** Three people's coins in one jar (the Save together tile). */
export function PoolPic() {
  return (
    <svg className="bank-pic bank-pic--tile" viewBox="0 0 100 100" aria-hidden="true">
      <path d="M24 30 L20 88 Q20 96 30 96 L70 96 Q80 96 80 88 L76 30 Z" fill="rgba(124,196,255,0.12)" stroke="#a3c8e8" strokeWidth="3" />
      <Stack n={4} x={30} y={92} w={40} h={7} currency="silver" />
      <Stack n={2} x={30} y={64} w={40} h={7} currency="gold" />
      {[18, 50, 82].map((x, i) => <circle key={i} cx={x} cy="14" r="9" fill={['#ff8fab', '#7cc4ff', '#6fd17d'][i]} />)}
      <path d="M18 24 L40 40 M50 24 L50 40 M82 24 L60 40" stroke="#eef2f6" strokeWidth="2.5" strokeDasharray="3 4" />
    </svg>
  );
}

/** A screen (Play on another screen). */
export function TvPic() {
  return (
    <svg className="bank-pic bank-pic--tile" viewBox="0 0 100 100" aria-hidden="true">
      <rect x="8" y="18" width="84" height="56" rx="6" fill="#0d1015" stroke="#b38cff" strokeWidth="4" />
      <path d="M42 34 L62 46 L42 58 Z" fill="#b38cff" />
      <rect x="34" y="80" width="32" height="6" rx="3" fill="#b38cff" />
    </svg>
  );
}

/** The verb tiles' pictures. */
export function VerbPic({ verb }) {
  if (verb === 'give') return <GiftPic />;
  if (verb === 'pools') return <PoolPic />;
  if (verb === 'save') return <JarPic amount={12} extra={1} currency="gold" resting />;
  if (verb === 'invest') return <AssetPic asset={{ name: '500 biggest companies', group: 'Lots of companies at once' }} />;
  if (verb === 'shop') return <IceCream />;
  if (verb === 'cashout') return <BillPic usd={1} />;
  if (verb === 'remote') return <TvPic />;
  return null;
}

/**
 * Where the scanner is: an arrow pointing off the screen toward the physical
 * reader (`side`: below, left or right), bouncing toward it.
 */
export function ScannerArrow({ side = 'below' }) {
  const rot = { below: 0, left: 90, right: -90 }[side] ?? 0;
  return (
    <svg className={`bank-pic bank-pic--arrow is-${side}`} viewBox="0 0 60 80" aria-hidden="true" style={{ transform: `rotate(${rot}deg)` }}>
      <path d="M22 4 L38 4 L38 44 L54 44 L30 76 L6 44 L22 44 Z" fill="#7cc4ff" stroke="#1b3550" strokeWidth="3" strokeLinejoin="round" />
    </svg>
  );
}

function Car() {
  return (
    <svg className="bank-pic" viewBox="0 0 100 100" aria-hidden="true">
      <path d="M8 66 L8 52 Q8 46 16 44 L28 26 Q32 20 40 20 L64 20 Q72 20 76 28 L84 44 Q94 46 94 54 L94 66 Z" fill="#ff8fab" stroke="#1b2129" strokeWidth="3" strokeLinejoin="round" />
      <path d="M32 42 L40 28 L50 28 L50 42 Z M56 42 L56 28 L66 28 L74 42 Z" fill="#7cc4ff" />
      <circle cx="28" cy="68" r="10" fill="#2b313a" stroke="#1b2129" strokeWidth="3" /><circle cx="74" cy="68" r="10" fill="#2b313a" stroke="#1b2129" strokeWidth="3" />
      <rect x="30" y="8" width="40" height="12" rx="3" fill="#ffd24a" stroke="#1b2129" strokeWidth="3" />
    </svg>
  );
}

/** The picture for a shared jar's goal. */
export function GoalPic({ goal }) {
  const g = String(goal || '').toLowerCase();
  if (/movie|film/.test(g)) return <Popcorn />;
  if (/game/.test(g)) return companyPicture({ name: 'video games' });
  if (/treat|dessert|ice|cake/.test(g)) return <IceCream />;
  if (/trip|holiday|travel/.test(g)) return <Car />;
  return <JarPic amount={6} currency="silver" />;
}
