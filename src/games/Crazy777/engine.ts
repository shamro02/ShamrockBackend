import { createRoundEngine, type PlayedSpin } from "../shared/roundEngine";
import { BET_LEVELS, FROZEN_RESPIN_TIER, getCrazy777RtpConfig, planRespinRound, resolveSpin, rollTier } from "./math";
import { crazy777Meta } from "./meta";

const cents = (n: number) => Math.round(n * 100) / 100;

/** RESPIN on the special reel starts a round of respins with that reel frozen. */
export const crazy777Engine = createRoundEngine({
  gameId: crazy777Meta.id,
  betLevels: BET_LEVELS,
  config: getCrazy777RtpConfig,
  draw(config, bet: number) {
    const spin = resolveSpin(bet, rollTier(config.tiers), rollTier(config.specialReelTiers), config, false);
    const plan = spin.respinsAwarded > 0 ? planRespinRound(config, spin.respinsAwarded) : null;
    const respins = plan ? plan.map((tier) => resolveSpin(bet, tier, FROZEN_RESPIN_TIER, config, true)) : null;
    const round = respins ? respins.reduce((sum, r) => sum + r.finalWin, 0) : 0;
    return { spin, respins, win: cents(spin.finalWin + round) };
  },
  winOf: (o) => o.win,
  startsRound: (o) => o.respins !== null,
  play: (_config, _bet, { spin, respins }): PlayedSpin[] =>
    [spin, ...(respins ?? [])].map(({ finalWin, ...shown }) => ({
      win: finalWin,
      reelSymbols: [...shown.reels, shown.specialReel],
      view: { ...shown, winAmount: finalWin },
    })),
});
