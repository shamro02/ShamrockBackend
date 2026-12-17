import { makeWildBonusEngine } from "../shared/wildBonusEngine";
import { BET_LEVELS, calculateSpinWin, countWilds, drawGrid, getLifeOfLuxuryRtpConfig, planFreeRound, withForcedLoss } from "./math";
import { lifeOfLuxuryMeta } from "./meta";

export const lifeOfLuxuryEngine = makeWildBonusEngine({
  gameId: lifeOfLuxuryMeta.id,
  betLevels: BET_LEVELS,
  config: getLifeOfLuxuryRtpConfig,
  drawBase: (config) => withForcedLoss(drawGrid(config.tiers, config.scatterRules.chancePercent), config),
  planRound: (config) => planFreeRound(config, config.scatterRules.freeSpinsAwarded),
  evaluate: (grid, config, bet) => calculateSpinWin(grid, config.symbolPayouts, bet, config.scatterRules),
  countWilds,
});
