/**
 * Sizzling 7s: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/SizzlingSevens/): change both together.
 */
import { MinRange, minimumWeights, rollBonusRoundMinimum } from "../shared/bonusRoundMinimum";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, isTargetRtpInBand, wholeXInUnits } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export const SYMBOLS = ["RED_7", "BLUE_7", "BAR", "DOUBLE_BAR", "TRIPLE_BAR", "WILD_2X", "BONUS"] as const;

export type SizzlingSymbol = (typeof SYMBOLS)[number];

/** Purely an internal normalization constant — every payout in the paytable is expressed as a
 * multiple of this reference bet (see winCalc.ts), not a real player-facing "cost per line".
 * The player instead picks a BET_LEVEL directly (0.10-30, matching every other game's
 * BET_LEVELS convention) as their *total* bet; the actual scale factor fed into the win-calc
 * functions is (selected level / LINE_COST) — see api.ts's spinRequest. Renaming or changing
 * this value alone would silently rescale every payout, so it stays fixed at the value the
 * whole paytable was tuned for. */
export const LINE_COST = 30;

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/**
 * The 27 fixed payline patterns — one row index (0/1/2) per reel — read directly off the
 * reference 27-line chart (a 3x3-grid classic layout), not generated. Line 20 ([TOP, MID,
 * BOT]) is identical to line 4 in that same reference chart — kept verbatim rather than
 * silently deduplicated, both still evaluate/pay independently.
 */
export const PAYLINES: readonly [number, number, number][] = [
  [1, 1, 1], // 1
  [0, 0, 0], // 2
  [2, 2, 2], // 3
  [0, 1, 2], // 4
  [2, 1, 0], // 5
  [1, 0, 1], // 6
  [1, 2, 1], // 7
  [2, 1, 2], // 8
  [0, 1, 0], // 9
  [0, 1, 1], // 10
  [2, 1, 1], // 11
  [1, 0, 0], // 12
  [1, 2, 2], // 13
  [0, 0, 1], // 14
  [2, 2, 1], // 15
  [1, 1, 0], // 16
  [1, 1, 2], // 17
  [0, 2, 0], // 18
  [2, 0, 2], // 19
  [0, 1, 2], // 20 (duplicate of line 4, per the reference chart)
  [2, 2, 0], // 21
  [0, 2, 2], // 22
  [2, 0, 0], // 23
  [1, 0, 2], // 24
  [1, 2, 0], // 25
  [0, 2, 1], // 26
  [2, 0, 1], // 27
];

/** 3-matching-symbol base payouts (as a multiple of the *line* bet, i.e. before the bet level's
 * own multiplier is applied) — admin-editable defaults, see the Sizzling RTP admin tab. Spec
 * only defines a "3 matching" number for each symbol (no separate 4/5-match figure), so a
 * matched run of 4 or 5 pays the same as a run of exactly 3. */
export const DEFAULT_PAYTABLE: Record<Exclude<SizzlingSymbol, "WILD_2X">, number> = {
  RED_7: 14.1946,
  BLUE_7: 5.6779,
  TRIPLE_BAR: 2.8389,
  DOUBLE_BAR: 1.7034,
  BAR: 1.4195,
  BONUS: 3.4067,
};

export const WILD_SYMBOL: SizzlingSymbol = "WILD_2X";

export const BONUS_SYMBOL: SizzlingSymbol = "BONUS";

/** Wild substitutes for every normal paying symbol, never for BONUS. */
export const WILD_SUBSTITUTES_FOR: SizzlingSymbol[] = ["RED_7", "BLUE_7", "BAR", "DOUBLE_BAR", "TRIPLE_BAR"];

/** The 3 BAR-family symbols — a payline showing any mix of these (not necessarily identical,
 * Wild substitutes in same as everywhere else) still wins, just at the flat ANY_BAR_PAYOUT
 * rate rather than one of the 3 higher exact-match payouts above. */
export const BAR_FAMILY: SizzlingSymbol[] = ["BAR", "DOUBLE_BAR", "TRIPLE_BAR"];

/** Flat payout for a payline showing a mixed (non-identical) combination of BAR_FAMILY symbols
 * (see BAR_FAMILY) — always lower than any of the 3 exact-match BAR payouts, so an
 * all-identical BAR line still pays its own higher rate (evaluatePayline takes the max). */
export const ANY_BAR_PAYOUT = 5;

/** The 2 Seven symbols — a payline showing any mix of these (Wild substitutes in) pays the
 * Any 3 Sevens rate, the Sevens' counterpart to ANY_BAR_PAYOUT. Default only; admin-editable. */
export const SEVEN_FAMILY: SizzlingSymbol[] = ["RED_7", "BLUE_7"];

export const ANY_SEVEN_PAYOUT = 0;

/** wildMultiplier = WILD_MULTIPLIER_BASE ^ numberOfWilds (0 wilds = x1, 1 = x2, 2 = x4, 3 = x8),
 * applied when a Wild substitutes into an otherwise-normal winning line. */
export const WILD_MULTIPLIER_BASE = 2;

/** Pure-Wild-only payouts (a Wild run from reel 1 that never resolves into a real symbol) — a
 * flat, standalone payout, NOT multiplied again by WILD_MULTIPLIER_BASE. Keyed by consecutive
 * leading-Wild count; a run longer than the highest defined key (3) still uses that key's
 * payout. Only the 3-Wild figure is admin-editable (see the RTP admin tab); 1/2-Wild stay
 * fixed consolation amounts, not worth their own admin rows. */
// Whole-number x of the bet (house rule, see shared/rtpRules.ts): 1 and 2 leading Wilds pay 1x
// (30 line units); the 3-Wild default is the admin-editable WILD_2X row.
export const PURE_WILD_PAYOUT: Record<1 | 2 | 3, number> = { 1: 30, 2: 30, 3: 120 };

export const BONUS_TRIGGER_COUNT = 3;

export interface FreeGamesAward {
  freeSpins: number;
  /** Multiplier pool this bonus round draws from — a fresh multiplier is picked from this pool
   * independently for every free spin played (see winCalc.ts's pickFreeSpinMultiplier). */
  multiplierPool: number[];
}

/** The 4 direct award tiers a Bonus trigger can land on, each carrying its own free-spin count
 * and multiplier pool. Selection weights are relative (don't need to sum to 100) — see
 * winCalc.ts's pickFreeGamesAward. */
export const FREE_GAMES_AWARDS: Array<FreeGamesAward & { selectionWeight: number }> = [
  { freeSpins: 5, multiplierPool: [30, 15, 8], selectionWeight: 30 },
  { freeSpins: 8, multiplierPool: [10, 8, 5], selectionWeight: 28 },
  { freeSpins: 10, multiplierPool: [8, 5, 3], selectionWeight: 24 },
  { freeSpins: 15, multiplierPool: [5, 3, 2], selectionWeight: 18 },
];

/** Mystery Pick — an alternative to landing directly on one of the 4 awards above: picks a
 * free-spin count uniformly from MYSTERY_SPIN_COUNTS and hands the whole 7-value multiplier
 * pool to the round (not the narrower 3-value pool the matching direct award would use). */
export const MYSTERY_SPIN_COUNTS = [5, 8, 10, 15];

export const MYSTERY_MULTIPLIER_POOL = [2, 3, 5, 8, 10, 15, 30];

/** Chance a Bonus trigger resolves as a Mystery Pick instead of a direct award (relative to the
 * FREE_GAMES_AWARDS selectionWeights above — see winCalc.ts's pickFreeGamesAward). */
export const MYSTERY_PICK_SELECTION_WEIGHT = 20;

/** grid[reelIndex][rowIndex] — row 0 = TOP, 1 = MIDDLE, 2 = BOTTOM. `null` = an empty (blank)
 * slot: every reel lands showing either 1 symbol on the MIDDLE row or 2 on TOP+BOTTOM (see
 * pixi/Reel.ts's alternating symbol/blank strip), so a blank never matches anything — any
 * payline crossing one simply can't pay. */
export type Cell = SizzlingSymbol | null;

export type Grid = Cell[][];

/** 3-matching pays per symbol, plus the two mixed-family pays (any 3 BARs / any 3 Sevens). */
export type Paytable = Record<Exclude<SizzlingSymbol, "WILD_2X">, number> & { ANY_BAR: number; ANY_SEVEN: number };

export interface LineWin {
  lineNumber: number;
  symbol: SizzlingSymbol;
  matchCount: number;
  basePayout: number;
  wildCount: number;
  wildMultiplier: number;
  betMultiplier: number;
  finalWin: number;
  positions: [number, number][]; // [reelIndex, rowIndex] for every winning cell on this line
  isPureWild: boolean;
  /** Set when this line paid a mixed-family rate (any 3 BARs / any 3 Sevens) rather than 3 matching. */
  mixed?: "ANY_BAR" | "ANY_SEVEN";
}

export interface SpinEvaluation {
  lineWins: LineWin[];
  scatterCount: number;
  scatterWin: number;
  totalLineWin: number;
  totalWinBeforeFreeMultiplier: number;
  freeGameMultiplier: number;
  finalWin: number;
  winningPositions: [number, number][];
  triggeredFreeGames: boolean;
}

type PayingSymbol = Exclude<SizzlingSymbol, "WILD_2X">;

const WILD_SUB_SET = new Set<SizzlingSymbol>(WILD_SUBSTITUTES_FOR);

function isPayingSymbol(s: Cell): s is PayingSymbol {
  return s !== null && s !== BONUS_SYMBOL && WILD_SUB_SET.has(s);
}

/** BAR_FAMILY plus Wild (Wild substitutes into the ANY_BAR mix same as it does everywhere
 * else) — a line where every symbol is in this set counts for ANY_BAR_PAYOUT (see
 * evaluatePayline's candidateC), whether or not the 3 BAR symbols actually match each other. */
const ANY_BAR_SET = new Set<Cell>([...BAR_FAMILY, WILD_SYMBOL]);

/** Same idea for the Sevens: every symbol on the line is a Red 7, Blue 7 or Wild. */
const ANY_SEVEN_SET = new Set<Cell>([...SEVEN_FAMILY, WILD_SYMBOL]);

/** Reads the 3 symbols a payline passes through, one per reel. */
function symbolsOnLine(grid: Grid, line: readonly [number, number, number]): Cell[] {
  return line.map((row, reel) => grid[reel][row]);
}

/**
 * Evaluates a single payline. Computes two independent candidate wins and pays the higher
 * (never both — "only the highest applicable win on a payline is paid"):
 *   A) a real symbol's run (Wild substitutes in, worth wildMultiplier = 2^wildCount)
 *   B) a "pure Wild" run — 1, 2, or 3+ leading Wilds that don't resolve into a real symbol's
 *      3+ match, paid via PURE_WILD_PAYOUT and NOT multiplied again.
 * Candidate B is what makes a lone Wild on reel 1 a small guaranteed win instead of "no win"
 * (a single Wild alone never reaches the normal 3-match minimum). It also naturally wins out
 * over candidate A once 3 leading Wilds are in play, since PURE_WILD_PAYOUT[3] exceeds the
 * best possible substituted win — matching the spec's own example ("3 WILDS = 2500, NOT
 * 2500x8").
 */
export type PureWildPayout = Record<1 | 2 | 3, number>;

export function evaluatePayline(
  grid: Grid,
  line: readonly [number, number, number],
  lineNumber: number,
  paytable: Paytable,
  betMultiplier: number,
  pureWildPayout: PureWildPayout = PURE_WILD_PAYOUT
): LineWin | null {
  const symbols = symbolsOnLine(grid, line);

  let leadingWilds = 0;
  while (leadingWilds < symbols.length && symbols[leadingWilds] === WILD_SYMBOL) leadingWilds++;

  // Candidate A: the first non-Wild symbol (if any) determines the line's winning symbol.
  let candidateA: LineWin | null = null;
  if (leadingWilds < symbols.length) {
    const winningSymbol = symbols[leadingWilds];
    if (isPayingSymbol(winningSymbol)) {
      let matchCount = 0;
      let wildCount = 0;
      for (let i = 0; i < symbols.length; i++) {
        const s = symbols[i];
        if (s === WILD_SYMBOL) {
          matchCount++;
          wildCount++;
        } else if (s === winningSymbol) {
          matchCount++;
        } else {
          break;
        }
      }
      if (matchCount >= 3) {
        const basePayout = paytable[winningSymbol];
        const wildMultiplier = Math.pow(WILD_MULTIPLIER_BASE, wildCount);
        const finalWin = basePayout * wildMultiplier * betMultiplier;
        const positions: [number, number][] = [];
        for (let i = 0; i < matchCount; i++) positions.push([i, line[i]]);
        candidateA = {
          lineNumber,
          symbol: winningSymbol,
          matchCount,
          basePayout,
          wildCount,
          wildMultiplier,
          betMultiplier,
          finalWin,
          positions,
          isPureWild: false,
        };
      }
    }
  }

  // Candidate B: leadingWilds >= 1 leading Wilds treated as their own combo.
  let candidateB: LineWin | null = null;
  if (leadingWilds >= 1) {
    const cappedCount = Math.min(leadingWilds, 3) as 1 | 2 | 3;
    const basePayout = pureWildPayout[cappedCount];
    const positions: [number, number][] = [];
    for (let i = 0; i < leadingWilds; i++) positions.push([i, line[i]]);
    candidateB = {
      lineNumber,
      symbol: WILD_SYMBOL,
      matchCount: leadingWilds,
      basePayout,
      wildCount: leadingWilds,
      wildMultiplier: 1,
      betMultiplier,
      finalWin: basePayout * betMultiplier,
      positions,
      isPureWild: true,
    };
  }

  // Candidate C: every symbol on the line is some mix of the 3 BAR symbols (not necessarily
  // identical — an all-identical BAR line already wins more via candidate A above, since
  // ANY_BAR_PAYOUT is always lower than any single BAR symbol's own exact-match payout, so max()
  // below picks candidate A automatically in that case). No Wild-count multiplier — this is a
  // flat rate, same as a pure-Wild run.
  const mixedFamily = (family: Set<Cell>, pay: number, mixed: "ANY_BAR" | "ANY_SEVEN"): LineWin | null => {
    if (pay <= 0 || !symbols.every((s) => family.has(s))) return null;
    const positions: [number, number][] = line.map((row, reel) => [reel, row]);
    return {
      lineNumber,
      symbol: symbols[0] as SizzlingSymbol,
      matchCount: 3,
      basePayout: pay,
      wildCount: symbols.filter((s) => s === WILD_SYMBOL).length,
      wildMultiplier: 1,
      betMultiplier,
      finalWin: pay * betMultiplier,
      positions,
      isPureWild: false,
      mixed,
    };
  };
  const candidateC = mixedFamily(ANY_BAR_SET, paytable.ANY_BAR ?? ANY_BAR_PAYOUT, "ANY_BAR");
  // Candidate D: the Sevens' counterpart — any mix of Red 7 / Blue 7 (Wild substitutes in).
  const candidateD = mixedFamily(ANY_SEVEN_SET, paytable.ANY_SEVEN ?? ANY_SEVEN_PAYOUT, "ANY_SEVEN");

  const candidates = [candidateA, candidateB, candidateC, candidateD].filter((c): c is LineWin => c !== null);
  if (candidates.length === 0) return null;
  return candidates.reduce((best, c) => (c.finalWin > best.finalWin ? c : best));
}

export function evaluateAllPaylines(
  grid: Grid,
  paytable: Paytable,
  betMultiplier: number,
  pureWildPayout: PureWildPayout = PURE_WILD_PAYOUT
): LineWin[] {
  return PAYLINES.map((line, i) => evaluatePayline(grid, line, i + 1, paytable, betMultiplier, pureWildPayout)).filter(
    (w): w is LineWin => w !== null
  );
}

/** BONUS can land anywhere on the 3x3 grid, doesn't need a payline, and Wild never substitutes
 * for it. 3+ anywhere both pays the scatter amount and (see triggerFreeGames) awards Free
 * Games. Spec only defines a "3 BONUS" figure, so 4 or 5 anywhere still pays that same amount
 * — same "no invented higher payout" rule as line wins. */
export function calculateScatterWin(
  grid: Grid,
  paytable: Paytable,
  betMultiplier: number
): { scatterCount: number; scatterWin: number } {
  let scatterCount = 0;
  for (const reel of grid) for (const s of reel) if (s === BONUS_SYMBOL) scatterCount++;

  if (scatterCount < BONUS_TRIGGER_COUNT) return { scatterCount, scatterWin: 0 };
  return { scatterCount, scatterWin: paytable.BONUS * betMultiplier };
}

/**
 * Assembles line + scatter wins for one spin. `freeGameMultiplier` is 1 for a normal spin;
 * pass the multiplier already drawn for the current free spin (see calculateFreeSpinWin) to
 * apply it to everything this spin won, per the spec's freeSpinWin formula.
 */
export function calculateSpinWin(
  grid: Grid,
  paytable: Paytable,
  betMultiplier: number,
  freeGameMultiplier = 1,
  pureWildPayout: PureWildPayout = PURE_WILD_PAYOUT
): SpinEvaluation {
  const lineWins = evaluateAllPaylines(grid, paytable, betMultiplier, pureWildPayout);
  const { scatterCount, scatterWin } = calculateScatterWin(grid, paytable, betMultiplier);
  const totalLineWin = lineWins.reduce((sum, w) => sum + w.finalWin, 0);
  const totalWinBeforeFreeMultiplier = totalLineWin + scatterWin;
  const finalWin = totalWinBeforeFreeMultiplier * freeGameMultiplier;

  const winningPositions: [number, number][] = [];
  for (const w of lineWins) winningPositions.push(...w.positions);

  return {
    lineWins,
    scatterCount,
    scatterWin,
    totalLineWin,
    totalWinBeforeFreeMultiplier,
    freeGameMultiplier,
    finalWin,
    winningPositions,
    triggeredFreeGames: scatterCount >= BONUS_TRIGGER_COUNT,
  };
}

/** Picks a single value from `pool`, weighted by `weights` (same length, need not sum to any
 * particular total) — the shared weighted-choice primitive every random pick in this module
 * uses, so RTP simulation and live play always draw from identical distributions. */
function weightedPick<T>(pool: T[], weights: number[], rng: () => number): T {
  const total = weights.reduce((a, b) => a + b, 0);
  let roll = rng() * total;
  for (let i = 0; i < pool.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

export interface FreeGamesTrigger {
  freeSpins: number;
  multiplierPool: number[];
  isMystery: boolean;
}

/**
 * Resolves a Bonus trigger (initial or retrigger) into an award: either landing directly on
 * one of the 4 fixed awards, or a Mystery Pick (picks its spin count uniformly from
 * MYSTERY_SPIN_COUNTS and hands the round the full 7-value multiplier pool instead of the
 * narrower 3-value pool a direct award would use).
 */
export function triggerFreeGames(rng: () => number = secureRandom): FreeGamesTrigger {
  const options: Array<FreeGamesAward & { selectionWeight: number; isMystery: boolean }> = [
    ...FREE_GAMES_AWARDS.map((a) => ({ ...a, isMystery: false })),
    { freeSpins: 0, multiplierPool: [], selectionWeight: MYSTERY_PICK_SELECTION_WEIGHT, isMystery: true },
  ];
  const picked = weightedPick(
    options,
    options.map((o) => o.selectionWeight),
    rng
  );

  if (!picked.isMystery) {
    return { freeSpins: picked.freeSpins, multiplierPool: picked.multiplierPool, isMystery: false };
  }

  const freeSpins = MYSTERY_SPIN_COUNTS[Math.floor(rng() * MYSTERY_SPIN_COUNTS.length)];
  return { freeSpins, multiplierPool: MYSTERY_MULTIPLIER_POOL, isMystery: true };
}

/** Draws this free spin's multiplier — fresh every spin, from the active round's pool
 * (see FreeGamesTrigger.multiplierPool). Uniform among the pool's own values. */
export function pickFreeSpinMultiplier(multiplierPool: number[], rng: () => number = secureRandom): number {
  if (multiplierPool.length === 0) return 1;
  return multiplierPool[Math.floor(rng() * multiplierPool.length)];
}

export interface SizzlingTierRow {
  key: SizzlingSymbol;
  frequencyPercent: number;
  payoutMultiplier: number;
}

export interface SizzlingRtpConfig {
  targetRtpPercent: number;
  tiers: SizzlingTierRow[];
  /** Pays (line units, like the tiers') for a payline showing any mix of the 3 BARs / of the 2
   * Sevens. Optional so configs saved before these existed still load (they get the defaults). */
  mixedPays?: { anyBar: number; anySeven: number };
  /** Target share (%) of paid spins that lose. Above the natural loss rate, that share is reached
   * by turning would-be wins into losses at the reel stop (see getForcedLossChance). Omitted or
   * at/below the natural rate = the reels play naturally. */
  lossPercent?: number;
  /** Natural loss rate (%) of these weights/pays without any forcing — measured by the admin's
   * simulation and saved with the config, since the forcing chance is derived from it. */
  naturalLossPercent?: number;
  /** Free Games round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
}

/** Chance that a paid spin is forced to lose so the total loss rate hits `lossPercent`:
 * natural + (1 - natural) x chance = target. 0 when no target is set or it's at/below natural. */
export function getForcedLossChance(config: SizzlingRtpConfig): number {
  const target = (config.lossPercent ?? 0) / 100;
  const natural = (config.naturalLossPercent ?? 100) / 100;
  if (target <= natural || natural >= 1) return 0;
  return Math.min(1, (target - natural) / (1 - natural));
}

export function getMixedPays(config: SizzlingRtpConfig): { anyBar: number; anySeven: number } {
  return config.mixedPays ?? { anyBar: ANY_BAR_PAYOUT, anySeven: ANY_SEVEN_PAYOUT };
}

/** Default weights/payouts — 85% RTP: Loss ~79.1% of paid spins. Used both as the fallback when nothing's saved yet and by the admin page's
 * "Reset to default" action. */
export function getSizzlingDefaultConfig(): SizzlingRtpConfig {
  return {
    targetRtpPercent: DEFAULT_SLOT_TARGET_RTP_PERCENT,
    // Pays are stored in line units (each winning line pays pay x bet / LINE_COST, LINE_COST = 30),
    // i.e. x bet x 30: Bar 2x, Double Bar 2x, Triple Bar 3x, Blue 7 3x, Red 7 10x, Bonus 6x,
    // 3-Wild 4x. Pays are kept small so ~22% of spins can win at 90% RTP.
    tiers: [
      { key: "BAR", frequencyPercent: 29.38, payoutMultiplier: 60 },
      { key: "DOUBLE_BAR", frequencyPercent: 21.71, payoutMultiplier: 60 },
      { key: "TRIPLE_BAR", frequencyPercent: 13.81, payoutMultiplier: 90 },
      { key: "BLUE_7", frequencyPercent: 20.29, payoutMultiplier: 90 },
      { key: "RED_7", frequencyPercent: 12.74, payoutMultiplier: 300 },
      { key: "BONUS", frequencyPercent: 2.05, payoutMultiplier: 180 },
      { key: "WILD_2X", frequencyPercent: 0.02, payoutMultiplier: 120 },
    ],
    // Any 3 Bars 2x, Any 3 Sevens 1x.
    mixedPays: { anyBar: 60, anySeven: 30 },
    // 79.07% of paid spins lose → 85% RTP (natural RTP of these weights/pays ≈ 211.3% with the
    // random 4x-10x Free Games minimum, measured by computeSizzlingStats over 8M rounds; 84.92% on a
    // fresh 3M check). The natural loss rate (~47.98%) is saved so the forcing chance is known
    // before the admin page has measured anything.
    lossPercent: 79.07,
    naturalLossPercent: 47.98,
  };
}

function isValidTierRow(row: unknown): row is SizzlingTierRow {
  if (!row || typeof row !== "object") return false;
  const r = row as Record<string, unknown>;
  return typeof r.key === "string" && typeof r.frequencyPercent === "number" && typeof r.payoutMultiplier === "number";
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getSizzlingRtpConfig(saved: unknown): SizzlingRtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getSizzlingDefaultConfig();
    const parsed = JSON.parse(raw) as Partial<SizzlingRtpConfig>;
    if (
      typeof parsed.targetRtpPercent !== "number" ||
      !Array.isArray(parsed.tiers) ||
      parsed.tiers.length === 0 ||
      !parsed.tiers.every(isValidTierRow)
    ) {
      return getSizzlingDefaultConfig();
    }
    return applyHouseRules({
      targetRtpPercent: parsed.targetRtpPercent,
      tiers: parsed.tiers,
      mixedPays: parsed.mixedPays,
      lossPercent: parsed.lossPercent,
      naturalLossPercent: parsed.naturalLossPercent,
      freeSpinMinRange: parsed.freeSpinMinRange,
    });
  } catch {
    return getSizzlingDefaultConfig();
  }
}

/** House rules (see shared/rtpRules.ts): every pay a whole-number x of the bet (pays are stored
 * in line units — LINE_COST per 1x) and a target of 50-92%. This game's RTP can only be
 * measured by simulation (too slow to re-fit on every load), so a saved config that breaks these
 * rules is replaced by the default — which already follows them — until the admin re-tunes it
 * (Solve on the RTP page) and saves again. */
function applyHouseRules(config: SizzlingRtpConfig): SizzlingRtpConfig {
  const wholeUnits = (units: number) => wholeXInUnits(units, LINE_COST);
  const mixed = getMixedPays(config);
  const compliant =
    isTargetRtpInBand(config.targetRtpPercent) &&
    config.tiers.every((t) => wholeUnits(t.payoutMultiplier) === t.payoutMultiplier) &&
    wholeUnits(mixed.anyBar) === mixed.anyBar &&
    wholeUnits(mixed.anySeven) === mixed.anySeven;
  return compliant ? config : getSizzlingDefaultConfig();
}

/** Admin-configured 3-match payouts (from each symbol's own tier row), falling back to the
 * built-in defaults for any row left unset. WILD_2X's row holds the 3-Wild pure payout only
 * (see pureWildPayoutFrom below) — it has no "3 matching WILD_2X" entry in Paytable itself. */
export function paytableFrom(config: SizzlingRtpConfig): Paytable {
  const { anyBar, anySeven } = getMixedPays(config);
  const paytable: Paytable = { ...DEFAULT_PAYTABLE, ANY_BAR: anyBar, ANY_SEVEN: anySeven };
  for (const tier of config.tiers) {
    if (tier.key === WILD_SYMBOL) continue;
    if (tier.key in paytable) (paytable as Record<string, number>)[tier.key] = tier.payoutMultiplier;
  }
  return paytable;
}

/** The admin-editable 3-Wild pure payout, falling back to the spec default. 1/2-Wild stay
 * fixed (not worth their own admin rows) — see config.ts's PURE_WILD_PAYOUT comment. */
export function pureWildPayoutFrom(tiers: SizzlingTierRow[]): PureWildPayout {
  const wildRow = tiers.find((t) => t.key === WILD_SYMBOL);
  return { 1: PURE_WILD_PAYOUT[1], 2: PURE_WILD_PAYOUT[2], 3: wildRow?.payoutMultiplier ?? PURE_WILD_PAYOUT[3] };
}

/** Fresh landings tried for a short round's last spin. */
const GUARANTEE_ATTEMPTS = 400;

/** `natural` if it already covers `need` (or retriggers); otherwise the lowest-paying of up to
 * GUARANTEE_ATTEMPTS fresh draws that covers it — preferring one that doesn't win with `avoidKey`
 * (the previous spin's look, so the covering win never repeats it) — or the best draw seen if none
 * covers. */
export function pickCoveringGrid(
  natural: Grid,
  draw: () => Grid,
  winOf: (grid: Grid) => { win: number; triggers: boolean },
  need: number,
  keyOf?: (grid: Grid) => string | null,
  avoidKey?: string | null
): Grid {
  const own = winOf(natural);
  if (own.triggers || own.win >= need - 1e-9) return natural;
  let cover: { grid: Grid; win: number } | null = null;
  let fresh: { grid: Grid; win: number } | null = null;
  let best = { grid: natural, win: own.win };
  for (let i = 0; i < GUARANTEE_ATTEMPTS; i++) {
    const grid = draw();
    const r = winOf(grid);
    if (r.triggers) continue;
    if (r.win >= need - 1e-9) {
      if (!cover || r.win < cover.win) cover = { grid, win: r.win };
      if (keyOf && avoidKey && keyOf(grid) !== avoidKey && (!fresh || r.win < fresh.win)) fresh = { grid, win: r.win };
    } else if (r.win > best.win) {
      best = { grid, win: r.win };
    }
  }
  return (fresh ?? cover ?? best).grid;
}

/** What a free spin is seen to win with: its biggest line's symbol (or ANY_BAR / ANY_SEVEN for a
 * mixed line); null if it has no line win. */
export function makeFreeSpinKeyOf(config: SizzlingRtpConfig): (grid: Grid) => string | null {
  const paytable = paytableFrom(config);
  const pureWildPayout = pureWildPayoutFrom(config.tiers);
  return (grid) => {
    const e = calculateSpinWin(grid, paytable, 1, 1, pureWildPayout);
    let best: (typeof e.lineWins)[number] | null = null;
    for (const w of e.lineWins) if (!best || w.finalWin > best.finalWin) best = w;
    return best ? best.mixed ?? best.symbol : null;
  };
}

/** No look may win 3 free spins in a row: when the last two spins (`lastTwo`) both won with the
 * same look and `grid` would too, a fresh landing with a different look is used instead. */
export function avoidStreak(grid: Grid, draw: () => Grid, keyOf: (grid: Grid) => string | null, lastTwo: (string | null)[]): Grid {
  const [a, b] = lastTwo.slice(-2);
  if (lastTwo.length < 2 || a === null || a !== b || keyOf(grid) !== a) return grid;
  for (let i = 0; i < 40; i++) {
    const next = draw();
    if (keyOf(next) !== a) return next;
  }
  return grid;
}

/** The round's floor, in money — a random amount from the config's minimum range (default
 * 4x-10x) of the bet, drawn once per round. */
export function drawFreeGamesFloor(
  betLevel: number,
  rng: () => number = secureRandom,
  range?: MinRange
): number {
  return rollBonusRoundMinimum(rng, minimumWeights(range)) * betLevel;
}

/** Whether this starting spin lands the covering board, given `startingSpinsLeft` (this one
 * included) — 1 in that many, so the covering win's position is random; always on the last. */
export function shouldForceCoverNow(startingSpinsLeft: number, rng: () => number = secureRandom): boolean {
  return startingSpinsLeft <= 1 || rng() < 1 / startingSpinsLeft;
}

export function drawGrid(tiers: SizzlingTierRow[], totalWeight: number, rng: () => number): Grid {
  const pick = (): SizzlingSymbol => {
    let roll = rng() * totalWeight;
    for (const t of tiers) {
      roll -= t.frequencyPercent;
      if (roll < 0) return t.key;
    }
    return tiers[tiers.length - 1].key;
  };
  const grid: Grid = [];
  for (let reel = 0; reel < 3; reel++) grid.push(rng() < 0.5 ? [null, pick(), null] : [pick(), null, pick()]);
  return grid;
}

/** A board with exactly BONUS_TRIGGER_COUNT BONUS symbols: the usual reels, with BONUS on that many of the
 * cells they show. For the extra bonus rounds (shared/holdDraw.ts MoreBonus); server only. */
export function drawTriggerGrid(tiers: SizzlingTierRow[], rng: () => number): Grid {
  const others = tiers.filter((t) => t.key !== BONUS_SYMBOL);
  const grid = drawGrid(others, others.reduce((sum, t) => sum + t.frequencyPercent, 0), rng);
  const cells = grid.flatMap((reel, r) => reel.flatMap((s, row) => (s === null ? [] : [[r, row]])));
  for (let i = 0; i < BONUS_TRIGGER_COUNT; i++) {
    const [[r, row]] = cells.splice(Math.floor(rng() * cells.length), 1);
    grid[r][row] = BONUS_SYMBOL;
  }
  return grid;
}
