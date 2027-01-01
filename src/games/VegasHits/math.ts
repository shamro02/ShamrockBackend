/**
 * Vegas Hits: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/VegasHits/): change both together.
 */
import { MinRange, minimumWeights, planBonusRound } from "../shared/bonusRoundMinimum";
import { isTargetRtpInBand, wholeXInUnits } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export type VegasHitsSymbol = "GREEN_7" | "DOUBLE_GREEN_7" | "TRIPLE_GREEN_7" | "RED_7" | "BLUE_7" | "WILD" | "BONUS";

/** grid[reelIndex][rowIndex] — row 0 = TOP, 1 = MIDDLE, 2 = BOTTOM. `null` means that reel has
 * no symbol on this row at all — every reel always shows either 1 symbol on the middle row, or 2
 * symbols on the top+bottom rows, never all 3 (same 2-state reel shape as 7 Crystal Clover). */
export type Grid = (VegasHitsSymbol | null)[][];

export type WinTierName = "BIG WIN" | "MEGA WIN" | "JACKPOT";

export interface LineWin {
  lineNumber: number;
  symbol: VegasHitsSymbol;
  wildCount: number;
  basePayout: number;
  betMultiplier: number;
  finalWin: number;
  involvesWild: boolean;
  positions: [number, number][];
}

export interface SpinEvaluation {
  lineWins: LineWin[];
  scatterCount: number;
  scatterWin: number;
  chiliEligibleWin: number;
  wildWin: number;
  /** Wilds showing anywhere on screen, and what they paid on their own (see wildScatterPayout). */
  wildCount: number;
  wildScatterWin: number;
  chiliMultiplier: number;
  finalWin: number;
  winningPositions: [number, number][];
  triggeredFreeGames: boolean;
}

export interface FreeGamesAward {
  freeSpins: number;
}

const REEL_COUNT = 3;

const ROW_COUNT = 3;

export const LINE_COST = 30;

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/** The 5 fixed payline patterns — one row index (0/1/2) per reel. */
const PAYLINES: readonly [number, number, number][] = [
  [1, 1, 1], // middle row
  [0, 0, 0], // top row
  [2, 2, 2], // bottom row
  [0, 1, 2], // diagonal: top-left -> center -> bottom-right
  [2, 1, 0], // diagonal: bottom-left -> center -> top-right
];

const WILD_SYMBOL: VegasHitsSymbol = "WILD";

const BONUS_SYMBOL: VegasHitsSymbol = "BONUS";

const WILD_SUBSTITUTES_FOR: VegasHitsSymbol[] = ["GREEN_7", "DOUBLE_GREEN_7", "TRIPLE_GREEN_7", "RED_7", "BLUE_7"];

const WILD_SUB_SET = new Set(WILD_SUBSTITUTES_FOR);

type PayingSymbol = Exclude<VegasHitsSymbol, "WILD" | "BONUS">;

type Paytable = Record<PayingSymbol, number>;

function isPayingSymbol(s: VegasHitsSymbol): s is PayingSymbol {
  return WILD_SUB_SET.has(s);
}

/** Wilds pay wherever they land on screen (no payline needed, blanks don't matter), by how many
 * are showing: 1 = onePureBet, 2 = twoPureBet, 3+ = threePureBet. This is on top of any payline
 * win they also complete as a substitute. Like any Wild win, the Chili Multiplier doesn't apply. */
function wildScatterPayout(wildCount: number, wildRules: WildRules): number {
  if (wildCount <= 0) return 0;
  return wildCount === 1 ? wildRules.onePureBet : wildCount === 2 ? wildRules.twoPureBet : wildRules.threePureBet;
}

function countOnGrid(grid: Grid, symbol: VegasHitsSymbol): number {
  let n = 0;
  for (const col of grid) for (const s of col) if (s === symbol) n++;
  return n;
}

/** 3-matching-symbol payouts (as a multiple of the *line* bet, i.e. before the bet-level scale
 * is applied). */
const DEFAULT_PAYTABLE: Paytable = {
  TRIPLE_GREEN_7: 34 * 30,
  DOUBLE_GREEN_7: 17 * 30,
  GREEN_7: 7 * 30,
  RED_7: 4 * 30,
  BLUE_7: 5 * 30,
};

export interface WildRules {
  onePureBet: number;
  twoPureBet: number;
  threePureBet: number;
  oneCompleteMultiplier: number;
  twoCompleteMultiplier: number;
  anyMixBet: number;
}

const DEFAULT_WILD_RULES: WildRules = {
  onePureBet: 1 * 30,
  twoPureBet: 1 * 30,
  threePureBet: 118 * 30,
  oneCompleteMultiplier: 3,
  twoCompleteMultiplier: 6,
  // Any mix of 7s pays 2x on every line (agreed 2026-11-10) — the RTP is held at the target by
  // forcedLossPercent below, not by lowering this or any other pay.
  anyMixBet: 2 * 30,
};

const BONUS_TRIGGER_COUNT = 3;

const SCATTER_PAYOUT_MULTIPLE_OF_BET = 1;

export const FREE_SPINS_PER_TRIGGER = 7;

export const MAX_TOTAL_FREE_SPINS = 700;

const CHILI_MULTIPLIER_POOL = [2, 3, 4, 5, 6, 7];

export type TierKey = VegasHitsSymbol;

export interface VegasHitsTierRow {
  key: TierKey;
  frequencyPercent: number;
  /** null for WILD and BONUS — neither has a direct 3-match payout of its own. */
  payoutMultiplier: number | null;
}

export interface VegasHitsRtpConfig {
  targetRtpPercent: number;
  tiers: VegasHitsTierRow[];
  amountThresholds: { bigWinMin: number; megaWinMin: number; jackpotMin: number };
  reelStateConfig: { centerRowChancePercent: number };
  wildRules: WildRules;
  /** Share (%) of paid spins forced to lose: the reels land on an ordinary losing board instead
   * (see forceLosingGrid). Picked at random, regardless of what the spin would have paid, so it
   * scales the whole RTP — free games included — by exactly (1 - share). Lets the game keep
   * generous pays (Any 7 mix at 2x) at the target with more losing spins. Omitted = 0. */
  forcedLossPercent?: number;
  /** Free games round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
}

export const DEFAULT_VEGASHITS_TARGET_RTP_PERCENT = 75;

 // was 85 until 2026-11-24

/** Default odds — whole-number pays with weights solved (by simulation) to the 85% target. */
const BASE_TIERS: VegasHitsTierRow[] = [
  // Whole-number pays (x bet x 30); weights + center-row chance tuned for the 85% default target
  // with the random 4x-10x free-games round minimum included — 85.00% averaged over 4 x 3M
  // simulated rounds (computeVegasHitsStats), the same odds as VegasHits2.
  { key: "GREEN_7", frequencyPercent: 30.7657, payoutMultiplier: 210 },
  { key: "DOUBLE_GREEN_7", frequencyPercent: 6.8282, payoutMultiplier: 510 },
  { key: "TRIPLE_GREEN_7", frequencyPercent: 1.5742, payoutMultiplier: 1020 },
  { key: "RED_7", frequencyPercent: 26.9375, payoutMultiplier: 120 },
  { key: "BLUE_7", frequencyPercent: 26.1718, payoutMultiplier: 150 },
  { key: "WILD", frequencyPercent: 2.0312, payoutMultiplier: null },
  { key: "BONUS", frequencyPercent: 5.6914, payoutMultiplier: null },
];

const BASE_AMOUNT_THRESHOLDS = { bigWinMin: 15, megaWinMin: 35, jackpotMin: 70 };

const BASE_REEL_STATE_CONFIG = { centerRowChancePercent: 61.11 };

export function getVegasHitsDefaultConfig(): VegasHitsRtpConfig {
  return {
    targetRtpPercent: DEFAULT_VEGASHITS_TARGET_RTP_PERCENT,
    tiers: BASE_TIERS.map((t) => ({ ...t })),
    amountThresholds: { ...BASE_AMOUNT_THRESHOLDS },
    reelStateConfig: { ...BASE_REEL_STATE_CONFIG },
    wildRules: { ...DEFAULT_WILD_RULES },
    forcedLossPercent: DEFAULT_FORCED_LOSS_PERCENT,
  };
}

/** Default forced-loss share — see VegasHitsRtpConfig.forcedLossPercent. Set so the default odds
 * (Any 7 mix at 2x) return the 85% target: their natural RTP is 124.38% (computeVegasHitsStats,
 * 6 x 3M rounds), and 124.38 x (1 - 0.3166) = 85.0. */
const DEFAULT_FORCED_LOSS_PERCENT = 31.66;

/** Chance (0-0.95) a paid spin is forced to lose. */
export function forcedLossChance(config: VegasHitsRtpConfig): number {
  const pct = config.forcedLossPercent ?? 0;
  return Number.isFinite(pct) ? Math.min(Math.max(pct, 0), 95) / 100 : 0;
}

/** Up to this many fresh boards are drawn looking for a losing one (natural loss rate ~60%, so a
 * losing board turns up within a few draws). */
const FORCED_LOSS_ATTEMPTS = 200;

/** A fresh board that pays nothing and doesn't trigger Free Games — what a forced-loss spin lands
 * on. `draw` makes a board, `losing` scores it. Returns `fallback` if none turns up (never, in
 * practice). */
export function forceLosingGrid(draw: () => Grid, losing: (grid: Grid) => boolean, fallback: Grid): Grid {
  for (let i = 0; i < FORCED_LOSS_ATTEMPTS; i++) {
    const grid = draw();
    if (losing(grid)) return grid;
  }
  return fallback;
}

function isValidConfig(value: unknown): value is VegasHitsRtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.targetRtpPercent === "number" &&
    Array.isArray(v.tiers) &&
    v.tiers.length > 0 &&
    typeof v.amountThresholds === "object" &&
    v.amountThresholds !== null &&
    typeof v.reelStateConfig === "object" &&
    v.reelStateConfig !== null &&
    typeof v.wildRules === "object" &&
    v.wildRules !== null
  );
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getVegasHitsRtpConfig(saved: unknown): VegasHitsRtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getVegasHitsDefaultConfig();
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidConfig(parsed)) return getVegasHitsDefaultConfig();
    return applyHouseRules(parsed);
  } catch {
    return getVegasHitsDefaultConfig();
  }
}

/** House rules (see shared/rtpRules.ts): every pay a whole-number x of the bet (stored in line
 * units — LINE_COST per 1x) and a target of 50-92%. RTP here can only be measured by
 * simulation (too slow to re-fit on every load), so a saved config that breaks these rules is
 * replaced by the default — which already follows them — until the admin re-tunes it (Solve on
 * the RTP page) and saves again. */
function applyHouseRules(config: VegasHitsRtpConfig): VegasHitsRtpConfig {
  const whole = (units: number) => wholeXInUnits(units, LINE_COST) === units;
  const w = config.wildRules;
  const compliant =
    isTargetRtpInBand(config.targetRtpPercent) &&
    config.tiers.every((t) => t.payoutMultiplier === null || whole(t.payoutMultiplier)) &&
    [w.onePureBet, w.twoPureBet, w.threePureBet, w.anyMixBet].every(whole) &&
    Number.isInteger(w.oneCompleteMultiplier) &&
    Number.isInteger(w.twoCompleteMultiplier);
  return compliant ? config : getVegasHitsDefaultConfig();
}

function simWeightedSymbol(tiers: VegasHitsTierRow[], rng: () => number): VegasHitsSymbol {
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = rng() * total;
  for (const t of tiers) {
    roll -= t.frequencyPercent;
    if (roll < 0) return t.key;
  }
  return tiers[tiers.length - 1].key;
}

function simDrawGrid(tiers: VegasHitsTierRow[], centerRowChancePercent: number, rng: () => number): Grid {
  const grid: Grid = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const col: (VegasHitsSymbol | null)[] = [null, null, null];
    if (rng() * 100 < centerRowChancePercent) {
      col[1] = simWeightedSymbol(tiers, rng);
    } else {
      col[0] = simWeightedSymbol(tiers, rng);
      col[2] = simWeightedSymbol(tiers, rng);
    }
    grid.push(col);
  }
  return grid;
}

export function paytableFrom(tiers: VegasHitsTierRow[]): Paytable {
  const paytable: Paytable = { ...DEFAULT_PAYTABLE };
  for (const tier of tiers) {
    if (tier.key === WILD_SYMBOL || tier.key === BONUS_SYMBOL || tier.payoutMultiplier === null) continue;
    if (tier.key in paytable) (paytable as Record<string, number>)[tier.key] = tier.payoutMultiplier;
  }
  return paytable;
}

/** A payline is exactly 3 stops. Up to 3 candidates, highest wins. Returns [win, involvesWild] —
 * a lightweight pair, not the full LineWin shape the real evaluatePayline below returns (this is
 * the RTP-simulation path, which only needs the numbers, not per-line display detail). */
function simEvaluateLine(grid: Grid, line: readonly [number, number, number], paytable: Paytable, wildRules: WildRules): [number, boolean] {
  const rawSymbols = line.map((row, reel) => grid[reel][row]);
  if (rawSymbols.some((s) => s === null || s === BONUS_SYMBOL)) return [0, false];
  const symbols = rawSymbols as VegasHitsSymbol[];

  const nonWild = symbols.filter((s) => s !== WILD_SYMBOL);
  const wildCount = symbols.length - nonWild.length;

  let candidateA: number | null = null;
  if (nonWild.length > 0 && nonWild.every((s) => s === nonWild[0]) && isPayingSymbol(nonWild[0])) {
    const mult = wildCount === 0 ? 1 : wildCount === 1 ? wildRules.oneCompleteMultiplier : wildRules.twoCompleteMultiplier;
    candidateA = paytable[nonWild[0] as PayingSymbol] * mult;
  }

  const candidateC: number | null = wildCount === 0 && nonWild.length > 0 && !nonWild.every((s) => s === nonWild[0]) ? wildRules.anyMixBet : null;

  const candidates = [candidateA, candidateC].filter((c): c is number => c !== null);
  if (candidates.length === 0) return [0, false];
  return [Math.max(...candidates), wildCount > 0];
}

function simCalculateSpinWin(
  grid: Grid,
  paytable: Paytable,
  wildRules: WildRules,
  chiliMultiplier: number,
  totalBetUnits: number
): { finalWin: number; triggeredFreeGames: boolean } {
  let nonWildTotal = 0;
  let wildTotal = 0;
  for (const line of PAYLINES) {
    const [win, involvesWild] = simEvaluateLine(grid, line, paytable, wildRules);
    if (involvesWild) wildTotal += win;
    else nonWildTotal += win;
  }

  wildTotal += wildScatterPayout(countOnGrid(grid, WILD_SYMBOL), wildRules);

  let scatterCount = 0;
  for (const col of grid) for (const s of col) if (s === BONUS_SYMBOL) scatterCount++;
  const scatterWin = scatterCount >= BONUS_TRIGGER_COUNT ? SCATTER_PAYOUT_MULTIPLE_OF_BET * totalBetUnits : 0;

  const finalWin = (nonWildTotal + scatterWin) * chiliMultiplier + wildTotal;
  return { finalWin, triggeredFreeGames: scatterCount >= BONUS_TRIGGER_COUNT };
}

/** Middle-row patterns a top-up spin can land, each a real win: any mix of 7s, or 3 of one 7. */
const GUARANTEE_LINES: [VegasHitsSymbol, VegasHitsSymbol, VegasHitsSymbol][] = [
  ["GREEN_7", "RED_7", "BLUE_7"],
  ...WILD_SUBSTITUTES_FOR.map((s) => [s, s, s] as [VegasHitsSymbol, VegasHitsSymbol, VegasHitsSymbol]),
];

/** One planned free spin; `pay` in x of the total bet. */
interface PlannedFreeSpin {
  grid: Grid;
  chili: number;
  pay: number;
  triggered: boolean;
}

const cloneGrid = (grid: Grid): Grid => grid.map((col) => [...col]);

/** The payline's symbols (the middle row) — what a spin is seen to win with. */
const lineKey = (grid: Grid): string => grid.map((col) => String(col[1])).join(",");

/** Every top-up a spin can land: one winning middle-row line (every reel showing just its center
 * symbol, so no other line forms) at one Chili Multiplier, with its pay in x of the total bet. */
function topUpSpins(config: VegasHitsRtpConfig): PlannedFreeSpin[] {
  const paytable = paytableFrom(config.tiers);
  const spins: PlannedFreeSpin[] = [];
  for (const line of GUARANTEE_LINES) {
    const grid: Grid = line.map((s) => [null, s, null]);
    for (const chili of CHILI_MULTIPLIER_POOL) {
      const pay = simCalculateSpinWin(grid, paytable, config.wildRules, chili, LINE_COST).finalWin / LINE_COST;
      if (pay > 0) spins.push({ grid, chili, pay, triggered: false });
    }
  }
  return spins;
}

/** Decides a round's first FREE_SPINS_PER_TRIGGER spins up front, random minimum included. */
export function planFreeGames(config: VegasHitsRtpConfig, rng: () => number): PlannedFreeSpin[] {
  const paytable = paytableFrom(config.tiers);
  const rolled: PlannedFreeSpin[] = [];
  for (let i = 0; i < FREE_SPINS_PER_TRIGGER; i++) {
    const grid = simDrawGrid(config.tiers, config.reelStateConfig.centerRowChancePercent, rng);
    const chili = CHILI_MULTIPLIER_POOL[Math.floor(rng() * CHILI_MULTIPLIER_POOL.length)];
    const ev = simCalculateSpinWin(grid, paytable, config.wildRules, chili, LINE_COST);
    rolled.push({ grid, chili, pay: ev.finalWin / LINE_COST, triggered: ev.triggeredFreeGames });
  }
  const options = topUpSpins(config);
  return planBonusRound(
    rolled,
    (s) => s.pay,
    options.map((o) => o.pay),
    (pay) => {
      const matches = options.filter((o) => Math.abs(o.pay - pay) < 1e-9);
      const pick = matches[Math.floor(rng() * matches.length)];
      return { ...pick, grid: cloneGrid(pick.grid) };
    },
    (s) => !s.triggered,
    rng,
    minimumWeights(config.freeSpinMinRange),
    {
      // Varied top-ups: any guaranteed line (at any chili), never the same line twice in one top-up;
      // no line wins 3 spins in a row.
      wins: options.map((o) => ({ pay: o.pay, id: lineKey(o.grid) })),
      build: (win) => {
        const matches = options.filter((o) => Math.abs(o.pay - win.pay) < 1e-9 && lineKey(o.grid) === win.id);
        const pick = matches[Math.floor(rng() * matches.length)];
        return { ...pick, grid: cloneGrid(pick.grid) };
      },
      keyOf: (spin) => (spin.pay > 0 ? lineKey(spin.grid) : null),
    }
  );
}

function weightedSymbol(tiers: VegasHitsTierRow[]): VegasHitsSymbol {
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = secureRandom() * total;
  for (const t of tiers) {
    roll -= t.frequencyPercent;
    if (roll < 0) return t.key;
  }
  return tiers[tiers.length - 1].key;
}

function rollReelState(centerRowChancePercent: number): "CENTER" | "TOP_BOTTOM" {
  return secureRandom() * 100 < centerRowChancePercent ? "CENTER" : "TOP_BOTTOM";
}

/** Draws a full grid — each reel independently rolls its 2-state shape and fills only the row(s)
 * that state calls for, each from the same shared weighted symbol table. */
export function drawGrid(tiers: VegasHitsTierRow[], centerRowChancePercent: number): Grid {
  const grid: Grid = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const column: (VegasHitsSymbol | null)[] = new Array(ROW_COUNT).fill(null);
    if (rollReelState(centerRowChancePercent) === "CENTER") {
      column[1] = weightedSymbol(tiers);
    } else {
      column[0] = weightedSymbol(tiers);
      column[2] = weightedSymbol(tiers);
    }
    grid.push(column);
  }
  return grid;
}

/** A board with exactly BONUS_TRIGGER_COUNT BONUS symbols: the usual reels, with BONUS on that many of the
 * cells they show. For the extra bonus rounds (shared/holdDraw.ts MoreBonus); server only. */
export function drawTriggerGrid(tiers: VegasHitsTierRow[], centerRowChancePercent: number): Grid {
  const others = tiers.filter((t) => t.key !== BONUS_SYMBOL);
  const grid = drawGrid(others, centerRowChancePercent);
  const cells = grid.flatMap((reel, r) => reel.flatMap((s, row) => (s === null ? [] : [[r, row]])));
  for (let i = 0; i < BONUS_TRIGGER_COUNT; i++) {
    const [[r, row]] = cells.splice(Math.floor(secureRandom() * cells.length), 1);
    grid[r][row] = BONUS_SYMBOL;
  }
  return grid;
}

function symbolsOnLine(grid: Grid, line: readonly [number, number, number]): (VegasHitsSymbol | null)[] {
  return line.map((row, reel) => grid[reel][row]);
}

/** Evaluates a single payline — mirrors simEvaluateLine's candidate logic exactly, but returns
 * the full LineWin detail the real UI needs (symbol/positions/etc.), not just [win, involvesWild]. */
function evaluatePayline(
  grid: Grid,
  line: readonly [number, number, number],
  lineNumber: number,
  paytable: Paytable,
  wildRules: WildRules,
  betMultiplier: number
): LineWin | null {
  const rawSymbols = symbolsOnLine(grid, line);
  if (rawSymbols.some((s) => s === null || s === BONUS_SYMBOL)) return null;
  const symbols = rawSymbols as VegasHitsSymbol[];

  const nonWild = symbols.filter((s) => s !== WILD_SYMBOL);
  const wildCount = symbols.length - nonWild.length;

  let candidateSymbol: VegasHitsSymbol | null = null;
  let candidateA: number | null = null;
  if (nonWild.length > 0 && nonWild.every((s) => s === nonWild[0]) && isPayingSymbol(nonWild[0])) {
    candidateSymbol = nonWild[0];
    const mult = wildCount === 0 ? 1 : wildCount === 1 ? wildRules.oneCompleteMultiplier : wildRules.twoCompleteMultiplier;
    candidateA = paytable[nonWild[0] as PayingSymbol] * mult;
  }

  const candidateC: number | null = wildCount === 0 && nonWild.length > 0 && !nonWild.every((s) => s === nonWild[0]) ? wildRules.anyMixBet : null;

  const candidates = [candidateA, candidateC].filter((c): c is number => c !== null);
  if (candidates.length === 0) return null;

  const basePayout = Math.max(...candidates);
  const symbol: VegasHitsSymbol = basePayout === candidateA && candidateSymbol ? candidateSymbol : nonWild[0];
  const finalWin = basePayout * betMultiplier;
  const positions: [number, number][] = line.map((row, reel) => [reel, row]);

  return { lineNumber, symbol, wildCount, basePayout, betMultiplier, finalWin, involvesWild: wildCount > 0, positions };
}

function evaluateAllPaylines(grid: Grid, paytable: Paytable, wildRules: WildRules, betMultiplier: number): LineWin[] {
  return PAYLINES.map((line, i) => evaluatePayline(grid, line, i + 1, paytable, wildRules, betMultiplier)).filter(
    (w): w is LineWin => w !== null
  );
}

function calculateScatterWin(grid: Grid, totalBet: number): { scatterCount: number; scatterWin: number } {
  let scatterCount = 0;
  for (const reel of grid) for (const s of reel) if (s === BONUS_SYMBOL) scatterCount++;
  if (scatterCount < BONUS_TRIGGER_COUNT) return { scatterCount, scatterWin: 0 };
  return { scatterCount, scatterWin: SCATTER_PAYOUT_MULTIPLE_OF_BET * totalBet };
}

/** Per the spec, the Chili Multiplier scales every win *except* one a wild substituted into —
 * those keep only their own 3X/9X boost. */
export function calculateSpinWin(
  grid: Grid,
  paytable: Paytable,
  wildRules: WildRules,
  betMultiplier: number,
  totalBet: number,
  chiliMultiplier = 1
): SpinEvaluation {
  const lineWins = evaluateAllPaylines(grid, paytable, wildRules, betMultiplier);
  const { scatterCount, scatterWin } = calculateScatterWin(grid, totalBet);

  const chiliEligibleLineWin = lineWins.filter((w) => !w.involvesWild).reduce((sum, w) => sum + w.finalWin, 0);
  const wildCount = countOnGrid(grid, WILD_SYMBOL);
  const wildScatterWin = wildScatterPayout(wildCount, wildRules) * betMultiplier;
  const wildWin = lineWins.filter((w) => w.involvesWild).reduce((sum, w) => sum + w.finalWin, 0) + wildScatterWin;
  const chiliEligibleWin = chiliEligibleLineWin + scatterWin;

  const finalWin = chiliEligibleWin * chiliMultiplier + wildWin;

  const winningPositions: [number, number][] = [];
  for (const w of lineWins) winningPositions.push(...w.positions);
  if (wildScatterWin > 0) {
    grid.forEach((col, reel) =>
      col.forEach((s, row) => {
        if (s === WILD_SYMBOL && !winningPositions.some(([r, w]) => r === reel && w === row)) winningPositions.push([reel, row]);
      })
    );
  }

  return {
    lineWins,
    scatterCount,
    scatterWin,
    chiliEligibleWin,
    wildWin,
    wildCount,
    wildScatterWin,
    chiliMultiplier,
    finalWin,
    winningPositions,
    triggeredFreeGames: scatterCount >= BONUS_TRIGGER_COUNT,
  };
}

/** A Bonus trigger (initial or retrigger) always awards a flat FREE_SPINS_PER_TRIGGER — no
 * variable award pool. The 700-spin lifetime cap is enforced by the caller (VegasHitsGame.tsx's
 * own React state), same as the old backend left it to routes.ts to enforce. */
export function triggerFreeGames(): FreeGamesAward {
  return { freeSpins: FREE_SPINS_PER_TRIGGER };
}

/** Draws this free spin's Chili Multiplier — fresh every spin, uniform over the fixed 2X-7X pool. */
export function pickChiliMultiplier(): number {
  return CHILI_MULTIPLIER_POOL[Math.floor(secureRandom() * CHILI_MULTIPLIER_POOL.length)];
}

export function celebrationTier(finalWin: number, totalBet: number, thresholds: VegasHitsRtpConfig["amountThresholds"]): WinTierName | null {
  const multiple = totalBet > 0 ? finalWin / totalBet : 0;
  if (multiple >= thresholds.jackpotMin) return "JACKPOT";
  if (multiple >= thresholds.megaWinMin) return "MEGA WIN";
  if (multiple >= thresholds.bigWinMin) return "BIG WIN";
  return null;
}
