import { createRoundEngine, type PlayedSpin } from "../shared/roundEngine";
import {
  BET_LEVELS,
  FREE_SPINS_BASE,
  FREE_SPINS_RETRIGGER,
  drawReels,
  evaluateSpin,
  getRubberDuckRtpConfig,
  paytableFrom,
  planFreeRound,
} from "./math";
import { rubberDuckMeta } from "./meta";

const cents = (n: number) => Math.round(n * 100) / 100;

export const rubberDuckEngine = createRoundEngine({
  gameId: rubberDuckMeta.id,
  betLevels: BET_LEVELS,
  config: getRubberDuckRtpConfig,
  draw(config, bet: number) {
    const paytable = paytableFrom(config);
    const reels = drawReels(config.tiers);
    const evaluation = evaluateSpin(reels, paytable, bet, false);
    const plan = evaluation.triggered ? planFreeRound(config, paytable) : null;
    const round = plan ? plan.reduce((sum, p) => sum + evaluateSpin(p.reels, paytable, bet, true).finalWin, 0) : 0;
    return { reels, plan, win: cents(evaluation.finalWin + round) };
  },
  winOf: (o) => o.win,
  startsRound: (o) => o.plan !== null,
  play(config, bet, { reels, plan }): PlayedSpin[] {
    const paytable = paytableFrom(config);
    let totalWin = 0;
    let totalSpins = FREE_SPINS_BASE;
    return [reels, ...(plan ?? []).map((p) => p.reels)].map((landed, i) => {
      const free = i > 0;
      const evaluation = evaluateSpin(landed, paytable, bet, free);
      const win = cents(evaluation.finalWin);
      const retriggered = free && evaluation.triggered;
      if (free) totalWin = cents(totalWin + win);
      if (retriggered) totalSpins += FREE_SPINS_RETRIGGER;
      return {
        win,
        reelSymbols: landed.map((s) => [s]),
        view: {
          reels: landed,
          evaluation,
          winAmount: win,
          freeSpinsAwarded: !free && plan ? FREE_SPINS_BASE : null,
          retriggered,
          freeSpinRoundResult: plan && i === plan.length ? { totalWin, totalSpins } : null,
        },
      };
    });
  },
});
