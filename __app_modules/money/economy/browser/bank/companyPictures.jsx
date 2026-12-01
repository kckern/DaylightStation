/**
 * One drawn object per company, fund or place, so a child picks a company by
 * its picture, not its name: a game console for the company that makes Mario,
 * a burger, a shoe, a flag. Matched from the asset's own words (id, name and
 * blurb: "Mario, Zelda, Pokémon and the Switch" already names the picture), so a
 * new asset in config finds its picture without code; one that matches nothing
 * falls back by group (a skyline for funds, a globe for places), never to a
 * letter on a square. Same drawing style as pictures.jsx: filled shapes, one
 * dark outline weight.
 */

const INK = '#1b2129';
const O = { stroke: INK, strokeWidth: 3, strokeLinejoin: 'round' };

const Svg = ({ children, label }) => (
  <svg className="bank-pic bank-pic--company" viewBox="0 0 100 100" aria-hidden="true" data-pic={label}>{children}</svg>
);

function Phone() {
  return (<Svg label="phone">
    <rect x="28" y="8" width="44" height="84" rx="9" fill="#2b313a" {...O} />
    <rect x="33" y="18" width="34" height="60" rx="3" fill="#7cc4ff" />
    <rect x="36" y="22" width="10" height="10" rx="2" fill="#ffd24a" /><rect x="50" y="22" width="10" height="10" rx="2" fill="#ff8fab" />
    <rect x="36" y="36" width="10" height="10" rx="2" fill="#6fd17d" /><rect x="50" y="36" width="10" height="10" rx="2" fill="#b38cff" />
    <circle cx="50" cy="85" r="3.5" fill="#8a97a4" />
  </Svg>);
}
function Castle() {
  return (<Svg label="castle">
    <rect x="22" y="46" width="56" height="46" fill="#f4eefc" {...O} />
    <rect x="12" y="40" width="16" height="52" fill="#e6dcf7" {...O} /><rect x="72" y="40" width="16" height="52" fill="#e6dcf7" {...O} />
    <rect x="40" y="30" width="20" height="62" fill="#f4eefc" {...O} />
    <path d="M10 41 L20 18 L30 41 Z M70 41 L80 18 L90 41 Z" fill="#7cc4ff" {...O} />
    <path d="M38 31 L50 4 L62 31 Z" fill="#ff8fab" {...O} />
    <path d="M44 92 L44 76 Q50 68 56 76 L56 92 Z" fill="#5b3fc0" />
  </Svg>);
}
function Console() {
  return (<Svg label="console">
    <rect x="6" y="28" width="20" height="46" rx="9" fill="#00b3e3" {...O} />
    <rect x="74" y="28" width="20" height="46" rx="9" fill="#ff4f4f" {...O} />
    <rect x="24" y="30" width="52" height="42" rx="3" fill="#2b313a" {...O} />
    <rect x="29" y="35" width="42" height="32" rx="2" fill="#7cc4ff" />
    <circle cx="16" cy="40" r="4" fill={INK} /><circle cx="84" cy="58" r="4" fill={INK} />
    <circle cx="84" cy="40" r="2.5" fill={INK} /><circle cx="16" cy="60" r="2.5" fill={INK} />
  </Svg>);
}
function Burger() {
  return (<Svg label="burger">
    <path d="M14 46 Q14 16 50 16 Q86 16 86 46 Z" fill="#e8a24a" {...O} />
    {[[32, 26], [48, 22], [62, 28], [42, 34], [70, 38]].map(([x, y], i) => <ellipse key={i} cx={x} cy={y} rx="3" ry="1.6" fill="#fff3d6" />)}
    <path d="M10 50 L90 50 L84 58 L74 52 L64 58 L54 52 L44 58 L34 52 L24 58 L16 52 Z" fill="#6fd17d" {...O} />
    <path d="M18 56 L82 56 L76 66 L24 66 Z" fill="#ffd24a" {...O} />
    <rect x="12" y="62" width="76" height="12" rx="6" fill="#7a4a2a" {...O} />
    <path d="M14 76 L86 76 Q86 90 72 90 L28 90 Q14 90 14 76 Z" fill="#e8a24a" {...O} />
  </Svg>);
}
function Shoe() {
  return (<Svg label="shoe">
    <path d="M8 74 L8 50 Q20 52 30 42 L44 30 Q52 40 62 46 L84 56 Q94 60 94 72 L94 78 L8 78 Z" fill="#eef2f6" {...O} />
    <path d="M30 60 Q52 66 80 58" fill="none" stroke="#ff4f4f" strokeWidth="6" strokeLinecap="round" />
    <path d="M38 38 L46 46 M44 33 L52 41" stroke={INK} strokeWidth="2.5" />
    <rect x="6" y="76" width="90" height="10" rx="4" fill="#ff4f4f" {...O} />
  </Svg>);
}
function Cart() {
  return (<Svg label="cart">
    <rect x="30" y="20" width="20" height="18" fill="#d99a52" {...O} /><rect x="52" y="14" width="22" height="24" fill="#e8b46a" {...O} />
    <path d="M6 18 L18 18 L28 66 L82 66 L90 38 L22 38" fill="#cfe6ff" {...O} />
    <path d="M24 48 L86 48 M26 57 L84 57" stroke={INK} strokeWidth="2.5" />
    <circle cx="34" cy="80" r="8" fill="#eef2f6" {...O} /><circle cx="76" cy="80" r="8" fill="#eef2f6" {...O} />
  </Svg>);
}
function Box() {
  return (<Svg label="box">
    <path d="M12 34 L50 20 L88 34 L50 48 Z" fill="#e8b46a" {...O} />
    <path d="M12 34 L50 48 L50 92 L12 78 Z" fill="#d99a52" {...O} />
    <path d="M88 34 L50 48 L50 92 L88 78 Z" fill="#c58640" {...O} />
    <path d="M31 27 L69 41 L69 54" fill="none" stroke="#f6e3c0" strokeWidth="7" />
    <path d="M58 70 Q68 76 80 68" fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" />
  </Svg>);
}
function Blocks() {
  return (<Svg label="toys">
    <rect x="10" y="56" width="34" height="34" rx="3" fill="#ff8fab" {...O} /><rect x="48" y="56" width="34" height="34" rx="3" fill="#7cc4ff" {...O} />
    <rect x="28" y="20" width="34" height="34" rx="3" fill="#ffd24a" {...O} />
    <text x="27" y="81" textAnchor="middle" fontSize="20" fontWeight="700" fill={INK}>A</text>
    <text x="65" y="81" textAnchor="middle" fontSize="20" fontWeight="700" fill={INK}>B</text>
    <text x="45" y="45" textAnchor="middle" fontSize="20" fontWeight="700" fill={INK}>C</text>
  </Svg>);
}
function Laptop() {
  return (<Svg label="laptop">
    <rect x="18" y="20" width="64" height="44" rx="4" fill="#2b313a" {...O} />
    <rect x="23" y="25" width="54" height="34" rx="2" fill="#7cc4ff" />
    <path d="M30 34 L42 34 M30 42 L56 42 M30 50 L48 50" stroke="#1b3550" strokeWidth="3" strokeLinecap="round" />
    <path d="M8 66 L92 66 L86 78 L14 78 Z" fill="#a3b1c0" {...O} />
  </Svg>);
}
function Kit() {
  return (<Svg label="health">
    <rect x="34" y="14" width="32" height="14" rx="4" fill="none" stroke={INK} strokeWidth="5" />
    <rect x="10" y="26" width="80" height="62" rx="8" fill="#eef2f6" {...O} />
    <path d="M42 38 L58 38 L58 50 L70 50 L70 64 L58 64 L58 76 L42 76 L42 64 L30 64 L30 50 L42 50 Z" fill="#ff4f4f" {...O} />
  </Svg>);
}
function Drop() {
  return (<Svg label="oil">
    <rect x="10" y="80" width="80" height="10" rx="3" fill="#8a97a4" {...O} />
    <path d="M50 8 Q76 44 76 58 A26 26 0 0 1 24 58 Q24 44 50 8 Z" fill="#f0b43c" {...O} />
    <path d="M38 56 Q38 68 48 72" fill="none" stroke="#fff3cf" strokeWidth="4" strokeLinecap="round" />
  </Svg>);
}
function Turbine() {
  return (<Svg label="wind">
    <circle cx="80" cy="18" r="10" fill="#ffd24a" />
    <path d="M47 40 L44 94 L56 94 L53 40 Z" fill="#eef2f6" {...O} />
    <path d="M50 38 L50 6 Q56 6 54 38 Z M50 38 L22 54 Q19 49 48 35 Z M50 38 L78 54 Q75 59 52 41 Z" fill="#eef2f6" {...O} />
    <circle cx="50" cy="38" r="5" fill="#6fd17d" {...O} />
  </Svg>);
}
function Controller() {
  return (<Svg label="controller">
    <path d="M20 32 L80 32 Q94 32 94 56 Q94 80 82 80 Q74 80 68 66 L32 66 Q26 80 18 80 Q6 80 6 56 Q6 32 20 32 Z" fill="#b38cff" {...O} />
    <path d="M24 44 L24 60 M16 52 L32 52" stroke={INK} strokeWidth="6" strokeLinecap="round" />
    <circle cx="70" cy="46" r="5" fill="#ff4f4f" {...O} /><circle cx="80" cy="56" r="5" fill="#ffd24a" {...O} />
  </Svg>);
}
function BankHouse() {
  return (<Svg label="bank">
    <path d="M8 34 L50 10 L92 34 Z" fill="#ffd24a" {...O} />
    <rect x="12" y="34" width="76" height="8" fill="#eef2f6" {...O} />
    {[18, 36, 54, 72].map((x) => <rect key={x} x={x} y="44" width="10" height="36" fill="#eef2f6" {...O} />)}
    <rect x="8" y="80" width="84" height="10" fill="#eef2f6" {...O} />
  </Svg>);
}
function Turtle() {
  return (<Svg label="slow and steady">
    <ellipse cx="84" cy="60" rx="10" ry="8" fill="#6fd17d" {...O} />
    <path d="M22 76 L18 86 M38 78 L36 88 M62 78 L64 88 M76 74 L80 84" stroke={INK} strokeWidth="8" strokeLinecap="round" />
    <path d="M14 72 Q14 30 48 30 Q80 30 80 72 Z" fill="#2fa39a" {...O} />
    <path d="M30 72 L36 48 L60 48 L66 72 M36 48 L48 36 L60 48" fill="none" stroke="#1c7a72" strokeWidth="3" />
  </Svg>);
}
/** Smaller companies: a row of little houses, clearly smaller than towers. */
function Houses() {
  return (<Svg label="houses">
    <path d="M4 90 L96 90" stroke={INK} strokeWidth="3" strokeLinecap="round" />
    {[[6, '#ff8fab'], [30, '#ffd24a'], [54, '#7cc4ff'], [78, '#6fd17d']].map(([x, roof], i) => (
      <g key={i} transform={`translate(${x} ${i % 2 ? 4 : 0})`}>
        <path d="M0 62 L9 50 L18 62 Z" fill={roof} {...O} />
        <rect x="2" y="62" width="14" height={i % 2 ? 24 : 28} fill="#eef2f6" {...O} />
        <rect x="7" y={i % 2 ? 76 : 80} width="4" height="8" fill={INK} />
      </g>
    ))}
  </Svg>);
}
/** Buildings: `n` towers, taller for bigger funds; `chip` marks the tech-heavy one. */
function Skyline({ n = 5, tall = 1, chip = false }) {
  const w = 84 / n;
  return (<Svg label="skyline">
    {Array.from({ length: n }, (_, i) => {
      const h = (30 + ((i * 37) % 45)) * tall;
      const x = 8 + i * w; const y = 90 - Math.min(80, h);
      return (
        <g key={i}><rect x={x + 1} y={y} width={w - 2} height={90 - y} fill="#eef2f6" {...O} />
          {Array.from({ length: Math.floor((86 - y) / 10) }, (_, r) => <rect key={r} x={x + 4} y={y + 5 + r * 10} width={w - 8} height="4" fill="#7cc4ff" />)}</g>
      );
    })}
    {chip && <g><rect x="62" y="6" width="28" height="28" rx="3" fill="#2b313a" {...O} /><rect x="69" y="13" width="14" height="14" fill="#6fd17d" /></g>}
  </Svg>);
}
function Globe({ sprout = false }) {
  return (<Svg label="globe">
    <circle cx="50" cy="54" r="38" fill="#7cc4ff" {...O} />
    <path d="M28 34 Q42 28 46 40 Q40 50 30 48 Q22 42 28 34 Z M58 26 Q74 30 78 46 Q66 50 60 42 Q54 34 58 26 Z M50 60 Q66 56 72 70 Q64 86 52 80 Q46 70 50 60 Z M18 58 Q30 56 34 66 Q28 74 20 70 Z" fill="#6fd17d" stroke="#2c7a37" strokeWidth="2" />
    {sprout && <g><path d="M50 18 L50 2" stroke="#2c7a37" strokeWidth="4" /><path d="M50 8 Q38 0 34 8 Q42 14 50 8 Z M50 6 Q62 -2 66 6 Q58 12 50 6 Z" fill="#6fd17d" stroke="#2c7a37" strokeWidth="2" /></g>}
  </Svg>);
}
function Flag({ kind }) {
  return (<Svg label={`flag ${kind}`}>
    <rect x="10" y="10" width="5" height="84" rx="2" fill="#8a97a4" />
    <rect x="15" y="14" width="76" height="52" fill={kind === 'eu' ? '#2f5fbf' : '#ffffff'} {...O} />
    {kind === 'jp' && <circle cx="53" cy="40" r="14" fill="#e53950" />}
    {kind === 'kr' && <g><path d="M39 40 A14 14 0 0 1 67 40 A7 7 0 0 1 53 40 A7 7 0 0 0 39 40 Z" fill="#e53950" /><path d="M39 40 A14 14 0 0 0 67 40 A7 7 0 0 0 53 40 A7 7 0 0 1 39 40 Z" fill="#2f5fbf" />
      {[[24, 22], [82, 22], [24, 58], [82, 58]].map(([x, y]) => <rect key={x + y} x={x - 5} y={y - 4} width="10" height="8" fill={INK} />)}</g>}
    {kind === 'eu' && Array.from({ length: 12 }, (_, i) => {
      const a = (i / 12) * 2 * Math.PI;
      return <circle key={i} cx={53 + 16 * Math.sin(a)} cy={40 - 16 * Math.cos(a)} r="2.6" fill="#ffd24a" />;
    })}
  </Svg>);
}

/** First match wins: what the company makes or the place it is, from its own words. */
const BY_WORDS = [
  [/switch|mario|zelda/, () => <Console />],
  [/iphone|ipad|\bmac\b/, () => <Phone />],
  [/disney|marvel|star wars/, () => <Castle />],
  [/burger|fries|mcdonald/, () => <Burger />],
  [/shoe|sneaker/, () => <Shoe />],
  [/online store|amazon/, () => <Box />],
  [/big boxes|costco|warehouse/, () => <Cart />],
  [/\btoy|hasbro|nerf|play-doh/, () => <Blocks />],
  [/video game|game machine/, () => <Controller />],
  [/computer|software|technolog/, () => <Laptop />],
  [/medicine|hospital|health/, () => <Kit />],
  [/\boil\b|pump/, () => <Drop />],
  [/clean|wind|solar/, () => <Turbine />],
  [/\bbanks?\b|look after money/, () => <BankHouse />],
  [/bond|lending|slow and steady/, () => <Turtle />],
  [/japan/, () => <Flag kind="jp" />],
  [/korea/, () => <Flag kind="kr" />],
  [/europe/, () => <Flag kind="eu" />],
  [/growing fast|growing countries|emerging/, () => <Globe sprout />],
  [/whole world|every country/, () => <Globe />],
  [/tech-heavy|100 big/, () => <Skyline n={5} tall={1.1} chip />],
  [/smaller|2,000/, () => <Houses />],
  [/500|biggest companies/, () => <Skyline n={7} tall={1.25} />],
];

/** The picture for an asset; `null` only when nothing, not even its group, matches. */
export function companyPicture(asset) {
  // The name first: a blurb names other companies ("Toyota" in Japan's, "Amazon" in a fund's).
  const name = `${asset.id || ''} ${asset.name || ''}`.toLowerCase();
  const blurb = String(asset.blurb || '').toLowerCase();
  const hit = BY_WORDS.find(([re]) => re.test(name)) || BY_WORDS.find(([re]) => re.test(blurb));
  if (hit) return hit[1]();
  const g = String(asset.group || '').toLowerCase();
  if (/world|country|place/.test(g)) return <Globe />;
  if (/lots|many|fund/.test(g)) return <Skyline />;
  return null;
}
