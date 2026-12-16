/**
 * The Finer Thing: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/TheFinerThing/): change both together.
 */
import { MinRange, TopUpWin, breakStreaks, distinctPays, minimumWeights, rollBonusRoundMinimum, splitTopUp } from "../shared/bonusRoundMinimum";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, isTargetRtpInBand, wholeX } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export type TheFinerThingSymbol =
  | "AEROPLANE"
  | "BOAT"
  | "CAR"
  | "RING"
  | "MONEY"
  | "WATCH"
  | "GOLD_BAR"
  | "SILVER_BAR"
  | "BRONZE_BAR"
  | "WILD"
  | "COIN";

/** grid[reelIndex][rowIndex] — row 0 = TOP, 1 = MIDDLE, 2 = BOTTOM. Every cell is always
 * filled (plain classic 5x3 grid). */
export type Grid = TheFinerThingSymbol[][];

export interface LineWin {
  lineNumber: number;
  symbol: Exclude<TheFinerThingSymbol, "COIN" | "WILD">;
  count: 3 | 4 | 5;
  multiplier: number;
  finalWin: number;
  positions: [number, number][];
}

export interface ScatterResult {
  count: number;
  win: number;
  positions: [number, number][];
  triggered: boolean;
}

export interface SpinEvaluation {
  lineWins: LineWin[];
  scatter: ScatterResult;
  finalWin: number;
  winningPositions: [number, number][];
}

type RegularSymbol = Exclude<TheFinerThingSymbol, "COIN" | "WILD">;

const REGULAR_SYMBOLS: RegularSymbol[] = [
  "AEROPLANE",
  "BOAT",
  "CAR",
  "RING",
  "MONEY",
  "WATCH",
  "GOLD_BAR",
  "SILVER_BAR",
  "BRONZE_BAR",
];

const WILD_SYMBOL: TheFinerThingSymbol = "WILD";

const SCATTER_SYMBOL: TheFinerThingSymbol = "COIN";

/** 0-indexed reels the wild is allowed to land on — reels 2/3/4 in player-facing (1-indexed)
 * terms, never reel 1 or reel 5. */
const WILD_ALLOWED_REELS: readonly number[] = [1, 2, 3];

const REEL_COUNT = 5;

const ROW_COUNT = 3;

const SCATTER_TRIGGER_COUNT = 3;

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/** The 15 fixed payline patterns — one row index (0=top/1=mid/2=bottom) per reel. */
const PAYLINES: [number, number, number, number, number][] = [
  [1, 1, 1, 1, 1],
  [0, 0, 0, 0, 0],
  [2, 2, 2, 2, 2],
  [2, 1, 0, 1, 2],
  [0, 1, 2, 1, 0],
  [0, 0, 1, 2, 2],
  [2, 2, 1, 0, 0],
  [1, 2, 1, 0, 1],
  [1, 0, 1, 2, 1],
  [0, 1, 0, 1, 0],
  [2, 1, 2, 1, 2],
  [0, 1, 1, 1, 0],
  [2, 1, 1, 1, 2],
  [1, 0, 0, 0, 1],
  [1, 2, 2, 2, 1],
];

export interface TheFinerThingRtpConfig {
  targetRtpPercent: number;
  /** 9 regular symbols + WILD, summing to 100% — reel-strip draw weight only. COIN is
   * deliberately not a row here: it's rolled as its own independent per-cell chance
   * (scatterRules.chancePercent), never a share of this table. */
  tiers: { key: TheFinerThingSymbol; frequencyPercent: number }[];
  symbolPayouts: Record<RegularSymbol, { x3: number; x4: number; x5: number }>;
  scatterRules: { chancePercent: number; x3: number; x4: number; x5: number; freeSpinsAwarded: number };
  /** Free spins round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
  /** Share (%) of paid spins whose only win is a plain line win that are turned into a losing
   * board — raises the losing spins to pay for a bigger free spins minimum without touching the
   * symbol weights, the pays or the free spins (Coin) chance. Default 0. */
  forcedLossPercent?: number;
}

/** Default reel-strip weights (9 symbols + WILD), summing to 100 — same shape as Life of
 * Luxury's (this game is its replica). */
const BASE_TIERS: { key: TheFinerThingSymbol; frequencyPercent: number }[] = [
  // Fitted by solveTheFinerThingWeights to the pays below (~79.5% of spins lose), with the Coin
  // chance below, so the default config returns the 85% target (random 4x-10x free-spin round
  // minimum included) — measured by simulation: 85.16% over 4M rounds.
  { key: "AEROPLANE", frequencyPercent: 4.066 },
  { key: "BOAT", frequencyPercent: 6.0989 },
  { key: "CAR", frequencyPercent: 8.6031 },
  { key: "RING", frequencyPercent: 10.6361 },
  { key: "MONEY", frequencyPercent: 12.1979 },
  { key: "WATCH", frequencyPercent: 12.7432 },
  { key: "GOLD_BAR", frequencyPercent: 13.7597 },
  { key: "SILVER_BAR", frequencyPercent: 14.8503 },
  { key: "BRONZE_BAR", frequencyPercent: 15.1229 },
  { key: "WILD", frequencyPercent: 1.9217 },
];

const DEFAULT_SYMBOL_PAYOUTS: Record<RegularSymbol, { x3: number; x4: number; x5: number }> = {
  // Whole-number x of the bet per line (house rule, see shared/rtpRules.ts). Every 3-of-a-kind
  // pays at least 2x so a line win is always a real profit, never just the bet back.
  AEROPLANE: { x3: 4, x4: 20, x5: 150 },
  BOAT: { x3: 3, x4: 10, x5: 50 },
  CAR: { x3: 2, x4: 6, x5: 25 },
  RING: { x3: 2, x4: 5, x5: 12 },
  MONEY: { x3: 2, x4: 4, x5: 10 },
  WATCH: { x3: 2, x4: 3, x5: 8 },
  GOLD_BAR: { x3: 2, x4: 3, x5: 8 },
  SILVER_BAR: { x3: 2, x4: 3, x5: 6 },
  BRONZE_BAR: { x3: 2, x4: 3, x5: 5 },
};

const DEFAULT_SCATTER_RULES = { chancePercent: 2.96, x3: 0, x4: 3, x5: 19, freeSpinsAwarded: 10 };

export function getTheFinerThingDefaultConfig(): TheFinerThingRtpConfig {
  return {
    targetRtpPercent: DEFAULT_TFT_TARGET_RTP_PERCENT,
    tiers: BASE_TIERS.map((t) => ({ ...t })),
    symbolPayouts: Object.fromEntries(
      Object.entries(DEFAULT_SYMBOL_PAYOUTS).map(([k, v]) => [k, { ...v }])
    ) as Record<RegularSymbol, { x3: number; x4: number; x5: number }>,
    scatterRules: { ...DEFAULT_SCATTER_RULES },
  };
}

function isValidConfig(value: unknown): value is TheFinerThingRtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.targetRtpPercent === "number" &&
    Array.isArray(v.tiers) &&
    v.tiers.length > 0 &&
    typeof v.symbolPayouts === "object" &&
    v.symbolPayouts !== null &&
    typeof v.scatterRules === "object" &&
    v.scatterRules !== null
  );
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getTheFinerThingRtpConfig(saved: unknown): TheFinerThingRtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getTheFinerThingDefaultConfig();
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidConfig(parsed)) return getTheFinerThingDefaultConfig();
    return applyHouseRules(parsed);
  } catch {
    return getTheFinerThingDefaultConfig();
  }
}

/** House rules (see shared/rtpRules.ts): every pay a whole-number x of the bet and a target inside the 50-92% band.
 * RTP here can only be measured by simulation (too slow to re-fit on every load), so a
 * saved config that breaks these rules is replaced by the default — which already follows them —
 * until the admin re-tunes it (Solve on the RTP page) and saves again. */
function applyHouseRules(config: TheFinerThingRtpConfig): TheFinerThingRtpConfig {
  const whole = (x: number) => wholeX(x) === x;
  const pays = Object.values(config.symbolPayouts).flatMap((p) => [p.x3, p.x4, p.x5]);
  const { x3, x4, x5 } = config.scatterRules;
  const compliant = isTargetRtpInBand(config.targetRtpPercent) && [...pays, x3, x4, x5].every(whole);
  return compliant ? config : getTheFinerThingDefaultConfig();
}

/** The default config's own target — the default weights are solved to return it. */
export const DEFAULT_TFT_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

type SymbolPayoutTable = Record<RegularSymbol, { x3: number; x4: number; x5: number }>;

function symbolsOnLine(grid: Grid, line: readonly [number, number, number, number, number]): TheFinerThingSymbol[] {
  return line.map((row, reel) => grid[reel][row]);
}

/**
 * Evaluates a single payline: the longest run of one regular symbol starting at reel 1
 * (left-to-right), minimum 3, with WILD substituting for whatever symbol the run started with.
 * COIN (the scatter) breaks a run exactly like a mismatched symbol would.
 */
function evaluatePayline(
  grid: Grid,
  line: readonly [number, number, number, number, number],
  lineNumber: number,
  paytable: SymbolPayoutTable,
  bet: number
): LineWin | null {
  const symbols = symbolsOnLine(grid, line);
  const first = symbols[0];
  if (first === SCATTER_SYMBOL || first === WILD_SYMBOL) return null;

  let count = 1;
  while (count < symbols.length && (symbols[count] === first || symbols[count] === WILD_SYMBOL)) count++;
  if (count < 3) return null;

  const matched = first as RegularSymbol;
  const runLength = count as 3 | 4 | 5;
  const multiplier = runLength === 3 ? paytable[matched].x3 : runLength === 4 ? paytable[matched].x4 : paytable[matched].x5;
  const positions: [number, number][] = line.slice(0, runLength).map((row, reel) => [reel, row]);

  return {
    lineNumber,
    symbol: matched,
    count: runLength,
    multiplier,
    finalWin: multiplier * bet,
    positions,
  };
}

function evaluateAllPaylines(grid: Grid, paytable: SymbolPayoutTable, bet: number): LineWin[] {
  return PAYLINES.map((line, i) => evaluatePayline(grid, line, i + 1, paytable, bet)).filter(
    (w): w is LineWin => w !== null
  );
}

/** COIN can land anywhere on the 5x3 grid, doesn't need a payline. 3+ anywhere pays a multiple of
 * the bet and — on a base spin only — triggers free spins. "5" means 5 or more. */
function calculateScatterWin(grid: Grid, bet: number, scatterRules: TheFinerThingRtpConfig["scatterRules"]): ScatterResult {
  const positions: [number, number][] = [];
  grid.forEach((reel, reelIndex) => {
    reel.forEach((symbol, rowIndex) => {
      if (symbol === SCATTER_SYMBOL) positions.push([reelIndex, rowIndex]);
    });
  });

  const count = positions.length;
  if (count < SCATTER_TRIGGER_COUNT) return { count, win: 0, positions, triggered: false };

  const multiplier = count === 3 ? scatterRules.x3 : count === 4 ? scatterRules.x4 : scatterRules.x5;
  return { count, win: multiplier * bet, positions, triggered: true };
}

export function calculateSpinWin(
  grid: Grid,
  paytable: SymbolPayoutTable,
  bet: number,
  scatterRules: TheFinerThingRtpConfig["scatterRules"]
): SpinEvaluation {
  const lineWins = evaluateAllPaylines(grid, paytable, bet);
  const scatter = calculateScatterWin(grid, bet, scatterRules);

  const lineWinTotal = lineWins.reduce((sum, w) => sum + w.finalWin, 0);
  const finalWin = lineWinTotal + scatter.win;

  const winningPositions: [number, number][] = [];
  for (const w of lineWins) winningPositions.push(...w.positions);

  return { lineWins, scatter, finalWin, winningPositions };
}

/** Weighted-random symbol pick from the admin-configured `tiers` table — reads the admin's saved
 * tier table fresh on every call, so a change saved from the RTP admin tab takes effect on the
 * very next spin. */
function weightedSymbol(tiers: { key: TheFinerThingSymbol; frequencyPercent: number }[], rng: () => number): TheFinerThingSymbol {
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = rng() * total;
  for (const tier of tiers) {
    roll -= tier.frequencyPercent;
    if (roll < 0) return tier.key;
  }
  return tiers[tiers.length - 1].key;
}

/** Every cell independently rolls: is this COIN (its own admin-configured chance)? If not, draw
 * from the 10-row weight table (9 payers + WILD) — except on a reel outside WILD_ALLOWED_REELS,
 * where WILD's row is excluded first (the remaining 9 payers' proportions renormalize
 * automatically), so WILD can never land there. */
export function drawGrid(
  tiers: { key: TheFinerThingSymbol; frequencyPercent: number }[],
  scatterChancePercent: number,
  rng: () => number = secureRandom
): Grid {
  const tiersNoWild = tiers.filter((t) => t.key !== "WILD");
  const grid: Grid = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const reelTiers = WILD_ALLOWED_REELS.includes(reel) ? tiers : tiersNoWild;
    const column: TheFinerThingSymbol[] = [];
    for (let row = 0; row < ROW_COUNT; row++) {
      column.push(rng() * 100 < scatterChancePercent ? SCATTER_SYMBOL : weightedSymbol(reelTiers, rng));
    }
    grid.push(column);
  }
  return grid;
}

/** forcedLossPercent: a paid spin whose only win is a plain line win (no Coins paying or
 * triggering) is, that share of the time, redrawn as a losing board — the Coins stay where they
 * landed, so the free spins chance and the Coin prizes are untouched. */
export function withForcedLoss(grid: Grid, config: TheFinerThingRtpConfig, rng: () => number = secureRandom): Grid {
  const pct = config.forcedLossPercent ?? 0;
  if (!(pct > 0)) return grid;
  const evaluation = calculateSpinWin(grid, config.symbolPayouts, 1, config.scatterRules);
  if (evaluation.lineWins.length === 0 || evaluation.scatter.triggered || evaluation.scatter.win > 0) return grid;
  if (rng() * 100 >= pct) return grid;
  const tiersNoWild = config.tiers.filter((t) => t.key !== "WILD");
  for (let attempt = 0; attempt < 40; attempt++) {
    const next = grid.map((reel, r) =>
      reel.map((s) => (s === SCATTER_SYMBOL ? s : weightedSymbol(WILD_ALLOWED_REELS.includes(r) ? config.tiers : tiersNoWild, rng)))
    );
    if (calculateSpinWin(next, config.symbolPayouts, 1, config.scatterRules).lineWins.length === 0) return next;
  }
  return grid;
}

export function countWilds(grid: Grid): number {
  return grid.reduce((sum, reel) => sum + reel.filter((s) => s === WILD_SYMBOL).length, 0);
}

/** `grid` with a `count`-of-a-kind of `symbol` on the middle payline, the run broken right after
 * it so it pays exactly that count. */
function withMiddleLine(grid: Grid, symbol: RegularSymbol, count: 3 | 4 | 5): Grid {
  const next = grid.map((reel) => [...reel]);
  for (let reel = 0; reel < count; reel++) next[reel][1] = symbol;
  if (count < REEL_COUNT) next[count][1] = REGULAR_SYMBOLS.find((s) => s !== symbol) ?? symbol;
  return next;
}

/** The symbol of a spin's biggest line win (null if none) — what the player sees it win with. */
function topWinSymbol(grid: Grid, config: TheFinerThingRtpConfig): string | null {
  let best: LineWin | null = null;
  for (const w of calculateSpinWin(grid, config.symbolPayouts, 1, config.scatterRules).lineWins) if (!best || w.finalWin > best.finalWin) best = w;
  return best?.symbol ?? null;
}

/** `grid` (a spin with no win) with one `win.id` run on a random payline paying exactly `win.pay`
 * (x of the bet) — only on paylines free of Wilds and Coins, so the round's wild count and Coin
 * prizes never change. Null if no payline fits. */
function lineWinOn(grid: Grid, win: TopUpWin, config: TheFinerThingRtpConfig, rng: () => number): Grid | null {
  const symbol = win.id as RegularSymbol;
  const count = ([3, 4, 5] as const).find((n) => config.symbolPayouts[symbol]?.[`x${n}`] === win.pay);
  if (!count) return null;
  const order = PAYLINES.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const wildsBefore = countWilds(grid);
  for (const li of order) {
    const line: readonly number[] = PAYLINES[li];
    const cells = line.slice(0, count).map((row, reel) => grid[reel][row]);
    if (cells.some((c) => c === WILD_SYMBOL || c === SCATTER_SYMBOL)) continue;
    const after = count < REEL_COUNT ? grid[count][line[count]] : null;
    if (after === WILD_SYMBOL) continue;
    const next = grid.map((reel) => [...reel]);
    for (let reel = 0; reel < count; reel++) next[reel][line[reel]] = symbol;
    if (after !== null && after === symbol) next[count][line[count]] = REGULAR_SYMBOLS.find((s) => s !== symbol)!;
    const pay = calculateSpinWin(next, config.symbolPayouts, 1, config.scatterRules).finalWin;
    if (Math.abs(pay - win.pay) < 1e-9 && countWilds(next) === wildsBefore) return next;
  }
  return null;
}

/**
 * Decides a whole free-spins round up front (`count` grids, in play order), random minimum
 * included. A short round — spin wins × (wilds seen + 1) under its freshly drawn minimum
 * (shared/bonusRoundMinimum.ts) — gets the smallest win that covers the gap after the wild
 * multiplier, paid as 1-3 different symbols on random blank spins (see splitTopUp); if that can't
 * be placed, the original top-up (topUpGreedy) is used. The round is then re-ordered so no symbol
 * wins 3 spins in a row (order never changes the total). Shared by spinRequest and the RTP
 * simulator (seeded `rng`). Pays here are per 1 unit of bet.
 */
export function planFreeRound(config: TheFinerThingRtpConfig, count: number, rng: () => number = secureRandom): Grid[] {
  const grids = Array.from({ length: count }, () => drawGrid(config.tiers, config.scatterRules.chancePercent, rng));
  if (grids.length === 0) return grids;
  const keyOf = (g: Grid) => topWinSymbol(g, config);
  const finish = (plan: Grid[]) => breakStreaks(plan, keyOf, () => true, rng);
  const winOf = (g: Grid) => calculateSpinWin(g, config.symbolPayouts, 1, config.scatterRules).finalWin;
  const wins = grids.map(winOf);
  const total = wins.reduce((a, b) => a + b, 0);
  const multiplier = grids.reduce((sum, g) => sum + countWilds(g), 0) + 1;
  const target = rollBonusRoundMinimum(rng, minimumWeights(config.freeSpinMinRange));
  if (total * multiplier >= target - 1e-9) return finish(grids);

  const needBase = target / multiplier - total;
  const blanks = grids.map((_, i) => i).filter((i) => wins[i] <= 0);
  const topUpWins: TopUpWin[] = REGULAR_SYMBOLS.flatMap((symbol) =>
    ([3, 4, 5] as const).map((n) => ({ pay: config.symbolPayouts[symbol][`x${n}`], id: symbol }))
  ).filter((w) => w.pay > 0);
  const amount = distinctPays(topUpWins.map((w) => w.pay)).find((p) => p >= needBase - 1e-9);
  if (amount !== undefined && blanks.length > 0) {
    const parts = splitTopUp(amount, topUpWins, Math.min(3, blanks.length), rng);
    if (parts) {
      const next = [...grids];
      const pool = [...blanks];
      let placed = true;
      for (const part of parts) {
        // Prefer a blank spin not next to another top-up win.
        const spread = pool.filter((i) => next[i - 1] === grids[i - 1] && next[i + 1] === grids[i + 1]);
        const from = spread.length > 0 ? spread : pool;
        const at = from[Math.floor(rng() * from.length)];
        pool.splice(pool.indexOf(at), 1);
        const built = lineWinOn(next[at], part, config, rng);
        if (!built) {
          placed = false;
          break;
        }
        next[at] = built;
      }
      if (placed) return finish(next);
    }
  }
  return finish(topUpGreedy(config, grids, target, rng));
}

/** The original top-up (fallback): a randomly chosen blank spin gets the lowest-paying middle-line
 * run that brings the round up to `target`; if one spin can't, the next random spin gets the best
 * it can, and so on. */
function topUpGreedy(config: TheFinerThingRtpConfig, grids: Grid[], target: number, rng: () => number): Grid[] {
  grids = [...grids];
  const winOf = (g: Grid) => calculateSpinWin(g, config.symbolPayouts, 1, config.scatterRules).finalWin;
  const wins = grids.map(winOf);
  const wilds = grids.map(countWilds);
  const finalOf = () => wins.reduce((a, b) => a + b, 0) * (wilds.reduce((a, b) => a + b, 0) + 1);
  if (finalOf() >= target - 1e-9) return grids;

  const shuffled = (idx: number[]) => {
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    return idx;
  };
  const blank = grids.map((_, i) => i).filter((i) => wins[i] <= 0);
  const order = shuffled(blank.length > 0 ? blank : grids.map((_, i) => i));
  const candidates = REGULAR_SYMBOLS.flatMap((symbol) =>
    ([3, 4, 5] as const).map((count) => ({ symbol, count, pay: config.symbolPayouts[symbol][`x${count}`] }))
  )
    .filter((c) => c.pay > 0)
    .sort((x, y) => x.pay - y.pay);

  for (const i of order) {
    const before = { grid: grids[i], win: wins[i], wilds: wilds[i] };
    let best = before;
    let bestFinal = finalOf();
    for (const { symbol, count } of candidates) {
      const next = withMiddleLine(before.grid, symbol, count);
      grids[i] = next;
      wins[i] = winOf(next);
      wilds[i] = countWilds(next);
      const final = finalOf();
      if (final >= target - 1e-9) return grids;
      if (final > bestFinal) {
        best = { grid: next, win: wins[i], wilds: wilds[i] };
        bestFinal = final;
      }
    }
    grids[i] = best.grid;
    wins[i] = best.win;
    wilds[i] = best.wilds;
  }
  return grids;
}
