import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capLossPercent, capTargetRtp, fitFrequencies } from "../shared/rtpRules";
import { betLevelOf, type PlayEngine, type SpinRow } from "../shared/playEngine";
import { secureRandom } from "../../utils/rng";
import { gemTempleMeta } from "./meta";
import {
  BASE_MULTIPLIER_WEIGHTS,
  BASE_NUDGE_WEIGHTS,
  BASE_TIERS,
  BET_LEVELS,
  cleanNudgeWeights,
  cleanTiers,
  cleanWeights,
  costX,
  drawMultiplier,
  evaluate,
  isValidConfig,
  makeBoard,
  multiplierStrip,
  rescaleTiers,
  rtpOf,
  type LineWin,
  type Mode,
  type GemTempleRtpConfig,
  type Sym,
  type TierRow,
} from "./math";

/** What the game plays: per mode its table (fitted to the target) and the multiplier reel's weights. */
export interface GemTemplePlayConfig {
  targetRtpPercent: number;
  modes: Record<Mode, { tiers: TierRow[]; weights: number[] }>;
  /** Ex Nudge weights on the Extra Bet reel. */
  nudgeWeights: number[];
}

interface Options {
  mode: Mode;
}

/** One spin's reels: the grid, its line wins and what the multiplier reel shows. */
interface SpinPart {
  board: Sym[];
  wins: LineWin[];
  /** The multiplier landed; an Ex Nudge is the negative of its count (it pays the grid at 1x). */
  multiplier: number;
  strip: number[];
  win: number;
}

interface GemTempleOutcome extends SpinPart {
  mode: Mode;
  /** The Nudge Spins an Ex Nudge gave (none otherwise). */
  nudgeSpins: SpinPart[];
  /** The spin and its Nudge Spins. */
  total: number;
}

const cents = (n: number) => Math.round(n * 100) / 100;
const MODES: Mode[] = ["normal", "extra"];

/** The saved (or default) config with the house rules applied: target in the band, each mode's
 * frequencies fitted to it, at most MAX_LOSS_PERCENT of spins losing. Same steps as the browser's copy. */
export function playConfig(saved: unknown): GemTemplePlayConfig {
  const c: GemTempleRtpConfig = isValidConfig(saved)
    ? saved
    : { targetRtpPercent: DEFAULT_SLOT_TARGET_RTP_PERCENT, tiers: BASE_TIERS, multiplierWeights: BASE_MULTIPLIER_WEIGHTS, nudgeWeights: BASE_NUDGE_WEIGHTS };
  const target = capTargetRtp(c.targetRtpPercent);
  const tiers = cleanTiers(c.tiers);
  const weights = cleanWeights(c.multiplierWeights);
  const nudgeWeights = cleanNudgeWeights(c.nudgeWeights);
  const modes = {} as GemTemplePlayConfig["modes"];
  for (const mode of MODES) {
    const rtp = (rows: TierRow[]) => rtpOf(rows, weights[mode], nudgeWeights, mode);
    const fitted = fitFrequencies(tiers, rtp, rescaleTiers, target, 0.001);
    modes[mode] = { tiers: capLossPercent(fitted, rtp, target), weights: weights[mode] };
  }
  return { targetRtpPercent: target, modes, nudgeWeights };
}

function pickRow(tiers: readonly TierRow[]): TierRow {
  let roll = secureRandom() * tiers.reduce((s, r) => s + r.frequencyPercent, 0);
  for (const r of tiers) {
    roll -= r.frequencyPercent;
    if (roll < 0) return r;
  }
  return tiers[0];
}

function part(board: Sym[], multiplier: number, bet: number, mode: Mode, withNudge: boolean): SpinPart {
  const wins = evaluate(board);
  const grid = wins.reduce((s, w) => s + w.pay, 0);
  const x = multiplier > 0 ? multiplier : 1;
  return { board, wins, multiplier, strip: multiplierStrip(multiplier, secureRandom, mode, withNudge), win: cents(bet * grid * x) };
}

function drawPart(config: GemTemplePlayConfig, bet: number, mode: Mode, nudgeAllowed: boolean): SpinPart {
  const { tiers, weights } = config.modes[mode];
  // Ex Nudge is on the Extra Bet reel only
  const withNudge = nudgeAllowed && mode === "extra";
  const r = pickRow(tiers);
  return part(makeBoard(r.symbol, r.lines, secureRandom), drawMultiplier(weights, secureRandom, config.nudgeWeights, withNudge), bet, mode, withNudge);
}

function outcome(first: SpinPart, nudgeSpins: SpinPart[], mode: Mode): GemTempleOutcome {
  return { ...first, mode, nudgeSpins, total: cents(first.win + nudgeSpins.reduce((s, p) => s + p.win, 0)) };
}

const reelSymbols = (p: SpinPart): string[][] => {
  const cols = [0, 1, 2].map((c) => [p.board[c], p.board[3 + c], p.board[6 + c]] as string[]);
  return [...cols, [p.multiplier > 0 ? `${p.multiplier}x` : `Ex Nudge ${-p.multiplier}`]];
};

export const gemTempleEngine: PlayEngine<GemTemplePlayConfig, GemTempleOutcome, Options> = {
  gameId: gemTempleMeta.id,
  betLevels: BET_LEVELS,
  config: playConfig,
  stake(_config, body) {
    const bet = betLevelOf(BET_LEVELS, body.betAmount);
    const mode: Mode = body.extraBet === true ? "extra" : "normal";
    return { bet, cost: cents(bet * costX(mode)), options: { mode } };
  },
  draw(config, bet, { mode }) {
    const first = drawPart(config, bet, mode, true);
    // an Ex Nudge: that many Nudge Spins, whose reel has no Ex Nudge
    const nudgeSpins = first.multiplier < 0 ? Array.from({ length: -first.multiplier }, () => drawPart(config, bet, mode, false)) : [];
    return outcome(first, nudgeSpins, mode);
  },
  maxWin: (o) => o.total,
  loss(config, bet, { mode }) {
    return outcome(part(makeBoard(null, 0, secureRandom), drawMultiplier(config.modes[mode].weights, secureRandom), bet, mode, true), [], mode);
  },
  build(o) {
    const view = (p: SpinPart) => ({ board: p.board, wins: p.wins, multiplier: p.multiplier, strip: p.strip, win: p.win });
    const rows: SpinRow[] | undefined = o.nudgeSpins.length > 0 ? [o, ...o.nudgeSpins].map((p) => ({ win: p.win, reelSymbols: reelSymbols(p) })) : undefined;
    return {
      view: { ...view(o), extraBet: o.mode === "extra", nudgeSpins: o.nudgeSpins.map(view) },
      reelSymbols: reelSymbols(o),
      win: o.total,
      rows,
    };
  },
};
