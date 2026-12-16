/**
 * Pancncks Gold: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/PancncksGold/): change both together.
 */
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, isTargetRtpInBand } from "../shared/rtpRules";

export type PremiumSymbol = "BEER" | "HAT" | "HORSESHOE" | "PIPE";

export type CardSymbol = "TEN" | "J" | "Q" | "K" | "A";

export type MultiplierSymbol = "X2" | "X3" | "X4" | "X5";

/** What a reel can land on — WILD is shown landing, then turns into a multiplier. */
export type ReelSymbol = PremiumSymbol | CardSymbol | "WILD";

/** Every symbol with art. */
export type PGSymbol = ReelSymbol | MultiplierSymbol;

/** A paytable row: a premium symbol, or any mix of cards. */
export type PayKey = PremiumSymbol | "CARDS";

/** A row of the symbol weight table. */
export type TierKey = PremiumSymbol | CardSymbol | "WILD";

/** grid[reel][row] — row 0 = TOP, 1 = MIDDLE, 2 = BOTTOM. */
export type Grid = PGSymbol[][];

export const REEL_COUNT = 5;

export const ROW_COUNT = 3;

export const LINE_COUNT = 30;

export const PREMIUM_SYMBOLS: PremiumSymbol[] = ["BEER", "HAT", "HORSESHOE", "PIPE"];

export const CARD_SYMBOLS: CardSymbol[] = ["A", "K", "Q", "J", "TEN"];

export const MULTIPLIER_SYMBOLS: MultiplierSymbol[] = ["X2", "X3", "X4", "X5"];

export const MULTIPLIER_VALUE: Record<MultiplierSymbol, number> = { X2: 2, X3: 3, X4: 4, X5: 5 };

/** Paytable rows in display order. */
export const PAY_KEYS: PayKey[] = ["BEER", "HAT", "HORSESHOE", "PIPE", "CARDS"];

/** Weight table rows in display order. */
export const TIER_KEYS: TierKey[] = [...PREMIUM_SYMBOLS, ...CARD_SYMBOLS, "WILD"];

/** 0-indexed reels WILD can land on (reels 2-5), so every line starts on a real symbol. */
export const WILD_REELS = [1, 2, 3, 4];

const isMultiplier = (s: PGSymbol): s is MultiplierSymbol => s === "X2" || s === "X3" || s === "X4" || s === "X5";

const isCard = (s: PGSymbol): s is CardSymbol => (CARD_SYMBOLS as PGSymbol[]).includes(s);

const accepts = (key: PayKey, s: PGSymbol) => isMultiplier(s) || (key === "CARDS" ? isCard(s) : s === key);

/** The 30 fixed paylines (row per reel, 0 = top), index = line number - 1. */
export const PAYLINES: [number, number, number, number, number][] = [
  [1, 1, 1, 1, 1],
  [0, 0, 0, 0, 0],
  [2, 2, 2, 2, 2],
  [0, 1, 2, 1, 0],
  [2, 1, 0, 1, 2],
  [0, 0, 1, 0, 0],
  [2, 2, 1, 2, 2],
  [1, 2, 2, 2, 1],
  [1, 0, 0, 0, 1],
  [0, 1, 1, 1, 0],
  [2, 1, 1, 1, 2],
  [1, 0, 1, 0, 1],
  [1, 2, 1, 2, 1],
  [0, 1, 0, 1, 0],
  [2, 1, 2, 1, 2],
  [1, 1, 0, 1, 1],
  [1, 1, 2, 1, 1],
  [0, 2, 0, 2, 0],
  [2, 0, 2, 0, 2],
  [1, 0, 2, 0, 1],
  [1, 2, 0, 2, 1],
  [0, 0, 2, 0, 0],
  [2, 2, 0, 2, 2],
  [0, 2, 2, 2, 0],
  [2, 0, 0, 0, 2],
  [0, 0, 1, 2, 2],
  [2, 2, 1, 0, 0],
  [1, 0, 1, 2, 1],
  [1, 2, 1, 0, 1],
  [0, 1, 2, 2, 2],
];

export interface PayRow {
  x3: number;
  x4: number;
  x5: number;
}

export interface PancncksGoldRtpConfig {
  targetRtpPercent: number;
  /** Draw weights of the 9 symbols and WILD, summing to 100. On reel 1 the WILD row is left out. */
  tiers: { key: TierKey; frequencyPercent: number }[];
  /** x of the line bet (win = total bet / 30 x pay), whole numbers. */
  payouts: Record<PayKey, PayRow>;
  /** What a landed WILD turns into: 2x / 3x / 4x / 5x and their draw weights. */
  wildMultipliers: { value: 2 | 3 | 4 | 5; weight: number }[];
  /** Share (%) of winning spins turned into a losing board — the RTP knob "Solve for target" moves. */
  forcedLossPercent?: number;
}

/** The pays agreed for the game (x the line bet; ÷ 30 = x the total bet). The lowest (3 cards) pays
 * 1x the total bet; every symbol pays differently. */
const DEFAULT_PAYOUTS: Record<PayKey, PayRow> = {
  BEER: { x3: 75, x4: 210, x5: 750 },
  HAT: { x3: 66, x4: 180, x5: 450 },
  HORSESHOE: { x3: 45, x4: 120, x5: 360 },
  PIPE: { x3: 36, x4: 90, x5: 240 },
  CARDS: { x3: 30, x4: 60, x5: 150 },
};

/** Default table 1 — ~86.8% from the reels alone (1M spins), DEFAULT_FORCED_LOSS brings it to the
 * 85% target with ~42% of spins losing. */
const DEFAULT_TIERS: { key: TierKey; frequencyPercent: number }[] = [
  { key: "BEER", frequencyPercent: 14.26 },
  { key: "HAT", frequencyPercent: 15.94 },
  { key: "HORSESHOE", frequencyPercent: 16.77 },
  { key: "PIPE", frequencyPercent: 20.13 },
  { key: "A", frequencyPercent: 5.4 },
  { key: "K", frequencyPercent: 5.7 },
  { key: "Q", frequencyPercent: 6 },
  { key: "J", frequencyPercent: 6.3 },
  { key: "TEN", frequencyPercent: 6.6 },
  { key: "WILD", frequencyPercent: 2.9 },
];

const DEFAULT_WILD_MULTIPLIERS: PancncksGoldRtpConfig["wildMultipliers"] = [
  { value: 2, weight: 50 },
  { value: 3, weight: 28 },
  { value: 4, weight: 14 },
  { value: 5, weight: 8 },
];

/** With 1x-the-bet minimum pays the reels alone pay ~620%; this brings it to ~75%. */
export const DEFAULT_FORCED_LOSS = 87.9;

export function cloneConfig(c: PancncksGoldRtpConfig): PancncksGoldRtpConfig {
  return {
    targetRtpPercent: c.targetRtpPercent,
    tiers: c.tiers.map((t) => ({ ...t })),
    payouts: Object.fromEntries(PAY_KEYS.map((k) => [k, { ...c.payouts[k] }])) as PancncksGoldRtpConfig["payouts"],
    wildMultipliers: c.wildMultipliers.map((m) => ({ ...m })),
    ...(typeof c.forcedLossPercent === "number" ? { forcedLossPercent: c.forcedLossPercent } : {}),
  };
}

export function defaultConfig(targetRtpPercent: number): PancncksGoldRtpConfig {
  return cloneConfig({
    targetRtpPercent,
    tiers: DEFAULT_TIERS,
    payouts: DEFAULT_PAYOUTS,
    wildMultipliers: DEFAULT_WILD_MULTIPLIERS,
    forcedLossPercent: DEFAULT_FORCED_LOSS,
  });
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

const isWhole = (v: unknown): v is number => isNum(v) && Number.isInteger(v);

export function isValidConfig(value: unknown): value is PancncksGoldRtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<PancncksGoldRtpConfig>;
  if (!isNum(v.targetRtpPercent) || !Array.isArray(v.tiers) || !v.payouts || !Array.isArray(v.wildMultipliers)) return false;
  const tiersOk =
    TIER_KEYS.every((k) => v.tiers!.some((t) => t && t.key === k && isNum(t.frequencyPercent))) &&
    v.tiers.every((t) => t && TIER_KEYS.includes(t.key) && isNum(t.frequencyPercent)) &&
    v.tiers.reduce((sum, t) => sum + t.frequencyPercent, 0) > 0;
  const paysOk = PAY_KEYS.every((k) => {
    const p = v.payouts![k];
    return !!p && isWhole(p.x3) && isWhole(p.x4) && isWhole(p.x5);
  });
  const multOk =
    v.wildMultipliers.length === MULTIPLIER_SYMBOLS.length &&
    v.wildMultipliers.every((m) => m && [2, 3, 4, 5].includes(m.value) && isNum(m.weight)) &&
    v.wildMultipliers.some((m) => m.weight > 0);
  const lossOk = v.forcedLossPercent === undefined || (isNum(v.forcedLossPercent) && v.forcedLossPercent <= 100);
  return tiersOk && paysOk && multOk && lossOk;
}

export interface LineWin {
  lineNumber: number;
  payKey: PayKey;
  count: 3 | 4 | 5;
  /** The line's multiplier: its multiplier symbols added together (1 when there are none). */
  multiplier: number;
  /** x of the line bet (multiplier included). */
  winX: number;
  positions: [number, number][];
}

export interface SpinEvaluation {
  lineWins: LineWin[];
  /** Sum of the line wins, x of the LINE bet (money = totalX x total bet / LINE_COUNT). */
  totalX: number;
}

function evaluatePayline(grid: Grid, line: readonly number[], lineNumber: number, payouts: PancncksGoldRtpConfig["payouts"]): LineWin | null {
  const cells = line.map((row, reel) => grid[reel][row]);
  let best: LineWin | null = null;
  for (const key of PAY_KEYS) {
    let count = 0;
    let multSum = 0;
    while (count < REEL_COUNT && accepts(key, cells[count])) {
      const s = cells[count];
      if (isMultiplier(s)) multSum += MULTIPLIER_VALUE[s];
      count++;
    }
    if (count < 3) continue;
    const base = payouts[key][`x${count as 3 | 4 | 5}`];
    if (!(base > 0)) continue;
    const multiplier = multSum > 0 ? multSum : 1;
    const winX = base * multiplier;
    if (!best || winX > best.winX) {
      best = {
        lineNumber,
        payKey: key,
        count: count as 3 | 4 | 5,
        multiplier,
        winX,
        positions: line.slice(0, count).map((row, reel): [number, number] => [reel, row]),
      };
    }
  }
  return best;
}

export function evaluate(grid: Grid, config: PancncksGoldRtpConfig): SpinEvaluation {
  const lineWins: LineWin[] = [];
  PAYLINES.forEach((line, i) => {
    const w = evaluatePayline(grid, line, i + 1, config.payouts);
    if (w) lineWins.push(w);
  });
  return { lineWins, totalX: lineWins.reduce((s, w) => s + w.winX, 0) };
}

export type Rng = () => number;

type Tier = PancncksGoldRtpConfig["tiers"][number];

function weightedTier(tiers: Tier[], rng: Rng): TierKey {
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = rng() * total;
  for (const tier of tiers) {
    roll -= tier.frequencyPercent;
    if (roll < 0) return tier.key;
  }
  return tiers[tiers.length - 1].key;
}

export function drawMultiplier(config: PancncksGoldRtpConfig, rng: Rng): MultiplierSymbol {
  const total = config.wildMultipliers.reduce((s, m) => s + m.weight, 0);
  let roll = rng() * total;
  for (const m of config.wildMultipliers) {
    roll -= m.weight;
    if (roll < 0) return `X${m.value}` as MultiplierSymbol;
  }
  return `X${config.wildMultipliers[config.wildMultipliers.length - 1].value}` as MultiplierSymbol;
}

function reelTiers(config: PancncksGoldRtpConfig, reel: number): Tier[] {
  return WILD_REELS.includes(reel) ? config.tiers : config.tiers.filter((t) => t.key !== "WILD");
}

/** A spin's screen: `landed` is what the reels stop on (WILDs included), `grid` the same screen with
 * every WILD turned into its multiplier — what pays. */
export interface Board {
  landed: ReelSymbol[][];
  grid: Grid;
}

function boardFrom(landed: ReelSymbol[][], config: PancncksGoldRtpConfig, rng: Rng): Board {
  return { landed, grid: landed.map((reel) => reel.map((s): PGSymbol => (s === "WILD" ? drawMultiplier(config, rng) : s))) };
}

export function drawBoard(config: PancncksGoldRtpConfig, rng: Rng): Board {
  const landed: ReelSymbol[][] = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const tiers = reelTiers(config, reel);
    landed.push(Array.from({ length: ROW_COUNT }, () => weightedTier(tiers, rng)));
  }
  return boardFrom(landed, config, rng);
}

/** The pay "family" of a symbol: cards all count as one (they pay mixed). */
const familyOf = (s: TierKey): string => (isCard(s) ? "CARDS" : s);

/** A losing board drawn from the same weights: reels 1 and 2 never share a pay family (and reel 2
 * has no WILD), so no line can make 3 in a row; reels 3-5 are drawn as normal. */
export function drawLosingBoard(config: PancncksGoldRtpConfig, rng: Rng): Board {
  const noWild = config.tiers.filter((t) => t.key !== "WILD" && t.frequencyPercent > 0);
  const reel1 = Array.from({ length: ROW_COUNT }, () => weightedTier(noWild, rng));
  const taken = new Set(reel1.map(familyOf));
  const open = noWild.filter((t) => !taken.has(familyOf(t.key)));
  const reel2Tiers = open.length > 0 ? open : noWild;
  const landed: ReelSymbol[][] = [reel1, Array.from({ length: ROW_COUNT }, () => weightedTier(reel2Tiers, rng))];
  for (let reel = 2; reel < REEL_COUNT; reel++) {
    const tiers = reelTiers(config, reel);
    landed.push(Array.from({ length: ROW_COUNT }, () => weightedTier(tiers, rng)));
  }
  return boardFrom(landed, config, rng);
}

/** forcedLossPercent: a winning spin is, that share of the time, replaced by a losing board. */
export function withForcedLoss(board: Board, config: PancncksGoldRtpConfig, rng: Rng): Board {
  const pct = config.forcedLossPercent ?? 0;
  if (!(pct > 0)) return board;
  if (evaluate(board.grid, config).lineWins.length === 0) return board;
  if (rng() * 100 >= pct) return board;
  for (let attempt = 0; attempt < 20; attempt++) {
    const next = drawLosingBoard(config, rng);
    if (evaluate(next.grid, config).lineWins.length === 0) return next;
  }
  return board;
}

/** One spin as the game plays it: the board (forced loss applied) and what it pays. */
export function playSpin(config: PancncksGoldRtpConfig, rng: Rng): { board: Board; ev: SpinEvaluation } {
  const board = withForcedLoss(drawBoard(config, rng), config, rng);
  return { board, ev: evaluate(board.grid, config) };
}

export const DEFAULT_PG_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

/** Total bets. Most don't split into whole cents over 30 lines, so a spin's win is worked out from
 * its total pay and rounded to the cent once (see resultOf). */
export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

const cents = (x: number) => Math.round(x * 100) / 100;

export function getPancncksGoldDefaultConfig(): PancncksGoldRtpConfig {
  return defaultConfig(DEFAULT_PG_TARGET_RTP_PERCENT);
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getPancncksGoldRtpConfig(saved: unknown): PancncksGoldRtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getPancncksGoldDefaultConfig();
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidConfig(parsed) || !isTargetRtpInBand(parsed.targetRtpPercent)) return getPancncksGoldDefaultConfig();
    return cloneConfig(parsed);
  } catch {
    return getPancncksGoldDefaultConfig();
  }
}

export interface SpinResponse {
  /** What the reels stop on (WILDs included). */
  landed: ReelSymbol[][];
  /** The same screen with each WILD turned into its multiplier — what pays. */
  grid: Grid;
  lineWins: LineWin[];
  /** Each line's win in money, in lineWins order. */
  lineWinAmounts: number[];
  winAmount: number;
  balance: number;
  /** A Player Reward free spin: the reward it pays (sent with the spin log), else null. */
  rewardId: string | null;
}

/** A spin's result at `bet` (money), the reward's odd cents (if any) on its biggest line. */
/** A spin's result at `bet` (money). The win is the spin's total pay x the line bet, rounded to the
 * cent once (rounding each line would add up the rounding on small bets); the per-line amounts are
 * for display. The reward's odd cents (if any) ride on the biggest line. */
export function resultOf(board: Board, bet: number, lineWins: LineWin[], extraCents = 0): Omit<SpinResponse, "balance" | "rewardId"> {
  const lineBet = bet / LINE_COUNT;
  const totalX = lineWins.reduce((s, w) => s + w.winX, 0);
  const extra = lineWins.length > 0 ? extraCents / 100 : 0;
  const winAmount = cents(totalX * lineBet + extra);
  const lineWinAmounts = lineWins.map((w) => cents(w.winX * lineBet));
  if (extra !== 0) {
    const top = lineWinAmounts.indexOf(Math.max(...lineWinAmounts));
    lineWinAmounts[top] = cents(lineWinAmounts[top] + extra);
  }
  return { landed: board.landed, grid: board.grid, lineWins, lineWinAmounts, winAmount };
}
