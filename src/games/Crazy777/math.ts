/**
 * Crazy 777: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/Crazy777/): change both together.
 */
import { MinRange, distinctPays, expectedBonusRoundTotalX, minimumWeights, planBonusRound } from "../shared/bonusRoundMinimum";
import { capLossPercent, wholeX } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export type CrazySymbol = "SEVEN_LOW" | "SEVEN_MID" | "SEVEN_HIGH" | "SINGLE_BAR" | "DOUBLE_BAR";

export type SpecialSymbol = "MULT_2X" | "MULT_5X" | "MULT_10X" | "DOLLAR_PLUS" | "DOUBLE_DOLLAR_PLUS" | "RESPIN";

const DISPLAY_SYMBOLS: CrazySymbol[] = ["SEVEN_LOW", "SEVEN_MID", "SEVEN_HIGH", "SINGLE_BAR", "DOUBLE_BAR"];

const SPECIAL_SYMBOLS: SpecialSymbol[] = ["MULT_2X", "MULT_5X", "MULT_10X", "DOLLAR_PLUS", "DOUBLE_DOLLAR_PLUS", "RESPIN"];

const SEVEN_SYMBOLS: ReadonlySet<CrazySymbol> = new Set(["SEVEN_LOW", "SEVEN_MID", "SEVEN_HIGH"]);

const BAR_SYMBOLS: ReadonlySet<CrazySymbol> = new Set(["SINGLE_BAR", "DOUBLE_BAR"]);

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

export type LineTierKey =
  | "loss"
  | "singleBar"
  | "doubleBar"
  | "sevenLow"
  | "sevenMid"
  | "sevenHigh"
  | "anySeven"
  | "anyBar"
  | "anyGlobal";

export type SpecialTierKey =
  | "multiplier2x"
  | "multiplier5x"
  | "multiplier10x"
  | "dollarPlus"
  | "doubleDollarPlus"
  | "respin"
  | "specialEmpty";

export interface LineTierRow {
  key: LineTierKey;
  frequencyPercent: number;
  payoutMultiplier: number | null;
}

export interface SpecialTierRow {
  key: SpecialTierKey;
  frequencyPercent: number;
  payoutMultiplier: number | null;
}

export interface Crazy777RtpConfig {
  targetRtpPercent: number;
  tiers: LineTierRow[];
  specialReelTiers: SpecialTierRow[];
  respinRange: { min: number; max: number };
  /** Respin round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
}

export const DEFAULT_CRAZY777_TARGET_RTP_PERCENT = 75;

 // was 86 until 2026-11-24
/** Crazy 777's allowed target RTP band (50-92% since 2026-11-23, was 80-92%; default 86%). */
export const CRAZY777_MIN_TARGET_RTP_PERCENT = 50;

export const CRAZY777_MAX_TARGET_RTP_PERCENT = 92;

/** Keeps a target inside the band. A target above it (a config saved under the old 90% rules)
 * moves to the default rather than the band's top, so the game lands on its agreed 86%. */
export function clampCrazy777TargetRtp(target: number): number {
  if (!Number.isFinite(target) || target > CRAZY777_MAX_TARGET_RTP_PERCENT) return DEFAULT_CRAZY777_TARGET_RTP_PERCENT;
  return Math.max(CRAZY777_MIN_TARGET_RTP_PERCENT, target);
}

/** Default line odds: a ~78% loss rate at 90% RTP (verified by simulating the real spinRequest,
 * respin rounds included). Pays are small because reel 4 multiplies or adds to every line win.
 * Reels 1-3 win on an exact 3-of-a-kind OR a mixed-family combo (anySeven/anyBar/anyGlobal —
 * confirmed against a reference build). */
const BASE_TIERS: LineTierRow[] = [
  { key: "loss", frequencyPercent: 78.2, payoutMultiplier: null },
  { key: "singleBar", frequencyPercent: 1.966, payoutMultiplier: 2 },
  { key: "doubleBar", frequencyPercent: 1.092, payoutMultiplier: 3 },
  { key: "sevenLow", frequencyPercent: 0.546, payoutMultiplier: 5 },
  { key: "sevenMid", frequencyPercent: 0.218, payoutMultiplier: 10 },
  { key: "sevenHigh", frequencyPercent: 0.066, payoutMultiplier: 25 },
  { key: "anySeven", frequencyPercent: 2.622, payoutMultiplier: 2 },
  { key: "anyBar", frequencyPercent: 5.462, payoutMultiplier: 1 },
  { key: "anyGlobal", frequencyPercent: 9.828, payoutMultiplier: 1 },
];

/** Reel 4's own, fully independent weighted table (sums to 100% on its own, separate from
 * `tiers`' 100% sum) — payoutMultiplier here is the ×N actually credited for multiplier2x/5x/10x,
 * and the bet-multiplier bonus added on top of baseWin for dollarPlus/doubleDollarPlus. */
const BASE_SPECIAL_TIERS: SpecialTierRow[] = [
  { key: "multiplier2x", frequencyPercent: 45, payoutMultiplier: 2 },
  { key: "multiplier5x", frequencyPercent: 6, payoutMultiplier: 5 },
  { key: "multiplier10x", frequencyPercent: 1, payoutMultiplier: 10 },
  { key: "dollarPlus", frequencyPercent: 12, payoutMultiplier: 3 },
  { key: "doubleDollarPlus", frequencyPercent: 2, payoutMultiplier: 8 },
  { key: "respin", frequencyPercent: 6, payoutMultiplier: null },
  { key: "specialEmpty", frequencyPercent: 28, payoutMultiplier: null },
];

/** A RESPIN win always awards exactly this many re-spins (fixed — no longer a random 1-5). */
export const CRAZY777_RESPIN_COUNT = 5;

const BASE_RESPIN_RANGE = { min: CRAZY777_RESPIN_COUNT, max: CRAZY777_RESPIN_COUNT };

/** Reel-4 bonuses that get the backdrop/border glow when they pay — the same three that used to
 * carry a celebration (there are no Big/Mega/Jackpot tiers anymore; this is only the visual). */
const GLOW_BACKDROP_SPECIAL_TIERS: ReadonlySet<SpecialTierKey> = new Set(["multiplier5x", "multiplier10x", "doubleDollarPlus"]);

export function getCrazy777DefaultConfig(): Crazy777RtpConfig {
  return applyHouseRules({
    targetRtpPercent: DEFAULT_CRAZY777_TARGET_RTP_PERCENT,
    tiers: BASE_TIERS.map((t) => ({ ...t })),
    specialReelTiers: BASE_SPECIAL_TIERS.map((t) => ({ ...t })),
    respinRange: { ...BASE_RESPIN_RANGE },
  });
}

/** House rules (see shared/rtpRules.ts): every pay a whole-number x of the bet, target capped at
 * 90%, and the RTP matched by re-fitting frequencies (never the pays) — applied to the default and
 * to any saved config, so one saved before these rules still plays by them. */
function applyHouseRules(input: Crazy777RtpConfig): Crazy777RtpConfig {
  const config: Crazy777RtpConfig = {
    ...input,
    // Respin count is fixed — overrides any older saved 1-5 range.
    respinRange: { ...BASE_RESPIN_RANGE },
    targetRtpPercent: clampCrazy777TargetRtp(input.targetRtpPercent),
    tiers: input.tiers.map((t) => ({ ...t, payoutMultiplier: wholeX(t.payoutMultiplier) })),
    specialReelTiers: input.specialReelTiers.map((t) => ({ ...t, payoutMultiplier: wholeX(t.payoutMultiplier) })),
  };
  const rtpOf = (t: typeof config.tiers) => computeCrazy777RtpPercent({ ...config, tiers: t });
  // at most MAX_LOSS_PERCENT of spins lose (shared/rtpRules.ts)
  const capped = (c: Crazy777RtpConfig): Crazy777RtpConfig => ({ ...c, tiers: capLossPercent(c.tiers, rtpOf, c.targetRtpPercent) });
  const rtp = computeCrazy777RtpPercent(config);
  if (!Number.isFinite(rtp) || rtp <= 0 || Math.abs(rtp - config.targetRtpPercent) < 0.05) return capped(config);
  // RESPIN's retrigger term moves with the line rows too, so iterate (same loop as the admin page).
  let tiers = config.tiers;
  for (let i = 0; i < 40; i++) {
    const current = computeCrazy777RtpPercent({ ...config, tiers });
    if (!Number.isFinite(current) || current <= 0 || Math.abs(current - config.targetRtpPercent) < 0.005) break;
    tiers = rescaleCrazy777Tiers(tiers, config.targetRtpPercent / current);
  }
  return capped({ ...config, tiers });
}

function isValidConfig(value: unknown): value is Crazy777RtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.targetRtpPercent === "number" &&
    Array.isArray(v.tiers) &&
    v.tiers.length > 0 &&
    Array.isArray(v.specialReelTiers) &&
    v.specialReelTiers.length > 0 &&
    typeof v.respinRange === "object" &&
    v.respinRange !== null
  );
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getCrazy777RtpConfig(saved: unknown): Crazy777RtpConfig {
  return applyHouseRules(isValidConfig(saved) ? saved : getCrazy777DefaultConfig());
}

/** Crazy 777 only — final win per unit bet for one (line tier, special tier) combination.
 * Multiplier special tiers scale baseWin; dollar-bonus special tiers add a flat bet-scaled
 * amount on top; RESPIN (and any other tier) passes baseWin through unchanged for *this* spin —
 * its extra value is folded in separately below as a first-order retrigger term. specialEmpty
 * never actually pays out as itself — see resolveSpin — a line win always resolves it into a
 * weighted-random pick among the other real special tiers, so its RTP contribution is that same
 * frequency-weighted average, not zero. Ported verbatim from paytableConfig.ts. */
function crazy777FinalWinPerBet(lineTier: LineTierRow, specialTier: SpecialTierRow, specialTiers: SpecialTierRow[]): number {
  if (lineTier.key === "loss" || lineTier.payoutMultiplier === null) return 0;
  const baseWin = lineTier.payoutMultiplier;

  if (specialTier.key === "specialEmpty") {
    const realTiers = specialTiers.filter((t) => t.key !== "specialEmpty");
    const realTotal = realTiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
    if (realTotal === 0) return baseWin;
    return realTiers.reduce(
      (sum, t) => sum + (t.frequencyPercent / realTotal) * crazy777FinalWinPerBet(lineTier, t, specialTiers),
      0
    );
  }

  switch (specialTier.key) {
    case "multiplier2x":
    case "multiplier5x":
    case "multiplier10x":
      return baseWin * (specialTier.payoutMultiplier ?? 1);
    case "dollarPlus":
    case "doubleDollarPlus":
      return baseWin + (specialTier.payoutMultiplier ?? 0);
    default:
      return baseWin;
  }
}

/**
 * Crazy 777 has two fully independent weighted tables (line tiers × special-reel tiers), so RTP
 * is the *exact* joint EV over every combination (cheap — a handful of rows each way), plus a
 * first-order term for RESPIN's retrigger value: P(line win) × P(special=RESPIN) × average
 * respins granted × the same joint EV (treating each awarded respin as worth another full spin's
 * EV). Ported verbatim from paytableConfig.ts's computeCrazy777RtpPercent.
 */
export function computeCrazy777RtpPercent(config: Crazy777RtpConfig): number {
  const specialTiers = config.specialReelTiers;
  let jointEV = 0;
  for (const line of config.tiers) {
    for (const special of specialTiers) {
      jointEV +=
        (line.frequencyPercent / 100) * (special.frequencyPercent / 100) * crazy777FinalWinPerBet(line, special, specialTiers);
    }
  }

  const pLineWin =
    config.tiers.filter((t) => t.key !== "loss" && t.payoutMultiplier !== null).reduce((sum, t) => sum + t.frequencyPercent, 0) /
    100;
  const respinTier = specialTiers.find((t) => t.key === "respin");
  const specialEmptyTier = specialTiers.find((t) => t.key === "specialEmpty");
  const realTiers = specialTiers.filter((t) => t.key !== "specialEmpty");
  const realTotal = realTiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  // A line win can reach RESPIN two ways: rolling it directly, or rolling specialEmpty and
  // having its weighted-random reveal land on respin — see crazy777FinalWinPerBet.
  const pRespinDirect = respinTier ? respinTier.frequencyPercent / 100 : 0;
  const pRespinViaReveal =
    specialEmptyTier && respinTier && realTotal > 0
      ? (specialEmptyTier.frequencyPercent / 100) * (respinTier.frequencyPercent / realTotal)
      : 0;
  const pRespin = pRespinDirect + pRespinViaReveal;
  // Every respin round pays its natural respin wins plus any top-up to that round's random
  // minimum (see planRespinRound) — computed exactly, see expectedRespinRoundPerBet.
  const extraRtp = pLineWin * pRespin * expectedRespinRoundPerBet(config);

  lastRespinRtp = extraRtp * 100;
  return (jointEV + extraRtp) * 100;
}

/** The re-spin part of the last computeCrazy777RtpPercent call. */
let lastRespinRtp = 0;

const payOfLineTier = (t: LineTierRow) => (t.key === "loss" ? 0 : t.payoutMultiplier ?? 0);

/** Pays a respin can land (respins pay the plain line win — reel 4 stays frozen on RESPIN). */
function respinTopUpPays(config: Crazy777RtpConfig): number[] {
  return distinctPays(config.tiers.map(payOfLineTier));
}

function respinSpinCounts(config: Crazy777RtpConfig): number[] {
  const counts: number[] = [];
  for (let n = Math.max(0, config.respinRange.min); n <= config.respinRange.max; n++) counts.push(n);
  return counts;
}

/** Exact expected total of one respin round, in x of the bet. */
function expectedRespinRoundPerBet(config: Crazy777RtpConfig): number {
  const outcomes = config.tiers.map((t) => ({ pay: payOfLineTier(t), p: t.frequencyPercent }));
  return expectedBonusRoundTotalX(outcomes, respinTopUpPays(config), respinSpinCounts(config), minimumWeights(config.freeSpinMinRange));
}

/** A random winning line tier paying exactly `pay` (weighted by frequency among same-pay tiers). */
function lineTierWithPay(tiers: LineTierRow[], pay: number): LineTierRow {
  const matches = tiers.filter((t) => t.key !== "loss" && t.payoutMultiplier === pay);
  return matches.some((t) => t.frequencyPercent > 0) ? rollTier(matches) : matches[0];
}

/** Decides a whole respin round up front: `count` line tiers, one per respin, in play order. */
export function planRespinRound(config: Crazy777RtpConfig, count: number): LineTierRow[] {
  const rolled = Array.from({ length: count }, () => rollTier(config.tiers));
  return planBonusRound(
    rolled,
    payOfLineTier,
    respinTopUpPays(config),
    (pay) => lineTierWithPay(config.tiers, pay),
    undefined,
    undefined,
    minimumWeights(config.freeSpinMinRange),
    {
      // Varied top-ups: any winning line row, never the same row twice; no row wins 3 in a row.
      wins: config.tiers.filter((t) => payOfLineTier(t) > 0 && t.frequencyPercent > 0).map((t) => ({ pay: payOfLineTier(t), id: t.key })),
      build: (win) => config.tiers.find((t) => t.key === win.id)!,
      keyOf: (t) => (payOfLineTier(t) > 0 ? t.key : null),
    }
  );
}

/** Rescales the line tiers to land on a new target — identical technique to the generic admin
 * page's own `rescaleLineTiers`: every tier with a real payoutMultiplier has its frequency scaled
 * by `scale` (clamped at 0), then `loss` absorbs whatever's left so frequencies still sum to
 * exactly 100%. Because RESPIN's retrigger term depends on both pLineWin and jointEV (both of
 * which move when line frequencies scale), a single pass lands close but not exact — the admin
 * page calls this a few times in a loop, same as AdminRtpPage.tsx does for this same game. */
export function rescaleCrazy777Tiers(tiers: LineTierRow[], scale: number): LineTierRow[] {
  const scaled = tiers.map((t) =>
    t.payoutMultiplier !== null ? { ...t, frequencyPercent: Math.max(0, t.frequencyPercent * scale) } : t
  );
  const nonLossSum = scaled.reduce((sum, t) => (t.key === "loss" ? sum : sum + t.frequencyPercent), 0);
  return scaled.map((t) => (t.key === "loss" ? { ...t, frequencyPercent: Math.max(0, 100 - nonLossSum) } : t));
}

/** Exact 3-of-a-kind tiers map 1:1 to a single symbol. anySeven/anyBar/anyGlobal are mixed-
 * family combos — confirmed against a reference build that these are real wins too, not just
 * decorative ladder rows. */
const LINE_TIER_SYMBOL: Partial<Record<LineTierKey, CrazySymbol>> = {
  sevenLow: "SEVEN_LOW",
  sevenMid: "SEVEN_MID",
  sevenHigh: "SEVEN_HIGH",
  singleBar: "SINGLE_BAR",
  doubleBar: "DOUBLE_BAR",
};

const SPECIAL_TIER_SYMBOL: Partial<Record<SpecialTierKey, SpecialSymbol>> = {
  multiplier2x: "MULT_2X",
  multiplier5x: "MULT_5X",
  multiplier10x: "MULT_10X",
  dollarPlus: "DOLLAR_PLUS",
  doubleDollarPlus: "DOUBLE_DOLLAR_PLUS",
  respin: "RESPIN",
  // specialEmpty has no symbol mapping — it lands as a half-stop (see resolveSpin), using a
  // random real symbol as its nominal target via the `?? randomSpecialSymbol()` fallback.
};

function randomSymbol(): CrazySymbol {
  return DISPLAY_SYMBOLS[Math.floor(secureRandom() * DISPLAY_SYMBOLS.length)];
}

function randomFrom(pool: ReadonlySet<CrazySymbol>): CrazySymbol {
  const arr = [...pool];
  return arr[Math.floor(secureRandom() * arr.length)];
}

function randomSpecialSymbol(): SpecialSymbol {
  return SPECIAL_SYMBOLS[Math.floor(secureRandom() * SPECIAL_SYMBOLS.length)];
}

/** A loss doesn't need special symbol selection — one reel lands half-stopped (see
 * emptyReelIndex in resolveSpin), which alone guarantees no tier can match regardless of what
 * the other two reels show, so all 3 are just independent random real symbols. */
function buildLossLine(): [CrazySymbol, CrazySymbol, CrazySymbol] {
  return [randomSymbol(), randomSymbol(), randomSymbol()];
}

/** Constructs the exact 3-symbol line for a given line tier. */
function buildLineForTier(tierKey: LineTierKey): [CrazySymbol, CrazySymbol, CrazySymbol] {
  const symbol = LINE_TIER_SYMBOL[tierKey];
  if (symbol) return [symbol, symbol, symbol];

  if (tierKey === "anySeven") {
    let line: [CrazySymbol, CrazySymbol, CrazySymbol];
    do {
      line = [randomFrom(SEVEN_SYMBOLS), randomFrom(SEVEN_SYMBOLS), randomFrom(SEVEN_SYMBOLS)];
    } while (line[0] === line[1] && line[1] === line[2]);
    return line;
  }

  if (tierKey === "anyBar") {
    let line: [CrazySymbol, CrazySymbol, CrazySymbol];
    do {
      line = [randomFrom(BAR_SYMBOLS), randomFrom(BAR_SYMBOLS), randomFrom(BAR_SYMBOLS)];
    } while (line[0] === line[1] && line[1] === line[2]);
    return line;
  }

  if (tierKey === "anyGlobal") {
    // A genuine mix of both families (not identical, not all-seven, not all-bar) — everything
    // else among the real symbols falls here by elimination.
    let line: [CrazySymbol, CrazySymbol, CrazySymbol];
    do {
      line = [randomSymbol(), randomSymbol(), randomSymbol()];
    } while (
      (line[0] === line[1] && line[1] === line[2]) ||
      line.every((s) => SEVEN_SYMBOLS.has(s)) ||
      line.every((s) => BAR_SYMBOLS.has(s))
    );
    return line;
  }

  return buildLossLine();
}

function buildReel(middle: CrazySymbol): [CrazySymbol, CrazySymbol, CrazySymbol] {
  return [randomSymbol(), middle, randomSymbol()];
}

function buildSpecialReel(middle: SpecialSymbol): [SpecialSymbol, SpecialSymbol, SpecialSymbol] {
  return [randomSpecialSymbol(), middle, randomSpecialSymbol()];
}

/** Weighted-random pick of one tier row by frequencyPercent. */
export function rollTier<T extends { frequencyPercent: number }>(tiers: T[]): T {
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = secureRandom() * total;
  for (const tier of tiers) {
    roll -= tier.frequencyPercent;
    if (roll < 0) return tier;
  }
  return tiers[tiers.length - 1];
}

/** Uniform-random integer in [min, max], inclusive. */
function randomInRange(min: number, max: number): number {
  return Math.floor(secureRandom() * (max - min + 1)) + min;
}

/** Placeholder tier used to keep the special reel showing RESPIN during a respin round — never
 * actually rolled, so its frequencyPercent/payoutMultiplier are irrelevant. */
export const FROZEN_RESPIN_TIER: SpecialTierRow = { key: "respin", frequencyPercent: 100, payoutMultiplier: null };

interface ResolvedSpin {
  reels: [CrazySymbol, CrazySymbol, CrazySymbol][];
  lineSymbols: [CrazySymbol, CrazySymbol, CrazySymbol];
  specialReel: [SpecialSymbol, SpecialSymbol, SpecialSymbol];
  lineWinTierKey: LineTierKey | null;
  baseWin: number;
  finalWin: number;
  respinsAwarded: number;
  specialGlowBackdrop: boolean;
  emptyReelIndex: number | null;
  specialIsHalfStop: boolean;
}

export function resolveSpin(
  betAmount: number,
  lineTier: LineTierRow,
  specialTier: SpecialTierRow,
  config: Crazy777RtpConfig,
  isRespin = false
): ResolvedSpin {
  const isLineLoss = lineTier.key === "loss";
  const lineSymbols = isLineLoss ? buildLossLine() : buildLineForTier(lineTier.key);
  const emptyReelIndex = isLineLoss ? Math.floor(secureRandom() * 3) : null;
  const reels: [CrazySymbol, CrazySymbol, CrazySymbol][] = [
    buildReel(lineSymbols[0]),
    buildReel(lineSymbols[1]),
    buildReel(lineSymbols[2]),
  ];

  // Base Win = Pay × Bet.
  const baseWin = lineTier.key === "loss" ? 0 : Math.round((lineTier.payoutMultiplier ?? 0) * betAmount * 100) / 100;

  const isSpecialEmpty = !isRespin && specialTier.key === "specialEmpty";

  // A specialEmpty roll always renders as a half-stop (reel pauses between two symbols) for
  // suspense. If reels 1-3 already won, the shake+drop reveal must resolve onto a real bonus and
  // genuinely pay it, so a weighted-random pick among the other real special tiers stands in as
  // the reel's true target here. If reels 1-3 lost, there's nothing to reveal — the reel just
  // stays half-stopped, purely cosmetic.
  let effectiveSpecialTier = specialTier;
  if (isSpecialEmpty && baseWin > 0) {
    const realTiers = config.specialReelTiers.filter((t) => t.key !== "specialEmpty");
    if (realTiers.length > 0) effectiveSpecialTier = rollTier(realTiers);
  }

  const specialSymbol = SPECIAL_TIER_SYMBOL[effectiveSpecialTier.key] ?? randomSpecialSymbol();
  const specialReel = buildSpecialReel(specialSymbol);

  let finalWin = baseWin;
  let respinsAwarded = 0;
  let specialGlowBackdrop = false;

  // During a respin round the special reel is frozen (held on RESPIN, not re-rolled) — no
  // multiplier/bonus/celebration/re-trigger this round, it just pays the plain line win.
  if (baseWin > 0 && !isRespin) {
    specialGlowBackdrop = GLOW_BACKDROP_SPECIAL_TIERS.has(effectiveSpecialTier.key);
    switch (effectiveSpecialTier.key) {
      case "multiplier2x":
      case "multiplier5x":
      case "multiplier10x":
        finalWin = Math.round(baseWin * (effectiveSpecialTier.payoutMultiplier ?? 1) * 100) / 100;
        break;
      case "dollarPlus":
      case "doubleDollarPlus": {
        const bonus = Math.round((effectiveSpecialTier.payoutMultiplier ?? 0) * betAmount * 100) / 100;
        finalWin = Math.round((baseWin + bonus) * 100) / 100;
        break;
      }
      case "respin": {
        respinsAwarded = randomInRange(config.respinRange.min, config.respinRange.max);
        break;
      }
      default:
        // specialEmpty (only possible here if no real tiers were configured to reveal): no
        // bonus, finalWin stays = baseWin.
        break;
    }
  }

  return {
    reels,
    lineSymbols,
    specialReel,
    lineWinTierKey: isLineLoss ? null : lineTier.key,
    baseWin,
    finalWin,
    respinsAwarded,
    specialGlowBackdrop,
    emptyReelIndex,
    specialIsHalfStop: isSpecialEmpty,
  };
}
