import { secureRandom as rand } from "../../utils/rng";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capLossPercent, capTargetRtp, fitFrequencies, wholeX } from "./rtpRules";
import type { BuiltSpin, PlayEngine } from "./playEngine";

/**
 * Top Dollar and Gems Deluxe: 3 reels, one line, and a DOLLAR on reel 3 that starts a bonus. Their
 * odds and paytables are the ones that used to run in the browser (and that the admin RTP pages still
 * show from frontEnd src/games/<game>/api.ts — change both together).
 */

type Sym = "SEVEN" | "TRIPLE_BAR" | "DOUBLE_BAR" | "SINGLE_BAR" | "DIAMOND" | "DOLLAR";

export interface TierRow {
  key: string;
  frequencyPercent: number;
  payoutMultiplier: number | null;
}
export interface PoolRow {
  key: string;
  frequencyPercent: number;
  payoutMultiplier: number;
}
export interface DollarConfig {
  tierVersion?: number;
  targetRtpPercent: number;
  tiers: TierRow[];
  bonusPool: PoolRow[];
}
export interface DollarOutcome {
  tier: string;
  win: number;
  /** A bonus: each offer as an x of the bet, and the round's doubling. */
  offersX: number[] | null;
  mult: number;
}

/** How many pool values make one offer. */
const DRAW_COUNTS = [
  { count: 1, weight: 40 },
  { count: 2, weight: 40 },
  { count: 3, weight: 20 },
];
export const BASE_BONUS_POOL: PoolRow[] = [
  { key: "dollarPoolFive", frequencyPercent: 40, payoutMultiplier: 5 },
  { key: "dollarPoolTen", frequencyPercent: 30, payoutMultiplier: 10 },
  { key: "dollarPoolTwenty", frequencyPercent: 15, payoutMultiplier: 20 },
  { key: "dollarPoolFifty", frequencyPercent: 10, payoutMultiplier: 50 },
  { key: "dollarPoolHundred", frequencyPercent: 4.9, payoutMultiplier: 100 },
  { key: "dollarPoolThousand", frequencyPercent: 0.1, payoutMultiplier: 1000 },
];
export const DOLLAR_BET_LEVELS = [0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 10];

const cents = (n: number) => Math.round(n * 100) / 100;
const LINE_SYMBOLS: Sym[] = ["SEVEN", "TRIPLE_BAR", "DOUBLE_BAR", "SINGLE_BAR"];
const BARS: Sym[] = ["SINGLE_BAR", "DOUBLE_BAR", "TRIPLE_BAR"];
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];

export function weighted<T>(rows: readonly T[], weightOf: (r: T) => number): T {
  let roll = rand() * rows.reduce((s, r) => s + weightOf(r), 0);
  for (const r of rows) {
    roll -= weightOf(r);
    if (roll < 0) return r;
  }
  return rows[rows.length - 1];
}

/** One offer (x of the bet): 1-3 draws from the bonus pool added together. */
export function drawOffer(pool: PoolRow[]): number {
  const { count } = weighted(DRAW_COUNTS, (d) => d.weight);
  let sum = 0;
  for (let i = 0; i < count; i++) sum += weighted(pool, (r) => r.frequencyPercent).payoutMultiplier;
  return sum;
}

function lineFor(tier: string): [Sym, Sym, Sym] {
  switch (tier) {
    case "seven":
      return ["SEVEN", "SEVEN", "SEVEN"];
    case "tripleBar":
      return ["TRIPLE_BAR", "TRIPLE_BAR", "TRIPLE_BAR"];
    case "doubleBar":
      return ["DOUBLE_BAR", "DOUBLE_BAR", "DOUBLE_BAR"];
    case "singleBar":
      return ["SINGLE_BAR", "SINGLE_BAR", "SINGLE_BAR"];
    case "anyBar": {
      let line: [Sym, Sym, Sym];
      do line = [pick(BARS), pick(BARS), pick(BARS)];
      while (line[0] === line[1] && line[1] === line[2]);
      return line;
    }
    case "diamondOne":
    case "diamondTwo":
    case "diamondThree": {
      const count = tier === "diamondOne" ? 1 : tier === "diamondTwo" ? 2 : 3;
      const line: [Sym, Sym, Sym] = [pick(LINE_SYMBOLS), pick(LINE_SYMBOLS), pick(LINE_SYMBOLS)];
      const spots = [0, 1, 2];
      for (let i = 0; i < count; i++) line[spots.splice(Math.floor(rand() * spots.length), 1)[0]] = "DIAMOND";
      return line;
    }
    case "dollarBonus":
      return [pick(LINE_SYMBOLS), pick(LINE_SYMBOLS), "DOLLAR"];
    default: // a loss: one reel lands half-stopped (emptyReelIndex), so no line can form
      return [pick(LINE_SYMBOLS), pick(LINE_SYMBOLS), pick(LINE_SYMBOLS)];
  }
}

export function makeDollarEngine(opts: {
  gameId: string;
  baseTiers: TierRow[];
  /** Saved odds from an older symbol mix get the current one (their target RTP kept). */
  tierVersion?: number;
  /** Every offer of a round pays this many times over (Top Dollar's x2). */
  multiplier: number;
  offers: (pool: PoolRow[]) => number[];
  releaseBonus?: PlayEngine<DollarConfig, DollarOutcome>["releaseBonus"];
  /** Extra fields for the browser on a bonus spin. */
  bonusView?: (o: DollarOutcome) => Record<string, unknown>;
}): PlayEngine<DollarConfig, DollarOutcome> & { rtpPercent: (c: DollarConfig) => number } {
  const meanCount = DRAW_COUNTS.reduce((s, d) => s + d.count * d.weight, 0) / DRAW_COUNTS.reduce((s, d) => s + d.weight, 0);

  const rtpPercent = (c: DollarConfig): number => {
    const line = c.tiers.reduce((s, t) => s + (t.payoutMultiplier !== null ? (t.frequencyPercent / 100) * t.payoutMultiplier : 0), 0);
    const bonus = (c.tiers.find((t) => t.key === "dollarBonus")?.frequencyPercent ?? 0) / 100;
    const total = c.bonusPool.reduce((s, r) => s + r.frequencyPercent, 0);
    const mean = total > 0 ? c.bonusPool.reduce((s, r) => s + r.frequencyPercent * r.payoutMultiplier, 0) / total : 0;
    return (line + bonus * meanCount * mean * opts.multiplier) * 100;
  };

  const rescale = (rows: TierRow[], scale: number): TierRow[] => {
    const scaled = rows.map((r) => (r.key === "loss" ? r : { ...r, frequencyPercent: Math.max(0, r.frequencyPercent * scale) }));
    const wins = scaled.reduce((s, r) => (r.key === "loss" ? s : s + r.frequencyPercent), 0);
    return scaled.map((r) => (r.key === "loss" ? { ...r, frequencyPercent: Math.max(0, 100 - wins) } : r));
  };

  const houseRules = (c: DollarConfig): DollarConfig => {
    const target = capTargetRtp(c.targetRtpPercent);
    const tiers = c.tiers.map((r) => (r.payoutMultiplier === null ? r : { ...r, payoutMultiplier: wholeX(r.payoutMultiplier) }));
    const rtpOf = (rows: TierRow[]) => rtpPercent({ ...c, tiers: rows });
    const fitted = Math.abs(rtpOf(tiers) - target) < 0.05 ? tiers : fitFrequencies(tiers, rtpOf, rescale, target);
    return { ...c, targetRtpPercent: target, tiers: capLossPercent(fitted, rtpOf, target) };
  };

  const base = (): DollarConfig => ({
    tierVersion: opts.tierVersion,
    targetRtpPercent: DEFAULT_SLOT_TARGET_RTP_PERCENT,
    tiers: opts.baseTiers,
    bonusPool: BASE_BONUS_POOL,
  });

  return {
    gameId: opts.gameId,
    betLevels: DOLLAR_BET_LEVELS,
    rtpPercent,
    config(saved) {
      const v = saved as DollarConfig | null;
      const valid =
        !!v && typeof v === "object" && typeof v.targetRtpPercent === "number" && Array.isArray(v.tiers) && v.tiers.length > 0 && Array.isArray(v.bonusPool) && v.bonusPool.length > 0;
      if (!valid) return houseRules(base());
      return houseRules(opts.tierVersion !== undefined && v.tierVersion !== opts.tierVersion ? { ...v, tierVersion: opts.tierVersion, tiers: opts.baseTiers } : v);
    },
    draw(config, bet) {
      const t = weighted(config.tiers, (r) => r.frequencyPercent);
      if (t.key === "dollarBonus") {
        const offersX = opts.offers(config.bonusPool);
        return { tier: t.key, offersX, mult: opts.multiplier, win: cents(Math.max(...offersX) * bet * opts.multiplier) };
      }
      return { tier: t.key, offersX: null, mult: 1, win: t.key === "loss" ? 0 : cents((t.payoutMultiplier ?? 0) * bet) };
    },
    maxWin: (o) => o.win,
    loss: () => ({ tier: "loss", win: 0, offersX: null, mult: 1 }),
    releaseBonus: opts.releaseBonus,
    build(o, bet): BuiltSpin {
      const line = lineFor(o.tier);
      const reels = line.map((middle) => ({ symbols: [pick(LINE_SYMBOLS), middle, pick(LINE_SYMBOLS)] }));
      const reelSymbols = reels.map((r) => r.symbols as string[]);
      if (o.offersX) {
        return {
          view: { reels, bonusTriggered: true, ...opts.bonusView?.(o) },
          reelSymbols,
          win: 0,
          offers: o.offersX.map((x) => ({ x, amount: cents(x * bet * o.mult) })),
        };
      }
      // a pay switched off by the admin (0x) is a loss too
      return {
        view: { reels, bonusTriggered: false, emptyReelIndex: o.win > 0 ? null : Math.floor(rand() * 3) },
        reelSymbols,
        win: o.win,
      };
    },
  };
}
