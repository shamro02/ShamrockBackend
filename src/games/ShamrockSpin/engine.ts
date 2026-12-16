import { createRoundEngine, type PlayedSpin } from "../shared/roundEngine";
import {
  BET_LEVELS,
  MAX_TOTAL_FREE_SPINS,
  buildLossGrid,
  buildReelsFor,
  evaluateFreeSpins,
  evaluateLine,
  getRulePayout,
  getShamrockRtpConfig,
  planFreeRound,
  rollOutcome,
  type ShamrockRtpConfig,
  type SlotSymbol,
} from "./math";
import { shamrockSpinMeta } from "./meta";

type Reels = [SlotSymbol, SlotSymbol, SlotSymbol][];
const cents = (n: number) => Math.round(n * 100) / 100;
const lineOf = (reels: Reels): [SlotSymbol, SlotSymbol, SlotSymbol] => [reels[0][1], reels[1][1], reels[2][1]];

/** What the line on the reels pays, x of the bet. */
function payX(config: ShamrockRtpConfig, reels: Reels, free: boolean): number {
  const rule = evaluateLine(lineOf(reels));
  return rule === null ? 0 : getRulePayout(config, rule, free);
}

export const shamrockSpinEngine = createRoundEngine({
  gameId: shamrockSpinMeta.id,
  betLevels: BET_LEVELS,
  config: getShamrockRtpConfig,
  draw(config, bet: number) {
    const reels: Reels = buildReelsFor(rollOutcome(config.outcomes, false), config);
    const awarded = evaluateFreeSpins(reels).totalFreeSpins;
    const plan = awarded > 0 ? planFreeRound(config, Math.min(awarded, MAX_TOTAL_FREE_SPINS)).map((p) => p.reels as Reels) : null;
    const round = plan ? plan.reduce((sum, r) => sum + cents(payX(config, r, true) * bet), 0) : 0;
    return { reels, plan, win: cents(payX(config, reels, false) * bet + round) };
  },
  winOf: (o) => o.win,
  startsRound: (o) => o.plan !== null,
  loss: () => ({ reels: buildLossGrid() as Reels, plan: null, win: 0 }),
  play: (config, bet, { reels, plan }): PlayedSpin[] =>
    [reels, ...(plan ?? [])].map((landed, i) => {
      const multiplier = payX(config, landed, i > 0);
      const win = cents(multiplier * bet);
      return {
        win,
        reelSymbols: landed,
        view: {
          reels: landed,
          lineSymbols: lineOf(landed),
          winRuleId: evaluateLine(lineOf(landed)),
          multiplier,
          winAmount: win,
          freeSpinsAwarded: evaluateFreeSpins(landed).totalFreeSpins,
        },
      };
    }),
});
