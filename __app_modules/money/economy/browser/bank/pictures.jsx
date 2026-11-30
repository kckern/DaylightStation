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
import {
  IconPiano, IconPencil, IconBook, IconCards, IconBike, IconLeaf, IconArrowsExchange, IconClock,
  IconDeviceLaptop, IconFirstAidKit, IconFlame, IconWindmill, IconDeviceGamepad2, IconBuildingBank,
  IconLanguage, IconTrophy, IconStar, IconGift, IconCoin,
} from '@tabler/icons-react';

const GEM = { rim: '#5b3fc0', face: '#b79cff', highlight: '#ece6fb', inner: '#8f6cf0', light: '#d3c4ff' };
/** The palette a currency's coins are drawn in. */
export const metalOf = (currency) => (currency === 'gems' || currency === 'gem' ? GEM : COIN_PALETTES[currency] || COIN_PALETTES.gold);

/** Game time's own colour: never gold (money) or blue (do this). */
const TIME = '#5ee0c8';

function wedge(frac, r = 38, c = 50) {
  if (frac >= 1) return null;
  const a = frac * 2 * Math.PI;
  const x = c + r * Math.sin(a); const y = c - r * Math.cos(a);
  return `M${c} ${c} L${c} ${c - r} A${r} ${r} 0 ${frac > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)} Z`;
}

/** One clock face with `frac` of the hour filled in. */
function Clock({ frac, x = 0, scale = 1 }) {
  const d = wedge(frac);
  return (
    <g transform={`translate(${x} 0) scale(${scale})`}>
      <circle cx="50" cy="50" r="46" fill="#0d1015" stroke="#eef2f6" strokeWidth="5" />
      {frac >= 1 ? <circle cx="50" cy="50" r="38" fill={TIME} /> : frac > 0 && <path d={d} fill={TIME} />}
      {[0, 1, 2, 3].map((i) => (
        <rect key={i} x="48" y="7" width="4" height="9" rx="2" fill="#eef2f6" transform={`rotate(${i * 90} 50 50)`} />
      ))}
      <circle cx="50" cy="50" r="4.5" fill="#eef2f6" />
    </g>
  );
}

/**
 * Game time as clocks: 15 minutes is a quarter of a face, 60 a whole one,
 * 2 hours two whole faces (at most three are drawn).
 */
export function ClockPic({ minutes = 0, className = '' }) {
  const m = Math.max(0, Number(minutes) || 0);
  const faces = Math.min(3, Math.max(1, Math.ceil(m / 60)));
  const fracs = Array.from({ length: faces }, (_, i) => Math.max(0, Math.min(1, (m - i * 60) / 60)));
  const w = 100 + (faces - 1) * 70;
  return (
    <svg className={`bank-pic bank-pic--clock ${className}`} viewBox={`0 0 ${w} 100`} aria-hidden="true">
      {fracs.map((f, i) => <Clock key={i} frac={f} x={i * 70} />)}
    </svg>
  );
}

function IceCream() {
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

function Popcorn() {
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
function Stack({ n, x, y, w = 46, h = 7, currency, glow = false }) {
  const m = metalOf(currency);
  return (
    <g>
      {Array.from({ length: n }, (_, i) => (
        <g key={i}>
          <rect x={x} y={y - (i + 1) * h} width={w} height={h} rx={h / 2} fill={m.inner} stroke={glow ? TIME : m.rim} strokeWidth={glow ? 2.6 : 1.6} />
          <rect x={x + 5} y={y - (i + 1) * h + 1.6} width={w - 10} height="1.6" rx="0.8" fill={m.highlight} opacity="0.8" />
        </g>
      ))}
      {glow && n > 0 && (
        <path className="bank-pic__spark" transform={`translate(${x + w + 6} ${y - n * h - 4})`} d="M0 -8 L2 -2 L8 0 L2 2 L0 8 L-2 2 L-8 0 L-2 -2 Z" fill={TIME} />
      )}
    </g>
  );
}

/** How many discs a picture draws for an amount: a few always, never hundreds. */
export const discsFor = (n, most = 9) => (n <= 0 ? 0 : Math.max(1, Math.min(most, Math.round(Math.sqrt(n) * 1.6))));

/**
 * Savings: a glass jar holding the coins being put away, and the extra coins
 * it pays back stacked on top in a glow.
 */
export function JarPic({ amount = 0, extra = 0, currency = 'gold' }) {
  const main = discsFor(amount, 8);
  const more = extra > 0 ? Math.min(3, Math.max(1, Math.round(extra))) : 0;
  return (
    <svg className="bank-pic bank-pic--jar" viewBox="0 0 120 130" aria-hidden="true">
      <rect x="34" y="6" width="52" height="12" rx="4" fill="#b88a2e" stroke="#7a5a18" strokeWidth="2" />
      <path d="M30 22 Q26 22 26 30 L22 112 Q22 124 34 124 L86 124 Q98 124 98 112 L94 30 Q94 22 90 22 Z" fill="rgba(124,196,255,0.10)" stroke="#a3c8e8" strokeWidth="3" />
      <Stack n={main} x={37} y={118} currency={currency} />
      {more > 0 && <g className="bank-pic__extra"><Stack n={more} x={37} y={118 - main * 7} currency={currency} glow /></g>}
      <path d="M34 34 L32 100" stroke="#fff" strokeOpacity="0.35" strokeWidth="4" strokeLinecap="round" />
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

const ASSET_ICONS = {
  tech: IconDeviceLaptop, health: IconFirstAidKit, energy: IconFlame, 'clean-energy': IconWindmill,
  'video-games': IconDeviceGamepad2, banks: IconBuildingBank,
};
const GROUP_HUES = { 'Lots of companies at once': '#3f7fd8', 'Around the world': '#2fa39a', 'Kinds of business': '#b9662f', 'One company': '#8a57d6' };
const hueFor = (asset) => GROUP_HUES[asset.group] || '#5a6b80';

function Skyline() {
  return (
    <svg className="bank-pic bank-pic--emblem" viewBox="0 0 100 100" aria-hidden="true">
      {[[8, 46, 18], [28, 26, 20], [50, 38, 18], [70, 18, 22]].map(([x, y, w], i) => (
        <g key={i}>
          <rect x={x} y={y} width={w} height={92 - y} rx="2" fill="#eef2f6" />
          {Array.from({ length: Math.floor((86 - y) / 12) }, (_, r) => (
            <rect key={r} x={x + 4} y={y + 6 + r * 12} width={w - 8} height="5" rx="1" fill="#3f7fd8" opacity="0.55" />
          ))}
        </g>
      ))}
    </svg>
  );
}

function Globe() {
  return (
    <svg className="bank-pic bank-pic--emblem" viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="50" cy="50" r="40" fill="#eef2f6" />
      <path d="M30 30 Q42 24 48 34 Q44 44 34 44 Q26 40 30 30 Z M56 22 Q70 26 74 40 Q64 46 58 38 Q52 30 56 22 Z M52 56 Q66 52 70 64 Q64 80 54 76 Q48 66 52 56 Z M22 56 Q32 54 36 62 Q32 70 24 66 Z" fill="#2fa39a" />
      <circle cx="50" cy="50" r="40" fill="none" stroke="#1c7a72" strokeWidth="3" />
    </svg>
  );
}

/**
 * An asset's emblem: a skyline for "lots of companies", a globe for a place,
 * a picture of the business, or a company's initial on its own badge.
 */
export function AssetPic({ asset }) {
  const hue = hueFor(asset);
  let art;
  if (asset.group === 'Lots of companies at once') art = <Skyline />;
  else if (asset.group === 'Around the world') art = <Globe />;
  else if (ASSET_ICONS[asset.id]) { const I = ASSET_ICONS[asset.id]; art = <I className="bank-pic bank-pic--emblem-icon" stroke={2.2} aria-hidden="true" />; }
  else art = <span className="bank-asset-pic__initial" aria-hidden="true">{String(asset.name || asset.id).replace(/^the\s+/i, '')[0]}</span>;
  return <span className="bank-asset-pic" style={{ '--asset-hue': hue }}>{art}</span>;
}

/** Shorten a rule label for a child: "Piano (each day done)" → "Piano". */
export const shortWhat = (what) => String(what || '').replace(/\s*\([^)]*\)\s*$/, '').trim();

const SOURCES = [
  [/piano|piece|passage|polish/, IconPiano], [/worksheet|quiz|sheet/, IconPencil], [/read|book/, IconBook],
  [/korean|flashcard|card|word/, IconLanguage], [/ring|workout|ride|bike|fitness/, IconBike], [/green/, IconLeaf],
  [/turned into|exchange|conversion/, IconArrowsExchange], [/bought|time|minutes/, IconClock],
  [/gave|gift|got .* from/, IconGift], [/interest|saved|saving/, IconCoin], [/won|trophy|best/, IconTrophy],
];
/** The picture for where a history line's coins came from. */
export function SourceIcon({ what }) {
  const w = String(what || '').toLowerCase();
  const I = SOURCES.find(([re]) => re.test(w))?.[1] || IconStar;
  return <I className="bank-source-icon" stroke={2} aria-hidden="true" />;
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
  if (verb === 'save') return <JarPic amount={12} extra={1} currency="gold" />;
  if (verb === 'invest') return <Skyline />;
  if (verb === 'cashout') return <BillPic usd={1} />;
  if (verb === 'remote') return <TvPic />;
  return null;
}
