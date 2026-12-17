import { createRoundEngine } from "../shared/roundEngine";
import { BET_LEVELS, getFiveXRtpConfig, rollSpin } from "./math";
import { fiveXRewindMeta } from "./meta";

export const fiveXRewindEngine = createRoundEngine({
  gameId: fiveXRewindMeta.id,
  betLevels: BET_LEVELS,
  config: getFiveXRtpConfig,
  draw: rollSpin,
  winOf: (spin) => spin.winAmount,
  play: (_config, _bet, spin) => [{ view: { ...spin }, win: spin.winAmount, reelSymbols: spin.reels.map((s) => [s]) }],
});
