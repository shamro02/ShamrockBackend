import { createRoundEngine, type PlayedSpin } from "./roundEngine";

/**
 * Crazy 7 and President 47: scatters start free games, and a scatter landing in a free game adds more.
 * The two games differ only in their reels, pays and which scatter adds games.
 */

const cents = (n: number) => Math.round(n * 100) / 100;

interface Evaluation {
  lineWins: { finalWin: number }[];
  scatter: { freeGamesAwarded: number };
  finalWin: number;
}

interface FreeGamesSpec<C, G extends string[][]> {
  gameId: string;
  betLevels: readonly number[];
  config(saved: unknown): C;
  /** A paid spin's reels, forced losses applied. */
  drawBase(config: C): G;
  planRound(config: C, awarded: number): G[];
  evaluate(grid: G, config: C, bet: number, freeGame: boolean): Evaluation;
  /** Free games a free game's scatters add. */
  extraGames(grid: G, config: C): number;
}

export function makeFreeGamesEngine<C, G extends string[][]>(spec: FreeGamesSpec<C, G>) {
  /** A spin's pays, each line rounded to the cent as it's paid. */
  const pays = (grid: G, config: C, bet: number, freeGame: boolean) => {
    const evaluation = spec.evaluate(grid, config, bet, freeGame);
    for (const w of evaluation.lineWins) w.finalWin = cents(w.finalWin);
    evaluation.finalWin = cents(evaluation.lineWins.reduce((sum, w) => sum + w.finalWin, 0));
    return evaluation;
  };

  return createRoundEngine({
    gameId: spec.gameId,
    betLevels: spec.betLevels,
    config: spec.config,
    draw(config: C, bet: number) {
      const grid = spec.drawBase(config);
      const evaluation = pays(grid, config, bet, false);
      const awarded = evaluation.scatter.freeGamesAwarded;
      const plan = awarded > 0 ? spec.planRound(config, awarded) : null;
      const round = plan ? plan.reduce((sum, g) => sum + pays(g, config, bet, true).finalWin, 0) : 0;
      return { grid, plan, win: cents(evaluation.finalWin + round) };
    },
    winOf: (o) => o.win,
    startsRound: (o) => o.plan !== null,
    play(config, bet, { grid, plan }): PlayedSpin[] {
      const base = pays(grid, config, bet, false);
      const awarded = plan ? base.scatter.freeGamesAwarded : null;
      const spins: PlayedSpin[] = [
        {
          win: base.finalWin,
          reelSymbols: grid,
          view: {
            grid,
            evaluation: base,
            winAmount: base.finalWin,
            freeSpinsAwarded: awarded,
            extraFreeSpins: 0,
            freeSpinRoundResult: null,
            freeSpinsRemaining: awarded ?? 0,
          },
        },
      ];
      let games = awarded ?? 0;
      let totalWin = 0;
      (plan ?? []).forEach((g, i, all) => {
        const evaluation = pays(g, config, bet, true);
        const extraFreeSpins = spec.extraGames(g, config);
        const last = i === all.length - 1;
        totalWin = cents(totalWin + evaluation.finalWin);
        games += extraFreeSpins;
        spins.push({
          win: evaluation.finalWin,
          reelSymbols: g,
          view: {
            grid: g,
            evaluation,
            winAmount: evaluation.finalWin,
            freeSpinsAwarded: null,
            extraFreeSpins,
            freeSpinRoundResult: last ? { totalWin, gamesPlayed: i + 1 } : null,
            freeSpinsRemaining: last ? 0 : games - (i + 1),
          },
        });
      });
      return spins;
    },
  });
}
