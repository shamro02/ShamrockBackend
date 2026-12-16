/**
 * Shamrock Spin: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/ShamrockSpin/): change both together.
 */
import { BONUS_ROUND_MIN_LOW_X, BONUS_ROUND_MIN_WEIGHTS, MinRange, MinWeights, distinctPays, expectedTopUpAtRoundEndX, minimumHighX, minimumWeights, planBonusRound } from "../shared/bonusRoundMinimum";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capLossPercent, capTargetRtp, wholeX } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export type SlotSymbol =
  | "SHAMROCK_WILD"
  | "SHAMROCK_1"
  | "SHAMROCK_2"
  | "SHAMROCK_3"
  | "SHAMROCK_4"
  | "GREEN_SEVEN"
  | "ORANGE_SEVEN"
  | "YELLOW_SEVEN"
  | "TRIPLE_BAR"
  | "DOUBLE_BAR"
  | "SINGLE_BAR";

export type WinRuleId =
  | "WILD_JACKPOT"
  | "GREEN_SEVEN"
  | "ORANGE_SEVEN"
  | "YELLOW_SEVEN"
  | "TRIPLE_BAR"
  | "DOUBLE_BAR"
  | "SINGLE_BAR"
  | "ANY_SEVENS"
  | "ANY_BARS"
  | "TWO_WILDS"
  | "ONE_WILD";

/** Every winning line combo, in paytable order (highest pay first). */
export const WIN_RULE_IDS: WinRuleId[] = [
  "WILD_JACKPOT",
  "GREEN_SEVEN",
  "ORANGE_SEVEN",
  "YELLOW_SEVEN",
  "TRIPLE_BAR",
  "DOUBLE_BAR",
  "SINGLE_BAR",
  "ANY_SEVENS",
  "ANY_BARS",
  "TWO_WILDS",
  "ONE_WILD",
];

/** All 5 Shamrock Spin variants are wild, substituting for Seven- and Bar-family symbols. */
const WILD_SYMBOLS: ReadonlySet<SlotSymbol> = new Set([
  "SHAMROCK_WILD",
  "SHAMROCK_1",
  "SHAMROCK_2",
  "SHAMROCK_3",
  "SHAMROCK_4",
]);

const SEVEN_SYMBOLS: ReadonlySet<SlotSymbol> = new Set(["GREEN_SEVEN", "ORANGE_SEVEN", "YELLOW_SEVEN"]);

const BAR_SYMBOLS: ReadonlySet<SlotSymbol> = new Set(["TRIPLE_BAR", "DOUBLE_BAR", "SINGLE_BAR"]);

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

export const MAX_TOTAL_FREE_SPINS = 29;

/** Odds of each Shamrock variant whenever a wild is placed on the reels (see `randomWild`), and
 * the free spins each one awards — shared with the RTP formula so it can count the free spins a
 * wild-containing line win also hands out. */
const WILD_WEIGHTS: { symbol: SlotSymbol; weight: number }[] = [
  { symbol: "SHAMROCK_1", weight: 0.35 },
  { symbol: "SHAMROCK_2", weight: 0.3 },
  { symbol: "SHAMROCK_3", weight: 0.2 },
  { symbol: "SHAMROCK_4", weight: 0.1 },
  { symbol: "SHAMROCK_WILD", weight: 0.05 },
];

/** How many wilds each rule's line carries — every wild on the reels also awards free spins. */
const RULE_WILD_COUNT: Partial<Record<WinRuleId, number>> = { WILD_JACKPOT: 3, TWO_WILDS: 2, ONE_WILD: 1 };

export type OutcomeKey = "loss" | "freeSpin" | WinRuleId;

export interface ShamrockOutcomeRow {
  key: OutcomeKey;
  frequencyPercent: number;
  payoutMultiplier: number | null;
  freeSpinPayoutMultiplier: number | null;
}

export interface ShamrockRtpConfig {
  targetRtpPercent: number;
  freeSpinsGranted: number;
  outcomes: ShamrockOutcomeRow[];
  /** Free spins round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
}

export const DEFAULT_SHAMROCK_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

/** Default per-symbol odds and x values — used exactly as written (no rescaling). Frequencies
 * sum to 100%. The Free Spin trigger frequency is solved so the default lands at 90% RTP, given
 * that its payline Shamrocks also pay a line win and every round wins at least once. */
const BASE_OUTCOMES: ShamrockOutcomeRow[] = [
  { key: "loss", frequencyPercent: 78.4193, payoutMultiplier: null, freeSpinPayoutMultiplier: null },
  { key: "freeSpin", frequencyPercent: 5.5826, payoutMultiplier: null, freeSpinPayoutMultiplier: null },
  { key: "WILD_JACKPOT", frequencyPercent: 0.0057, payoutMultiplier: 20, freeSpinPayoutMultiplier: 20 },
  { key: "GREEN_SEVEN", frequencyPercent: 0.0114, payoutMultiplier: 15, freeSpinPayoutMultiplier: 15 },
  { key: "ORANGE_SEVEN", frequencyPercent: 0.0171, payoutMultiplier: 12, freeSpinPayoutMultiplier: 12 },
  { key: "YELLOW_SEVEN", frequencyPercent: 0.0285, payoutMultiplier: 10, freeSpinPayoutMultiplier: 10 },
  { key: "TRIPLE_BAR", frequencyPercent: 0.5691, payoutMultiplier: 8, freeSpinPayoutMultiplier: 8 },
  { key: "DOUBLE_BAR", frequencyPercent: 1.1382, payoutMultiplier: 6, freeSpinPayoutMultiplier: 6 },
  { key: "SINGLE_BAR", frequencyPercent: 1.7074, payoutMultiplier: 4, freeSpinPayoutMultiplier: 4 },
  { key: "ANY_SEVENS", frequencyPercent: 2.2765, payoutMultiplier: 5, freeSpinPayoutMultiplier: 5 },
  { key: "ANY_BARS", frequencyPercent: 2.8456, payoutMultiplier: 3, freeSpinPayoutMultiplier: 3 },
  { key: "TWO_WILDS", frequencyPercent: 3.4147, payoutMultiplier: 2, freeSpinPayoutMultiplier: 2 },
  { key: "ONE_WILD", frequencyPercent: 3.9839, payoutMultiplier: 1, freeSpinPayoutMultiplier: 1 },
];

const DEFAULT_FREE_SPINS_GRANTED = 3;

/** Every free-spin round's own spins pay at least a random 4x-10x of its bet in total (see
 * shared/bonusRoundMinimum.ts) — fixed, not admin-editable. */
export const FREE_SPIN_MIN_WIN_MULTIPLIER = BONUS_ROUND_MIN_LOW_X;

export function getShamrockDefaultConfig(): ShamrockRtpConfig {
  return fitConfigToItsTarget({
    targetRtpPercent: DEFAULT_SHAMROCK_TARGET_RTP_PERCENT,
    freeSpinsGranted: DEFAULT_FREE_SPINS_GRANTED,
    outcomes: BASE_OUTCOMES.map((o) => ({ ...o })),
  });
}

/** Old tier-based configs (with `tiers`/`ruleTierMap`) fail this and fall back to the default. */
function isValidConfig(value: unknown): value is ShamrockRtpConfig {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.targetRtpPercent !== "number" || typeof v.freeSpinsGranted !== "number") return false;
  if (!Array.isArray(v.outcomes)) return false;
  const keys = new Set((v.outcomes as ShamrockOutcomeRow[]).map((o) => o?.key));
  return keys.has("loss") && keys.has("freeSpin") && WIN_RULE_IDS.every((id) => keys.has(id));
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getShamrockRtpConfig(saved: unknown): ShamrockRtpConfig {
  return fitConfigToItsTarget(isValidConfig(saved) ? saved : getShamrockDefaultConfig());
}

/** Keeps a config's real RTP on its own target: a config saved before the free-spin round minimum
 * was fixed at 1x (or the built-in default) pays a little differently now, so its winning rows are
 * rescaled back onto targetRtpPercent. A config already on target is returned untouched. */
function fitConfigToItsTarget(input: ShamrockRtpConfig): ShamrockRtpConfig {
  // House rules (see shared/rtpRules.ts): whole-number pays, target capped at 90%.
  const config: ShamrockRtpConfig = {
    ...input,
    targetRtpPercent: capTargetRtp(input.targetRtpPercent),
    outcomes: input.outcomes.map((o) => ({
      ...o,
      payoutMultiplier: wholeX(o.payoutMultiplier),
      freeSpinPayoutMultiplier: wholeX(o.freeSpinPayoutMultiplier),
    })),
  };
  const weights = minimumWeights(config.freeSpinMinRange);
  const rtp = computeRtpFromOutcomes(config.outcomes, config.freeSpinsGranted, FREE_SPIN_MIN_WIN_MULTIPLIER, weights);
  const fitted =
    !Number.isFinite(rtp) || rtp <= 0 || Math.abs(rtp - config.targetRtpPercent) < 0.05
      ? config.outcomes
      : fitShamrockOutcomesToTarget(config.outcomes, config.freeSpinsGranted, FREE_SPIN_MIN_WIN_MULTIPLIER, config.targetRtpPercent, weights);
  // at most MAX_LOSS_PERCENT of spins lose (shared/rtpRules.ts) — the freeSpin row keeps its frequency
  const outcomes = capLossPercent(
    fitted,
    (o) => computeRtpFromOutcomes(o, config.freeSpinsGranted, FREE_SPIN_MIN_WIN_MULTIPLIER, weights),
    config.targetRtpPercent
  );
  return { ...config, outcomes };
}

/** The x value a rule pays in the base game or during free spins. */
export function getRulePayout(config: ShamrockRtpConfig, ruleId: WinRuleId, freeSpin: boolean): number {
  const row = config.outcomes.find((o) => o.key === ruleId);
  if (!row) return 0;
  return (freeSpin ? row.freeSpinPayoutMultiplier ?? row.payoutMultiplier : row.payoutMultiplier) ?? 0;
}

/** The numbered Shamrocks the Free Spin trigger puts on the payline to award `granted` spins —
 * each option is the face values of the Shamrocks placed (1-3 of them), with its own odds. Shared
 * by buildFreeSpinGrid and the RTP formula, which needs it because Shamrocks are wild: the
 * trigger's Shamrocks always form a line win too (1 = ONE_WILD, 2 = TWO_WILDS, 3 = WILD_JACKPOT). */
function freeSpinTriggerCombos(granted: number): { values: number[]; weight: number }[] {
  const n = Math.min(Math.max(Math.round(granted) || 3, 1), 12);
  switch (n) {
    case 1:
      return [{ values: [1], weight: 1 }];
    case 2:
      return [
        { values: [2], weight: 0.5 },
        { values: [1, 1], weight: 0.5 },
      ];
    case 3:
      return [
        { values: [3], weight: 0.5 },
        { values: [1, 2], weight: 0.5 },
      ];
    case 4:
      return [
        { values: [4], weight: 0.5 },
        { values: [2, 2], weight: 0.5 },
      ];
    default: {
      // 5-12: fewest Shamrocks that can hold n (each worth at most 4), split as evenly as possible.
      const count = Math.ceil(n / 4);
      const values = Array.from({ length: count }, (_, i) => Math.floor(n / count) + (i < n % count ? 1 : 0));
      return [{ values, weight: 1 }];
    }
  }
}

const RULE_FOR_WILD_COUNT: Record<number, WinRuleId> = { 1: "ONE_WILD", 2: "TWO_WILDS", 3: "WILD_JACKPOT" };

/** Average x value the Free Spin trigger's own payline pays (see freeSpinTriggerCombos). */
function triggerLinePayout(outcomes: ShamrockOutcomeRow[], freeSpinsGranted: number, freeSpin: boolean): number {
  return freeSpinTriggerCombos(freeSpinsGranted).reduce((sum, c) => {
    const row = outcomes.find((o) => o.key === RULE_FOR_WILD_COUNT[c.values.length]);
    const pay = (freeSpin ? row?.freeSpinPayoutMultiplier ?? row?.payoutMultiplier : row?.payoutMultiplier) ?? 0;
    return sum + c.weight * pay;
  }, 0);
}

const AVG_FREE_SPINS_PER_WILD = WILD_WEIGHTS.reduce((sum, w) => sum + w.weight * getShamrockFreeSpinsValue(w.symbol), 0);

/** Expected free spins awarded by one spin rolled from `outcomes` (frequencies as fractions of
 * `total`): the Free Spin trigger itself plus the wilds any wild-containing line win carries. */
function expectedFreeSpinsPerSpin(
  outcomes: ShamrockOutcomeRow[],
  freeSpinsGranted: number,
  freeSpinWeight: number
): { spins: number; total: number } {
  const total = outcomes.reduce((sum, o) => sum + (o.key === "freeSpin" ? o.frequencyPercent * freeSpinWeight : o.frequencyPercent), 0);
  if (total <= 0) return { spins: 0, total: 1 };
  let spins = 0;
  for (const o of outcomes) {
    if (o.key === "freeSpin") spins += ((o.frequencyPercent * freeSpinWeight) / total) * freeSpinsGranted;
    else if (o.key !== "loss") spins += (o.frequencyPercent / total) * (RULE_WILD_COUNT[o.key] ?? 0) * AVG_FREE_SPINS_PER_WILD;
  }
  return { spins, total };
}

/** Odds of how many free spins `wilds` randomly drawn wilds award together (see WILD_WEIGHTS). */
function wildSpinsDistribution(wilds: number): Map<number, number> {
  let dist = new Map<number, number>([[0, 1]]);
  for (let i = 0; i < wilds; i++) {
    const next = new Map<number, number>();
    for (const [spins, p] of dist) {
      for (const w of WILD_WEIGHTS) {
        const k = spins + getShamrockFreeSpinsValue(w.symbol);
        next.set(k, (next.get(k) ?? 0) + p * w.weight);
      }
    }
    dist = next;
  }
  return dist;
}

function rulePayX(outcomes: ShamrockOutcomeRow[], ruleId: WinRuleId, freeSpin: boolean): number {
  const row = outcomes.find((o) => o.key === ruleId);
  return (freeSpin ? row?.freeSpinPayoutMultiplier ?? row?.payoutMultiplier : row?.payoutMultiplier) ?? 0;
}

/** One free spin's outcomes as the round planner sees them: what it pays (x of the bet), the free
 * spins its payline Shamrocks award, and whether a top-up may replace it (only spins that award
 * no free spins — see planFreeRound). Free spins roll the Free Spin trigger at half weight. */
function freeSpinRoundOutcomes(
  outcomes: ShamrockOutcomeRow[],
  freeSpinsGranted: number
): { pay: number; awards: number; replaceable: boolean; p: number }[] {
  const result: { pay: number; awards: number; replaceable: boolean; p: number }[] = [];
  const total = outcomes.reduce((sum, o) => sum + (o.key === "freeSpin" ? o.frequencyPercent * 0.5 : o.frequencyPercent), 0);
  if (total <= 0) return result;
  for (const o of outcomes) {
    const p = (o.key === "freeSpin" ? o.frequencyPercent * 0.5 : o.frequencyPercent) / total;
    if (p <= 0) continue;
    if (o.key === "loss") {
      result.push({ pay: 0, awards: 0, replaceable: true, p });
    } else if (o.key === "freeSpin") {
      for (const c of freeSpinTriggerCombos(freeSpinsGranted)) {
        const awards = c.values.reduce((x, y) => x + y, 0);
        result.push({ pay: rulePayX(outcomes, RULE_FOR_WILD_COUNT[c.values.length], true), awards, replaceable: awards === 0, p: p * c.weight });
      }
    } else {
      const pay = rulePayX(outcomes, o.key, true);
      const wilds = RULE_WILD_COUNT[o.key] ?? 0;
      if (wilds === 0) result.push({ pay, awards: 0, replaceable: true, p });
      else for (const [k, pk] of wildSpinsDistribution(wilds)) result.push({ pay, awards: k, replaceable: k === 0, p: p * pk });
    }
  }
  return result;
}

/**
 * Exact expected top-up per paid spin (x of the bet): walks every round from its starting spins
 * through every retrigger, under the MAX_TOTAL_FREE_SPINS cap, exactly as planFreeRound builds it
 * — tracking only rounds still under the highest minimum (any round at or above it never needs a
 * top-up) — and adds the expected top-up where each one ends.
 */
function expectedTopUpPerPaidSpin(
  outcomes: ShamrockOutcomeRow[],
  freeSpinsGranted: number,
  startMass: Map<number, number>,
  weights: MinWeights
): number {
  const spinOutcomes = freeSpinRoundOutcomes(outcomes, freeSpinsGranted);
  const topUpPays = freeTopUpPays(outcomes);
  const ceiling = minimumHighX(weights);
  type State = { total: number; losses: number; minWin: number; remaining: number; awarded: number; p: number };
  let states = new Map<string, State>();
  const add = (map: Map<string, State>, st: State) => {
    const key = `${st.total}|${st.losses}|${st.minWin}|${st.remaining}|${st.awarded}`;
    const cur = map.get(key);
    if (cur) cur.p += st.p;
    else map.set(key, { ...st });
  };
  for (const [k, p] of startMass) {
    const start = Math.min(k, MAX_TOTAL_FREE_SPINS);
    if (start > 0 && p > 0) add(states, { total: 0, losses: 0, minWin: Infinity, remaining: start, awarded: start, p });
  }
  const endCache = new Map<string, number>();
  const endTopUp = (total: number, losses: number, minWin: number) => {
    const key = `${total}|${losses}|${minWin}`;
    if (!endCache.has(key)) endCache.set(key, expectedTopUpAtRoundEndX(topUpPays, total, losses, minWin, weights));
    return endCache.get(key)!;
  };
  let expected = 0;
  for (let step = 0; step < 10 * MAX_TOTAL_FREE_SPINS && states.size > 0; step++) {
    const next = new Map<string, State>();
    for (const st of states.values()) {
      for (const o of spinOutcomes) {
        const total = st.total + o.pay;
        if (total >= ceiling - 1e-9) continue;
        const losses = Math.min(2, st.losses + (o.pay <= 0 && o.replaceable ? 1 : 0));
        const minWin = o.replaceable && o.pay > 0 ? Math.min(st.minWin, o.pay) : st.minWin;
        const added = Math.min(o.awards, Math.max(MAX_TOTAL_FREE_SPINS - st.awarded, 0));
        const remaining = st.remaining - 1 + added;
        const p = st.p * o.p;
        if (remaining <= 0) expected += p * endTopUp(total, losses, minWin);
        else add(next, { total, losses, minWin, remaining, awarded: st.awarded + added, p });
      }
    }
    states = next;
  }
  return expected;
}

/** Pays a top-up spin can land: every winning line, built from the plain Shamrock Spin wild where
 * a wild is needed so it never awards free spins (see buildGuaranteedGrid). */
function freeTopUpPays(outcomes: ShamrockOutcomeRow[]): number[] {
  return distinctPays(WIN_RULE_IDS.map((id) => rulePayX(outcomes, id, true)));
}

/** RTP of one base-game spin plus the free-spin round it may start (retriggers included — free
 * spins roll the Free Spin trigger at half weight, see `rollOutcome`). Each round is worth its
 * spins plus every spin they retrigger (`perSpin`, a geometric series — the 29-free-spin cap is
 * ignored there, so it slightly overestimates when retriggers are frequent), and — when a minimum
 * is on (`freeSpinMinWin` > 0) — the exact expected top-up to the random 4x-10x minimum over the
 * whole round as planFreeRound builds it (expectedTopUpPerPaidSpin). */
function computeRtpFromOutcomes(
  outcomes: ShamrockOutcomeRow[],
  freeSpinsGranted: number,
  freeSpinMinWin: number,
  weights: MinWeights = BONUS_ROUND_MIN_WEIGHTS
): number {
  const base = expectedFreeSpinsPerSpin(outcomes, freeSpinsGranted, 1);
  const free = expectedFreeSpinsPerSpin(outcomes, freeSpinsGranted, 0.5);
  const freeWeight = (o: ShamrockOutcomeRow) => (o.key === "freeSpin" ? o.frequencyPercent * 0.5 : o.frequencyPercent);
  // The trigger's payline Shamrocks are wild, so the trigger also pays a line win.
  const linePay = (o: ShamrockOutcomeRow, freeSpin: boolean): number =>
    o.key === "freeSpin"
      ? triggerLinePayout(outcomes, freeSpinsGranted, freeSpin)
      : ((freeSpin ? o.freeSpinPayoutMultiplier ?? o.payoutMultiplier : o.payoutMultiplier) ?? 0);

  let baseRtp = 0;
  let freeSpinRtp = 0;
  for (const o of outcomes) {
    baseRtp += (o.frequencyPercent / base.total) * linePay(o, false);
    freeSpinRtp += (freeWeight(o) / free.total) * linePay(o, true);
  }
  // Value of one free spin plus every free spin it retriggers — geometric series.
  const perSpin = free.spins < 1 ? freeSpinRtp / (1 - free.spins) : Infinity;

  // Rounds start from the Free Spin trigger or from a wild line win (one spin per wild's number).
  const startMass = new Map<number, number>();
  const addStart = (k: number, p: number) => startMass.set(k, (startMass.get(k) ?? 0) + p);
  for (const o of outcomes) {
    const p = o.frequencyPercent / base.total;
    if (o.key === "freeSpin") {
      for (const c of freeSpinTriggerCombos(freeSpinsGranted)) addStart(c.values.reduce((a, b) => a + b, 0), p * c.weight);
    }
    const wilds = o.key === "loss" || o.key === "freeSpin" ? 0 : RULE_WILD_COUNT[o.key] ?? 0;
    if (wilds > 0) {
      for (const [k, pk] of wildSpinsDistribution(wilds)) if (k > 0) addStart(k, p * pk);
    }
  }
  let roundsRtp = 0;
  for (const [k, p] of startMass) roundsRtp += p * k * perSpin;
  if (freeSpinMinWin > 0) roundsRtp += expectedTopUpPerPaidSpin(outcomes, freeSpinsGranted, startMass, weights);
  lastRoundsRtp = roundsRtp * 100;
  return (baseRtp + roundsRtp) * 100;
}

/** The free spins part of the last computeRtpFromOutcomes call (see computeShamrockFreeSpinsRtpPercent). */
let lastRoundsRtp = 0;

/** Scales every winning row's frequency by `scale` (clamped at 0; `freeSpin` is untouched), then
 * `loss` absorbs whatever's left so frequencies still sum to exactly 100%. */
export function rescaleShamrockOutcomes(outcomes: ShamrockOutcomeRow[], scale: number): ShamrockOutcomeRow[] {
  const scaled = outcomes.map((o) =>
    o.payoutMultiplier !== null ? { ...o, frequencyPercent: Math.max(0, o.frequencyPercent * scale) } : o
  );
  const nonLossSum = scaled.reduce((sum, o) => (o.key === "loss" ? sum : sum + o.frequencyPercent), 0);
  return scaled.map((o) => (o.key === "loss" ? { ...o, frequencyPercent: Math.max(0, 100 - nonLossSum) } : o));
}

/** Repeatedly rescales the winning rows until the RTP lands on `target` — RTP isn't linear in the
 * scale (wild wins also award free spins), so a single proportional rescale can miss slightly. */
export function fitShamrockOutcomesToTarget(
  outcomes: ShamrockOutcomeRow[],
  freeSpinsGranted: number,
  freeSpinMinWin: number,
  target: number,
  weights: MinWeights = BONUS_ROUND_MIN_WEIGHTS
): ShamrockOutcomeRow[] {
  let current = rescaleShamrockOutcomes(outcomes, 1);
  for (let i = 0; i < 30; i++) {
    const rtp = computeRtpFromOutcomes(current, freeSpinsGranted, freeSpinMinWin, weights);
    if (!Number.isFinite(rtp) || rtp <= 0 || Math.abs(rtp - target) < 0.01) break;
    current = rescaleShamrockOutcomes(current, target / rtp);
  }
  const round = (o: ShamrockOutcomeRow) => ({ ...o, frequencyPercent: Math.round(o.frequencyPercent * 10000) / 10000 });
  return rescaleShamrockOutcomes(current.map(round), 1).map(round);
}

const REGULAR_SYMBOLS: SlotSymbol[] = [
  "GREEN_SEVEN",
  "ORANGE_SEVEN",
  "YELLOW_SEVEN",
  "TRIPLE_BAR",
  "DOUBLE_BAR",
  "SINGLE_BAR",
];

function randomRegularSymbol(): SlotSymbol {
  return REGULAR_SYMBOLS[Math.floor(secureRandom() * REGULAR_SYMBOLS.length)];
}

function randomWild(): SlotSymbol {
  let roll = secureRandom();
  for (const w of WILD_WEIGHTS) {
    roll -= w.weight;
    if (roll < 0) return w.symbol;
  }
  return WILD_WEIGHTS[WILD_WEIGHTS.length - 1].symbol;
}

function randomSeven(exclude?: SlotSymbol): SlotSymbol {
  const sevens = [...SEVEN_SYMBOLS].filter((s) => s !== exclude);
  return sevens[Math.floor(secureRandom() * sevens.length)];
}

function randomBar(exclude?: SlotSymbol): SlotSymbol {
  const bars = [...BAR_SYMBOLS].filter((s) => s !== exclude);
  return bars[Math.floor(secureRandom() * bars.length)];
}

export function isShamrockSymbol(symbol: SlotSymbol): boolean {
  return WILD_SYMBOLS.has(symbol);
}

/**
 * Returns the free spins awarded by a Shamrock symbol.
 * Numbered shamrocks award their face value (1 to 4).
 * The plain Shamrock Spin wild is only a wild — it never awards free spins.
 */
export function getShamrockFreeSpinsValue(symbol: SlotSymbol): number {
  switch (symbol) {
    case "SHAMROCK_1":
      return 1;
    case "SHAMROCK_2":
      return 2;
    case "SHAMROCK_3":
      return 3;
    case "SHAMROCK_4":
      return 4;
    default:
      return 0;
  }
}

export interface ShamrockSpinEvaluation {
  totalFreeSpins: number;
  shamrockCount: number;
  shamrockPositions: { reelIndex: number; rowIndex: number; symbol: SlotSymbol; spins: number }[];
  rowCounts: [number, number, number]; // [row0, row1, row2]
}

/**
 * Evaluates the payline (middle row) for qualifying Shamrock Spin Free Spin triggers — Shamrocks
 * above or below the payline never award anything.
 *
 * Each Shamrock Spin image containing numbers 1, 2, 3, or 4 awards free spins equal
 * to its face value:
 * - SHAMROCK_1 = 1 Free Spin
 * - SHAMROCK_2 = 2 Free Spins
 * - SHAMROCK_3 = 3 Free Spins
 * - SHAMROCK_4 = 4 Free Spins
 * - SHAMROCK_WILD = no free spins (wild only)
 *
 * Multiple Shamrock Spin images are summed together.
 * If no Shamrock Spin image is present, 0 free spins are awarded.
 */
export function evaluateFreeSpins(
  reels: [SlotSymbol, SlotSymbol, SlotSymbol][]
): ShamrockSpinEvaluation {
  const qualifyingPositions: { reelIndex: number; rowIndex: number; symbol: SlotSymbol; spins: number }[] = [];
  let totalFreeSpins = 0;
  const rowCounts: [number, number, number] = [0, 0, 0];

  const r = 1; // the payline
  for (let c = 0; c < 3; c++) {
    const sym = reels[c][r];
    if (isShamrockSymbol(sym)) {
      const spins = getShamrockFreeSpinsValue(sym);
      if (spins > 0) {
        totalFreeSpins += spins;
        qualifyingPositions.push({ reelIndex: c, rowIndex: r, symbol: sym, spins });
        rowCounts[r]++;
      }
    }
  }

  return {
    totalFreeSpins,
    shamrockCount: qualifyingPositions.length,
    shamrockPositions: qualifyingPositions,
    rowCounts,
  };
}

/** 3 wilds and 2 wilds + anything pay their own rules; a single wild substitutes for a Seven- or
 * Bar-family symbol (never bridging the two families), otherwise it pays ONE_WILD. */
export function evaluateLine(line: [SlotSymbol, SlotSymbol, SlotSymbol]): WinRuleId | null {
  const wildCount = line.filter((s) => WILD_SYMBOLS.has(s)).length;
  if (wildCount === 3) return "WILD_JACKPOT";
  if (wildCount === 2) return "TWO_WILDS";

  const nonWild = line.filter((s) => !WILD_SYMBOLS.has(s));
  const allSevenFamily = nonWild.every((s) => SEVEN_SYMBOLS.has(s));
  if (allSevenFamily && nonWild.length > 0) {
    const distinctColors = new Set(nonWild);
    if (distinctColors.size === 1) {
      const color = nonWild[0];
      if (color === "GREEN_SEVEN") return "GREEN_SEVEN";
      if (color === "ORANGE_SEVEN") return "ORANGE_SEVEN";
      if (color === "YELLOW_SEVEN") return "YELLOW_SEVEN";
    }
    return "ANY_SEVENS";
  }

  const allBarFamily = nonWild.every((s) => BAR_SYMBOLS.has(s));
  if (allBarFamily && nonWild.length > 0) {
    const distinctBars = new Set(nonWild);
    if (distinctBars.size === 1) {
      const bar = nonWild[0];
      if (bar === "TRIPLE_BAR") return "TRIPLE_BAR";
      if (bar === "DOUBLE_BAR") return "DOUBLE_BAR";
      if (bar === "SINGLE_BAR") return "SINGLE_BAR";
    }
    return "ANY_BARS";
  }

  if (wildCount === 1) return "ONE_WILD";
  return null;
}

/** A line that genuinely matches nothing on the payline, with no wild symbols. */
function buildLossLine(): [SlotSymbol, SlotSymbol, SlotSymbol] {
  let line: [SlotSymbol, SlotSymbol, SlotSymbol];
  do {
    line = [randomRegularSymbol(), randomRegularSymbol(), randomRegularSymbol()];
  } while (evaluateLine(line) !== null);
  return line;
}

/** A complete 3x3 grid with no line win and zero Shamrocks anywhere. */
export function buildLossGrid(): [SlotSymbol, SlotSymbol, SlotSymbol][] {
  const line = buildLossLine();
  return [
    [randomRegularSymbol(), line[0], randomRegularSymbol()],
    [randomRegularSymbol(), line[1], randomRegularSymbol()],
    [randomRegularSymbol(), line[2], randomRegularSymbol()],
  ];
}

/** Constructs the exact 3-symbol line for a given payline rule. */
function buildLineForRule(ruleId: WinRuleId): [SlotSymbol, SlotSymbol, SlotSymbol] {
  switch (ruleId) {
    case "WILD_JACKPOT":
      return [randomWild(), randomWild(), randomWild()];
    case "GREEN_SEVEN":
      return ["GREEN_SEVEN", "GREEN_SEVEN", "GREEN_SEVEN"];
    case "ORANGE_SEVEN":
      return ["ORANGE_SEVEN", "ORANGE_SEVEN", "ORANGE_SEVEN"];
    case "YELLOW_SEVEN":
      return ["YELLOW_SEVEN", "YELLOW_SEVEN", "YELLOW_SEVEN"];
    case "TRIPLE_BAR":
      return ["TRIPLE_BAR", "TRIPLE_BAR", "TRIPLE_BAR"];
    case "DOUBLE_BAR":
      return ["DOUBLE_BAR", "DOUBLE_BAR", "DOUBLE_BAR"];
    case "SINGLE_BAR":
      return ["SINGLE_BAR", "SINGLE_BAR", "SINGLE_BAR"];
    case "ANY_SEVENS": {
      const a = randomSeven();
      const b = randomSeven(a);
      return [a, b, a];
    }
    case "ANY_BARS": {
      const a = randomBar();
      const b = randomBar(a);
      return [a, b, a];
    }
    case "TWO_WILDS":
      return [randomWild(), randomWild(), secureRandom() < 0.5 ? randomSeven() : randomBar()];
    case "ONE_WILD": {
      const positions: SlotSymbol[] = [randomWild(), randomSeven(), randomBar()];
      for (let i = positions.length - 1; i > 0; i--) {
        const j = Math.floor(secureRandom() * (i + 1));
        [positions[i], positions[j]] = [positions[j], positions[i]];
      }
      return positions as [SlotSymbol, SlotSymbol, SlotSymbol];
    }
  }
}

const NUMBERED_SHAMROCK: Record<number, SlotSymbol> = { 1: "SHAMROCK_1", 2: "SHAMROCK_2", 3: "SHAMROCK_3", 4: "SHAMROCK_4" };

/**
 * Builds a 3x3 reel grid for the Free Spin trigger: numbered Shamrocks whose face values add up to
 * the admin's free-spins-granted land on the payline (free spins only ever count there). Shamrocks
 * are wild, so the line also pays — with a single Shamrock the other two payline symbols are one
 * Seven and one BAR, so it pays ONE_WILD rather than substituting into a bigger win.
 */
function buildFreeSpinGrid(adminGranted = 3): [SlotSymbol, SlotSymbol, SlotSymbol][] {
  const grid = buildLossGrid();
  const combos = freeSpinTriggerCombos(adminGranted);
  let roll = secureRandom();
  const combo = combos.find((c) => (roll -= c.weight) < 0) ?? combos[combos.length - 1];

  const cols = [0, 1, 2].sort(() => secureRandom() - 0.5);
  const shamrockCols = cols.slice(0, combo.values.length);
  const otherCols = cols.slice(combo.values.length);
  shamrockCols.forEach((col, i) => (grid[col][1] = NUMBERED_SHAMROCK[combo.values[i]]));
  if (otherCols.length === 2) {
    grid[otherCols[0]][1] = randomSeven();
    grid[otherCols[1]][1] = randomBar();
  }
  return grid;
}

/** Weighted-random pick of one outcome row by frequencyPercent. */
export function rollOutcome(outcomes: ShamrockOutcomeRow[], isFreeSpinRound: boolean): ShamrockOutcomeRow {
  let pool: ShamrockOutcomeRow[];
  if (isFreeSpinRound) {
    // During free spin bonus rounds, allow retriggers at reduced weight
    pool = outcomes.map((o) => (o.key === "freeSpin" ? { ...o, frequencyPercent: o.frequencyPercent * 0.5 } : o));
  } else {
    pool = outcomes;
  }
  const total = pool.reduce((sum, o) => sum + o.frequencyPercent, 0);
  let roll = secureRandom() * total;
  for (const outcome of pool) {
    roll -= outcome.frequencyPercent;
    if (roll < 0) return outcome;
  }
  return pool[pool.length - 1];
}

/** A top-up free-spin win for `ruleId`, built only from the plain Shamrock Spin wild (which
 * awards no free spins) so a top-up spin can't also retrigger. "1 Wild" pairs it with one Seven
 * and one BAR so it can't substitute into more. */
function buildGuaranteedGrid(ruleId: WinRuleId): [SlotSymbol, SlotSymbol, SlotSymbol][] {
  let line: SlotSymbol[];
  if (ruleId === "ONE_WILD") line = ["SHAMROCK_WILD", randomSeven(), randomBar()];
  else if (ruleId === "TWO_WILDS") line = ["SHAMROCK_WILD", "SHAMROCK_WILD", secureRandom() < 0.5 ? randomSeven() : randomBar()];
  else if (ruleId === "WILD_JACKPOT") line = ["SHAMROCK_WILD", "SHAMROCK_WILD", "SHAMROCK_WILD"];
  else line = buildLineForRule(ruleId);
  line.sort(() => secureRandom() - 0.5);
  return line.map((s) => [randomRegularSymbol(), s, randomRegularSymbol()] as [SlotSymbol, SlotSymbol, SlotSymbol]);
}

/** The reel grid for a rolled outcome row. */
export function buildReelsFor(outcome: ShamrockOutcomeRow, config: ShamrockRtpConfig): [SlotSymbol, SlotSymbol, SlotSymbol][] {
  if (outcome.key === "loss") return buildLossGrid();
  if (outcome.key === "freeSpin") return buildFreeSpinGrid(config.freeSpinsGranted);
  const lineSymbols = buildLineForRule(outcome.key);
  return [
    [randomRegularSymbol(), lineSymbols[0], randomRegularSymbol()],
    [randomRegularSymbol(), lineSymbols[1], randomRegularSymbol()],
    [randomRegularSymbol(), lineSymbols[2], randomRegularSymbol()],
  ];
}

/** One planned free spin: its grid, what it pays (x of the bet) and the free spins it awards. */
interface PlannedFreeSpin {
  reels: [SlotSymbol, SlotSymbol, SlotSymbol][];
  pay: number;
  spinsAwarded: number;
}

function plannedSpin(reels: [SlotSymbol, SlotSymbol, SlotSymbol][], config: ShamrockRtpConfig): PlannedFreeSpin {
  const ruleId = evaluateLine([reels[0][1], reels[1][1], reels[2][1]]);
  return {
    reels,
    pay: ruleId !== null ? getRulePayout(config, ruleId, true) : 0,
    spinsAwarded: evaluateFreeSpins(reels).totalFreeSpins,
  };
}

/** Decides a whole free-spin round up front — its `count` starting spins plus every spin they
 * retrigger, under the same MAX_TOTAL_FREE_SPINS cap ShamrockSpinGame applies — random minimum
 * included: a short round turns one or two random blank spins into real lines (never a spin that
 * awards free spins, so the round's length never changes). */
export function planFreeRound(config: ShamrockRtpConfig, count: number): PlannedFreeSpin[] {
  const rolled: PlannedFreeSpin[] = [];
  let awarded = Math.min(count, MAX_TOTAL_FREE_SPINS);
  let queued = awarded;
  while (queued > 0) {
    const spin = plannedSpin(buildReelsFor(rollOutcome(config.outcomes, true), config), config);
    rolled.push(spin);
    queued -= 1;
    const add = Math.min(spin.spinsAwarded, Math.max(MAX_TOTAL_FREE_SPINS - awarded, 0));
    awarded += add;
    queued += add;
  }
  const rules = WIN_RULE_IDS.map((id) => ({ id, pay: rulePayX(config.outcomes, id, true) })).filter((r) => r.pay > 0);
  return planBonusRound(
    rolled,
    (s) => s.pay,
    freeTopUpPays(config.outcomes),
    (pay) => {
      const matches = rules.filter((r) => r.pay === pay);
      const rule = matches[Math.floor(secureRandom() * matches.length)];
      return plannedSpin(buildGuaranteedGrid(rule.id), config);
    },
    (s) => s.spinsAwarded === 0,
    undefined,
    minimumWeights(config.freeSpinMinRange),
    {
      // Varied top-ups: any winning rule (Wild Jackpot, sevens, bars, wilds), never the same rule
      // twice in one top-up; no rule wins 3 spins in a row.
      wins: rules.map((r) => ({ pay: r.pay, id: r.id })),
      build: (win) => plannedSpin(buildGuaranteedGrid(win.id as WinRuleId), config),
      keyOf: (spin) => (spin.pay > 0 ? evaluateLine([spin.reels[0][1], spin.reels[1][1], spin.reels[2][1]]) : null),
    }
  );
}
