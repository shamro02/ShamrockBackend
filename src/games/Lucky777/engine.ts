import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capTargetRtp } from "../shared/rtpRules";
import type { PlayEngine } from "../shared/playEngine";
import { secureRandom } from "../../utils/rng";
import { lucky777Meta } from "./meta";
import { BASE_REEL_COUNTS, BET_LEVELS, buildStrips, drawStops, isValidConfig, losingSpin, playShare, playStops, type Lucky777RtpConfig, type PlayedSpin, type Strips } from "./math";

export interface Lucky777PlayConfig {
  strips: Strips;
  /** Share of the spins played on the reels at a bet; the others lose (math.ts playShare). It differs a little
   * per bet: line wins are rounded to cents. */
  playShare(bet: number): number;
}

/** The saved (or default) config as played: target inside the band, reached with the losing share. Same
 * rules as the browser's copy (frontEnd Lucky777/api.ts). */
export function playConfig(saved: unknown): Lucky777PlayConfig {
  const { targetRtpPercent, reelCounts }: Lucky777RtpConfig = isValidConfig(saved) ? saved : { targetRtpPercent: DEFAULT_SLOT_TARGET_RTP_PERCENT, reelCounts: BASE_REEL_COUNTS };
  const played = { targetRtpPercent: capTargetRtp(targetRtpPercent), reelCounts };
  return { strips: buildStrips(reelCounts), playShare: (bet) => playShare(played, bet) };
}

/** Spins are decided here on the server. */
export const lucky777Engine: PlayEngine<Lucky777PlayConfig, PlayedSpin> = {
  gameId: lucky777Meta.id,
  betLevels: BET_LEVELS,
  config: playConfig,
  draw: (config, bet) => (secureRandom() < config.playShare(bet) ? playStops(drawStops(config.strips, secureRandom), bet) : losingSpin(config.strips, secureRandom, bet)),
  maxWin: (spin) => spin.win,
  loss: (config, bet) => losingSpin(config.strips, secureRandom, bet),
  build: (spin) => ({ view: { ...spin }, reelSymbols: spin.stops.map((stop) => stop.symbols), win: spin.win }),
};
