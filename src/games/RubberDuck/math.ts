/**
 * Rubber Duck: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/RubberDuck/): change both together.
 */
import { MinRange, MinWeights, distinctPays, expectedBonusRoundTopUpX, minimumHighX, minimumWeights, planBonusRound } from "../shared/bonusRoundMinimum";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capTargetRtp, wholeX } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export type PayingSymbol =
  | "TRIPLE_7"
  | "DOUBLE_7"
  | "SEVEN"
  | "BOAT"
  | "GUN"
  | "TOOL"
  | "SHAMPOO"
  | "TOWEL"
  | "BRUSH"
  | "SAFEGUARD"
  | "CAP"
  | "POT"
  | "SOAP"
  | "SPONGE";

export type FruitSymbol = "AVOCADO" | "BANANA" | "COCONUT" | "GRAPES" | "LEMON" | "STRAWBERRY";

export type RubberDuckSymbol = PayingSymbol | "BONUS" | FruitSymbol;

export interface PositionWin {
  reelIndex: number;
  symbol: PayingSymbol;
  win: number;
}

export interface SpinEvaluation {
  positionWins: PositionWin[];
  winningPositions: number[];
  bonusCount: number;
  triggered: boolean;
  finalWin: number;
}

const PAYING_SYMBOLS: PayingSymbol[] = [
  "TRIPLE_7",
  "DOUBLE_7",
  "SEVEN",
  "BOAT",
  "GUN",
  "TOOL",
  "SHAMPOO",
  "TOWEL",
  "BRUSH",
  "SAFEGUARD",
  "CAP",
  "POT",
  "SOAP",
  "SPONGE",
];

/** Pure loss cells — never pay, never trigger anything; just filler weight on the shared
 * reel-strip table. */
const FRUIT_SYMBOLS: FruitSymbol[] = ["AVOCADO", "BANANA", "COCONUT", "GRAPES", "LEMON", "STRAWBERRY"];

const BONUS_SYMBOL: RubberDuckSymbol = "BONUS";

const REEL_COUNT = 5;

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/** 3+ BONUS cells anywhere among the 5 reels triggers free spins — 15 on a base spin, or +10
 * more (added to whatever's left, not a fresh batch) if it lands again while already inside a
 * free-spins round. Not admin-tunable — same "fixed feature constants, only the paytable's
 * frequencies/payouts are admin-editable" choice Fruity777's free-spin count range uses. */
const FREE_SPIN_TRIGGER_COUNT = 3;

export const FREE_SPINS_BASE = 15;

export const FREE_SPINS_RETRIGGER = 10;

/** Every win pays 3x while a free-spins round is active. */
const FREE_SPIN_WIN_MULTIPLIER = 3;

/** Safety cap on one round's planned spins (retriggers included) — never reached at sane weights. */
const MAX_PLANNED_FREE_SPINS = 500;

/** The exact per-hit values — one flat number per symbol (no 3/4/5-of-a-kind tiers; a single
 * landed cell already pays this in full). */
const DEFAULT_PAYOUTS: Record<PayingSymbol, number> = {
  TRIPLE_7: 4500,
  DOUBLE_7: 2500,
  SEVEN: 1250,
  BOAT: 400,
  GUN: 200,
  TOOL: 160,
  SHAMPOO: 100,
  TOWEL: 40,
  BRUSH: 20,
  SAFEGUARD: 10,
  CAP: 5,
  POT: 3,
  SOAP: 2,
  SPONGE: 1,
};

/** Default reel-strip weights (percent, one row per symbol, summing to 100 across all 21). The
 * common symbols pay little (Sponge 1x … Brush 20x) so ~35% of spins win (~65% lose), and these
 * weights land on the 90% target as they stand: ~82.6 points from the base game (of which the
 * Towel-and-up symbols are ~12) plus ~7.4 from free spins. */
const DEFAULT_WEIGHTS: Record<RubberDuckSymbol, number> = {
  TRIPLE_7: 0.0000217,
  DOUBLE_7: 0.0000435,
  SEVEN: 0.000127,
  BOAT: 0.000652,
  GUN: 0.00145,
  TOOL: 0.00254,
  SHAMPOO: 0.00507,
  TOWEL: 0.0145,
  BRUSH: 0.05,
  SAFEGUARD: 0.12,
  CAP: 0.25,
  POT: 0.5,
  SOAP: 1.83,
  SPONGE: 5.5,
  BONUS: 5.985059,
  AVOCADO: 14.2900895,
  BANANA: 14.2900895,
  COCONUT: 14.2900895,
  GRAPES: 14.2900895,
  LEMON: 14.2900895,
  STRAWBERRY: 14.2900895,
};

export interface RubberDuckTierRow {
  key: RubberDuckSymbol;
  frequencyPercent: number;
  /** null for BONUS and the 6 fruit symbols — only the 14 paying symbols have a direct payout. */
  payoutMultiplier: number | null;
}

export interface RubberDuckRtpConfig {
  targetRtpPercent: number;
  tiers: RubberDuckTierRow[];
  /** Free spins round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
}

export const DEFAULT_RUBBERDUCK_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

const ALL_SYMBOL_KEYS = Object.keys(DEFAULT_WEIGHTS) as RubberDuckSymbol[];

/** Ported verbatim from paytableConfig.ts's DEFAULT_CONFIGS["rubber-duck"] — the actual live odds
 * this game shipped with, built the same way the backend's own entry was: programmatically from
 * DEFAULT_WEIGHTS/DEFAULT_PAYOUTS rather than a hand-typed row list. */
const BASE_TIERS: RubberDuckTierRow[] = ALL_SYMBOL_KEYS.map((key) => ({
  key,
  frequencyPercent: DEFAULT_WEIGHTS[key],
  payoutMultiplier: (DEFAULT_PAYOUTS as Record<string, number | undefined>)[key] ?? null,
}));

export function getRubberDuckDefaultConfig(): RubberDuckRtpConfig {
  return applyHouseRules({
    targetRtpPercent: DEFAULT_RUBBERDUCK_TARGET_RTP_PERCENT,
    tiers: BASE_TIERS.map((t) => ({ ...t })),
  });
}

/** House rules (see shared/rtpRules.ts): every pay a whole-number x of the bet, target capped at
 * 90%, and the RTP matched by re-fitting frequencies (never the pays) — applied to the default and
 * to any saved config, so one saved before these rules still plays by them. */
function applyHouseRules(input: RubberDuckRtpConfig): RubberDuckRtpConfig {
  const config: RubberDuckRtpConfig = {
    ...input,
    targetRtpPercent: capTargetRtp(input.targetRtpPercent),
    tiers: input.tiers.map((t) => ({ ...t, payoutMultiplier: wholeX(t.payoutMultiplier) })),
  };
  const rtp = computeRubberDuckRtpPercent(config);
  if (!Number.isFinite(rtp) || rtp <= 0 || Math.abs(rtp - config.targetRtpPercent) < 0.05) return config;
  return { ...config, tiers: fitRubberDuckTiersToTarget(config.tiers, config.targetRtpPercent, config.freeSpinMinRange) };
}

function isValidConfig(value: unknown): value is RubberDuckRtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.targetRtpPercent === "number" &&
    Array.isArray(v.tiers) &&
    v.tiers.length > 0
  );
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getRubberDuckRtpConfig(saved: unknown): RubberDuckRtpConfig {
  return applyHouseRules(isValidConfig(saved) ? saved : getRubberDuckDefaultConfig());
}

function nChooseK(n: number, k: number): number {
  let result = 1;
  for (let i = 0; i < k; i++) result = (result * (n - i)) / (i + 1);
  return result;
}

export function computeRubberDuckRtpPercent(config: RubberDuckRtpConfig): number {
  const weightOf = (symbol: string): number => config.tiers.find((t) => t.key === symbol)?.frequencyPercent ?? 0;
  const payoutOf = (symbol: string): number =>
    config.tiers.find((t) => t.key === symbol)?.payoutMultiplier ?? (DEFAULT_PAYOUTS as Record<string, number | undefined>)[symbol] ?? 0;

  const perReelEV = PAYING_SYMBOLS.reduce((sum, symbol) => sum + (weightOf(symbol) / 100) * payoutOf(symbol), 0);
  const baseRtp = REEL_COUNT * perReelEV;

  const pBonus = weightOf(BONUS_SYMBOL) / 100;
  let pTrig = 0;
  for (let k = FREE_SPIN_TRIGGER_COUNT; k <= REEL_COUNT; k++) {
    pTrig += nChooseK(REEL_COUNT, k) * Math.pow(pBonus, k) * Math.pow(1 - pBonus, REEL_COUNT - k);
  }

  const avgFreeSpins = FREE_SPINS_BASE * (1 + pTrig * FREE_SPINS_RETRIGGER);
  const freeSpinRtp = pTrig * avgFreeSpins * (FREE_SPIN_WIN_MULTIPLIER * baseRtp);

  // Round minimum: each round pays at least a random 4x-10x — the exact expected top-up over its
  // natural wins (see shared/bonusRoundMinimum.ts). Computed on the base 15 spins: a retriggered
  // round has 25+ spins at 3x pays and is never short in practice.
  const minimumRtp = pTrig * freeRoundTopUpX(weightOf, payoutOf, minimumWeights(config.freeSpinMinRange));

  return (baseRtp + freeSpinRtp + minimumRtp) * 100;
}

/** Pays (x of the bet) a top-up can land: one paying symbol on one reel, at the free-spin 3x. */
function freeTopUpPays(payoutOf: (symbol: string) => number): number[] {
  return distinctPays(PAYING_SYMBOLS.map((s) => payoutOf(s) * FREE_SPIN_WIN_MULTIPLIER));
}

/** Exact expected top-up of one round (x of the bet). A free spin's pay is the sum of 5
 * independent reels; anything at or above the highest minimum is lumped together (it can never
 * need a top-up — see expectedBonusRoundTopUpX). */
function freeRoundTopUpX(weightOf: (symbol: string) => number, payoutOf: (symbol: string) => number, weights: MinWeights): number {
  const ceiling = minimumHighX(weights);
  const totalWeight = [...PAYING_SYMBOLS, BONUS_SYMBOL, ...FRUIT_SYMBOLS].reduce((sum, s) => sum + weightOf(s), 0);
  if (totalWeight <= 0) return 0;
  const reel = new Map<number, number>();
  const addTo = (m: Map<number, number>, pay: number, p: number) => m.set(pay, (m.get(pay) ?? 0) + p);
  let payingP = 0;
  for (const s of PAYING_SYMBOLS) {
    const pay = payoutOf(s) * FREE_SPIN_WIN_MULTIPLIER;
    if (pay <= 0) continue;
    const p = weightOf(s) / totalWeight;
    payingP += p;
    addTo(reel, Math.min(pay, ceiling), p);
  }
  addTo(reel, 0, Math.max(0, 1 - payingP));
  let spin = new Map<number, number>([[0, 1]]);
  for (let r = 0; r < REEL_COUNT; r++) {
    const next = new Map<number, number>();
    for (const [a, pa] of spin) for (const [b, pb] of reel) addTo(next, Math.min(a + b, ceiling), pa * pb);
    spin = next;
  }
  const outcomes = [...spin].map(([pay, p]) => ({ pay, p }));
  return expectedBonusRoundTopUpX(outcomes, freeTopUpPays(payoutOf), [FREE_SPINS_BASE], weights);
}

/** One planned free spin. `pay` is in x of the bet (free-spin 3x included). */
interface PlannedFreeSpin {
  reels: RubberDuckSymbol[];
  pay: number;
  triggered: boolean;
}

function plannedSpin(reels: RubberDuckSymbol[], paytable: Partial<Record<PayingSymbol, number>>): PlannedFreeSpin {
  const evaluation = evaluateSpin(reels, paytable, 1, true);
  return { reels, pay: evaluation.finalWin, triggered: evaluation.triggered };
}

/** The same spin's reels rebuilt to pay exactly `pay`: its paying reels turn to fruit, then one
 * fruit reel shows the symbol worth `pay` (BONUS reels are left alone — it had under 3). */
function topUpSpin(
  replaced: PlannedFreeSpin,
  pay: number,
  paytable: Partial<Record<PayingSymbol, number>>,
  only?: PayingSymbol
): PlannedFreeSpin {
  const symbol = PAYING_SYMBOLS.find((s) => (!only || s === only) && (paytable[s] ?? 0) * FREE_SPIN_WIN_MULTIPLIER === pay);
  if (!symbol) return replaced;
  const randomFruit = () => FRUIT_SYMBOLS[Math.floor(secureRandom() * FRUIT_SYMBOLS.length)];
  const reels = replaced.reels.map((s) => ((PAYING_SYMBOLS as string[]).includes(s) ? randomFruit() : s));
  const fruitSlots = reels.map((s, i) => (FRUIT_SYMBOLS.includes(s as FruitSymbol) ? i : -1)).filter((i) => i >= 0);
  const slot = fruitSlots.length > 0 ? fruitSlots[Math.floor(secureRandom() * fruitSlots.length)] : 0;
  reels[slot] = symbol;
  return plannedSpin(capRepeatedFruits(reels), paytable);
}

/** Decides a whole free-spins round up front — the base 15 spins plus every retrigger's 10. */
export function planFreeRound(config: RubberDuckRtpConfig, paytable: Partial<Record<PayingSymbol, number>>): PlannedFreeSpin[] {
  const rolled: PlannedFreeSpin[] = [];
  let queued = FREE_SPINS_BASE;
  while (queued > 0 && rolled.length < MAX_PLANNED_FREE_SPINS) {
    const spin = plannedSpin(drawReels(config.tiers), paytable);
    rolled.push(spin);
    queued -= 1;
    if (spin.triggered) queued += FREE_SPINS_RETRIGGER;
  }
  const payoutOf = (s: string) => paytable[s as PayingSymbol] ?? 0;
  return planBonusRound(
    rolled,
    (s) => s.pay,
    freeTopUpPays(payoutOf),
    (pay, replaced) => topUpSpin(replaced, pay, paytable),
    (s) => !s.triggered,
    undefined,
    minimumWeights(config.freeSpinMinRange),
    {
      // Varied top-ups: any paying symbol, never the same symbol twice; none wins 3 spins in a row.
      wins: PAYING_SYMBOLS.map((s) => ({ pay: (paytable[s] ?? 0) * FREE_SPIN_WIN_MULTIPLIER, id: s })).filter((w) => w.pay > 0),
      build: (win, replaced) => topUpSpin(replaced, win.pay, paytable, win.id as PayingSymbol),
      keyOf: (spin) => {
        let best: PayingSymbol | null = null;
        for (const s of spin.reels) {
          const pay = (PAYING_SYMBOLS as string[]).includes(s) ? paytable[s as PayingSymbol] ?? 0 : 0;
          if (pay > 0 && (!best || pay > (paytable[best] ?? 0))) best = s as PayingSymbol;
        }
        return best;
      },
    }
  );
}

/** Repeatedly rescales the paying rows until the RTP lands on `target` — the round-minimum term
 * isn't linear in the scale, so one proportional pass can miss slightly. */
export function fitRubberDuckTiersToTarget(tiers: RubberDuckTierRow[], target: number, freeSpinMinRange?: MinRange): RubberDuckTierRow[] {
  let current = tiers;
  for (let i = 0; i < 30; i++) {
    const rtp = computeRubberDuckRtpPercent({ targetRtpPercent: target, tiers: current, freeSpinMinRange });
    if (!Number.isFinite(rtp) || rtp <= 0 || Math.abs(rtp - target) < 0.005) break;
    current = rescaleRubberDuckTiers(current, target / rtp);
  }
  return current;
}

/** Rescales the 14 paying symbols' frequencies to land on a new target. Unlike most other games'
 * rescale, this lands exactly on target in a single pass: the free-spin RTP term above is
 * multiplicatively tied to baseRtp (not an independent additive term like Gems Deluxe's bonus
 * pool), since BONUS's own frequency is never touched here — so scaling baseRtp by `scale` scales
 * the whole formula by the same `scale`. Unlike every other game here, there's no single "loss"
 * key to absorb the remainder — the 6 fruit symbols jointly play that role, so the leftover is
 * split evenly across them (preserving their equal-weight symmetry from the shipped defaults).
 * BONUS's own frequency is never touched by this. */
export function rescaleRubberDuckTiers(tiers: RubberDuckTierRow[], scale: number): RubberDuckTierRow[] {
  const scaled = tiers.map((t) =>
    t.payoutMultiplier !== null ? { ...t, frequencyPercent: Math.max(0, t.frequencyPercent * scale) } : t
  );
  const nonFruitSum = scaled.reduce((sum, t) => (FRUIT_SYMBOLS.includes(t.key as FruitSymbol) ? sum : sum + t.frequencyPercent), 0);
  const fruitShare = Math.max(0, (100 - nonFruitSum) / FRUIT_SYMBOLS.length);
  return scaled.map((t) => (FRUIT_SYMBOLS.includes(t.key as FruitSymbol) ? { ...t, frequencyPercent: fruitShare } : t));
}

/** Weighted-random symbol pick from the admin-configured tiers table. */
function weightedSymbol(tiers: RubberDuckTierRow[]): RubberDuckSymbol {
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = secureRandom() * total;
  for (const tier of tiers) {
    roll -= tier.frequencyPercent;
    if (roll < 0) return tier.key;
  }
  return tiers[tiers.length - 1].key;
}

/** Each of the 5 reels draws independently from the exact same weighted table — every symbol can
 * land anywhere. */
export function drawReels(tiers: RubberDuckTierRow[]): RubberDuckSymbol[] {
  const reels: RubberDuckSymbol[] = [];
  for (let i = 0; i < REEL_COUNT; i++) reels.push(weightedSymbol(tiers));
  return capRepeatedFruits(reels);
}

/** The same never-paying fruit may show on at most this many reels in one spin. */
const MAX_SAME_FRUIT = 2;

/** No fruit (they never pay) shows more than MAX_SAME_FRUIT times on one spin — 3 matching fruits
 * would look like a win that pays nothing. Each extra copy becomes a different fruit that's still
 * under the cap (6 fruits, 5 reels, so there's always one). Fruit only ever swaps for fruit, so
 * what the spin pays, BONUS triggers and the RTP are all unchanged. */
function capRepeatedFruits(reels: RubberDuckSymbol[]): RubberDuckSymbol[] {
  const isFruit = (s: RubberDuckSymbol) => FRUIT_SYMBOLS.includes(s as FruitSymbol);
  const counts = new Map<RubberDuckSymbol, number>();
  return reels.map((symbol) => {
    if (!isFruit(symbol)) return symbol;
    let chosen = symbol;
    if ((counts.get(symbol) ?? 0) >= MAX_SAME_FRUIT) {
      const open = FRUIT_SYMBOLS.filter((f) => (counts.get(f) ?? 0) < MAX_SAME_FRUIT);
      chosen = open[Math.floor(secureRandom() * open.length)] ?? symbol;
    }
    counts.set(chosen, (counts.get(chosen) ?? 0) + 1);
    return chosen;
  });
}

export function paytableFrom(config: RubberDuckRtpConfig): Partial<Record<PayingSymbol, number>> {
  const table: Partial<Record<PayingSymbol, number>> = { ...DEFAULT_PAYOUTS };
  for (const tier of config.tiers) {
    if (tier.payoutMultiplier !== null && (PAYING_SYMBOLS as string[]).includes(tier.key)) {
      table[tier.key as PayingSymbol] = tier.payoutMultiplier;
    }
  }
  return table;
}

/** Every reel is evaluated independently — no adjacency/matching requirement at all. BONUS never
 * contributes cash here; its only effect is bonusCount/triggered. */
export function evaluateSpin(
  reels: RubberDuckSymbol[],
  paytable: Partial<Record<PayingSymbol, number>>,
  bet: number,
  isFreeSpin: boolean
): SpinEvaluation {
  const scale = isFreeSpin ? FREE_SPIN_WIN_MULTIPLIER : 1;
  const positionWins: PositionWin[] = [];
  const winningPositions: number[] = [];
  let bonusCount = 0;
  let finalWin = 0;

  reels.forEach((symbol, reelIndex) => {
    if (symbol === BONUS_SYMBOL) {
      bonusCount += 1;
      return;
    }
    const payout = paytable[symbol as PayingSymbol];
    if (!payout) return; // fruit symbol (or a paying symbol an admin zeroed out) — no win
    const win = Math.round(payout * bet * scale * 100) / 100;
    positionWins.push({ reelIndex, symbol: symbol as PayingSymbol, win });
    winningPositions.push(reelIndex);
    finalWin += win;
  });

  return {
    positionWins,
    winningPositions,
    bonusCount,
    triggered: bonusCount >= FREE_SPIN_TRIGGER_COUNT,
    finalWin: Math.round(finalWin * 100) / 100,
  };
}
