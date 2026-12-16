/**
 * President 47: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/President47/): change both together.
 */
import { MinRange, minimumWeights, planBonusRound } from "../shared/bonusRoundMinimum";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, isTargetRtpInBand } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export type President47Symbol =
  | "LADY"
  | "USA"
  | "AEROPLANE"
  | "FAKE"
  | "FORTY_SEVEN"
  | "K"
  | "Q"
  | "J"
  | "TRUMP"
  | "JOKER"
  | "WILD";

export type RegularSymbol = Exclude<President47Symbol, "TRUMP" | "JOKER" | "WILD">;

/** A row of the weight table: the 8 paying symbols plus WILD. */
export type TierKey = RegularSymbol | "WILD";

/** 0-indexed reels WILD can land on (reels 2–5). */
const WILD_REELS: readonly number[] = [1, 2, 3, 4];

/** Paying symbols, highest pay first. */
export const REGULAR_SYMBOLS: RegularSymbol[] = ["LADY", "USA", "AEROPLANE", "FAKE", "FORTY_SEVEN", "K", "Q", "J"];

/** grid[reelIndex][rowIndex] — row 0 = TOP, 1 = MIDDLE, 2 = BOTTOM. */
export type Grid = President47Symbol[][];

export const REEL_COUNT = 5;

export const ROW_COUNT = 3;

const SCATTER_TRIGGER_COUNT = 3;

/** Safety cap on one round's length (Trumps keep adding +1). */
const MAX_FREE_GAMES_PER_ROUND = 500;

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/**
 * The 20 fixed paylines (row per reel), index = line number - 1. Laid out to match the number
 * badges on the frame art (forground.webp): the left column's badges (6 2 4 8 / 1 9 19 / 5 3 17)
 * sit at the row each of those lines STARTS on, the right column's (12 14 18 16 / 10 11 20 /
 * 7 15 13) at the row each of those lines ENDS on.
 */
export const PAYLINES: [number, number, number, number, number][] = [
  [1, 1, 1, 1, 1], // 1
  [0, 0, 0, 0, 0], // 2
  [2, 2, 2, 2, 2], // 3
  [0, 1, 2, 1, 0], // 4
  [2, 1, 0, 1, 2], // 5
  [0, 0, 1, 0, 0], // 6
  [2, 2, 1, 2, 2], // 7
  [0, 1, 1, 1, 0], // 8
  [1, 2, 2, 2, 1], // 9
  [1, 0, 0, 0, 1], // 10
  [1, 0, 1, 0, 1], // 11
  [2, 1, 0, 0, 0], // 12
  [0, 1, 2, 2, 2], // 13
  [1, 1, 1, 1, 0], // 14
  [1, 2, 2, 2, 2], // 15
  [2, 2, 1, 0, 0], // 16
  [2, 1, 2, 1, 2], // 17
  [1, 0, 0, 0, 0], // 18
  [1, 2, 1, 2, 1], // 19
  [0, 1, 1, 1, 1], // 20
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
  trumpCount: number;
  jokerCount: number;
  trumpPositions: [number, number][];
  jokerPositions: [number, number][];
  /** Positions to highlight: the scatters that triggered (or, in free games, every Trump). */
  positions: [number, number][];
  /** Base game only: free games this spin starts (Trump + Joker awards added up), else 0. */
  freeGamesAwarded: number;
}

export interface SpinEvaluation {
  lineWins: LineWin[];
  scatter: ScatterResult;
  finalWin: number;
  winningPositions: [number, number][];
}

export interface ScatterRules {
  /** Each cell's own chance (0-100) of being a Trump — separate from the symbol weights. */
  trumpChancePercent: number;
  /** Each cell's own chance (0-100) of being a Joker. */
  jokerChancePercent: number;
  /** Free games from 3+ Trumps. */
  trumpFreeGames: number;
  /** Free games from 3 / 4 / 5+ Jokers. */
  jokerFreeGames: { x3: number; x4: number; x5: number };
  /** Free games each Trump adds during free games. */
  trumpExtraFreeGames: number;
}

export interface President47RtpConfig {
  targetRtpPercent: number;
  /** Draw weights of the 8 paying symbols and WILD, summing to 100 (Trump/Joker have their own
   * chances). On reel 1 the WILD row is left out (the others share its weight). */
  tiers: { key: TierKey; frequencyPercent: number }[];
  /** x of the whole bet (win = bet × x). */
  symbolPayouts: Record<RegularSymbol, { x3: number; x4: number; x5: number }>;
  scatterRules: ScatterRules;
  /** Free games round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
  /** Share (%) of paid spins whose only win is a line win that are turned into a losing board —
   * raises the losing spins without touching the symbol weights, the pays or the Trump / Joker
   * chances. Default 0. */
  forcedLossPercent?: number;
}

export const DEFAULT_P47_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

/** x of the whole bet (win = bet × x) — whole numbers, every win at least 1x. */
const DEFAULT_SYMBOL_PAYOUTS: Record<RegularSymbol, { x3: number; x4: number; x5: number }> = {
  LADY: { x3: 3, x4: 10, x5: 30 },
  USA: { x3: 3, x4: 8, x5: 25 },
  AEROPLANE: { x3: 2, x4: 6, x5: 20 },
  FAKE: { x3: 2, x4: 5, x5: 15 },
  FORTY_SEVEN: { x3: 1, x4: 3, x5: 10 },
  K: { x3: 1, x4: 2, x5: 8 },
  Q: { x3: 1, x4: 2, x5: 6 },
  J: { x3: 1, x4: 2, x5: 5 },
};

/** Default weights (table 1) — found by a simulation search for the pays above and confirmed
 * over 3M spins: 85.3% RTP, 74.7% of base spins losing, free games on 0.8% of spins. */
const BASE_TIERS: { key: TierKey; frequencyPercent: number }[] = [
  { key: "LADY", frequencyPercent: 1.802 },
  { key: "USA", frequencyPercent: 3.2783 },
  { key: "AEROPLANE", frequencyPercent: 11.1259 },
  { key: "FAKE", frequencyPercent: 9.0317 },
  { key: "FORTY_SEVEN", frequencyPercent: 16.8666 },
  { key: "K", frequencyPercent: 18.4078 },
  { key: "Q", frequencyPercent: 19.0094 },
  { key: "J", frequencyPercent: 20.0227 },
  { key: "WILD", frequencyPercent: 0.4554 },
];

const DEFAULT_SCATTER_RULES: ScatterRules = {
  trumpChancePercent: 2.592,
  jokerChancePercent: 1.5,
  trumpFreeGames: 5,
  jokerFreeGames: { x3: 20, x4: 50, x5: 100 },
  trumpExtraFreeGames: 1,
};

function cloneConfig(c: President47RtpConfig): President47RtpConfig {
  return {
    targetRtpPercent: c.targetRtpPercent,
    tiers: c.tiers.map((t) => ({ ...t })),
    symbolPayouts: Object.fromEntries(REGULAR_SYMBOLS.map((s) => [s, { ...c.symbolPayouts[s] }])) as President47RtpConfig["symbolPayouts"],
    scatterRules: { ...c.scatterRules, jokerFreeGames: { ...c.scatterRules.jokerFreeGames } },
    ...(c.freeSpinMinRange ? { freeSpinMinRange: { ...c.freeSpinMinRange } } : {}),
    ...(typeof c.forcedLossPercent === "number" ? { forcedLossPercent: c.forcedLossPercent } : {}),
  };
}

export function getPresident47DefaultConfig(): President47RtpConfig {
  return cloneConfig({
    targetRtpPercent: DEFAULT_P47_TARGET_RTP_PERCENT,
    tiers: BASE_TIERS,
    symbolPayouts: DEFAULT_SYMBOL_PAYOUTS,
    scatterRules: DEFAULT_SCATTER_RULES,
  });
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

const isWhole = (v: unknown): v is number => isNum(v) && Number.isInteger(v);

/** The game was President 45 until 2026-12-05 and its "47th" symbol was keyed FORTY_FIVE — configs
 * the admin saved before then still use that key, so it's renamed here instead of dropping them. */
function migrateLegacySymbolKey(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const v = value as { tiers?: unknown; symbolPayouts?: Record<string, unknown> };
  if (Array.isArray(v.tiers)) {
    v.tiers = v.tiers.map((t) => (t && typeof t === "object" && (t as { key?: unknown }).key === "FORTY_FIVE" ? { ...t, key: "FORTY_SEVEN" } : t));
  }
  if (v.symbolPayouts && typeof v.symbolPayouts === "object" && "FORTY_FIVE" in v.symbolPayouts && !("FORTY_SEVEN" in v.symbolPayouts)) {
    const { FORTY_FIVE, ...rest } = v.symbolPayouts;
    v.symbolPayouts = { ...rest, FORTY_SEVEN: FORTY_FIVE };
  }
  return value;
}

function isValidConfig(value: unknown): value is President47RtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<President47RtpConfig>;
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
    isNum(r.trumpChancePercent) &&
    r.trumpChancePercent < 30 &&
    isNum(r.jokerChancePercent) &&
    r.jokerChancePercent < 30 &&
    isWhole(r.trumpFreeGames) &&
    isWhole(r.trumpExtraFreeGames) &&
    !!r.jokerFreeGames &&
    isWhole(r.jokerFreeGames.x3) &&
    isWhole(r.jokerFreeGames.x4) &&
    isWhole(r.jokerFreeGames.x5);
  return tiersOk && paysOk && scatterOk;
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getPresident47RtpConfig(saved: unknown): President47RtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getPresident47DefaultConfig();
    const parsed = migrateLegacySymbolKey(JSON.parse(raw) as unknown);
    if (!isValidConfig(parsed) || !isTargetRtpInBand(parsed.targetRtpPercent)) return getPresident47DefaultConfig();
    const config = cloneConfig(parsed);
    // Saved before the WILD existed: it just never lands.
    if (!config.tiers.some((t) => t.key === "WILD")) config.tiers.push({ key: "WILD", frequencyPercent: 0 });
    return config;
  } catch {
    return getPresident47DefaultConfig();
  }
}

const isScatter = (s: President47Symbol) => s === "TRUMP" || s === "JOKER";

const WILD = "WILD";

function evaluatePayline(
  grid: Grid,
  line: readonly number[],
  lineNumber: number,
  payouts: President47RtpConfig["symbolPayouts"],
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

function jokerAward(count: number, rules: ScatterRules): number {
  if (count < SCATTER_TRIGGER_COUNT) return 0;
  return count === 3 ? rules.jokerFreeGames.x3 : count === 4 ? rules.jokerFreeGames.x4 : rules.jokerFreeGames.x5;
}

function evaluateScatters(grid: Grid, rules: ScatterRules, isFreeSpin: boolean): ScatterResult {
  const trumpPositions: [number, number][] = [];
  const jokerPositions: [number, number][] = [];
  grid.forEach((reel, r) =>
    reel.forEach((s, row) => {
      if (s === "TRUMP") trumpPositions.push([r, row]);
      else if (s === "JOKER") jokerPositions.push([r, row]);
    })
  );
  const trumpCount = trumpPositions.length;
  const jokerCount = jokerPositions.length;
  if (isFreeSpin) {
    // Every Trump adds free games; Jokers do nothing during free games.
    return { trumpCount, jokerCount, trumpPositions, jokerPositions, positions: rules.trumpExtraFreeGames > 0 ? trumpPositions : [], freeGamesAwarded: 0 };
  }
  const trumpGames = trumpCount >= SCATTER_TRIGGER_COUNT ? rules.trumpFreeGames : 0;
  const jokerGames = jokerAward(jokerCount, rules);
  const positions = [...(trumpGames > 0 ? trumpPositions : []), ...(jokerGames > 0 ? jokerPositions : [])];
  return { trumpCount, jokerCount, trumpPositions, jokerPositions, positions, freeGamesAwarded: trumpGames + jokerGames };
}

/** `bet` is the total bet; each winning line pays bet × its x. finalWin is NOT rounded here (the
 * simulator works in x of the bet) — spinRequest rounds the money to cents. */
export function calculateSpinWin(grid: Grid, config: President47RtpConfig, bet: number, isFreeSpin: boolean): SpinEvaluation {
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

function weightedSymbol(tiers: President47RtpConfig["tiers"], rng: () => number): TierKey {
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = rng() * total;
  for (const tier of tiers) {
    roll -= tier.frequencyPercent;
    if (roll < 0) return tier.key;
  }
  return tiers[tiers.length - 1].key;
}

/** The weight rows a reel draws from — WILD only on WILD_REELS. */
function reelTiers(config: President47RtpConfig, reel: number): President47RtpConfig["tiers"] {
  return WILD_REELS.includes(reel) ? config.tiers : config.tiers.filter((t) => t.key !== WILD);
}

/** Every cell rolls on its own: Trump (its chance), else Joker (its chance — none during free
 * games, where Jokers never appear), else a paying symbol / WILD by weight. */
export function drawGrid(config: President47RtpConfig, rng: () => number = secureRandom, freeGame = false): Grid {
  const { trumpChancePercent } = config.scatterRules;
  const jokerChancePercent = freeGame ? 0 : config.scatterRules.jokerChancePercent;
  const grid: Grid = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const tiers = reelTiers(config, reel);
    const column: President47Symbol[] = [];
    for (let row = 0; row < ROW_COUNT; row++) {
      const roll = rng() * 100;
      column.push(
        roll < trumpChancePercent ? "TRUMP" : roll < trumpChancePercent + jokerChancePercent ? "JOKER" : weightedSymbol(tiers, rng)
      );
    }
    grid.push(column);
  }
  return grid;
}

const countOf = (grid: Grid, symbol: President47Symbol) => grid.reduce((n, reel) => n + reel.filter((s) => s === symbol).length, 0);

/** forcedLossPercent: a paid spin whose only win is a line win (no free games started) is, that
 * share of the time, redrawn as a losing board — Trumps and Jokers stay where they landed, so the
 * free games chance never changes. */
export function withForcedLoss(grid: Grid, config: President47RtpConfig, rng: () => number = secureRandom): Grid {
  const pct = config.forcedLossPercent ?? 0;
  if (!(pct > 0)) return grid;
  const evaluation = calculateSpinWin(grid, config, 1, false);
  if (evaluation.lineWins.length === 0 || evaluation.scatter.freeGamesAwarded > 0) return grid;
  if (rng() * 100 >= pct) return grid;
  for (let attempt = 0; attempt < 40; attempt++) {
    const next: Grid = grid.map((reel, r) => reel.map((s): President47Symbol => (isScatter(s) ? s : weightedSymbol(reelTiers(config, r), rng))));
    if (calculateSpinWin(next, config, 1, false).lineWins.length === 0) return next;
  }
  return grid;
}

/** Single-line pays in x of the TOTAL bet — what the round minimum can top a round up with. */
function topUpPays(config: President47RtpConfig): number[] {
  return REGULAR_SYMBOLS.flatMap((s) => {
    const p = config.symbolPayouts[s];
    return [p.x3, p.x4, p.x5].filter((x) => x > 0);
  });
}

/** A grid that pays exactly `payX` (x of the total bet) as one line win, built on the losing grid
 * it replaces. Tries every payline (several lines share their first cells, so a run on one of
 * them can also pay on another); if none fits, the other cells are re-drawn and it tries again. */
function gridPaying(config: President47RtpConfig, payX: number, replaced: Grid, rng: () => number, symbol?: RegularSymbol): Grid {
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
    // Re-draws use paying symbols only, so the round's Trump count (and length) never changes.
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
 * run out (each Trump adds trumpExtraFreeGames), then the random 4x–10x round minimum is applied
 * (shared/bonusRoundMinimum.ts) — only to spins without a Trump, so the round's length stays
 * exactly as drawn.
 */
export function planFreeRound(config: President47RtpConfig, awarded: number, rng: () => number = secureRandom): Grid[] {
  const grids: Grid[] = [];
  let remaining = awarded;
  while (remaining > 0 && grids.length < MAX_FREE_GAMES_PER_ROUND) {
    const grid = drawGrid(config, rng, true);
    grids.push(grid);
    remaining += countOf(grid, "TRUMP") * config.scatterRules.trumpExtraFreeGames - 1;
  }
  return planBonusRound(
    grids,
    (g) => calculateSpinWin(g, config, 1, true).finalWin,
    topUpPays(config),
    (payX, replaced) => gridPaying(config, payX, replaced, rng),
    (g) => countOf(g, "TRUMP") === 0,
    rng,
    minimumWeights(config.freeSpinMinRange),
    {
      // Varied top-ups: any symbol's 3/4/5-of-a-kind, never the same symbol twice in one top-up.
      wins: REGULAR_SYMBOLS.flatMap((symbol) =>
        ([3, 4, 5] as const).map((count) => ({ pay: config.symbolPayouts[symbol][`x${count}`], id: symbol }))
      ).filter((w) => w.pay > 0),
      build: (win, replaced) => gridPaying(config, win.pay, replaced, rng, win.id as RegularSymbol),
      keyOf: (g) => topWinSymbol(calculateSpinWin(g, config, 1, true).lineWins),
      // Trump spins may move too (to break a streak), as long as the round still lasts exactly as
      // long: the free games left must never run out before the last spin.
      canMove: () => true,
      validOrder: (plan) => {
        let left = awarded;
        for (let k = 0; k < plan.length - 1; k++) {
          left += countOf(plan[k], "TRUMP") * config.scatterRules.trumpExtraFreeGames - 1;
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
