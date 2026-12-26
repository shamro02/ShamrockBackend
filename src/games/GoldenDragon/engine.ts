import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capTargetRtp } from "../shared/rtpRules";
import type { PlayEngine } from "../shared/playEngine";
import { secureRandom } from "../../utils/rng";
import { goldenDragonMeta } from "./meta";
import {
  BASE_REEL_COUNTS,
  BET_LEVELS,
  buildStrips,
  isValidConfig,
  losingGrid,
  playShare,
  scoreGrid,
  spinGrid,
  type Grid,
  type LineWin,
  type SymbolId,
} from "./math";

export interface GoldenDragonPlayConfig {
  strips: SymbolId[][];
  /** Share of the spins played on the reels; the others lose (math.ts playShare). */
  playShare: number;
}

interface GoldenDragonOutcome {
  grid: Grid;
  wins: LineWin[];
  totalWin: number;
}

/** The saved (or default) config as played: target inside the band, reached with the losing share. Same
 * rules as the browser's copy (frontEnd GoldenDragon/api.ts). */
export function playConfig(saved: unknown): GoldenDragonPlayConfig {
  const c = isValidConfig(saved) ? saved : { targetRtpPercent: DEFAULT_SLOT_TARGET_RTP_PERCENT, reelCounts: BASE_REEL_COUNTS };
  const reelCounts = c.reelCounts;
  return { strips: buildStrips(reelCounts), playShare: playShare({ targetRtpPercent: capTargetRtp(c.targetRtpPercent), reelCounts }) };
}

const outcome = (grid: Grid, bet: number): GoldenDragonOutcome => ({ grid, ...scoreGrid(grid, bet) });

export const goldenDragonEngine: PlayEngine<GoldenDragonPlayConfig, GoldenDragonOutcome> = {
  gameId: goldenDragonMeta.id,
  betLevels: BET_LEVELS,
  config: playConfig,
  draw: (config, bet) => outcome(secureRandom() < config.playShare ? spinGrid(config.strips, secureRandom) : losingGrid(config.strips, secureRandom), bet),
  maxWin: (o) => o.totalWin,
  loss: (config, bet) => outcome(losingGrid(config.strips, secureRandom), bet),
  build: (o) => ({ view: { grid: o.grid, wins: o.wins }, reelSymbols: o.grid, win: o.totalWin }),
};
