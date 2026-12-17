/**
 * Crazy 7: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/Crazy7/): change both together.
 */
import { MinRange, minimumWeights, planBonusRound } from "../shared/bonusRoundMinimum";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, isTargetRtpInBand } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export type Crazy7Symbol =
  | "BAR"
  | "CHERRY"
  | "LEMON"
  | "APPLE"
  | "WATERMELON"
  | "GRAPES"
  | "ORANGE"
  | "BONUS"
  | "SEVEN"
  | "WILD";

export type RegularSymbol = Exclude<Crazy7Symbol, "BONUS" | "SEVEN" | "WILD">;

/** A row of the weight table: the 7 paying symbols plus WILD. */
export type TierKey = RegularSymbol | "WILD";

/** 0-indexed reels WILD can land on (reels 2–5). */
const WILD_REELS: readonly number[] = [1, 2, 3, 4];

/** 0-indexed reels Good Luck and 7 can land on (reels 2-4). */
const SCATTER_REELS: readonly number[] = [1, 2, 3];

/** Paying symbols, highest pay first. */
export const REGULAR_SYMBOLS: RegularSymbol[] = ["BAR", "CHERRY", "LEMON", "APPLE", "WATERMELON", "GRAPES", "ORANGE"];

/** grid[reelIndex][rowIndex] — row 0 = TOP, 1 = MIDDLE, 2 = BOTTOM. */
export type Grid = Crazy7Symbol[][];

export const REEL_COUNT = 5;

export const ROW_COUNT = 3;

const SCATTER_TRIGGER_COUNT = 3;

/** Safety cap on one round's length (Good Lucks keep adding +1). */
const MAX_FREE_GAMES_PER_ROUND = 500;

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/** The 30 fixed paylines (row per reel, 0 = top), index = line number - 1. */
export const PAYLINES: [number, number, number, number, number][] = [
  [1, 1, 1, 1, 1], // 1
  [0, 0, 0, 0, 0], // 2
  [2, 2, 2, 2, 2], // 3
  [0, 1, 2, 1, 0], // 4
  [2, 1, 0, 1, 2], // 5
  [0, 0, 1, 0, 0], // 6
  [2, 2, 1, 2, 2], // 7
  [1, 2, 2, 2, 1], // 8
  [1, 0, 0, 0, 1], // 9
  [0, 1, 1, 1, 0], // 10
  [2, 1, 1, 1, 2], // 11
  [1, 0, 1, 0, 1], // 12
  [1, 2, 1, 2, 1], // 13
  [0, 1, 0, 1, 0], // 14
  [2, 1, 2, 1, 2], // 15
  [1, 1, 0, 1, 1], // 16
  [1, 1, 2, 1, 1], // 17
  [0, 2, 0, 2, 0], // 18
  [2, 0, 2, 0, 2], // 19
  [1, 0, 2, 0, 1], // 20
  [1, 2, 0, 2, 1], // 21
  [0, 0, 2, 0, 0], // 22
  [2, 2, 0, 2, 2], // 23
  [0, 2, 2, 2, 0], // 24
  [2, 0, 0, 0, 2], // 25
  [0, 0, 1, 2, 2], // 26
  [2, 2, 1, 0, 0], // 27
  [1, 0, 1, 2, 1], // 28
  [1, 2, 1, 0, 1], // 29
  [0, 1, 2, 2, 2], // 30
];

export interface LineWin {
  lineNumber: number;
  symbol: RegularSymbol;
  count: 3 | 4 | 5;
  /** x of the whole bet. */
  multiplier: number;
  finalWin: number;
  positions: [number, number][];
}

export interface ScatterResult {
  bonusCount: number;
  sevenCount: number;
  bonusPositions: [number, number][];
  sevenPositions: [number, number][];
  /** Positions to highlight: the scatters that triggered (or, in free games, every Bonus). */
  positions: [number, number][];
  /** Base game only: free games this spin starts (Bonus + Seven awards added up), else 0. */
  freeGamesAwarded: number;
}

export interface SpinEvaluation {
  lineWins: LineWin[];
  scatter: ScatterResult;
  finalWin: number;
  winningPositions: [number, number][];
}

export interface ScatterRules {
  /** Each reel 2-4 cell's own chance (0-100) of being a Good Luck - separate from the symbol weights. */
  bonusChancePercent: number;
  /** Each reel 2-4 cell's own chance (0-100) of being a 7. */
  sevenChancePercent: number;
  /** Free games from 3+ Bonuses. */
  bonusFreeGames: number;
  /** Free games from 3 / 4 / 5+ Sevens. */
  sevenFreeGames: { x3: number; x4: number; x5: number };
  /** Free games each Bonus adds during free games. */
  bonusExtraFreeGames: number;
}

export interface Crazy7RtpConfig {
  targetRtpPercent: number;
  /** Draw weights of the 7 paying symbols and WILD, summing to 100 (Good Luck / 7 have their own
   * chances, on reels 2-4 only). On reel 1 the WILD row is left out (the others share its weight). */
  tiers: { key: TierKey; frequencyPercent: number }[];
  /** x of the whole bet (win = bet × x). */
  symbolPayouts: Record<RegularSymbol, { x3: number; x4: number; x5: number }>;
  scatterRules: ScatterRules;
  /** Free games round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
  /** Share (%) of paid spins whose only win is a line win that are turned into a losing board —
   * raises the losing spins without touching the symbol weights, the pays or the Bonus / Seven
   * chances. Default 0. */
  forcedLossPercent?: number;
}

export const DEFAULT_C7_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

/** x of the whole bet (win = bet x x) - whole numbers. Kept small on purpose: with 30 lines one
 * spin often wins several lines at once, and these pays are what lets the game lose on only ~73%
 * of spins (like the other games) at 85% RTP. */
const DEFAULT_SYMBOL_PAYOUTS: Record<RegularSymbol, { x3: number; x4: number; x5: number }> = {
  BAR: { x3: 2, x4: 6, x5: 25 },
  CHERRY: { x3: 1, x4: 5, x5: 20 },
  LEMON: { x3: 1, x4: 4, x5: 12 },
  APPLE: { x3: 1, x4: 3, x5: 10 },
  WATERMELON: { x3: 1, x4: 2, x5: 8 },
  GRAPES: { x3: 1, x4: 2, x5: 5 },
  ORANGE: { x3: 1, x4: 2, x5: 4 },
};

/** Default weights (nearly even, so lines match less often) plus DEFAULT_FORCED_LOSS % of the
 * line-win spins turned into losing boards - measured over 3 x 2M spins: ~85% RTP, ~73% of base
 * spins losing, free games on ~0.79% of spins (about 1 in 127), paying ~11% of the RTP. */
const BASE_TIERS: { key: TierKey; frequencyPercent: number }[] = [
  { key: "BAR", frequencyPercent: 10 },
  { key: "CHERRY", frequencyPercent: 11 },
  { key: "LEMON", frequencyPercent: 12 },
  { key: "APPLE", frequencyPercent: 14 },
  { key: "WATERMELON", frequencyPercent: 15 },
  { key: "GRAPES", frequencyPercent: 18 },
  { key: "ORANGE", frequencyPercent: 19 },
  { key: "WILD", frequencyPercent: 1 },
];

const DEFAULT_FORCED_LOSS = 21;

const DEFAULT_SCATTER_RULES: ScatterRules = {
  bonusChancePercent: 4.4,
  sevenChancePercent: 3,
  bonusFreeGames: 10,
  sevenFreeGames: { x3: 10, x4: 20, x5: 30 },
  bonusExtraFreeGames: 1,
};

function cloneConfig(c: Crazy7RtpConfig): Crazy7RtpConfig {
  return {
    targetRtpPercent: c.targetRtpPercent,
    tiers: c.tiers.map((t) => ({ ...t })),
    symbolPayouts: Object.fromEntries(REGULAR_SYMBOLS.map((s) => [s, { ...c.symbolPayouts[s] }])) as Crazy7RtpConfig["symbolPayouts"],
    scatterRules: { ...c.scatterRules, sevenFreeGames: { ...c.scatterRules.sevenFreeGames } },
    ...(c.freeSpinMinRange ? { freeSpinMinRange: { ...c.freeSpinMinRange } } : {}),
    ...(typeof c.forcedLossPercent === "number" ? { forcedLossPercent: c.forcedLossPercent } : {}),
  };
}

export function getCrazy7DefaultConfig(): Crazy7RtpConfig {
  return cloneConfig({
    targetRtpPercent: DEFAULT_C7_TARGET_RTP_PERCENT,
    tiers: BASE_TIERS,
    symbolPayouts: DEFAULT_SYMBOL_PAYOUTS,
    scatterRules: DEFAULT_SCATTER_RULES,
    forcedLossPercent: DEFAULT_FORCED_LOSS,
  });
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

const isWhole = (v: unknown): v is number => isNum(v) && Number.isInteger(v);

function isValidConfig(value: unknown): value is Crazy7RtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<Crazy7RtpConfig>;
  if (!isNum(v.targetRtpPercent) || !Array.isArray(v.tiers) || !v.symbolPayouts || !v.scatterRules) return false;
  const tiersOk =
    REGULAR_SYMBOLS.every((s) => v.tiers!.some((t) => t && t.key === s && isNum(t.frequencyPercent))) &&
    v.tiers.every((t) => t && (t.key === "WILD" || REGULAR_SYMBOLS.includes(t.key as RegularSymbol)) && isNum(t.frequencyPercent)) &&
    v.tiers.reduce((sum, t) => sum + t.frequencyPercent, 0) > 0;
  const paysOk = REGULAR_SYMBOLS.every((s) => {
    const p = v.symbolPayouts![s];
    return !!p && isWhole(p.x3) && isWhole(p.x4) && isWhole(p.x5);
  });
  const r = v.scatterRules;
  const scatterOk =
    isNum(r.bonusChancePercent) &&
    r.bonusChancePercent < 30 &&
    isNum(r.sevenChancePercent) &&
    r.sevenChancePercent < 30 &&
    isWhole(r.bonusFreeGames) &&
    isWhole(r.bonusExtraFreeGames) &&
    !!r.sevenFreeGames &&
    isWhole(r.sevenFreeGames.x3) &&
    isWhole(r.sevenFreeGames.x4) &&
    isWhole(r.sevenFreeGames.x5);
  return tiersOk && paysOk && scatterOk;
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getCrazy7RtpConfig(saved: unknown): Crazy7RtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getCrazy7DefaultConfig();
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidConfig(parsed) || !isTargetRtpInBand(parsed.targetRtpPercent)) return getCrazy7DefaultConfig();
    const config = cloneConfig(parsed);
    // Saved before the WILD existed: it just never lands.
    if (!config.tiers.some((t) => t.key === "WILD")) config.tiers.push({ key: "WILD", frequencyPercent: 0 });
    return config;
  } catch {
    return getCrazy7DefaultConfig();
  }
}

const isScatter = (s: Crazy7Symbol) => s === "BONUS" || s === "SEVEN";

const WILD = "WILD";

function evaluatePayline(
  grid: Grid,
  line: readonly number[],
  lineNumber: number,
  payouts: Crazy7RtpConfig["symbolPayouts"],
  bet: number
): LineWin | null {
  const first = grid[0][line[0]];
  if (isScatter(first) || first === WILD) return null;
  let count = 1;
  while (count < REEL_COUNT && (grid[count][line[count]] === first || grid[count][line[count]] === WILD)) count++;
  if (count < 3) return null;
  const symbol = first as RegularSymbol;
  const runLength = count as 3 | 4 | 5;
  const multiplier = payouts[symbol][`x${runLength}`];
  if (!(multiplier > 0)) return null;
  return {
    lineNumber,
    symbol,
    count: runLength,
    multiplier,
    finalWin: multiplier * bet,
    positions: line.slice(0, runLength).map((row, reel): [number, number] => [reel, row]),
  };
}

function sevenAward(count: number, rules: ScatterRules): number {
  if (count < SCATTER_TRIGGER_COUNT) return 0;
  return count === 3 ? rules.sevenFreeGames.x3 : count === 4 ? rules.sevenFreeGames.x4 : rules.sevenFreeGames.x5;
}

function evaluateScatters(grid: Grid, rules: ScatterRules, isFreeSpin: boolean): ScatterResult {
  const bonusPositions: [number, number][] = [];
  const sevenPositions: [number, number][] = [];
  grid.forEach((reel, r) =>
    reel.forEach((s, row) => {
      if (s === "BONUS") bonusPositions.push([r, row]);
      else if (s === "SEVEN") sevenPositions.push([r, row]);
    })
  );
  const bonusCount = bonusPositions.length;
  const sevenCount = sevenPositions.length;
  if (isFreeSpin) {
    // Every Bonus adds free games; Sevens do nothing during free games.
    return { bonusCount, sevenCount, bonusPositions, sevenPositions, positions: rules.bonusExtraFreeGames > 0 ? bonusPositions : [], freeGamesAwarded: 0 };
  }
  const bonusGames = bonusCount >= SCATTER_TRIGGER_COUNT ? rules.bonusFreeGames : 0;
  const sevenGames = sevenAward(sevenCount, rules);
  const positions = [...(bonusGames > 0 ? bonusPositions : []), ...(sevenGames > 0 ? sevenPositions : [])];
  return { bonusCount, sevenCount, bonusPositions, sevenPositions, positions, freeGamesAwarded: bonusGames + sevenGames };
}

/** `bet` is the total bet; each winning line pays bet × its x. finalWin is NOT rounded here (the
 * simulator works in x of the bet) — spinRequest rounds the money to cents. */
export function calculateSpinWin(grid: Grid, config: Crazy7RtpConfig, bet: number, isFreeSpin: boolean): SpinEvaluation {
  const lineWins: LineWin[] = [];
  PAYLINES.forEach((line, i) => {
    const w = evaluatePayline(grid, line, i + 1, config.symbolPayouts, bet);
    if (w) lineWins.push(w);
  });
  const scatter = evaluateScatters(grid, config.scatterRules, isFreeSpin);
  const finalWin = lineWins.reduce((s, w) => s + w.finalWin, 0);
  const seen = new Set<string>();
  const winningPositions: [number, number][] = [];
  for (const [r, row] of [...lineWins.flatMap((w) => w.positions), ...scatter.positions]) {
    const k = `${r},${row}`;
    if (!seen.has(k)) {
      seen.add(k);
      winningPositions.push([r, row]);
    }
  }
  return { lineWins, scatter, finalWin, winningPositions };
}

function weightedSymbol(tiers: Crazy7RtpConfig["tiers"], rng: () => number): TierKey {
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = rng() * total;
  for (const tier of tiers) {
    roll -= tier.frequencyPercent;
    if (roll < 0) return tier.key;
  }
  return tiers[tiers.length - 1].key;
}

/** The weight rows a reel draws from — WILD only on WILD_REELS. */
function reelTiers(config: Crazy7RtpConfig, reel: number): Crazy7RtpConfig["tiers"] {
  return WILD_REELS.includes(reel) ? config.tiers : config.tiers.filter((t) => t.key !== WILD);
}

/** Every cell rolls on its own: on reels 2-4, Good Luck (its chance), else 7 (its chance - none
 * during free games, where 7s never appear); otherwise a paying symbol / WILD by weight. */
export function drawGrid(config: Crazy7RtpConfig, rng: () => number = secureRandom, freeGame = false): Grid {
  const { bonusChancePercent } = config.scatterRules;
  const sevenChancePercent = freeGame ? 0 : config.scatterRules.sevenChancePercent;
  const grid: Grid = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const tiers = reelTiers(config, reel);
    const scatterReel = SCATTER_REELS.includes(reel);
    const column: Crazy7Symbol[] = [];
    for (let row = 0; row < ROW_COUNT; row++) {
      const roll = scatterReel ? rng() * 100 : 100;
      column.push(
        roll < bonusChancePercent ? "BONUS" : roll < bonusChancePercent + sevenChancePercent ? "SEVEN" : weightedSymbol(tiers, rng)
      );
    }
    grid.push(column);
  }
  return grid;
}

const countOf = (grid: Grid, symbol: Crazy7Symbol) => grid.reduce((n, reel) => n + reel.filter((s) => s === symbol).length, 0);

/** forcedLossPercent: a spin whose only win is a line win (no free games started) is, that share
 * of the time, redrawn as a losing board — Good Lucks and 7s stay where they landed, so the free
 * games chance (and a free games round's length) never changes. Applies to free games too: with
 * these pays on 30 lines the reels alone would pay well over 100%. */
export function withForcedLoss(grid: Grid, config: Crazy7RtpConfig, rng: () => number = secureRandom, freeGame = false): Grid {
  const pct = config.forcedLossPercent ?? 0;
  if (!(pct > 0)) return grid;
  const evaluation = calculateSpinWin(grid, config, 1, freeGame);
  if (evaluation.lineWins.length === 0 || evaluation.scatter.freeGamesAwarded > 0) return grid;
  if (rng() * 100 >= pct) return grid;
  for (let attempt = 0; attempt < 40; attempt++) {
    const next: Grid = grid.map((reel, r) => reel.map((s): Crazy7Symbol => (isScatter(s) ? s : weightedSymbol(reelTiers(config, r), rng))));
    if (calculateSpinWin(next, config, 1, false).lineWins.length === 0) return next;
  }
  return grid;
}

/** Single-line pays in x of the TOTAL bet — what the round minimum can top a round up with. */
function topUpPays(config: Crazy7RtpConfig): number[] {
  return REGULAR_SYMBOLS.flatMap((s) => {
    const p = config.symbolPayouts[s];
    return [p.x3, p.x4, p.x5].filter((x) => x > 0);
  });
}

/** A grid that pays exactly `payX` (x of the total bet) as one line win, built on the losing grid
 * it replaces. Tries every payline (several lines share their first cells, so a run on one of
 * them can also pay on another); if none fits, the other cells are re-drawn and it tries again. */
function gridPaying(config: Crazy7RtpConfig, payX: number, replaced: Grid, rng: () => number, symbol?: RegularSymbol): Grid {
  const target = REGULAR_SYMBOLS.filter((s) => !symbol || s === symbol)
    .flatMap((s) => ([3, 4, 5] as const).map((count) => ({ symbol: s, count, x: config.symbolPayouts[s][`x${count}`] })))
    .find((c) => Math.abs(c.x - payX) < 1e-9);
  if (!target) return replaced;

  const buildOnLine = (base: Grid, line: readonly number[]): Grid => {
    const next = base.map((reel) => [...reel]);
    for (let reel = 0; reel < target.count; reel++) next[reel][line[reel]] = target.symbol;
    const after = target.count < REEL_COUNT ? next[target.count][line[target.count]] : null;
    if (after === target.symbol || after === WILD) {
      next[target.count][line[target.count]] = REGULAR_SYMBOLS.find((s) => s !== target.symbol)!;
    }
    return next;
  };
  const exact = (g: Grid) => Math.abs(calculateSpinWin(g, config, 1, true).finalWin - payX) <= 1e-9;
  const lineOrder = PAYLINES.map((_, i) => i);

  for (let attempt = 0; attempt < 30; attempt++) {
    // Re-draws use paying symbols only, so the round's Bonus count (and length) never changes.
    const base =
      attempt === 0 ? replaced : replaced.map((reel, r) => reel.map((s) => (isScatter(s) ? s : weightedSymbol(reelTiers(config, r), rng))));
    for (let i = lineOrder.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [lineOrder[i], lineOrder[j]] = [lineOrder[j], lineOrder[i]];
    }
    for (const li of lineOrder) {
      const candidate = buildOnLine(base, PAYLINES[li]);
      if (exact(candidate)) return candidate;
    }
  }
  return replaced;
}

/**
 * Decides a whole free games round up front, in play order: spins are drawn until the free games
 * run out (each Bonus adds bonusExtraFreeGames), then the random 4x–10x round minimum is applied
 * (shared/bonusRoundMinimum.ts) — only to spins without a Bonus, so the round's length stays
 * exactly as drawn.
 */
export function planFreeRound(config: Crazy7RtpConfig, awarded: number, rng: () => number = secureRandom): Grid[] {
  const grids: Grid[] = [];
  let remaining = awarded;
  while (remaining > 0 && grids.length < MAX_FREE_GAMES_PER_ROUND) {
    const grid = withForcedLoss(drawGrid(config, rng, true), config, rng, true);
    grids.push(grid);
    remaining += countOf(grid, "BONUS") * config.scatterRules.bonusExtraFreeGames - 1;
  }
  return planBonusRound(
    grids,
    (g) => calculateSpinWin(g, config, 1, true).finalWin,
    topUpPays(config),
    (payX, replaced) => gridPaying(config, payX, replaced, rng),
    (g) => countOf(g, "BONUS") === 0,
    rng,
    minimumWeights(config.freeSpinMinRange),
    {
      // Varied top-ups: any symbol's 3/4/5-of-a-kind, never the same symbol twice in one top-up.
      wins: REGULAR_SYMBOLS.flatMap((symbol) =>
        ([3, 4, 5] as const).map((count) => ({ pay: config.symbolPayouts[symbol][`x${count}`], id: symbol }))
      ).filter((w) => w.pay > 0),
      build: (win, replaced) => gridPaying(config, win.pay, replaced, rng, win.id as RegularSymbol),
      keyOf: (g) => topWinSymbol(calculateSpinWin(g, config, 1, true).lineWins),
      // Bonus spins may move too (to break a streak), as long as the round still lasts exactly as
      // long: the free games left must never run out before the last spin.
      canMove: () => true,
      validOrder: (plan) => {
        let left = awarded;
        for (let k = 0; k < plan.length - 1; k++) {
          left += countOf(plan[k], "BONUS") * config.scatterRules.bonusExtraFreeGames - 1;
          if (left <= 0) return false;
        }
        return true;
      },
    }
  );
}

/** The symbol of a spin's biggest line win (null if it has none) — what the player sees it win with. */
function topWinSymbol(lineWins: LineWin[]): string | null {
  let best: LineWin | null = null;
  for (const w of lineWins) if (!best || w.finalWin > best.finalWin) best = w;
  return best?.symbol ?? null;
}
