/**
 * Price sources (spec §5). A price is a reference to a source evaluated at
 * the moment of use; every evaluation yields a reading that is stored on the
 * transaction. Pure: feed quotes and economy facts are passed in.
 *
 *   evaluateSource(id, { sources, now, calendar, facts, quotes }) → reading
 *   reading = { source, value, unit, at, inputs }
 * Throws PriceError(FEED_STALE | MARKET_CLOSED | UNKNOWN_SOURCE | BAD_FORMULA | NO_RULE | CYCLE).
 */

export class PriceError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'PriceError'; this.code = code; this.details = details; }
}

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const hhmm = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s)); return m ? +m[1] * 60 + +m[2] : null; };

/**
 * Does a schedule rule match? `calendar` = { weekday (0–6), minutes (0–1439), dayType }
 * computed by the caller in household time.
 */
export function ruleMatches(rule, calendar) {
  if (rule.default) return true;
  if (rule.days && !rule.days.map((d) => String(d).toLowerCase()).includes(DAY_NAMES[calendar.weekday])) return false;
  if (rule.day_type && !(Array.isArray(rule.day_type) ? rule.day_type : [rule.day_type]).includes(calendar.dayType)) return false;
  if (rule.time_after != null && calendar.minutes < hhmm(rule.time_after)) return false;
  if (rule.time_before != null && calendar.minutes >= hhmm(rule.time_before)) return false;
  return true;
}

/* ---- a tiny, I/O-free expression language for formula sources ---- */
const FUNCS = {
  min: (...a) => Math.min(...a),
  max: (...a) => Math.max(...a),
  round: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d,
  floor: Math.floor,
  ceil: Math.ceil,
  abs: Math.abs,
};

export function parseFormula(src) {
  const toks = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_][\w.-]*)|(.))/gy;
  let m;
  while (re.lastIndex < src.length && (m = re.exec(src))) {
    if (m[1]) toks.push({ t: 'num', v: +m[1] });
    else if (m[2]) toks.push({ t: 'id', v: m[2] });
    else if (m[3] && m[3].trim()) toks.push({ t: 'op', v: m[3] });
  }
  let i = 0;
  const peek = () => toks[i];
  const eat = (v) => { const k = toks[i]; if (!k || (v && k.v !== v)) throw new PriceError('BAD_FORMULA', `bad formula near token ${i}: ${src}`); i++; return k; };
  const expr = () => { let n = term(); while (peek()?.v === '+' || peek()?.v === '-') { const op = eat().v; n = { op, a: n, b: term() }; } return n; };
  const term = () => { let n = unary(); while (peek()?.v === '*' || peek()?.v === '/') { const op = eat().v; n = { op, a: n, b: unary() }; } return n; };
  const unary = () => (peek()?.v === '-' ? (eat(), { op: 'neg', a: unary() }) : atom());
  const atom = () => {
    const k = peek();
    if (!k) throw new PriceError('BAD_FORMULA', `formula ends early: ${src}`);
    if (k.t === 'num') { i++; return { num: k.v }; }
    if (k.v === '(') { eat('('); const n = expr(); eat(')'); return n; }
    if (k.t === 'id') {
      i++;
      if (peek()?.v === '(') {
        eat('(');
        const args = [];
        if (peek()?.v !== ')') { args.push(expr()); while (peek()?.v === ',') { eat(','); args.push(expr()); } }
        eat(')');
        if (!FUNCS[k.v]) throw new PriceError('BAD_FORMULA', `unknown function ${k.v}`);
        return { fn: k.v, args };
      }
      return { id: k.v };
    }
    throw new PriceError('BAD_FORMULA', `unexpected "${k.v}" in ${src}`);
  };
  const tree = expr();
  if (i !== toks.length) throw new PriceError('BAD_FORMULA', `trailing input in ${src}`);
  return tree;
}

function evalTree(n, resolve) {
  if ('num' in n) return n.num;
  if (n.id) return resolve(n.id);
  if (n.fn) return FUNCS[n.fn](...n.args.map((a) => evalTree(a, resolve)));
  if (n.op === 'neg') return -evalTree(n.a, resolve);
  const a = evalTree(n.a, resolve); const b = evalTree(n.b, resolve);
  if (n.op === '+') return a + b;
  if (n.op === '-') return a - b;
  if (n.op === '*') return a * b;
  if (n.op === '/') { if (b === 0) throw new PriceError('BAD_FORMULA', 'division by zero'); return a / b; }
  throw new PriceError('BAD_FORMULA', `bad op ${n.op}`);
}

/** Identifiers a formula refers to (for validation). */
export function formulaRefs(src) {
  const out = new Set();
  const walk = (n) => { if (n.id) out.add(n.id); (n.args || []).forEach(walk); if (n.a) walk(n.a); if (n.b) walk(n.b); };
  walk(parseFormula(src));
  return [...out];
}

/**
 * Evaluate source `id`. ctx = { sources, now (ms), calendar, facts, quotes }
 *   quotes: { [sourceId]: { value, at (ms), open?: boolean } } — feed readings
 */
export function evaluateSource(id, ctx, stack = []) {
  const s = ctx.sources?.[id];
  if (!s) throw new PriceError('UNKNOWN_SOURCE', `unknown price source ${id}`);
  if (stack.includes(id)) throw new PriceError('CYCLE', `price sources loop: ${[...stack, id].join(' → ')}`);
  const at = new Date(ctx.now).toISOString();
  const unit = s.unit || null;
  let value; let inputs = {};
  switch (s.kind) {
    case 'fixed':
      value = s.value; break;
    case 'schedule': {
      const rule = (s.rules || []).find((r) => ruleMatches(r, ctx.calendar));
      if (!rule) throw new PriceError('NO_RULE', `no schedule rule matches for ${id}`);
      value = rule.value; inputs = { rule: (s.rules || []).indexOf(rule) };
      break;
    }
    case 'feed': {
      const q = ctx.quotes?.[id];
      const maxAge = s.max_age_ms ?? 15 * 60000;
      if (!q || !Number.isFinite(q.value)) throw new PriceError('FEED_STALE', `no quote for ${id}`, { source: id });
      if (ctx.now - q.at > maxAge) throw new PriceError('FEED_STALE', `quote for ${id} is stale`, { source: id, at: q.at });
      if (s.hours === 'market' && q.open === false && ctx.requireOpen) throw new PriceError('MARKET_CLOSED', `${id} market is closed`, { source: id });
      value = q.value; inputs = { quoteAt: new Date(q.at).toISOString(), open: q.open ?? null };
      break;
    }
    case 'peg': {
      const base = evaluateSource(s.of, ctx, [...stack, id]);
      value = base.value * (s.factor ?? 1); inputs = { [s.of]: base.value };
      break;
    }
    case 'formula': {
      const tree = parseFormula(String(s.expr));
      value = evalTree(tree, (name) => {
        if (ctx.sources?.[name]) { const r = evaluateSource(name, ctx, [...stack, id]); inputs[name] = r.value; return r.value; }
        const f = name.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx.facts || {});
        if (!Number.isFinite(f)) throw new PriceError('BAD_FORMULA', `formula ${id} refers to unknown value ${name}`);
        inputs[name] = f; return f;
      });
      break;
    }
    default:
      throw new PriceError('UNKNOWN_SOURCE', `source ${id} has unknown kind ${s.kind}`);
  }
  // A clamp may be one-sided: [min, null] or [null, max].
  if (Array.isArray(s.clamp)) {
    const [lo, hi] = s.clamp;
    if (lo != null) value = Math.max(value, lo);
    if (hi != null) value = Math.min(value, hi);
  }
  if (!Number.isFinite(value)) throw new PriceError('BAD_FORMULA', `source ${id} produced no number`);
  return { source: id, value, unit, at, inputs };
}

/** Feed source ids reachable from `id` (to decide what to poll / what is stale). */
export function feedsOf(id, sources, seen = new Set()) {
  const s = sources?.[id];
  if (!s || seen.has(id)) return [];
  seen.add(id);
  if (s.kind === 'feed') return [id];
  if (s.kind === 'peg') return feedsOf(s.of, sources, seen);
  if (s.kind === 'formula') return formulaRefs(String(s.expr)).flatMap((r) => feedsOf(r, sources, seen));
  return [];
}
