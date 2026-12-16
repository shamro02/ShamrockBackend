import { makeWildBonusEngine } from "../shared/wildBonusEngine";
import { BET_LEVELS, calculateSpinWin, countWilds, drawGrid, getTheFinerThingRtpConfig, planFreeRound, withForcedLoss } from "./math";
import { theFinerThingMeta } from "./meta";

export const theFinerThingEngine = makeWildBonusEngine({
  gameId: theFinerThingMeta.id,
  betLevels: BET_LEVELS,
  config: getTheFinerThingRtpConfig,
  drawBase: (config) => withForcedLoss(drawGrid(config.tiers, config.scatterRules.chancePercent), config),
  planRound: (config) => planFreeRound(config, config.scatterRules.freeSpinsAwarded),
  evaluate: (grid, config, bet) => calculateSpinWin(grid, config.symbolPayouts, bet, config.scatterRules),
  countWilds,
});
