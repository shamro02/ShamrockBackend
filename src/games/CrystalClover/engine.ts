import { createRoundEngine } from "../shared/roundEngine";
import { BET_LEVELS, getCrystalCloverRtpConfig, resolve, weightedPick, type OutcomeRow } from "./math";
import { crystalCloverMeta } from "./meta";

const LOSS: OutcomeRow = { key: "loss", frequencyPercent: 100, payoutMultiplier: null };

export const crystalCloverEngine = createRoundEngine({
  gameId: crystalCloverMeta.id,
  betLevels: BET_LEVELS,
  config: getCrystalCloverRtpConfig,
  draw: (config, bet: number) => resolve(weightedPick(config.outcomes) ?? LOSS, bet, config),
  winOf: (spin) => spin.winAmount,
  loss: (config, bet) => resolve(LOSS, bet, config),
  play: (_config, _bet, spin) => [{ view: { ...spin }, win: spin.winAmount, reelSymbols: spin.grid as string[][] }],
});
