import { createRoundEngine } from "../shared/roundEngine";
import { BET_LEVELS, getMega10xRtpConfig, rollSpin } from "./math";
import { mega10xPayMeta } from "./meta";

export const mega10xPayEngine = createRoundEngine({
  gameId: mega10xPayMeta.id,
  betLevels: BET_LEVELS,
  config: getMega10xRtpConfig,
  draw: rollSpin,
  winOf: (spin) => spin.winAmount,
  play: (_config, _bet, spin) => [{ view: { ...spin }, win: spin.winAmount, reelSymbols: spin.reels }],
});
