import { secureRandom } from "../../utils/rng";
import { createRoundEngine } from "../shared/roundEngine";
import { BET_LEVELS, drawLosingBoard, evaluate, getPancncksGoldRtpConfig, playSpin, resultOf, type PancncksGoldRtpConfig } from "./math";
import { pancncksGoldMeta } from "./meta";

export const pancncksGoldEngine = createRoundEngine({
  gameId: pancncksGoldMeta.id,
  betLevels: BET_LEVELS,
  config: getPancncksGoldRtpConfig,
  draw: (config: PancncksGoldRtpConfig, bet: number) => {
    const { board, ev } = playSpin(config, secureRandom);
    return resultOf(board, bet, ev.lineWins);
  },
  winOf: (spin) => spin.winAmount,
  loss: (config, bet) => {
    for (let i = 0; i < 500; i++) {
      const board = drawLosingBoard(config, secureRandom);
      if (evaluate(board.grid, config).lineWins.length === 0) return resultOf(board, bet, []);
    }
    throw new Error("pancncks-gold: no losing spin found");
  },
  play: (_config, _bet, spin) => [{ view: { ...spin }, win: spin.winAmount, reelSymbols: spin.grid }],
});
