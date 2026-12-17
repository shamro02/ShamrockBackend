import { secureRandom } from "../../utils/rng";

/**
 * COPY of frontEnd src/games/shared/bonusRoundMinimum.ts (the admin RTP pages measure with that one;
 * the server plays with this) — change both together.
 *
 * Bonus round minimum (agreed 2026-11-09) — shared by every slot game whose free-spin / respin
 * round guarantees a minimum total.
 *
 * Every bonus round pays at least a random minimum, drawn when the round starts from
 * BONUS_ROUND_MIN_WEIGHTS (4x-10x of the bet, weighted towards the low end). The whole round is
 * decided up front (planBonusRound): its spins are rolled normally, and if they fall short of the
 * drawn minimum the gap is covered by one or two real wins placed on *random* losing spins — first,
 * middle or last, never a fixed position. If every spin already won, the smallest win is upgraded.
 *
 * The top-up amount is a fixed function of the gap (topUpX), which is what lets each game's RTP
 * formula include the minimum exactly (expectedBonusRoundTotalX) instead of estimating it.
 */

/** Weighted table for a bonus round's minimum total, in x of the bet (weights in %). */
export const BONUS_ROUND_MIN_WEIGHTS: ReadonlyArray<{ minX: number; weight: number }> = [
  { minX: 4, weight: 30 },
  { minX: 5, weight: 22 },
  { minX: 6, weight: 16 },
  { minX: 7, weight: 12 },
  { minX: 8, weight: 9 },
  { minX: 9, weight: 6 },
  { minX: 10, weight: 5 },
];

/** Lowest and highest possible round minimum, in x of the bet (for info screens). */
export const BONUS_ROUND_MIN_LOW_X = Math.min(...BONUS_ROUND_MIN_WEIGHTS.map((w) => w.minX));
export const BONUS_ROUND_MIN_HIGH_X = Math.max(...BONUS_ROUND_MIN_WEIGHTS.map((w) => w.minX));

export type MinWeights = ReadonlyArray<{ minX: number; weight: number }>;

/** A game's own free spins minimum range, set on its admin RTP page (whole x of the bet). */
export interface MinRange {
  minX: number;
  maxX: number;
}
export const DEFAULT_MIN_RANGE: MinRange = { minX: BONUS_ROUND_MIN_LOW_X, maxX: BONUS_ROUND_MIN_HIGH_X };
/** Highest value an admin can set. */
export const MAX_MIN_RANGE_X = 50;

/** A saved range made safe: whole numbers, 1 <= min <= max <= MAX_MIN_RANGE_X; anything else
 * (or nothing saved) is the default 4x-10x. */
export function normalizeMinRange(range: unknown): MinRange {
  const r = range as Partial<MinRange> | null | undefined;
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_MIN_RANGE_X;
  if (!r || !ok(r.minX) || !ok(r.maxX) || r.minX > r.maxX) return { ...DEFAULT_MIN_RANGE };
  return { minX: r.minX, maxX: r.maxX };
}

/**
 * The weighted table for a range — lower amounts more often, like the default. The default range
 * (4x-10x) is exactly BONUS_ROUND_MIN_WEIGHTS, so a game left on it plays exactly as before. Any
 * other range spreads over every whole value from min to max, each step about 0.72x as likely as
 * the one below it.
 */
export function minimumWeights(range?: MinRange | null): MinWeights {
  const r = normalizeMinRange(range ?? DEFAULT_MIN_RANGE);
  if (r.minX === DEFAULT_MIN_RANGE.minX && r.maxX === DEFAULT_MIN_RANGE.maxX) return BONUS_ROUND_MIN_WEIGHTS;
  const steps = r.maxX - r.minX + 1;
  const raw = Array.from({ length: steps }, (_, i) => Math.pow(0.72, i));
  const total = raw.reduce((a, b) => a + b, 0);
  return raw.map((w, i) => ({ minX: r.minX + i, weight: (w / total) * 100 }));
}

const highOf = (weights: MinWeights) => Math.max(...weights.map((w) => w.minX));
/** Highest possible minimum of a table (games that cap their own exact sums there). */
export const minimumHighX = highOf;

const EPS = 1e-9;

/** Distinct positive pays, ascending. */
export function distinctPays(pays: Iterable<number>): number[] {
  return [...new Set([...pays].filter((p) => Number.isFinite(p) && p > 0))].sort((a, b) => a - b);
}

/** Every way (one win, or two when two losing spins are free) to pay exactly the shortfall — or,
 * when nothing can, the smallest amount above it (or the biggest possible, if all fall short). */
function topUpOptions(pays: number[], shortfall: number, freeSlots: number): { amount: number; options: number[][] } {
  const candidates: number[][] = pays.map((p) => [p]);
  if (freeSlots >= 2) for (let i = 0; i < pays.length; i++) for (let j = i; j < pays.length; j++) candidates.push([pays[i], pays[j]]);
  const sum = (c: number[]) => c.reduce((a, b) => a + b, 0);
  const covering = candidates.filter((c) => sum(c) >= shortfall - EPS);
  const pool = covering.length > 0 ? covering : candidates;
  const amount = covering.length > 0 ? Math.min(...pool.map(sum)) : Math.max(...pool.map(sum));
  return { amount, options: pool.filter((c) => Math.abs(sum(c) - amount) < EPS) };
}

/** The pay a round's smallest win (`minWin`) is upgraded to when no spin lost. */
function upgradedPay(pays: number[], minWin: number, shortfall: number): number {
  return pays.find((p) => p >= minWin + shortfall - EPS) ?? pays[pays.length - 1];
}

/** How much (x of the bet) the top-up adds to a round `shortfall` short, with `losses` losing
 * spins and `minWin` its smallest win (used only when nothing lost). Mirrors planBonusRound. */
function topUpX(pays: number[], shortfall: number, losses: number, minWin: number): number {
  if (shortfall <= EPS || pays.length === 0) return 0;
  if (losses > 0) return topUpOptions(pays, shortfall, losses).amount;
  return Math.max(0, upgradedPay(pays, minWin, shortfall) - minWin);
}

/**
 * Exact expected total of one bonus round, in x of the bet: its natural wins plus the expected
 * top-up to the random minimum.
 *
 * @param outcomes  per-spin outcome distribution: `pay` in x of the bet (0 = losing spin), `p` its
 *                  probability (normalised here).
 * @param topUpPays the pays a top-up can land (the game's real winning outcomes).
 * @param spinCounts possible spins per round, equally likely (e.g. [10], or [5]).
 */
export function expectedBonusRoundTotalX(
  outcomes: ReadonlyArray<{ pay: number; p: number }>,
  topUpPays: number[],
  spinCounts: number[],
  weights: MinWeights = BONUS_ROUND_MIN_WEIGHTS
): number {
  const totalP = outcomes.reduce((s, o) => s + Math.max(0, o.p), 0);
  if (totalP <= 0 || spinCounts.length === 0) return 0;
  const meanPay = outcomes.reduce((s, o) => s + Math.max(0, o.pay) * Math.max(0, o.p), 0) / totalP;
  const avgSpins = spinCounts.reduce((s, n) => s + n, 0) / spinCounts.length;
  return avgSpins * meanPay + expectedBonusRoundTopUpX(outcomes, topUpPays, spinCounts, weights);
}

/**
 * Exact expected top-up alone (x of the bet) — what the random minimum adds on top of a round's
 * natural wins. Only outcomes paying under the highest minimum matter, so a game may pass every
 * bigger pay lumped together at BONUS_ROUND_MIN_HIGH_X without changing the result.
 */
export function expectedBonusRoundTopUpX(
  outcomes: ReadonlyArray<{ pay: number; p: number }>,
  topUpPays: number[],
  spinCounts: number[],
  weights: MinWeights = BONUS_ROUND_MIN_WEIGHTS
): number {
  const totalP = outcomes.reduce((s, o) => s + Math.max(0, o.p), 0);
  if (totalP <= 0 || spinCounts.length === 0) return 0;
  const dist = outcomes.filter((o) => o.p > 0).map((o) => ({ pay: Math.max(0, o.pay), p: o.p / totalP }));
  const pays = distinctPays(topUpPays);
  const weightTotal = weights.reduce((s, w) => s + w.weight, 0);
  // A round already at or above the highest minimum can never need a top-up, so only states
  // still under it are tracked — keeps this tiny whatever the pays or the spin count.
  const ceiling = highOf(weights);

  type State = { total: number; losses: number; minWin: number; p: number };
  let expected = 0;
  for (const n of spinCounts) {
    let states = new Map<string, State>([["0|0|Inf", { total: 0, losses: 0, minWin: Infinity, p: 1 }]]);
    for (let i = 0; i < n; i++) {
      const next = new Map<string, State>();
      for (const st of states.values()) {
        for (const o of dist) {
          const total = st.total + o.pay;
          if (total >= ceiling - EPS) continue;
          const losses = st.losses + (o.pay > 0 ? 0 : 1);
          const minWin = o.pay > 0 ? Math.min(st.minWin, o.pay) : st.minWin;
          const key = `${total}|${losses}|${minWin}`;
          const cur = next.get(key);
          if (cur) cur.p += st.p * o.p;
          else next.set(key, { total, losses, minWin, p: st.p * o.p });
        }
      }
      states = next;
    }
    let topUp = 0;
    for (const st of states.values()) {
      for (const w of weights) {
        topUp += st.p * (w.weight / weightTotal) * topUpX(pays, w.minX - st.total, st.losses, st.minWin);
      }
    }
    expected += topUp / spinCounts.length;
  }
  return expected;
}

/**
 * Expected top-up (x of the bet, over the random minimum) for a round that ended with natural
 * total `total`, `losses` replaceable losing spins and `minWin` its smallest replaceable win
 * (Infinity if none) — for games that model their own round lengths (e.g. retriggers) and need
 * the end-of-round piece only. Mirrors planBonusRound exactly.
 */
export function expectedTopUpAtRoundEndX(
  topUpPays: number[],
  total: number,
  losses: number,
  minWin: number,
  weights: MinWeights = BONUS_ROUND_MIN_WEIGHTS
): number {
  const pays = distinctPays(topUpPays);
  const weightTotal = weights.reduce((s, w) => s + w.weight, 0);
  let expected = 0;
  for (const w of weights) expected += (w.weight / weightTotal) * topUpX(pays, w.minX - total, losses, minWin);
  return expected;
}

/** Weighted-random pick of a round's minimum (x of the bet). */
export function rollBonusRoundMinimum(rng: () => number = secureRandom, weights: MinWeights = BONUS_ROUND_MIN_WEIGHTS): number {
  const total = weights.reduce((s, w) => s + w.weight, 0);
  let roll = rng() * total;
  for (const w of weights) {
    roll -= w.weight;
    if (roll < 0) return w.minX;
  }
  return weights[weights.length - 1].minX;
}

/** One real win a top-up can land: its pay (x of the bet) and what it looks like (`id`, e.g. the
 * symbol). Wins sharing an id look alike, so one top-up never uses an id twice. */
export interface TopUpWin {
  pay: number;
  id: string;
}

/** Optional extras for planBonusRound that make a round's top-up look natural (see below). */
export interface BonusPlanStyle<T> {
  /** Every real win the top-up can use (pays must come from the same list as `topUpPays`). */
  wins: TopUpWin[];
  /** A spin paying exactly `win.pay` with `win`'s look, built on the losing spin it replaces. A
   * build that can't pay exactly that (returns a spin paying something else) cancels the style. */
  build: (win: TopUpWin, replaced: T) => T;
  /** What a spin wins with (null for a losing spin) - no id may win 3 spins in a row. */
  keyOf: (outcome: T) => string | null;
  /** Most wins one top-up is split into (default 3). */
  maxParts?: number;
  /** Optional: spins that may change place when breaking a streak (default: the replaceable ones).
   * Use with `validOrder` when moving a spin can matter (e.g. one that adds free games). */
  canMove?: (outcome: T) => boolean;
  /** Optional: false for an order that can't be played (e.g. the round would end early). */
  validOrder?: (plan: T[]) => boolean;
}

/** Chance of splitting a top-up into 1, 2 or 3 wins (among the splits that exist). */
const PART_WEIGHTS = [0, 45, 35, 20];

/**
 * `amount` as 1 to `maxParts` real wins with different ids, chosen at random: first how many wins
 * (PART_WEIGHTS, among the counts that can make it exactly), then one of those splits. Null if no
 * split exists.
 */
export function splitTopUp(amount: number, wins: TopUpWin[], maxParts: number, rng: () => number = secureRandom): TopUpWin[] | null {
  const unique = wins.filter((w, i) => w.pay > 0 && wins.findIndex((x) => x.id === w.id && Math.abs(x.pay - w.pay) < EPS) === i);
  const bySize: TopUpWin[][][] = [[], [], [], []];
  const n = unique.length;
  for (let i = 0; i < n; i++) {
    const a = unique[i];
    if (Math.abs(a.pay - amount) < EPS) bySize[1].push([a]);
    if (maxParts < 2) continue;
    for (let j = i + 1; j < n; j++) {
      const b = unique[j];
      if (b.id === a.id) continue;
      const ab = a.pay + b.pay;
      if (ab > amount + EPS) continue;
      if (Math.abs(ab - amount) < EPS) bySize[2].push([a, b]);
      if (maxParts < 3) continue;
      for (let k = j + 1; k < n; k++) {
        const c = unique[k];
        if (c.id === a.id || c.id === b.id) continue;
        if (Math.abs(ab + c.pay - amount) < EPS) bySize[3].push([a, b, c]);
      }
    }
  }
  const sizes = [1, 2, 3].filter((k) => k <= maxParts && bySize[k].length > 0);
  if (sizes.length === 0) return null;
  const total = sizes.reduce((s, k) => s + PART_WEIGHTS[k], 0);
  let roll = rng() * total;
  let size = sizes[sizes.length - 1];
  for (const k of sizes) {
    roll -= PART_WEIGHTS[k];
    if (roll < 0) {
      size = k;
      break;
    }
  }
  const pick = bySize[size][Math.floor(rng() * bySize[size].length)];
  // Shuffle so the order they land in is random too.
  const out = [...pick];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** True when the spins at i, i+1 and i+2 all win with the same key. */
function streakAt<T>(plan: T[], keyOf: (o: T) => string | null, i: number): boolean {
  if (i < 0 || i + 2 >= plan.length) return false;
  const k = keyOf(plan[i]);
  return k !== null && keyOf(plan[i + 1]) === k && keyOf(plan[i + 2]) === k;
}

/**
 * Re-orders the movable spins so no key wins 3 spins in a row. Only the order changes - every spin
 * stays exactly as planned - so the round's total (and the RTP) is untouched. Spins that can't
 * move (a retrigger, a Trump) keep their place.
 */
export function breakStreaks<T>(
  plan: T[],
  keyOf: (o: T) => string | null,
  canMove: (o: T) => boolean,
  rng: () => number = secureRandom,
  validOrder: (plan: T[]) => boolean = () => true
): T[] {
  const out = [...plan];
  const anyStreak = () => out.some((_, i) => streakAt(out, keyOf, i));
  for (let attempt = 0; attempt < 200 && anyStreak(); attempt++) {
    const i = out.findIndex((_, x) => streakAt(out, keyOf, x));
    const from = canMove(out[i + 2]) ? i + 2 : canMove(out[i + 1]) ? i + 1 : canMove(out[i]) ? i : -1;
    if (from < 0) break;
    const targets = out.map((_, j) => j).filter((j) => (j < i || j > i + 2) && canMove(out[j]));
    if (targets.length === 0) break;
    const j = targets[Math.floor(rng() * targets.length)];
    [out[from], out[j]] = [out[j], out[from]];
    const made = [from - 2, from - 1, from, j - 2, j - 1, j].some((x) => streakAt(out, keyOf, x)) || !validOrder(out);
    if (made) [out[from], out[j]] = [out[j], out[from]]; // that swap made a new streak (or an unplayable order) - undo, try again
  }
  return out;
}

/**
 * Last resort for a streak re-ordering can't break (one symbol won nearly every spin of a short
 * round): the streak's middle win is rebuilt as a different-looking win paying exactly the same,
 * so the round's total (and the RTP) is unchanged. Left alone if no such win exists.
 */
function noStreaks<T>(plan: T[], payOf: (o: T) => number, canReplace: (o: T) => boolean, style: BonusPlanStyle<T>, rng: () => number): T[] {
  const out = [...plan];
  const keyAt = (x: number) => (x >= 0 && x < out.length ? style.keyOf(out[x]) : null);
  for (let i = 0; i + 2 < out.length; i++) {
    if (!streakAt(out, style.keyOf, i)) continue;
    // The middle spin first; if it can't change (a Trump, a retrigger), either end of the streak.
    for (const at of [i + 1, i + 2, i]) {
      if (!canReplace(out[at])) continue;
      const pay = payOf(out[at]);
      const avoid = new Set([keyAt(at - 2), keyAt(at - 1), keyAt(at + 1), keyAt(at + 2), keyAt(i)]);
      const inRound = new Set(out.map(style.keyOf));
      const samePay = style.wins.filter((w) => Math.abs(w.pay - pay) < EPS && !avoid.has(w.id));
      // Prefer a look the round doesn't show anywhere else.
      const fresh = samePay.filter((w) => !inRound.has(w.id));
      const options = fresh.length > 0 ? fresh : samePay;
      let done = false;
      for (let tries = options.length; tries > 0 && !done; tries--) {
        const win = options.splice(Math.floor(rng() * options.length), 1)[0];
        const rebuilt = style.build(win, out[at]);
        if (Math.abs(payOf(rebuilt) - pay) < EPS && !avoid.has(style.keyOf(rebuilt))) {
          out[at] = rebuilt;
          done = true;
        }
      }
      if (done) break;
    }
  }
  return out;
}

/** Positions (from `losing`) for the top-up's wins: spread out (not next to each other) and away
 * from neighbours winning with the same look - the best of a few random picks. */
function choosePositions<T>(plan: T[], losing: number[], parts: TopUpWin[], keyOf: (o: T) => string | null, rng: () => number): number[] {
  let best: number[] = [];
  let bestScore = -1;
  const perfect = parts.length - 1 + parts.length;
  for (let attempt = 0; attempt < 40; attempt++) {
    const pool = [...losing];
    const picked: number[] = [];
    for (let k = 0; k < parts.length; k++) picked.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
    const sorted = [...picked].sort((a, b) => a - b);
    let score = 0;
    for (let k = 1; k < sorted.length; k++) if (sorted[k] - sorted[k - 1] > 1) score++;
    picked.forEach((at, k) => {
      const id = parts[k].id;
      const left = at > 0 ? keyOf(plan[at - 1]) : null;
      const right = at + 1 < plan.length ? keyOf(plan[at + 1]) : null;
      if (left !== id && right !== id) score++;
    });
    if (score > bestScore) {
      best = picked;
      bestScore = score;
      if (score === perfect) break;
    }
  }
  return best;
}

/**
 * Applies the round minimum to a round already rolled spin by spin (`rolled`, in play order):
 * returns the plan to play, with losing spins turned into real wins - or the smallest win upgraded
 * - when the natural total falls short of a freshly drawn minimum.
 *
 * The amount added is always the same (the smallest one or two wins that cover the shortfall -
 * what the RTP formulas count). With a `style`, that amount is paid as a random 1-3 different-
 * looking wins on random, spread-out losing spins, and the round is re-ordered so nothing wins 3
 * spins in a row - the total, and so the RTP, is unchanged.
 *
 * @param payOf      a spin outcome's pay in x of the bet (0 = losing spin).
 * @param topUpPays  the pays a top-up can land - must be the same list the RTP formula uses.
 * @param outcomeForPay a real winning outcome paying exactly `pay` (a pay from `topUpPays`); it
 *                   gets the outcome it replaces, so a game can build on that spin's own reels.
 * @param canReplace optional: false for a spin that must stay as rolled (e.g. a retrigger).
 * @param rng        optional random source (a seeded one keeps an RTP simulation repeatable).
 * @param weights    optional: the game's own minimum table (see minimumWeights); default 4x-10x.
 * @param style      optional: varied wins + no streaks (see BonusPlanStyle).
 */
export function planBonusRound<T>(
  rolled: T[],
  payOf: (outcome: T) => number,
  topUpPays: number[],
  outcomeForPay: (pay: number, replaced: T) => T,
  canReplace: (outcome: T) => boolean = () => true,
  rng: () => number = secureRandom,
  weights: MinWeights = BONUS_ROUND_MIN_WEIGHTS,
  style?: BonusPlanStyle<T>
): T[] {
  const finish = (p: T[]) =>
    style ? noStreaks(breakStreaks(p, style.keyOf, style.canMove ?? canReplace, rng, style.validOrder), payOf, canReplace, style, rng) : p;
  const plan = [...rolled];
  const pays = distinctPays(topUpPays);
  if (plan.length === 0 || pays.length === 0) return finish(plan);

  const total = plan.reduce((s, o) => s + payOf(o), 0);
  const shortfall = rollBonusRoundMinimum(rng, weights) - total;
  if (shortfall <= EPS) return finish(plan);

  const losing = plan.map((o, i) => (payOf(o) > 0 || !canReplace(o) ? -1 : i)).filter((i) => i >= 0);
  if (losing.length > 0) {
    const { amount, options } = topUpOptions(pays, shortfall, losing.length);
    if (style) {
      const parts = splitTopUp(amount, style.wins, Math.min(style.maxParts ?? 3, losing.length), rng);
      if (parts) {
        const styled = [...plan];
        const positions = choosePositions(plan, losing, parts, style.keyOf, rng);
        let exact = true;
        positions.forEach((at, k) => {
          styled[at] = style.build(parts[k], styled[at]);
          if (Math.abs(payOf(styled[at]) - parts[k].pay) > EPS) exact = false;
        });
        if (exact) return finish(styled);
      }
    }
    const chunks = options[Math.floor(rng() * options.length)];
    for (const pay of chunks) {
      const at = losing.splice(Math.floor(rng() * losing.length), 1)[0];
      plan[at] = outcomeForPay(pay, plan[at]);
    }
    return finish(plan);
  }

  let at = -1;
  plan.forEach((o, i) => {
    if (canReplace(o) && (at < 0 || payOf(o) < payOf(plan[at]))) at = i;
  });
  if (at < 0) return finish(plan);
  const minWin = payOf(plan[at]);
  const upgraded = upgradedPay(pays, minWin, shortfall);
  if (upgraded > minWin) plan[at] = outcomeForPay(upgraded, plan[at]);
  return finish(plan);
}

/** The free-spins round minimum as the info screens show it: "2×–8×" (or "5×" when min = max),
 * from the game's admin-set range (default when unset / invalid). */
export function minRangeLabel(range: unknown): string {
  const r = normalizeMinRange(range);
  return r.minX === r.maxX ? `${r.minX}×` : `${r.minX}×–${r.maxX}×`;
}
