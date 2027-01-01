import { findDeliverableHit, getCurrentContributionPercent, isPoolGame } from "../../services/jackpot";
import { betLevelOf } from "../shared/playEngine";
import { MORE_BONUS } from "../shared/holdDraw";
import { createRoundEngine, type PlayedSpin } from "../shared/roundEngine";
import {
  BET_LEVELS,
  BONUS_FREE_SPINS,
  buildLineForTier,
  buildLossLine,
  computeBuffaloRtpPercent,
  getBuffaloRtpConfig,
  planBuffaloFreeSpins,
  randomSymbol,
  rescaleBuffaloTiers,
  rollTier,
  type Buffalo777RtpConfig,
  type TierRow,
} from "./math";
import { buffalo777Meta } from "./meta";

const GAME_ID = buffalo777Meta.id;
const cents = (n: number) => Math.round(n * 100) / 100;

interface Options {
  /** A jackpot hit ready for this player: the spin lands the Gold Coins, and the jackpot is paid in
   * their free spins (claimed by the game as before: services/jackpot.ts). */
  forceBonus: boolean;
}

let scaled: { config: Buffalo777RtpConfig; contribution: number; tiers: TierRow[] } | null = null;
/** The odds in play: while the game feeds the jackpot pool, it pays that much less itself. */
function tiersNow(config: Buffalo777RtpConfig): TierRow[] {
  const contribution = isPoolGame(GAME_ID) ? getCurrentContributionPercent() : 0;
  if (contribution <= 0) return config.tiers;
  if (scaled?.config === config && scaled.contribution === contribution) return scaled.tiers;
  const rtp = computeBuffaloRtpPercent(config.tiers, config.freeSpinMinRange);
  const scale = rtp > 0 ? Math.max(0, (rtp - contribution) / rtp) : 1;
  const tiers = scale < 1 ? rescaleBuffaloTiers(config.tiers, scale) : config.tiers;
  scaled = { config, contribution, tiers };
  return tiers;
}

const payOf = (t: TierRow) => (t.key === "loss" ? 0 : t.payoutMultiplier ?? 0);
const tierOf = (config: Buffalo777RtpConfig, key: TierRow["key"]) => config.tiers.find((t) => t.key === key);

export const buffalo777Engine = createRoundEngine({
  gameId: GAME_ID,
  betLevels: BET_LEVELS,
  config: getBuffaloRtpConfig,
  stake(_config, body, userId) {
    const bet = betLevelOf(BET_LEVELS, body.betAmount);
    // the hit itself is checked here, never taken from the browser's word; it forces one bonus only
    const hit = typeof body.jackpotHitId === "string" ? findDeliverableHit(userId, GAME_ID) : null;
    const forceBonus = hit !== null && hit.id === body.jackpotHitId;
    return { bet, cost: bet, options: { forceBonus }, ...(forceBonus ? { once: `buffalo-jackpot:${hit.id}` } : {}) };
  },
  draw(config, bet: number, { forceBonus }: Options) {
    const tiers = tiersNow(config);
    const coin = forceBonus ? tierOf(config, "coin") : undefined;
    const tier = coin ?? rollTier(tiers, false);
    const plan = tier.key === "coin" ? planBuffaloFreeSpins(config, tiers) : null;
    // a jackpot's trigger line pays nothing itself: the jackpot is the prize
    const multiplier = coin ? 0 : payOf(tier);
    const round = plan ? plan.reduce((sum, t) => sum + cents(payOf(t) * bet), 0) : 0;
    return { tier, multiplier, plan, win: cents(multiplier * bet + round) };
  },
  winOf: (o) => o.win,
  startsRound: (o) => o.plan !== null,
  moreBonus: ({ forceBonus }) => (forceBonus ? null : MORE_BONUS),
  loss(config, _bet, { forceBonus }) {
    const loss = tierOf(config, "loss") ?? { key: "loss", frequencyPercent: 100, payoutMultiplier: null };
    const coin = forceBonus ? tierOf(config, "coin") : undefined;
    // a hold that can't cover the bonus, or a hit that already had its bonus: the free spins still play
    // (for the jackpot), winning nothing themselves
    if (coin) return { tier: coin, multiplier: 0, plan: Array.from({ length: BONUS_FREE_SPINS }, () => loss), win: 0 };
    return { tier: loss, multiplier: 0, plan: null, win: 0 };
  },
  play: (_config, bet, { tier, multiplier, plan }): PlayedSpin[] =>
    [tier, ...(plan ?? [])].map((t, i) => {
      const x = i === 0 ? multiplier : payOf(t);
      const win = cents(x * bet);
      const lineSymbols = t.key === "loss" ? buildLossLine() : buildLineForTier(t.key);
      const reels = lineSymbols.map((mid) => [randomSymbol(), mid, randomSymbol()]);
      return {
        win,
        reelSymbols: reels,
        view: {
          reels,
          lineSymbols,
          winTierKey: t.key === "loss" ? null : t.key,
          multiplier: x,
          winAmount: win,
          bonusTriggered: i === 0 && plan !== null,
        },
      };
    }),
});
