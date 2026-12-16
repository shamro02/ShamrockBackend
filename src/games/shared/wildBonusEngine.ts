import { createRoundEngine, type PlayedSpin } from "./roundEngine";

/**
 * Life of Luxury and The Finer Thing: coins start a fixed number of free spins, and at the end the
 * round's total is paid again for every wild seen during it. The bonus is paid with the last free spin.
 */

const cents = (n: number) => Math.round(n * 100) / 100;

interface WildBonusSpec<C, G extends string[][]> {
  gameId: string;
  betLevels: readonly number[];
  config(saved: unknown): C;
  /** A paid spin's reels, forced losses applied. */
  drawBase(config: C): G;
  planRound(config: C): G[];
  evaluate(grid: G, config: C, bet: number): { finalWin: number; scatter: { triggered: boolean } };
  countWilds(grid: G): number;
}

export function makeWildBonusEngine<C, G extends string[][]>(spec: WildBonusSpec<C, G>) {
  return createRoundEngine({
    gameId: spec.gameId,
    betLevels: spec.betLevels,
    config: spec.config,
    draw(config: C, bet: number) {
      const grid = spec.drawBase(config);
      const evaluation = spec.evaluate(grid, config, bet);
      const planned = evaluation.scatter.triggered ? spec.planRound(config) : [];
      const plan = planned.length > 0 ? planned : null;
      let total = 0;
      let wilds = 0;
      for (const g of planned) {
        total += spec.evaluate(g, config, bet).finalWin;
        wilds += spec.countWilds(g);
      }
      return { grid, plan, win: cents(evaluation.finalWin + total * (wilds + 1)) };
    },
    winOf: (o) => o.win,
    startsRound: (o) => o.plan !== null,
    play(config, bet, { grid, plan }): PlayedSpin[] {
      const base = spec.evaluate(grid, config, bet);
      const spins: PlayedSpin[] = [
        {
          win: base.finalWin,
          reelSymbols: grid,
          view: {
            grid,
            evaluation: base,
            winAmount: cents(base.finalWin),
            freeSpinsAwarded: plan ? plan.length : null,
            freeSpinRoundResult: null,
          },
        },
      ];
      let totalWin = 0;
      let wildCount = 0;
      (plan ?? []).forEach((g, i, all) => {
        const evaluation = spec.evaluate(g, config, bet);
        totalWin = cents(totalWin + evaluation.finalWin);
        wildCount += spec.countWilds(g);
        const last = i === all.length - 1;
        const bonusWin = last ? cents(totalWin * wildCount) : 0;
        spins.push({
          win: evaluation.finalWin + bonusWin,
          reelSymbols: g,
          view: {
            grid: g,
            evaluation,
            winAmount: cents(evaluation.finalWin),
            freeSpinsAwarded: null,
            freeSpinRoundResult: last
              ? { totalWin, wildCount, multiplier: wildCount + 1, bonusWin, finalWin: cents(totalWin + bonusWin) }
              : null,
          },
        });
      });
      return spins;
    },
  });
}
