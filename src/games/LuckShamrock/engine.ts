import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capTargetRtp } from "../shared/rtpRules";
import { betLevelOf, type PlayEngine } from "../shared/playEngine";
import { secureRandom } from "../../utils/rng";
import { luckShamrockMeta } from "./meta";
import {
  BASE_REEL_COUNTS,
  BET_LEVELS,
  EMPTY_POT,
  POT_SPINS,
  buildStrips,
  cents,
  isValidConfig,
  losingSpin,
  playRound,
  playShare,
  type PlayedSpin,
  type Pot,
  type Round,
  type Strips,
} from "./math";

export interface LuckShamrockPlayConfig {
  strips: Strips;
  /** Share of the paid spins played on the reels; the others lose (math.ts playShare). */
  playShare: number;
}

interface Options {
  pot: Pot;
}

const MAX_BET_CENTS = Math.round(BET_LEVELS[BET_LEVELS.length - 1] * 100);

/** The Pot of Gold as the player's last spin left it: anything else counts as empty. */
export function readPot(carried: unknown): Pot {
  if (!carried || typeof carried !== "object") return EMPTY_POT;
  const { spins, betCents } = carried as Partial<Pot>;
  if (!Number.isInteger(spins) || !Number.isInteger(betCents)) return EMPTY_POT;
  return spins! > 0 && spins! < POT_SPINS && betCents! > 0 && betCents! <= spins! * MAX_BET_CENTS ? { spins: spins!, betCents: betCents! } : EMPTY_POT;
}

/** The saved (or default) config as played: target inside the band, reached with the losing share. Same
 * rules as the browser's copy (frontEnd LuckShamrock/api.ts). */
export function playConfig(saved: unknown): LuckShamrockPlayConfig {
  const c = isValidConfig(saved) ? saved : { targetRtpPercent: DEFAULT_SLOT_TARGET_RTP_PERCENT, reelCounts: BASE_REEL_COUNTS };
  return { strips: buildStrips(c.reelCounts), playShare: playShare({ targetRtpPercent: capTargetRtp(c.targetRtpPercent), reelCounts: c.reelCounts }) };
}

/** A losing spin leaves the pot as it was. */
const lost = (config: LuckShamrockPlayConfig, bet: number, pot: Pot): Round => ({ spin: losingSpin(config.strips, secureRandom, bet), specials: [], free: [], pot });
const totalWin = (round: Round) => cents(round.free.reduce((sum, s) => sum + s.win, round.spin.win));

/** Spins are decided here on the server, with all the Free Games they start. */
export const luckShamrockEngine: PlayEngine<LuckShamrockPlayConfig, Round, Options> = {
  gameId: luckShamrockMeta.id,
  betLevels: BET_LEVELS,
  config: playConfig,
  stake(_config, body, _userId, carried) {
    const bet = betLevelOf(BET_LEVELS, body.betAmount);
    return { bet, cost: bet, options: { pot: readPot(carried) } };
  },
  draw: (config, bet, { pot }) => (secureRandom() < config.playShare ? playRound(config.strips, bet, pot, secureRandom) : lost(config, bet, pot)),
  maxWin: totalWin,
  loss: (config, bet, { pot }) => lost(config, bet, pot),
  isBonus: (round) => round.free.length > 0,
  build(round) {
    const row = (s: PlayedSpin) => ({ win: s.win, reelSymbols: s.landed });
    return {
      view: { ...round.spin, specials: round.specials, free: round.free },
      reelSymbols: round.spin.landed,
      win: totalWin(round),
      rows: round.free.length > 0 ? [round.spin, ...round.free].map(row) : undefined,
    };
  },
  carry: (round) => (round.pot.spins > 0 ? round.pot : null),
};
