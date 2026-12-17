/**
 * Gold Bar 7s: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/GoldBar7s/): change both together.
 */
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, isTargetRtpInBand } from "../shared/rtpRules";

export type GB7Symbol = "GOLD_SEVEN" | "SILVER_SEVEN" | "BAR3" | "BAR2" | "BAR1" | "WILD" | "BRICK" | "BLANK";

export type PaySymbol = "GOLD_SEVEN" | "SILVER_SEVEN" | "BAR3" | "BAR2" | "BAR1";

/** A paytable row: a single symbol, or a mixed "any" combination. */
export type PayKey = PaySymbol | "ANY_SEVEN" | "ANY_BAR";

/** A row of the symbol weight table. */
export type TierKey = PaySymbol | "WILD";

export interface Cell {
  symbol: GB7Symbol;
  /** A Gold Brick's value (x of the bet); 0 for every other symbol. */
  value: number;
}

/** grid[reel][row] — row 0 = TOP, 1 = MIDDLE, 2 = BOTTOM. */
export type Grid = Cell[][];

export const REEL_COUNT = 5;

export const BRICK_TRIGGER_COUNT = 5;

/** Most bricks a screen can hold: 2 per reel. */
export const MAX_BRICKS = REEL_COUNT * 2;

/** Safety cap on one round's length (retriggers keep adding spins). */
const MAX_FREE_SPINS_PER_ROUND = 200;

export const PAY_SYMBOLS: PaySymbol[] = ["GOLD_SEVEN", "SILVER_SEVEN", "BAR3", "BAR2", "BAR1"];

/** Paytable rows in display order. */
export const PAY_KEYS: PayKey[] = ["GOLD_SEVEN", "SILVER_SEVEN", "ANY_SEVEN", "BAR3", "BAR2", "BAR1", "ANY_BAR"];

const SEVENS: GB7Symbol[] = ["GOLD_SEVEN", "SILVER_SEVEN"];

const BARS: GB7Symbol[] = ["BAR3", "BAR2", "BAR1"];

/** Which symbols each paytable row accepts (WILD always counts too). */
const PAY_MATCH: Record<PayKey, GB7Symbol[]> = {
  GOLD_SEVEN: ["GOLD_SEVEN"],
  SILVER_SEVEN: ["SILVER_SEVEN"],
  ANY_SEVEN: SEVENS,
  BAR3: ["BAR3"],
  BAR2: ["BAR2"],
  BAR1: ["BAR1"],
  ANY_BAR: BARS,
};

/** 0-indexed reels WILD can land on (reels 2-5), so every line starts on a real symbol. */
const WILD_REELS = [1, 2, 3, 4];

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

export interface BrickRules {
  /** Each symbol slot's chance (0-100) of being a Gold Brick in the base game. */
  baseChancePercent: number;
  /** The same during free spins. */
  freeChancePercent: number;
  /** Values a brick can carry (x of the bet) and their draw weights. */
  values: { value: number; weight: number }[];
  /** Extra collect draws for 5 / 6 / 7 / 8 / 9 / 10 trigger bricks (index = bricks - 5). */
  collectRounds: number[];
  /** Free spins the bonus starts with. */
  freeSpins: number;
  /** Free spins added by 5+ bricks in one free spin. */
  retriggerSpins: number;
}

export interface GoldBar7sRtpConfig {
  targetRtpPercent: number;
  /** Draw weights of the 5 paying symbols and WILD, summing to 100 (Gold Bricks have their own
   * chance). On reel 1 the WILD row is left out. */
  tiers: { key: TierKey; frequencyPercent: number }[];
  /** x of the whole bet (win = bet x x), whole numbers. */
  payouts: Record<PayKey, PayRow>;
  /** Chance (0-100) a reel stops on its middle row (one symbol) instead of top + bottom. */
  midStopPercent: number;
  brick: BrickRules;
  /** Share (%) of spins whose only win is a line win that are turned into a losing board — the
   * RTP knob "Solve for target" moves. Bricks stay where they landed. Default 0. */
  forcedLossPercent?: number;
}

/** Default table (measured over 3 x 2M spins): ~85% RTP, ~82% of paid spins losing, the Brick
 * Bonus on ~1 in 270 spins paying ~72x the bet on average (~30% of the RTP). On 30 lines one spin
 * often wins several lines at once, so DEFAULT_FORCED_LOSS of the line-win spins lose instead. */
const DEFAULT_PAYOUTS: Record<PayKey, PayRow> = {
  GOLD_SEVEN: { x3: 4, x4: 12, x5: 40 },
  SILVER_SEVEN: { x3: 3, x4: 8, x5: 30 },
  ANY_SEVEN: { x3: 1, x4: 4, x5: 15 },
  BAR3: { x3: 2, x4: 6, x5: 25 },
  BAR2: { x3: 2, x4: 5, x5: 15 },
  BAR1: { x3: 1, x4: 3, x5: 10 },
  ANY_BAR: { x3: 1, x4: 2, x5: 5 },
};

const DEFAULT_TIERS: { key: TierKey; frequencyPercent: number }[] = [
  { key: "GOLD_SEVEN", frequencyPercent: 12 },
  { key: "SILVER_SEVEN", frequencyPercent: 15 },
  { key: "BAR3", frequencyPercent: 18 },
  { key: "BAR2", frequencyPercent: 21 },
  { key: "BAR1", frequencyPercent: 30 },
  { key: "WILD", frequencyPercent: 4 },
];

const DEFAULT_BRICK: BrickRules = {
  baseChancePercent: 22,
  freeChancePercent: 7,
  values: [
    { value: 1, weight: 40 },
    { value: 2, weight: 28 },
    { value: 3, weight: 15 },
    { value: 5, weight: 10 },
    { value: 10, weight: 5 },
    { value: 25, weight: 1.6 },
    { value: 50, weight: 0.4 },
  ],
  collectRounds: [1, 2, 3, 4, 6, 8],
  freeSpins: 8,
  retriggerSpins: 5,
};

export const DEFAULT_MID_STOP_PERCENT = 80;

export const DEFAULT_FORCED_LOSS = 28;

export function cloneConfig(c: GoldBar7sRtpConfig): GoldBar7sRtpConfig {
  return {
    targetRtpPercent: c.targetRtpPercent,
    tiers: c.tiers.map((t) => ({ ...t })),
    payouts: Object.fromEntries(PAY_KEYS.map((k) => [k, { ...c.payouts[k] }])) as GoldBar7sRtpConfig["payouts"],
    midStopPercent: c.midStopPercent,
    brick: {
      ...c.brick,
      values: c.brick.values.map((v) => ({ ...v })),
      collectRounds: [...c.brick.collectRounds],
    },
    ...(typeof c.forcedLossPercent === "number" ? { forcedLossPercent: c.forcedLossPercent } : {}),
  };
}

export function defaultConfig(targetRtpPercent: number): GoldBar7sRtpConfig {
  return cloneConfig({
    targetRtpPercent,
    tiers: DEFAULT_TIERS,
    payouts: DEFAULT_PAYOUTS,
    midStopPercent: DEFAULT_MID_STOP_PERCENT,
    brick: DEFAULT_BRICK,
    forcedLossPercent: DEFAULT_FORCED_LOSS,
  });
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

const isWhole = (v: unknown): v is number => isNum(v) && Number.isInteger(v);

export function isValidConfig(value: unknown): value is GoldBar7sRtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<GoldBar7sRtpConfig>;
  if (!isNum(v.targetRtpPercent) || !Array.isArray(v.tiers) || !v.payouts || !v.brick || !isNum(v.midStopPercent)) return false;
  if (v.midStopPercent > 100) return false;
  const tiersOk =
    PAY_SYMBOLS.every((s) => v.tiers!.some((t) => t && t.key === s && isNum(t.frequencyPercent))) &&
    v.tiers.every((t) => t && (t.key === "WILD" || PAY_SYMBOLS.includes(t.key as PaySymbol)) && isNum(t.frequencyPercent)) &&
    v.tiers.reduce((sum, t) => sum + t.frequencyPercent, 0) > 0;
  const paysOk = PAY_KEYS.every((k) => {
    const p = v.payouts![k];
    return !!p && isWhole(p.x3) && isWhole(p.x4) && isWhole(p.x5);
  });
  const b = v.brick;
  const brickOk =
    isNum(b.baseChancePercent) &&
    b.baseChancePercent < 50 &&
    isNum(b.freeChancePercent) &&
    b.freeChancePercent < 50 &&
    Array.isArray(b.values) &&
    b.values.length > 0 &&
    b.values.every((x) => x && isWhole(x.value) && x.value >= 1 && isNum(x.weight)) &&
    b.values.some((x) => x.weight > 0) &&
    Array.isArray(b.collectRounds) &&
    b.collectRounds.length === MAX_BRICKS - BRICK_TRIGGER_COUNT + 1 &&
    b.collectRounds.every(isWhole) &&
    isWhole(b.freeSpins) &&
    b.freeSpins >= 1 &&
    isWhole(b.retriggerSpins);
  const lossOk = v.forcedLossPercent === undefined || (isNum(v.forcedLossPercent) && v.forcedLossPercent <= 100);
  return tiersOk && paysOk && brickOk && lossOk;
}

export interface LineWin {
  lineNumber: number;
  payKey: PayKey;
  count: 3 | 4 | 5;
  /** True when a WILD is part of the win (pays x2). */
  wild: boolean;
  /** x of the whole bet (WILD doubling included). */
  multiplier: number;
  positions: [number, number][];
}

export interface SpinEvaluation {
  lineWins: LineWin[];
  /** Sum of the line wins, x of the bet. */
  lineWinX: number;
  /** Every Gold Brick on the screen, [reel, row]. */
  brickPositions: [number, number][];
  /** Sum of the bricks' values. */
  brickValueSum: number;
}

function evaluatePayline(grid: Grid, line: readonly number[], lineNumber: number, payouts: GoldBar7sRtpConfig["payouts"]): LineWin | null {
  const cells = line.map((row, reel) => grid[reel][row].symbol);
  if (cells[0] === "BLANK" || cells[0] === "BRICK") return null;
  let best: LineWin | null = null;
  for (const key of PAY_KEYS) {
    const accepts = PAY_MATCH[key];
    let count = 0;
    let wild = false;
    while (count < REEL_COUNT && (accepts.includes(cells[count]) || cells[count] === "WILD")) {
      if (cells[count] === "WILD") wild = true;
      count++;
    }
    if (count < 3) continue;
    const base = payouts[key][`x${count as 3 | 4 | 5}`];
    if (!(base > 0)) continue;
    const multiplier = wild ? base * 2 : base;
    if (!best || multiplier > best.multiplier) {
      best = {
        lineNumber,
        payKey: key,
        count: count as 3 | 4 | 5,
        wild,
        multiplier,
        positions: line.slice(0, count).map((row, reel): [number, number] => [reel, row]),
      };
    }
  }
  return best;
}

export function evaluate(grid: Grid, config: GoldBar7sRtpConfig): SpinEvaluation {
  const lineWins: LineWin[] = [];
  PAYLINES.forEach((line, i) => {
    const w = evaluatePayline(grid, line, i + 1, config.payouts);
    if (w) lineWins.push(w);
  });
  const brickPositions: [number, number][] = [];
  let brickValueSum = 0;
  grid.forEach((reel, r) =>
    reel.forEach((cell, row) => {
      if (cell.symbol === "BRICK") {
        brickPositions.push([r, row]);
        brickValueSum += cell.value;
      }
    })
  );
  return { lineWins, lineWinX: lineWins.reduce((s, w) => s + w.multiplier, 0), brickPositions, brickValueSum };
}

export type Rng = () => number;

function weightedTier(tiers: GoldBar7sRtpConfig["tiers"], rng: Rng): TierKey {
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = rng() * total;
  for (const tier of tiers) {
    roll -= tier.frequencyPercent;
    if (roll < 0) return tier.key;
  }
  return tiers[tiers.length - 1].key;
}

export function drawBrickValue(brick: BrickRules, rng: Rng): number {
  const total = brick.values.reduce((s, v) => s + v.weight, 0);
  let roll = rng() * total;
  for (const v of brick.values) {
    roll -= v.weight;
    if (roll < 0) return v.value;
  }
  return brick.values[brick.values.length - 1].value;
}

function reelTiers(config: GoldBar7sRtpConfig, reel: number): GoldBar7sRtpConfig["tiers"] {
  return WILD_REELS.includes(reel) ? config.tiers : config.tiers.filter((t) => t.key !== "WILD");
}

const BLANK: Cell = { symbol: "BLANK", value: 0 };

/** Rows that hold a symbol on a reel stopped mid / top+bottom. */
export const slotRows = (mid: boolean): number[] => (mid ? [1] : [0, 2]);

function drawSymbol(config: GoldBar7sRtpConfig, reel: number, rng: Rng): Cell {
  return { symbol: weightedTier(reelTiers(config, reel), rng), value: 0 };
}

export function drawGrid(config: GoldBar7sRtpConfig, rng: Rng, freeSpin = false): Grid {
  const brickChance = freeSpin ? config.brick.freeChancePercent : config.brick.baseChancePercent;
  const grid: Grid = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const column: Cell[] = [BLANK, BLANK, BLANK];
    for (const row of slotRows(rng() * 100 < config.midStopPercent)) {
      column[row] = rng() * 100 < brickChance ? { symbol: "BRICK", value: drawBrickValue(config.brick, rng) } : drawSymbol(config, reel, rng);
    }
    grid.push(column);
  }
  return grid;
}

/** forcedLossPercent: a spin whose only win is a line win is, that share of the time, redrawn as a
 * losing board — Gold Bricks and the reels' stop shapes stay as they landed, so the bonus chance
 * (and a bonus round's bricks) never change. */
export function withForcedLoss(grid: Grid, config: GoldBar7sRtpConfig, rng: Rng): Grid {
  const pct = config.forcedLossPercent ?? 0;
  if (!(pct > 0)) return grid;
  const ev = evaluate(grid, config);
  if (ev.lineWins.length === 0) return grid;
  if (rng() * 100 >= pct) return grid;
  for (let attempt = 0; attempt < 40; attempt++) {
    const next: Grid = grid.map((reel, r) =>
      reel.map((cell): Cell => (cell.symbol === "BLANK" || cell.symbol === "BRICK" ? cell : drawSymbol(config, r, rng)))
    );
    if (evaluate(next, config).lineWins.length === 0) return next;
  }
  return grid;
}

export interface FreeSpinPlan {
  grid: Grid;
  /** The Brick Value each brick on this spin pays (x of the bet). */
  brickValue: number;
  lineWinX: number;
  /** bricks x brickValue. */
  brickWinX: number;
  /** What the spin pays (x of the bet): line win + brick win. */
  winX: number;
  /** Free spins this spin added (5+ bricks), 0 if none. */
  addedSpins: number;
  /** Brick Value after this spin (grows on a retrigger). */
  brickValueAfter: number;
}

export interface BonusPlan {
  /** The trigger screen's brick values, in reel/row order. */
  triggerValues: number[];
  /** The extra collect draws. */
  collectDraws: number[];
  /** Brick Value the free spins start with. */
  startValue: number;
  spins: FreeSpinPlan[];
  /** Paid once at the end when no brick landed in the whole round (x of the bet), else 0. */
  consolationX: number;
  /** Total the round pays (x of the bet), the trigger spin's own line win not included. */
  totalX: number;
}

/** Plays a whole Brick Bonus up front from the base spin that started it. */
export function planBonus(config: GoldBar7sRtpConfig, triggerGrid: Grid, rng: Rng): BonusPlan {
  const triggerValues = triggerGrid.flatMap((reel) => reel.filter((c) => c.symbol === "BRICK").map((c) => c.value));
  const index = Math.min(triggerValues.length, MAX_BRICKS) - BRICK_TRIGGER_COUNT;
  const rounds = config.brick.collectRounds[Math.max(0, index)] ?? 0;
  const collectDraws = Array.from({ length: rounds }, () => drawBrickValue(config.brick, rng));
  const startValue = [...triggerValues, ...collectDraws].reduce((s, v) => s + v, 0);

  let value = startValue;
  let remaining = config.brick.freeSpins;
  let total = 0;
  let anyBrick = false;
  const spins: FreeSpinPlan[] = [];
  while (remaining > 0 && spins.length < MAX_FREE_SPINS_PER_ROUND) {
    remaining--;
    const grid = withForcedLoss(drawGrid(config, rng, true), config, rng);
    const ev = evaluate(grid, config);
    const bricks = ev.brickPositions.length;
    if (bricks > 0) anyBrick = true;
    const brickWinX = bricks * value;
    const winX = ev.lineWinX + brickWinX;
    total += winX;
    const addedSpins = bricks >= BRICK_TRIGGER_COUNT ? config.brick.retriggerSpins : 0;
    const brickValueAfter = bricks >= BRICK_TRIGGER_COUNT ? value + ev.brickValueSum : value;
    spins.push({ grid, brickValue: value, lineWinX: ev.lineWinX, brickWinX, winX, addedSpins, brickValueAfter });
    value = brickValueAfter;
    remaining += addedSpins;
  }
  const consolationX = anyBrick ? 0 : startValue;
  total += consolationX;
  return { triggerValues, collectDraws, startValue, spins, consolationX, totalX: total };
}

/** One base spin as the game plays it: the grid (forced loss applied) and its line pay. */
export function baseSpin(config: GoldBar7sRtpConfig, rng: Rng): { grid: Grid; ev: SpinEvaluation; winX: number; triggers: boolean } {
  const grid = withForcedLoss(drawGrid(config, rng), config, rng);
  const ev = evaluate(grid, config);
  return { grid, ev, winX: ev.lineWinX, triggers: ev.brickPositions.length >= BRICK_TRIGGER_COUNT };
}

export const DEFAULT_GB7_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

export function getGoldBar7sDefaultConfig(): GoldBar7sRtpConfig {
  return defaultConfig(DEFAULT_GB7_TARGET_RTP_PERCENT);
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getGoldBar7sRtpConfig(saved: unknown): GoldBar7sRtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getGoldBar7sDefaultConfig();
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidConfig(parsed) || !isTargetRtpInBand(parsed.targetRtpPercent)) return getGoldBar7sDefaultConfig();
    return cloneConfig(parsed);
  } catch {
    return getGoldBar7sDefaultConfig();
  }
}

/** What the Brick Bonus intro shows: the bricks collected and the Brick Value they add up to. */
export interface BonusStart {
  triggerValues: number[];
  collectDraws: number[];
  startValue: number;
  freeSpins: number;
}

export interface FreeSpinInfo {
  /** Brick Value each Gold Brick paid on this spin. */
  brickValue: number;
  /** Money paid by the bricks on this spin. */
  brickWin: number;
  /** Money paid by lines on this spin. */
  lineWin: number;
  /** Free spins this spin added (5+ bricks). */
  addedSpins: number;
  /** Brick Value from the next spin on. */
  brickValueAfter: number;
}

export interface RoundResult {
  /** Total won by the bonus (the trigger spin's own win not included). */
  totalWin: number;
  spinsPlayed: number;
  /** Paid at the end because no brick landed in the whole round (money), else 0. */
  consolation: number;
}

export interface SpinResponse {
  grid: Grid;
  lineWins: LineWin[];
  brickPositions: [number, number][];
  /** This spin's total win (money). On the last free spin it includes the round's consolation. */
  winAmount: number;
  /** Base spin only: the Brick Bonus it starts, else null. */
  bonusStart: BonusStart | null;
  /** Free spin only. */
  freeSpin: FreeSpinInfo | null;
  /** Present only on the free spin that ends the round. */
  roundResult: RoundResult | null;
  /** Free spins still to play after this spin (0 outside a round). */
  freeSpinsRemaining: number;
  balance: number;
  /** A Player Reward round's free spin: the reward it pays (sent with the spin log). */
  rewardId: string | null;
}

/** The grid as plain strings for the spin log: a Gold Brick carries its value ("BRICK:5"). */
export function gridForLog(grid: Grid): string[][] {
  return grid.map((reel) => reel.map((c) => (c.symbol === "BRICK" ? `BRICK:${c.value}` : c.symbol)));
}
