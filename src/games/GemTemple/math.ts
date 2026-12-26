/**
 * Gem Temple: the game's rules and odds. COPY in frontEnd src/games/GemTemple/math.ts (the admin
 * RTP page and the info screen use that one; the server plays with this one): change both together.
 *
 * - A 3x3 grid of symbols and, to its right, a multiplier reel that lands on one value.
 * - 5 fixed lines: the 3 rows and the 2 diagonals. 3 of a kind on a line pays (x the bet).
 * - WILD stands in for every symbol; a line of 3 WILDs pays the WILD pay.
 * - Every win on the grid is multiplied by the value the multiplier reel lands on (1x up to 500x).
 * - Extra Bet: the spin costs EXTRA_BET_X x the bet, the 1x is taken off the multiplier reel and Ex Nudge
 *   badges join it. An Ex Nudge landed (3, 6 or 8) pays the grid at 1x and gives that many Nudge Spins:
 *   free spins at the same bet, still Extra Bet, whose multiplier reel has no Ex Nudge.
 *
 * The odds are outcome-first, like the other games: a row of the table is drawn (which symbol wins, on
 * how many lines), then a grid that shows exactly that. The multiplier reel is drawn on its own, and so
 * is every Nudge Spin. So the RTP is exact: sum over rows of (frequency x pay) x effectiveMultiplier /
 * cost, where effectiveMultiplier counts the Nudge Spins too (see there).
 */

export const SYMBOLS = ["WILD", "RED", "GREEN", "BLUE", "A", "K", "Q", "J"] as const;
export type Sym = (typeof SYMBOLS)[number];

/** 3 of a kind on one line pays this x the bet. */
export const PAYS: Record<Sym, number> = { WILD: 25, RED: 15, GREEN: 10, BLUE: 8, A: 5, K: 3, Q: 2, J: 1 };

/** The 5 lines, as grid cells (row * 3 + column): top, middle, bottom, then the two diagonals. */
export const LINES: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 4, 8],
  [6, 4, 2],
];

/** What the multiplier reel can land on. */
export const MULTIPLIERS = [1, 2, 3, 5, 20, 100, 500] as const;
export const MAX_MULTIPLIER = 500;

/** Ex Nudge badges (Extra Bet only): how many Nudge Spins each gives. On a reel strip a badge is the
 * NEGATIVE of its count (-3 = Ex Nudge 3), so a strip stays a list of numbers. */
export const NUDGES = [3, 6, 8] as const;

/** Extra Bet: the spin costs this x the bet (pays stay x the bet). */
export const EXTRA_BET_X = 1.5;

export const BET_LEVELS = [0.2, 0.5, 1, 2, 3, 5, 10];

export type Mode = "normal" | "extra";

export interface TierRow {
  key: string;
  /** null for the losing row. */
  symbol: Sym | null;
  /** Lines this row wins on (all with `symbol`). */
  lines: number;
  frequencyPercent: number;
  /** What the grid pays, x the bet, before the multiplier (PAYS[symbol] x lines). */
  payoutMultiplier: number | null;
}

export interface GemTempleRtpConfig {
  targetRtpPercent: number;
  /** The table's shape; each mode re-fits its frequencies to the target. */
  tiers: TierRow[];
  /** Weight of each MULTIPLIERS value, per mode (Extra Bet's 1x is always 0). */
  multiplierWeights: Record<Mode, number[]>;
  /** Weight of each NUDGES badge on the Extra Bet multiplier reel (the same scale as its multipliers). */
  nudgeWeights: number[];
}

const row = (symbol: Sym | null, lines: number, frequencyPercent: number): TierRow => ({
  key: symbol ? `${symbol}x${lines}` : "loss",
  symbol,
  lines,
  frequencyPercent,
  payoutMultiplier: symbol ? PAYS[symbol] * lines : null,
});

export const BASE_TIERS: TierRow[] = [
  row(null, 0, 70),
  row("J", 1, 10),
  row("Q", 1, 6),
  row("K", 1, 4),
  row("A", 1, 2.5),
  row("BLUE", 1, 1.5),
  row("GREEN", 1, 1),
  row("RED", 1, 0.6),
  row("WILD", 1, 0.2),
  row("J", 2, 1.5),
  row("Q", 2, 1),
  row("K", 2, 0.6),
  row("A", 2, 0.3),
  row("BLUE", 2, 0.2),
  row("J", 3, 0.3),
  row("Q", 3, 0.2),
  row("RED", 5, 0.02),
  row("WILD", 5, 0.005),
];
// the losing row takes what the others leave
BASE_TIERS[0].frequencyPercent = Math.round((100 - BASE_TIERS.slice(1).reduce((s, r) => s + r.frequencyPercent, 0)) * 1000) / 1000;

//                                     1    2    3   5  20 100 500
export const BASE_MULTIPLIER_WEIGHTS: Record<Mode, number[]> = {
  // the reel lands on all its values, not mostly 1x (normal: 1x 43%, 2x 29%, 3x 15%, 5x 11%; Extra Bet:
  // 2x 52%, 3x 27%, 5x 17%). A higher average multiplier means smaller line wins at the same RTP.
  normal: [420, 280, 150, 110, 15, 1.5, 0.15],
  extra: [0, 500, 260, 160, 22, 2, 0.15],
};
//                                      3  6  8
export const BASE_NUDGE_WEIGHTS: number[] = [15, 6, 2];

const pos = (w: number) => Math.max(0, w);

/** The average multiplier landed (Ex Nudge left out). */
export function averageMultiplier(weights: readonly number[]): number {
  const total = weights.reduce((s, w) => s + pos(w), 0);
  if (!(total > 0)) return 1;
  return weights.reduce((s, w, i) => s + pos(w) * MULTIPLIERS[i], 0) / total;
}

/** What one paid spin's grid pay is worth on average, as a multiple of it: the multiplier landed (an Ex
 * Nudge counts 1x), plus the Nudge Spins it gives, each a fresh grid at the reel's average multiplier.
 * Normal mode has no Ex Nudge: just the average multiplier. */
export function effectiveMultiplier(weights: readonly number[], nudgeWeights: readonly number[], mode: Mode): number {
  const multTotal = weights.reduce((s, w) => s + pos(w), 0);
  const nudge = mode === "extra" ? nudgeWeights.map(pos) : [];
  const nudgeTotal = nudge.reduce((s, w) => s + w, 0);
  const total = multTotal + nudgeTotal;
  if (!(total > 0)) return 1;
  const landed = weights.reduce((s, w, i) => s + pos(w) * MULTIPLIERS[i], 0) + nudgeTotal;
  const spinsGiven = nudge.reduce((s, w, i) => s + w * NUDGES[i], 0);
  return (landed + spinsGiven * averageMultiplier(weights)) / total;
}

export const costX = (mode: Mode) => (mode === "extra" ? EXTRA_BET_X : 1);

/** RTP % of a table in a mode. */
export function rtpOf(tiers: readonly TierRow[], weights: readonly number[], nudgeWeights: readonly number[], mode: Mode): number {
  const grid = tiers.reduce((s, r) => s + r.frequencyPercent * (r.payoutMultiplier ?? 0), 0);
  return (grid * effectiveMultiplier(weights, nudgeWeights, mode)) / costX(mode);
}

/** Every win row's frequency x scale; the losing row takes the rest. */
export function rescaleTiers(tiers: TierRow[], scale: number): TierRow[] {
  const scaled = tiers.map((r) => (r.symbol ? { ...r, frequencyPercent: Math.max(0, r.frequencyPercent * scale) } : r));
  const wins = scaled.reduce((s, r) => (r.symbol ? s + r.frequencyPercent : s), 0);
  return scaled.map((r) => (r.symbol ? r : { ...r, frequencyPercent: Math.max(0, 100 - wins) }));
}

// --- The grid ----------------------------------------------------------------------------------------

export interface LineWin {
  /** Index into LINES. */
  line: number;
  symbol: Sym;
  /** x the bet, before the multiplier. */
  pay: number;
}

/** What a line of three shows as a win (WILD stands in for anything), or null. */
export function lineSymbol(a: Sym, b: Sym, c: Sym): Sym | null {
  const plain = [a, b, c].filter((s) => s !== "WILD");
  if (plain.length === 0) return "WILD";
  return plain.every((s) => s === plain[0]) ? plain[0] : null;
}

export function evaluate(board: readonly Sym[]): LineWin[] {
  const wins: LineWin[] = [];
  LINES.forEach(([a, b, c], line) => {
    const symbol = lineSymbol(board[a], board[b], board[c]);
    if (symbol) wins.push({ line, symbol, pay: PAYS[symbol] });
  });
  return wins;
}

/** How likely each symbol is on a cell the drawn row doesn't decide. */
const FILL_WEIGHTS: Record<Sym, number> = { WILD: 2, RED: 8, GREEN: 9, BLUE: 10, A: 12, K: 13, Q: 14, J: 15 };
/** How often a cell of a winning line shows a WILD instead of the symbol. */
const WILD_IN_LINE = 0.15;
const BOARD_TRIES = 4000;

function pick<T>(items: readonly T[], weightOf: (t: T) => number, rand: () => number): T {
  let roll = rand() * items.reduce((s, t) => s + weightOf(t), 0);
  for (const t of items) {
    roll -= weightOf(t);
    if (roll < 0) return t;
  }
  return items[items.length - 1];
}

const fillSymbol = (rand: () => number) => pick(SYMBOLS, (s) => FILL_WEIGHTS[s], rand);

/** A losing grid that always works, for when the random ones keep paying (practically never). */
export const SAFE_LOSS: Sym[] = ["J", "Q", "K", "A", "BLUE", "GREEN", "Q", "K", "J"];

/** A grid that wins on exactly `lines` lines, all with `symbol` (null: a grid that pays nothing). */
export function makeBoard(symbol: Sym | null, lines: number, rand: () => number): Sym[] {
  for (let t = 0; t < BOARD_TRIES; t++) {
    const board: (Sym | null)[] = Array(9).fill(null);
    if (symbol) {
      const order = LINES.map((_, i) => i).sort(() => rand() - 0.5);
      for (const li of order.slice(0, lines)) {
        for (const cell of LINES[li]) board[cell] = symbol !== "WILD" && rand() < WILD_IN_LINE ? "WILD" : symbol;
      }
    }
    const filled = board.map((s) => s ?? fillSymbol(rand));
    const wins = evaluate(filled);
    if (!symbol ? wins.length === 0 : wins.length === lines && wins.every((w) => w.symbol === symbol)) return filled;
  }
  if (!symbol) return [...SAFE_LOSS];
  throw new Error(`gem-temple: no grid found for ${symbol} on ${lines} lines`);
}

/** What can show on the multiplier reel: its values, and in Extra Bet (not in Nudge Spins) the badges. */
export function reelValues(mode: Mode, withNudge: boolean): number[] {
  const values: number[] = MULTIPLIERS.filter((m) => mode === "normal" || m !== 1);
  return mode === "extra" && withNudge ? [...values, ...NUDGES.map((n) => -n)] : values;
}

/** A multiplier reel strip around the value landed (what shows above and below it). */
export function multiplierStrip(value: number, rand: () => number, mode: Mode, withNudge = true): number[] {
  const values = reelValues(mode, withNudge);
  const other = () => values[Math.floor(rand() * values.length)];
  return [other(), value, other()];
}

/** What the multiplier reel lands on: a MULTIPLIERS value, or (`withNudge`: Extra Bet, not in Nudge
 * Spins — the caller decides) an Ex Nudge as the negative of its count. */
export function drawMultiplier(weights: readonly number[], rand: () => number, nudgeWeights: readonly number[] = [], withNudge = false): number {
  const cells = MULTIPLIERS.map((m, i) => ({ m: m as number, w: pos(weights[i] ?? 0) }));
  if (withNudge) NUDGES.forEach((n, i) => cells.push({ m: -n, w: pos(nudgeWeights[i] ?? 0) }));
  return pick(cells, (x) => x.w, rand).m;
}

// --- Config: house rules -----------------------------------------------------------------------------

function validWeights(v: unknown): v is number[] {
  return Array.isArray(v) && v.length === MULTIPLIERS.length && v.every((w) => typeof w === "number" && Number.isFinite(w) && w >= 0) && v.some((w) => w > 0);
}

export function isValidConfig(v: unknown): v is GemTempleRtpConfig {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  const w = c.multiplierWeights as Record<string, unknown> | undefined;
  return (
    typeof c.targetRtpPercent === "number" &&
    Array.isArray(c.tiers) &&
    c.tiers.length > 1 &&
    c.tiers.every((r) => r && typeof r === "object" && typeof (r as TierRow).frequencyPercent === "number" && ((r as TierRow).symbol === null || SYMBOLS.includes((r as TierRow).symbol as Sym))) &&
    !!w &&
    validWeights(w.normal) &&
    validWeights(w.extra) &&
    Array.isArray(c.nudgeWeights) &&
    c.nudgeWeights.length === NUDGES.length &&
    c.nudgeWeights.every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0)
  );
}

/** A saved table's rows, with pays worked out from PAYS (never trusted from the saved copy). */
export function cleanTiers(tiers: readonly TierRow[]): TierRow[] {
  return tiers.map((r) => {
    const lines = r.symbol ? Math.min(5, Math.max(1, Math.round(r.lines))) : 0;
    return { key: r.symbol ? `${r.symbol}x${lines}` : "loss", symbol: r.symbol, lines, frequencyPercent: Math.max(0, r.frequencyPercent), payoutMultiplier: r.symbol ? PAYS[r.symbol] * lines : null };
  });
}

export function cleanWeights(w: Record<Mode, number[]>): Record<Mode, number[]> {
  // Extra Bet never lands on 1x
  return { normal: [...w.normal], extra: w.extra.map((x, i) => (MULTIPLIERS[i] === 1 ? 0 : x)) };
}

export const cleanNudgeWeights = (w: readonly number[]): number[] => NUDGES.map((_, i) => pos(w[i] ?? 0));
