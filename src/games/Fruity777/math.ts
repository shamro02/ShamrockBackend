/**
 * Fruity 777: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/Fruity777/): change both together.
 */
import { MinRange, distinctPays, expectedBonusRoundTotalX, minimumWeights, planBonusRound } from "../shared/bonusRoundMinimum";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capLossPercent, capTargetRtp, wholeX } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export type FruitySymbol =
  | "APPLE"
  | "LEMON"
  | "ORANGE"
  | "PEACH"
  | "PINEAPPLE"
  | "GRAPE"
  | "WATERMELON"
  | "DRAGON_FRUIT"
  | "SEVEN"
  | "BAR"
  | "STAR"
  | "BONUS";

const DISPLAY_SYMBOLS: FruitySymbol[] = [
  "APPLE",
  "LEMON",
  "ORANGE",
  "PEACH",
  "PINEAPPLE",
  "GRAPE",
  "WATERMELON",
  "DRAGON_FRUIT",
  "SEVEN",
  "BAR",
  "STAR",
  "BONUS",
];

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/** Free spins awarded by a Bonus trigger — fixed at 10 (min === max), not admin-tunable. */
const MIN_FREE_SPINS = 10;

const MAX_FREE_SPINS = 10;

export type TierKey =
  | "loss"
  | "freeSpin"
  | "apple"
  | "lemon"
  | "orange"
  | "peach"
  | "pineapple"
  | "grape"
  | "watermelon"
  | "dragonFruit"
  | "seven"
  | "bar"
  | "star";

export interface FruityTierRow {
  key: TierKey;
  frequencyPercent: number;
  payoutMultiplier: number | null;
  freeSpinPayoutMultiplier: number | null;
}

export interface Fruity777RtpConfig {
  targetRtpPercent: number;
  /** RTP-preview average only — the actual count granted always comes from (see
   * MIN_FREE_SPINS/MAX_FREE_SPINS), not read from this field. */
  freeSpinsGranted: number;
  tiers: FruityTierRow[];
  /** Free spins round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
}

export const DEFAULT_FRUITY_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

/** Ported verbatim from paytableConfig.ts's DEFAULT_CONFIGS["fruity-777"] — the actual live odds
 * this game shipped with. freeSpinPayoutMultiplier == payoutMultiplier for every tier (confirmed:
 * free spins pay the same paytable, no boost). */
const BASE_TIERS: FruityTierRow[] = [
  { key: "loss", frequencyPercent: 72.5898, payoutMultiplier: null, freeSpinPayoutMultiplier: null },
  { key: "freeSpin", frequencyPercent: 0.03, payoutMultiplier: null, freeSpinPayoutMultiplier: null },
  { key: "apple", frequencyPercent: 5.0, payoutMultiplier: 1, freeSpinPayoutMultiplier: 1 },
  { key: "lemon", frequencyPercent: 6.0, payoutMultiplier: 2, freeSpinPayoutMultiplier: 2 },
  { key: "orange", frequencyPercent: 4.4846, payoutMultiplier: 3, freeSpinPayoutMultiplier: 3 },
  { key: "peach", frequencyPercent: 2.8029, payoutMultiplier: 4, freeSpinPayoutMultiplier: 4 },
  { key: "pineapple", frequencyPercent: 1.5696, payoutMultiplier: 5, freeSpinPayoutMultiplier: 5 },
  { key: "grape", frequencyPercent: 0.7848, payoutMultiplier: 10, freeSpinPayoutMultiplier: 10 },
  { key: "watermelon", frequencyPercent: 0.6166, payoutMultiplier: 15, freeSpinPayoutMultiplier: 15 },
  { key: "dragonFruit", frequencyPercent: 0.2018, payoutMultiplier: 50, freeSpinPayoutMultiplier: 50 },
  { key: "seven", frequencyPercent: 0.0729, payoutMultiplier: 75, freeSpinPayoutMultiplier: 75 },
  { key: "bar", frequencyPercent: 0.0247, payoutMultiplier: 100, freeSpinPayoutMultiplier: 100 },
  { key: "star", frequencyPercent: 0.005, payoutMultiplier: 250, freeSpinPayoutMultiplier: 250 },
];

const DEFAULT_FREE_SPINS_GRANTED_PREVIEW = (MIN_FREE_SPINS + MAX_FREE_SPINS) / 2;

export function getFruityDefaultConfig(): Fruity777RtpConfig {
  return applyHouseRules({
    targetRtpPercent: DEFAULT_FRUITY_TARGET_RTP_PERCENT,
    freeSpinsGranted: DEFAULT_FREE_SPINS_GRANTED_PREVIEW,
    tiers: BASE_TIERS.map((t) => ({ ...t })),
  });
}

/** House rules (see shared/rtpRules.ts): every pay a whole-number x of the bet, target capped at
 * 90%, and the RTP matched by re-fitting frequencies (never the pays) — applied to the default and
 * to any saved config, so one saved before these rules still plays by them. */
function applyHouseRules(input: Fruity777RtpConfig): Fruity777RtpConfig {
  const config: Fruity777RtpConfig = {
    ...input,
    targetRtpPercent: capTargetRtp(input.targetRtpPercent),
    tiers: input.tiers.map((t) => ({
      ...t,
      payoutMultiplier: wholeX(t.payoutMultiplier),
      freeSpinPayoutMultiplier: wholeX(t.freeSpinPayoutMultiplier),
    })),
  };
  const rtp = computeFruityRtpPercent(config);
  const fitted = !Number.isFinite(rtp) || rtp <= 0 || Math.abs(rtp - config.targetRtpPercent) < 0.05 ? config.tiers : fitFruityTiersToTarget(config, config.targetRtpPercent);
  // at most MAX_LOSS_PERCENT of spins lose (shared/rtpRules.ts) — the freeSpin row keeps its frequency
  return { ...config, tiers: capLossPercent(fitted, (t) => computeFruityRtpPercent({ ...config, tiers: t }), config.targetRtpPercent) };
}

function isValidConfig(value: unknown): value is Fruity777RtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.targetRtpPercent === "number" &&
    typeof v.freeSpinsGranted === "number" &&
    Array.isArray(v.tiers) &&
    v.tiers.length > 0
  );
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getFruityRtpConfig(saved: unknown): Fruity777RtpConfig {
  return applyHouseRules(isValidConfig(saved) ? saved : getFruityDefaultConfig());
}

/** Mirrors the backend's generic computeRtpPercent fallback (services/paytableConfig.ts) exactly
 * — the same formula every not-specially-handled game uses, Fruity 777 included (no dedicated
 * per-game RTP function ever existed for it). */
export function computeFruityRtpPercent(config: Fruity777RtpConfig): number {
  const winTiers = config.tiers.filter((t) => t.payoutMultiplier !== null);
  const baseRtp = winTiers.reduce((sum, t) => sum + (t.frequencyPercent / 100) * (t.payoutMultiplier ?? 0), 0);

  const freeSpinRow = config.tiers.find((t) => t.key === "freeSpin");
  if (!freeSpinRow || !config.freeSpinsGranted) {
    return baseRtp * 100;
  }

  // Each round: its natural free-spin wins plus any top-up to its random 4x-10x minimum — exact,
  // see shared/bonusRoundMinimum.ts.
  const freeSpinRtp = (freeSpinRow.frequencyPercent / 100) * expectedFreeRoundTotalX(config);

  return (baseRtp + freeSpinRtp) * 100;
}

/** A free spin's pay in x of the bet — exactly what spinRequest pays (0 = losing spin). */
export function freePayOf(tier: FruityTierRow): number {
  return tier.key === "loss" || tier.key === "freeSpin" ? 0 : tier.freeSpinPayoutMultiplier ?? 0;
}

/** Pays a top-up can land: real winning lines (ones with a symbol to show). */
function freeTopUpPays(tiers: FruityTierRow[]): number[] {
  return distinctPays(tiers.filter((t) => TIER_SYMBOL[t.key]).map(freePayOf));
}

function freeSpinCounts(): number[] {
  const counts: number[] = [];
  for (let n = MIN_FREE_SPINS; n <= MAX_FREE_SPINS; n++) counts.push(n);
  return counts;
}

/** Exact expected total of one free-spins round, in x of the bet. Free spins never roll Bonus. */
function expectedFreeRoundTotalX(config: Fruity777RtpConfig): number {
  const outcomes = config.tiers.filter((t) => t.key !== "freeSpin").map((t) => ({ pay: freePayOf(t), p: t.frequencyPercent }));
  return expectedBonusRoundTotalX(outcomes, freeTopUpPays(config.tiers), freeSpinCounts(), minimumWeights(config.freeSpinMinRange));
}

/** A random winning tier paying exactly `pay` on a free spin (weighted among same-pay tiers). */
function freeTierWithPay(tiers: FruityTierRow[], pay: number): FruityTierRow {
  const matches = tiers.filter((t) => TIER_SYMBOL[t.key] && freePayOf(t) === pay);
  return matches.some((t) => t.frequencyPercent > 0) ? rollTier(matches, true) : matches[0];
}

/** Decides a whole free-spins round up front: one tier per free spin, in play order. */
export function planFreeRound(config: Fruity777RtpConfig, count: number): FruityTierRow[] {
  const rolled = Array.from({ length: count }, () => rollTier(config.tiers, true));
  return planBonusRound(
    rolled,
    freePayOf,
    freeTopUpPays(config.tiers),
    (pay) => freeTierWithPay(config.tiers, pay),
    undefined,
    undefined,
    minimumWeights(config.freeSpinMinRange),
    {
      // Varied top-ups: any winning line, never the same one twice; no line wins 3 spins in a row.
      wins: config.tiers.filter((t) => TIER_SYMBOL[t.key] && freePayOf(t) > 0 && t.frequencyPercent > 0).map((t) => ({ pay: freePayOf(t), id: t.key })),
      build: (win) => config.tiers.find((t) => t.key === win.id)!,
      keyOf: (t) => (freePayOf(t) > 0 ? t.key : null),
    }
  );
}

/** Repeatedly rescales the winning rows until the RTP lands on `target` — the round-minimum term
 * isn't linear in the scale, so one proportional pass can miss slightly. */
export function fitFruityTiersToTarget(config: Fruity777RtpConfig, target: number): FruityTierRow[] {
  let tiers = config.tiers;
  for (let i = 0; i < 30; i++) {
    const rtp = computeFruityRtpPercent({ ...config, tiers });
    if (!Number.isFinite(rtp) || rtp <= 0 || Math.abs(rtp - target) < 0.005) break;
    tiers = rescaleFruityTiers(tiers, target / rtp);
  }
  return tiers;
}

/** Rescales `tiers` to land on a new target — identical technique to the generic admin page's own
 * `rescaleLineTiers`: every tier with a real payoutMultiplier has its frequency scaled by `scale`
 * (clamped at 0; `freeSpin`'s own frequency is untouched), then `loss` absorbs whatever's left so
 * frequencies still sum to exactly 100%. */
export function rescaleFruityTiers(tiers: FruityTierRow[], scale: number): FruityTierRow[] {
  const scaled = tiers.map((t) =>
    t.payoutMultiplier !== null ? { ...t, frequencyPercent: Math.max(0, t.frequencyPercent * scale) } : t
  );
  const nonLossSum = scaled.reduce((sum, t) => (t.key === "loss" ? sum : sum + t.frequencyPercent), 0);
  return scaled.map((t) => (t.key === "loss" ? { ...t, frequencyPercent: Math.max(0, 100 - nonLossSum) } : t));
}

/** The specific symbol each "3 of a kind" tier requires — every winning tier maps 1:1 to exactly
 * one symbol, no cosmetic rule-picking layer. */
const TIER_SYMBOL: Partial<Record<TierKey, FruitySymbol>> = {
  apple: "APPLE",
  lemon: "LEMON",
  orange: "ORANGE",
  peach: "PEACH",
  pineapple: "PINEAPPLE",
  grape: "GRAPE",
  watermelon: "WATERMELON",
  dragonFruit: "DRAGON_FRUIT",
  seven: "SEVEN",
  bar: "BAR",
  star: "STAR",
};

const SYMBOL_TIER: Partial<Record<FruitySymbol, TierKey>> = Object.fromEntries(
  (Object.entries(TIER_SYMBOL) as [TierKey, FruitySymbol][]).map(([tier, symbol]) => [symbol, tier])
);

function randomSymbol(): FruitySymbol {
  return DISPLAY_SYMBOLS[Math.floor(secureRandom() * DISPLAY_SYMBOLS.length)];
}

/** Classifies a 3-symbol line into the tier it satisfies, if any — used only as a
 * rejection-sampling guard for synthesizing a genuine "loss" line. */
function evaluateLine(line: [FruitySymbol, FruitySymbol, FruitySymbol]): TierKey | "freeSpin" | null {
  if (line[0] === line[1] && line[1] === line[2]) {
    if (line[0] === "BONUS") return "freeSpin";
    return SYMBOL_TIER[line[0]] ?? null;
  }
  return null;
}

/** A line that genuinely matches nothing — rejection-sampled, converges in 1-2 tries. */
export function buildLossLine(): [FruitySymbol, FruitySymbol, FruitySymbol] {
  let line: [FruitySymbol, FruitySymbol, FruitySymbol];
  do {
    line = [randomSymbol(), randomSymbol(), randomSymbol()];
  } while (evaluateLine(line) !== null);
  return line;
}

/** Constructs the exact 3-symbol line for a given tier. */
export function buildLineForTier(tierKey: TierKey): [FruitySymbol, FruitySymbol, FruitySymbol] {
  if (tierKey === "freeSpin") return ["BONUS", "BONUS", "BONUS"];
  const symbol = TIER_SYMBOL[tierKey];
  if (symbol) return [symbol, symbol, symbol];
  return buildLossLine();
}

export function buildReel(middle: FruitySymbol): [FruitySymbol, FruitySymbol, FruitySymbol] {
  return [randomSymbol(), middle, randomSymbol()];
}

/** Weighted-random pick of one tier row by frequencyPercent. Optionally excludes "freeSpin" (a
 * bonus-round spin doesn't re-trigger itself — no retrigger). */
export function rollTier(tiers: FruityTierRow[], excludeFreeSpin: boolean): FruityTierRow {
  const pool = excludeFreeSpin ? tiers.filter((t) => t.key !== "freeSpin") : tiers;
  const total = pool.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = secureRandom() * total;
  for (const tier of pool) {
    roll -= tier.frequencyPercent;
    if (roll < 0) return tier;
  }
  return pool[pool.length - 1];
}

export function randomFreeSpinsAwarded(): number {
  return MIN_FREE_SPINS + Math.floor(secureRandom() * (MAX_FREE_SPINS - MIN_FREE_SPINS + 1));
}
