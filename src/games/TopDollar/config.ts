/** The 6 symbols that can land on the reels. DOLLAR is special — see DOLLAR_REEL_INDEX. */
export const DISPLAY_SYMBOLS = ["SEVEN", "TRIPLE_BAR", "DOUBLE_BAR", "SINGLE_BAR", "DIAMOND", "DOLLAR"] as const;

export type Symbol = (typeof DISPLAY_SYMBOLS)[number];

export const BAR_SYMBOLS: ReadonlySet<Symbol> = new Set(["SINGLE_BAR", "DOUBLE_BAR", "TRIPLE_BAR"]);

/** Where DOLLAR always lands when the "dollarBonus" tier rolls (0-indexed) — confirmed with
 * user ("it will only come in reel 3"). Landing it there triggers the bonus round instead of
 * paying a line amount. Outcome-first (see engine.ts) — this game rolls a named tier first and
 * builds matching reels after, so this is a placement rule for that construction step, not an
 * independent per-reel draw weight. */
export const DOLLAR_REEL_INDEX = 2;

/** The discrete bet levels for this game, $0.25 to $5 (confirmed with user). Mirrors
 * frontEnd/src/games/TopDollar/api.ts, where this game actually runs. */
export const BET_LEVELS = [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5];
export const DEFAULT_BET = BET_LEVELS[0];
export const MIN_BET = BET_LEVELS[0];
export const MAX_BET = BET_LEVELS[BET_LEVELS.length - 1];

/** Static reference paytable — cosmetic/display only (rules popup); the actual credited payout
 * always comes from the live PaytableConfig's `tiers`, which starts seeded with these same
 * values but is admin-tunable afterward (see services/paytableConfig.ts). All of these are
 * multiples of bet, as are the bonus round's note-bundle values below. */
export interface PayoutRow {
  key: "SEVEN" | "TRIPLE_BAR" | "DOUBLE_BAR" | "SINGLE_BAR" | "ANY_BAR" | "DIAMOND_ONE" | "DIAMOND_TWO" | "DIAMOND_THREE";
  payout: number;
}

export const REFERENCE_PAYTABLE: PayoutRow[] = [
  { key: "SEVEN", payout: 50 },
  { key: "TRIPLE_BAR", payout: 30 },
  { key: "DOUBLE_BAR", payout: 20 },
  { key: "SINGLE_BAR", payout: 10 },
  { key: "ANY_BAR", payout: 5 },
  { key: "DIAMOND_THREE", payout: 10 },
  { key: "DIAMOND_TWO", payout: 5 },
  { key: "DIAMOND_ONE", payout: 2 },
];

/** The bonus round's note-bundle value pool — each value is an x of the bet. The 1000x bundle
 * always sits at the same fixed board position (confirmed with user) and is the rarest possible
 * draw. The board shows each bundle as dollars at the current bet (see frontEnd's TopDollarScene), and the actual offer math
 * draws straight from this pool, not from the bundles' own displayed values. */
export const REFERENCE_BONUS_POOL = [
  { key: "dollarPoolFive", value: 5 },
  { key: "dollarPoolTen", value: 10 },
  { key: "dollarPoolTwenty", value: 20 },
  { key: "dollarPoolFifty", value: 50 },
  { key: "dollarPoolHundred", value: 100 },
  { key: "dollarPoolThousand", value: 1000 },
] as const;

/** How many pool values get summed into a single offer — confirmed with user: "min 1, max 3".
 * Not admin-tunable (kept as an engine constant to keep the RTP panel's scope to money
 * amounts, same as e.g. Crazy 777's fixed RESPIN retrigger-count assumption). */
export const OFFER_DRAW_COUNT_WEIGHTS: { count: 1 | 2 | 3; weight: number }[] = [
  { count: 1, weight: 40 },
  { count: 2, weight: 40 },
  { count: 3, weight: 20 },
];

/** Exactly 4 sequential offers per bonus round (First/Second/Third/Last) — confirmed with user. */
export const OFFER_COUNT = 4;
