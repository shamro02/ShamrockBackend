/** Shared win-tier vocabulary across all games — every game defines its own thresholds
 * (see each game's winTiers.ts) but the tier *names* are shared so ForcedOutcome and
 * SpinHistory don't need per-game schema/enum variants. */
export type WinTierName = "BIG WIN" | "MEGA WIN" | "JACKPOT";
/** The 3 tier names as a plain array — the canonical source for anything that just needs to
 * validate/enumerate them (e.g. forcedOutcomesController.ts) without importing any one game's own
 * winTiers.ts, which is otherwise structurally per-game and shouldn't be a cross-game dependency. */
export const WIN_TIER_NAMES: WinTierName[] = ["BIG WIN", "MEGA WIN", "JACKPOT"];

export interface WinTier {
  name: WinTierName;
  minAmount: number;
}

/**
 * The Live Feed's tier for a paid spin, the same for every game: BIG WIN from 15x the bet, MEGA WIN
 * from 35x. ("JACKPOT" is kept for real jackpot payouts.) Null for a free spin (no bet) or a smaller
 * win — or when the game already reported its own tier.
 */
export const FEED_BIG_WIN_X = 15;
export const FEED_MEGA_WIN_X = 35;
export function feedTier(bet: number, win: number, reported: string | null = null): WinTierName | null {
  if (reported === "BIG WIN" || reported === "MEGA WIN" || reported === "JACKPOT") return reported;
  if (!(bet > 0) || !(win > 0)) return null;
  const x = win / bet;
  return x >= FEED_MEGA_WIN_X ? "MEGA WIN" : x >= FEED_BIG_WIN_X ? "BIG WIN" : null;
}

/** Looks up the celebration tier for a spin's credited amount against a game's own thresholds. */
export function getWinTier(tiers: WinTier[], amount: number): WinTierName | null {
  for (const tier of tiers) {
    if (amount >= tier.minAmount) return tier.name;
  }
  return null;
}
