import { makeFreeGamesEngine } from "../shared/freeGamesEngine";
import { BET_LEVELS, calculateSpinWin, drawGrid, getCrazy7RtpConfig, planFreeRound, withForcedLoss } from "./math";
import { crazy7Meta } from "./meta";

export const crazy7Engine = makeFreeGamesEngine({
  gameId: crazy7Meta.id,
  betLevels: BET_LEVELS,
  config: getCrazy7RtpConfig,
  drawBase: (config) => withForcedLoss(drawGrid(config), config),
  planRound: (config, awarded) => planFreeRound(config, awarded),
  evaluate: calculateSpinWin,
  extraGames: (grid, config) => grid.flat().filter((s) => s === "BONUS").length * config.scatterRules.bonusExtraFreeGames,
});
