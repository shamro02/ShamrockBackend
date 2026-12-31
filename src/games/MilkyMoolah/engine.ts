import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capTargetRtp } from "../shared/rtpRules";
import { betLevelOf, type PlayEngine } from "../shared/playEngine";
import { secureRandom } from "../../utils/rng";
import { milkyMoolahMeta } from "./meta";
import {
  BASE_WEIGHTS,
  BET_LEVELS,
  BONUS_PICKS,
  FREE_SPINS,
  METER_FULL,
  bonusTotal,
  cents,
  createBonus,
  isValidConfig,
  linePlay,
  losingSpin,
  nextMeter,
  picker,
  playShare,
  playSpin,
  winLines,
  type Bonus,
  type Picker,
  type SpinResult,
} from "./math";

export interface MilkyMoolahPlayConfig {
  paid: Picker;
  /** Free Spins: no tractors on the reels. */
  free: Picker;
  /** Share of the paid spins played on the reels; the others lose (math.ts playShare). */
  playShare: number;
}

/** The FREE % meters: the bet (in cents) → how full. Kept by the server between spins; none = empty. */
export type Meters = Record<string, number>;

interface Options {
  meters: Meters;
}

interface MilkyMoolahOutcome {
  spin: SpinResult;
  /** This bet's meter after the paid spin (METER_FULL: it starts the Free Spins, then it's empty). */
  meter: number;
  freeSpins: SpinResult[];
  bonus: Bonus | null;
  /** The spin and its Free Spins (Treasure Run is paid when the player has picked its lanes). */
  win: number;
  /** What's left for the next spin. */
  metersAfter: Meters;
}

const meterKey = (bet: number) => String(Math.round(bet * 100));

/** What the player's last spin left, as saved: anything else counts as empty. */
export function readMeters(carried: unknown): Meters {
  const meters: Meters = {};
  if (!carried || typeof carried !== "object") return meters;
  for (const bet of BET_LEVELS) {
    const percent = (carried as Meters)[meterKey(bet)];
    if (Number.isInteger(percent) && percent > 0 && percent < METER_FULL) meters[meterKey(bet)] = percent;
  }
  return meters;
}

/** The saved (or default) config as played: target inside the band, reached with the losing share. Same
 * rules as the browser's copy (frontEnd MilkyMoolah/api.ts). */
export function playConfig(saved: unknown): MilkyMoolahPlayConfig {
  const c = isValidConfig(saved) ? saved : { targetRtpPercent: DEFAULT_SLOT_TARGET_RTP_PERCENT, weights: BASE_WEIGHTS };
  return {
    paid: picker(c.weights, true),
    free: picker(c.weights, false),
    playShare: playShare({ targetRtpPercent: capTargetRtp(c.targetRtpPercent), weights: c.weights }),
  };
}

function outcome(config: MilkyMoolahPlayConfig, bet: number, meters: Meters, spin: SpinResult): MilkyMoolahOutcome {
  const line = linePlay(bet);
  const key = meterKey(bet);
  const won = winLines(spin);
  const meter = nextMeter(meters[key] ?? 0, won);
  const full = meter >= METER_FULL;
  const freeSpins = full ? Array.from({ length: FREE_SPINS }, () => playSpin(config.free, line, secureRandom)) : [];
  // a losing spin empties every bet's meter
  const metersAfter: Meters = won > 0 ? { ...meters } : {};
  if (full) delete metersAfter[key];
  else if (won > 0) metersAfter[key] = meter;
  return {
    spin,
    meter,
    freeSpins,
    bonus: spin.bonusCells.length > 0 ? createBonus(line, secureRandom) : null,
    win: cents(freeSpins.reduce((sum, s) => sum + s.total, spin.total)),
    metersAfter,
  };
}

const choicesOf = (bonus: Bonus) => BONUS_PICKS.map((picks) => bonusTotal(bonus, picks));

/** Spins are decided here on the server, with their Free Spins and the lanes of Treasure Run. */
export const milkyMoolahEngine: PlayEngine<MilkyMoolahPlayConfig, MilkyMoolahOutcome, Options> = {
  gameId: milkyMoolahMeta.id,
  betLevels: BET_LEVELS,
  config: playConfig,
  stake(_config, body, _userId, carried) {
    const bet = betLevelOf(BET_LEVELS, body.betAmount);
    return { bet, cost: bet, options: { meters: readMeters(carried) } };
  },
  draw(config, bet, { meters }) {
    const line = linePlay(bet);
    const spin = secureRandom() < config.playShare ? playSpin(config.paid, line, secureRandom) : losingSpin(config.paid, secureRandom);
    return outcome(config, bet, meters, spin);
  },
  maxWin: (o) => cents(o.win + (o.bonus ? Math.max(...choicesOf(o.bonus)) : 0)),
  loss: (config, bet, { meters }) => outcome(config, bet, meters, losingSpin(config.paid, secureRandom)),
  isBonus: (o) => o.freeSpins.length > 0 || o.bonus !== null,
  build(o, bet) {
    const view = (s: SpinResult) => ({ grid: s.grid, cascades: s.cascades, win: s.total });
    const spins = [o.spin, ...o.freeSpins];
    return {
      view: {
        ...view(o.spin),
        bonusCells: o.spin.bonusCells,
        meter: o.meter,
        meters: o.metersAfter,
        freeSpins: o.freeSpins.map(view),
        // the lanes are shown to the player before each pick: nothing here is secret
        bonus: o.bonus,
      },
      reelSymbols: o.spin.grid,
      win: o.win,
      rows: o.freeSpins.length > 0 ? spins.map((s) => ({ win: s.total, reelSymbols: s.grid })) : undefined,
      choices: o.bonus ? choicesOf(o.bonus).map((amount) => ({ amount, x: Math.round((amount / bet) * 100) / 100, view: {} })) : undefined,
    };
  },
  carry: (o) => (Object.keys(o.metersAfter).length > 0 ? o.metersAfter : null),
};
