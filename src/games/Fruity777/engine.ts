import { createRoundEngine, type PlayedSpin } from "../shared/roundEngine";
import {
  BET_LEVELS,
  buildLineForTier,
  buildLossLine,
  buildReel,
  freePayOf,
  getFruityRtpConfig,
  planFreeRound,
  randomFreeSpinsAwarded,
  rollTier,
  type FruityTierRow,
} from "./math";
import { fruity777Meta } from "./meta";

const cents = (n: number) => Math.round(n * 100) / 100;
const basePayOf = (tier: FruityTierRow) => (tier.key === "loss" || tier.key === "freeSpin" ? 0 : tier.payoutMultiplier ?? 0);

export const fruity777Engine = createRoundEngine({
  gameId: fruity777Meta.id,
  betLevels: BET_LEVELS,
  config: getFruityRtpConfig,
  draw(config, bet: number) {
    const tier = rollTier(config.tiers, false);
    const plan = tier.key === "freeSpin" ? planFreeRound(config, randomFreeSpinsAwarded()) : null;
    const round = plan ? plan.reduce((sum, t) => sum + cents(freePayOf(t) * bet), 0) : 0;
    return { tier, plan, win: cents(basePayOf(tier) * bet + round) };
  },
  winOf: (o) => o.win,
  startsRound: (o) => o.plan !== null,
  play: (_config, bet, { tier, plan }): PlayedSpin[] =>
    [tier, ...(plan ?? [])].map((t, i) => {
      const multiplier = i > 0 ? freePayOf(t) : basePayOf(t);
      const win = cents(multiplier * bet);
      const lineSymbols = t.key === "loss" ? buildLossLine() : buildLineForTier(t.key);
      const reels = lineSymbols.map((s) => buildReel(s));
      return {
        win,
        reelSymbols: reels,
        view: {
          reels,
          lineSymbols,
          winTierKey: t.key === "loss" ? null : t.key,
          multiplier,
          winAmount: win,
          freeSpinsAwarded: i === 0 && plan ? plan.length : 0,
        },
      };
    }),
});
