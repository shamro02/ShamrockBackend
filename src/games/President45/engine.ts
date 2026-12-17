import { makeFreeGamesEngine } from "../shared/freeGamesEngine";
import { BET_LEVELS, calculateSpinWin, drawGrid, getPresident47RtpConfig, planFreeRound, withForcedLoss } from "./math";
import { president45Meta } from "./meta";

export const president47Engine = makeFreeGamesEngine({
  gameId: president45Meta.id,
  betLevels: BET_LEVELS,
  config: getPresident47RtpConfig,
  drawBase: (config) => withForcedLoss(drawGrid(config), config),
  planRound: (config, awarded) => planFreeRound(config, awarded),
  evaluate: calculateSpinWin,
  extraGames: (grid, config) => grid.flat().filter((s) => s === "TRUMP").length * config.scatterRules.trumpExtraFreeGames,
});
