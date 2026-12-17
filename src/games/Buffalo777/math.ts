/**
 * Buffalo 777: the game's maths — odds, reels, pays and rounds. The same code as the browser's admin RTP page
 * measures with (frontEnd src/games/Buffalo777/): change both together.
 */
import { MinRange, MinWeights, distinctPays, expectedBonusRoundTotalX, minimumWeights, planBonusRound } from "../shared/bonusRoundMinimum";
import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capLossPercent, capTargetRtp, fitFrequencies, wholeX } from "../shared/rtpRules";
import { secureRandom } from "../../utils/rng";

export type BuffaloSymbol =
  | "TEN"
  | "JACK"
  | "QUEEN"
  | "KING"
  | "ACE"
  | "BULL"
  | "SINGLE_BAR"
  | "DOUBLE_BAR"
  | "TRIPLE_BAR"
  | "MONEY_BAG"
  | "COIN";

/** Free spins awarded by the Gold Coin bonus. */
export const BONUS_FREE_SPINS = 10;

export type Buffalo777TierKey =
  | "loss"
  | "ten"
  | "jack"
  | "queen"
  | "king"
  | "ace"
  | "bull"
  | "anyBar"
  | "singleBar"
  | "doubleBar"
  | "tripleBar"
  | "moneyBag"
  | "coin";

export interface Buffalo777TierRow {
  key: Buffalo777TierKey;
  frequencyPercent: number;
  payoutMultiplier: number | null;
}

export interface Buffalo777RtpConfig {
  targetRtpPercent: number;
  tiers: Buffalo777TierRow[];
  /** Free spins round minimum range (x of the bet), set on the admin RTP page — default 4x-10x. */
  freeSpinMinRange?: MinRange;
}

const DISPLAY_SYMBOLS: BuffaloSymbol[] = [
  "TEN",
  "JACK",
  "QUEEN",
  "KING",
  "ACE",
  "BULL",
  "SINGLE_BAR",
  "DOUBLE_BAR",
  "TRIPLE_BAR",
  "MONEY_BAG",
  "COIN",
];

const BAR_SYMBOLS: ReadonlySet<BuffaloSymbol> = new Set(["SINGLE_BAR", "DOUBLE_BAR", "TRIPLE_BAR"]);

export const BET_LEVELS = [0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

type TierKey = Buffalo777TierKey;

export type TierRow = Buffalo777TierRow;

/** Default free games frequency (3x Gold Coin): 1 normal spin in 20 starts the bonus. */
export const DEFAULT_FREE_GAMES_PERCENT = 5;

/** Ported verbatim from paytableConfig.ts's DEFAULT_CONFIGS["buffalo-777"] — the actual live
 * odds this game shipped with (not the cosmetic REFERENCE_PAYTABLE below), frequencyPercent
 * summing to exactly 100 at a ~92.98% RTP. This is the fixed "shape"/relative rarity of every
 * tier — used only to build the very first default config (see getBuffaloDefaultConfig) the
 * first time the admin page loads; after that, the admin's own saved tiers are the live odds,
 * edited directly rather than always re-derived from this table. */
const BASE_TIERS: TierRow[] = [
  { key: "loss", frequencyPercent: 72.6187, payoutMultiplier: null },
  { key: "ten", frequencyPercent: 5.0, payoutMultiplier: 1 },
  { key: "jack", frequencyPercent: 6.0, payoutMultiplier: 2 },
  { key: "queen", frequencyPercent: 4.4846, payoutMultiplier: 3 },
  { key: "king", frequencyPercent: 2.8029, payoutMultiplier: 4 },
  { key: "ace", frequencyPercent: 1.5696, payoutMultiplier: 5 },
  { key: "bull", frequencyPercent: 0.7848, payoutMultiplier: 10 },
  { key: "anyBar", frequencyPercent: 0.6166, payoutMultiplier: 15 },
  { key: "singleBar", frequencyPercent: 0.2018, payoutMultiplier: 50 },
  { key: "doubleBar", frequencyPercent: 0.0729, payoutMultiplier: 75 },
  { key: "tripleBar", frequencyPercent: 0.0247, payoutMultiplier: 100 },
  { key: "moneyBag", frequencyPercent: 0.005, payoutMultiplier: 250 },
  // 3x Gold Coin pays no prize of its own — it starts the free spins bonus (its frequency is the
  // free games frequency; its value is counted in computeBuffaloRtpPercent).
  { key: "coin", frequencyPercent: DEFAULT_FREE_GAMES_PERCENT, payoutMultiplier: null },
];

export const DEFAULT_BUFFALO_TARGET_RTP_PERCENT = DEFAULT_SLOT_TARGET_RTP_PERCENT;

/**
 * RTP %, exact: the line pays (Σ frequency x payout) plus the free spins bonus — 3x Gold Coin (no
 * prize of its own) starts BONUS_FREE_SPINS free spins, played without the coin row (it can't
 * retrigger). The round is planned up front like every other game's (planBuffaloFreeSpins): a
 * round short of its random minimum (the config's range, default 4x-10x) gets real wins on random
 * losing spins — counted exactly by the shared expectedBonusRoundTotalX.
 */
export function computeBuffaloRtpPercent(tiers: TierRow[], freeSpinMinRange?: MinRange): number {
  const pay = (t: TierRow) => (t.key === "coin" || t.key === "loss" ? 0 : t.payoutMultiplier ?? 0);
  const lineRtp = tiers.reduce((sum, t) => sum + (t.frequencyPercent / 100) * pay(t), 0);
  const coinP = (tiers.find((t) => t.key === "coin")?.frequencyPercent ?? 0) / 100;
  if (coinP <= 0 || coinP >= 1) return lineRtp * 100;
  return (lineRtp + coinP * expectedBonusX(tiers, minimumWeights(freeSpinMinRange))) * 100;
}

/** The winning rows a free spin can land (no coin, no loss) — what a top-up can use. */
function freeSpinWinRows(tiers: TierRow[]): TierRow[] {
  return tiers.filter((t) => t.key !== "coin" && t.key !== "loss" && (t.payoutMultiplier ?? 0) > 0);
}

/** Expected total of the free spins bonus, in x the bet (see computeBuffaloRtpPercent). */
function expectedBonusX(tiers: TierRow[], weights: MinWeights): number {
  const rows = tiers.filter((t) => t.key !== "coin");
  const outcomes = rows.map((t) => ({ pay: t.key === "loss" ? 0 : t.payoutMultiplier ?? 0, p: t.frequencyPercent }));
  const topUpPays = distinctPays(freeSpinWinRows(tiers).map((t) => t.payoutMultiplier ?? 0));
  return expectedBonusRoundTotalX(outcomes, topUpPays, [BONUS_FREE_SPINS], weights);
}

/** Rescales `tiers` to land on `targetRtpPercent` — identical technique to AdminRtpPage.tsx's
 * own `rescaleLineTiers`: every winning tier's frequency is multiplied by `scale` (clamped at
 * 0, payout multipliers left untouched), then `loss` absorbs whatever's left so frequencies
 * still sum to exactly 100%. Callers pass `targetRtpPercent / computeBuffaloRtpPercent(tiers)`
 * as the effective scale, same as the admin page does. */
export function rescaleBuffaloTiers(tiers: TierRow[], scale: number): TierRow[] {
  // The free games frequency (3x Gold Coin) is the admin's own setting — it stays put; only the
  // paying rows are scaled.
  const scaled = tiers.map((t) =>
    t.key === "loss" || t.key === "coin" ? t : { ...t, frequencyPercent: Math.max(0, t.frequencyPercent * scale) }
  );
  const nonLossSum = scaled.reduce((sum, t) => (t.key === "loss" ? sum : sum + t.frequencyPercent), 0);
  return scaled.map((t) => (t.key === "loss" ? { ...t, frequencyPercent: Math.max(0, 100 - nonLossSum) } : t));
}

/** The fresh, first-time-ever default config — BASE_TIERS' shape rescaled to the 90% default
 * target. Used both as the fallback when nothing's saved yet and by the admin page's "Reset to
 * default" action. */
export function getBuffaloDefaultConfig(): Buffalo777RtpConfig {
  return {
    targetRtpPercent: DEFAULT_BUFFALO_TARGET_RTP_PERCENT,
    // at most MAX_LOSS_PERCENT of spins lose (shared/rtpRules.ts)
    tiers: capLossPercent(
      fitFrequencies(BASE_TIERS, computeBuffaloRtpPercent, rescaleBuffaloTiers, DEFAULT_BUFFALO_TARGET_RTP_PERCENT),
      computeBuffaloRtpPercent,
      DEFAULT_BUFFALO_TARGET_RTP_PERCENT
    ),
  };
}

function isValidTierRow(row: unknown): row is TierRow {
  if (!row || typeof row !== "object") return false;
  const r = row as Record<string, unknown>;
  return (
    typeof r.key === "string" &&
    typeof r.frequencyPercent === "number" &&
    (r.payoutMultiplier === null || typeof r.payoutMultiplier === "number")
  );
}

/** The admin's saved odds as the game plays them (the default when none are saved, or they aren't valid). */
export function getBuffaloRtpConfig(saved: unknown): Buffalo777RtpConfig {
  try {
    const raw = saved === null || saved === undefined ? null : JSON.stringify(saved);
    if (raw === null) return getBuffaloDefaultConfig();
    const parsed = JSON.parse(raw) as Partial<Buffalo777RtpConfig>;
    if (
      typeof parsed.targetRtpPercent !== "number" ||
      !Array.isArray(parsed.tiers) ||
      parsed.tiers.length === 0 ||
      !parsed.tiers.every(isValidTierRow)
    ) {
      return getBuffaloDefaultConfig();
    }
    return applyHouseRules({ targetRtpPercent: parsed.targetRtpPercent, tiers: parsed.tiers, freeSpinMinRange: parsed.freeSpinMinRange });
  } catch {
    return getBuffaloDefaultConfig();
  }
}

/** House rules (see shared/rtpRules.ts): whole-number pays, target capped at 90%, and the RTP
 * matched by re-fitting frequencies — so a config saved before these rules still plays by them.
 * 3x Gold Coin never pays a prize (it starts the free spins); a config saved when it still paid
 * one gets the default free games frequency. */
function applyHouseRules(config: Buffalo777RtpConfig): Buffalo777RtpConfig {
  const targetRtpPercent = capTargetRtp(config.targetRtpPercent);
  const coinRows = config.tiers.map((t) =>
    t.key !== "coin"
      ? t
      : { ...t, payoutMultiplier: null, frequencyPercent: t.payoutMultiplier === null ? t.frequencyPercent : DEFAULT_FREE_GAMES_PERCENT }
  );
  const withCoin = coinRows.some((t) => t.key === "coin")
    ? coinRows
    : [...coinRows, { key: "coin" as const, frequencyPercent: DEFAULT_FREE_GAMES_PERCENT, payoutMultiplier: null }];
  const whole = withCoin.map((t) => (t.payoutMultiplier === null ? t : { ...t, payoutMultiplier: wholeX(t.payoutMultiplier) }));
  const rtpOf = (t: TierRow[]) => computeBuffaloRtpPercent(t, config.freeSpinMinRange);
  const tiers =
    Math.abs(rtpOf(whole) - targetRtpPercent) < 0.05 ? whole : fitFrequencies(whole, rtpOf, rescaleBuffaloTiers, targetRtpPercent);
  // at most MAX_LOSS_PERCENT of spins lose (shared/rtpRules.ts) — the coin (free games) row keeps its frequency
  const capped = capLossPercent(tiers, rtpOf, targetRtpPercent);
  return { targetRtpPercent, tiers: capped, ...(config.freeSpinMinRange ? { freeSpinMinRange: config.freeSpinMinRange } : {}) };
}

/** Every win tier maps 1:1 to a single symbol/combo — anyBar has no fixed symbol (it's a
 * mixed combination, handled separately in buildLineForTier/evaluateLine). */
const TIER_SYMBOL: Partial<Record<TierKey, BuffaloSymbol>> = {
  ten: "TEN",
  jack: "JACK",
  queen: "QUEEN",
  king: "KING",
  ace: "ACE",
  bull: "BULL",
  singleBar: "SINGLE_BAR",
  doubleBar: "DOUBLE_BAR",
  tripleBar: "TRIPLE_BAR",
  moneyBag: "MONEY_BAG",
  coin: "COIN",
};

const SYMBOL_TIER: Partial<Record<BuffaloSymbol, TierKey>> = Object.fromEntries(
  (Object.entries(TIER_SYMBOL) as [TierKey, BuffaloSymbol][]).map(([tier, symbol]) => [symbol, tier])
);

export function randomSymbol(): BuffaloSymbol {
  return DISPLAY_SYMBOLS[Math.floor(secureRandom() * DISPLAY_SYMBOLS.length)];
}

function randomBar(): BuffaloSymbol {
  const bars = [...BAR_SYMBOLS];
  return bars[Math.floor(secureRandom() * bars.length)];
}

/** Classifies a 3-symbol line into the tier it satisfies, if any — used only as a
 * rejection-sampling guard for synthesizing a genuine "loss" line. */
function evaluateLine(line: [BuffaloSymbol, BuffaloSymbol, BuffaloSymbol]): TierKey | null {
  if (line[0] === line[1] && line[1] === line[2]) {
    return SYMBOL_TIER[line[0]] ?? null;
  }
  if (line.every((s) => BAR_SYMBOLS.has(s))) {
    return "anyBar";
  }
  return null;
}

/** A line that genuinely matches nothing — rejection-sampled, converges in 1-2 tries. */
export function buildLossLine(): [BuffaloSymbol, BuffaloSymbol, BuffaloSymbol] {
  let line: [BuffaloSymbol, BuffaloSymbol, BuffaloSymbol];
  do {
    line = [randomSymbol(), randomSymbol(), randomSymbol()];
  } while (evaluateLine(line) !== null);
  return line;
}

/** Constructs the exact 3-symbol line for a given tier. */
export function buildLineForTier(tierKey: TierKey): [BuffaloSymbol, BuffaloSymbol, BuffaloSymbol] {
  const symbol = TIER_SYMBOL[tierKey];
  if (symbol) return [symbol, symbol, symbol];

  if (tierKey === "anyBar") {
    let line: [BuffaloSymbol, BuffaloSymbol, BuffaloSymbol];
    do {
      line = [randomBar(), randomBar(), randomBar()];
    } while (line[0] === line[1] && line[1] === line[2]);
    return line;
  }

  return buildLossLine();
}

/** Weighted-random pick of one tier by frequencyPercent. */
export function rollTier(allTiers: TierRow[], freeSpin: boolean): TierRow {
  // Coins can't retrigger the bonus during free spins — the coin tier is left out of the draw.
  const tiers = allTiers.filter((t) => !freeSpin || t.key !== "coin");
  const total = tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  let roll = secureRandom() * total;
  for (const tier of tiers) {
    roll -= tier.frequencyPercent;
    if (roll < 0) return tier;
  }
  return tiers[tiers.length - 1];
}

/** The bonus's free spins, rolled on `tiers` (the odds as scaled for the jackpot pool), its minimum included. */
export function planBuffaloFreeSpins(config: Buffalo777RtpConfig, tiers: TierRow[]): TierRow[] {
  const rolled = Array.from({ length: BONUS_FREE_SPINS }, () => rollTier(tiers, true));
  const wins = freeSpinWinRows(config.tiers);
  const payOf = (t: TierRow) => (t.key === "loss" || t.key === "coin" ? 0 : t.payoutMultiplier ?? 0);
  return planBonusRound(
    rolled,
    payOf,
    wins.map((t) => t.payoutMultiplier ?? 0),
    (pay) => {
      const matches = wins.filter((t) => t.payoutMultiplier === pay);
      return matches[Math.floor(secureRandom() * matches.length)];
    },
    () => true,
    secureRandom,
    minimumWeights(config.freeSpinMinRange),
    {
      wins: wins.map((t) => ({ pay: t.payoutMultiplier ?? 0, id: t.key })),
      build: (win) => wins.find((t) => t.key === win.id)!,
      keyOf: (t) => (payOf(t) > 0 ? t.key : null),
    }
  );
}
