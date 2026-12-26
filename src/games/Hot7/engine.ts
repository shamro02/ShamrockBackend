import { DEFAULT_SLOT_TARGET_RTP_PERCENT, capTargetRtp } from "../shared/rtpRules";
import { StakeError, betLevelOf, type PlayEngine, type SpinRow } from "../shared/playEngine";
import { secureRandom } from "../../utils/rng";
import { hot7Meta } from "./meta";
import {
  BASE_REEL_COUNTS,
  BET_LEVELS,
  BUY_PRICE_X,
  FEATURE_TYPES,
  buildStrips,
  featureMinX,
  featureRound,
  findTrigger,
  isValidConfig,
  losingGrid,
  playFeature,
  playShare,
  scoreGrid,
  spinGrid,
  toCents,
  type Cell,
  type FeatureRound,
  type FeatureType,
  type Grid,
  type LineWin,
  type SymbolId,
} from "./math";

export interface Hot7PlayConfig {
  strips: SymbolId[][];
  /** Share of the spins played on the reels; the others lose (math.ts playShare). */
  playShare: number;
}

interface Options {
  /** The feature bought; null: a spin of the reels. */
  buy: FeatureType | null;
}

export interface Hot7Outcome {
  /** null: a bought feature (the reels don't spin). */
  grid: Grid | null;
  wins: LineWin[];
  lineWin: number;
  /** The feature symbols that started the feature. */
  trigger: Cell[] | null;
  feature: FeatureRound | null;
  total: number;
}

/** The saved (or default) config as played: target inside the band, reached with the losing share. Same
 * rules as the browser's copy (frontEnd Hot7/api.ts). */
export function playConfig(saved: unknown): Hot7PlayConfig {
  const c = isValidConfig(saved) ? saved : { targetRtpPercent: DEFAULT_SLOT_TARGET_RTP_PERCENT, reelCounts: BASE_REEL_COUNTS };
  const targetRtpPercent = capTargetRtp(c.targetRtpPercent);
  return {
    strips: buildStrips(c.reelCounts),
    playShare: playShare({ targetRtpPercent, reelCounts: c.reelCounts }),
  };
}

function reelsOutcome(grid: Grid, bet: number): Hot7Outcome {
  const { wins, lineWin } = scoreGrid(grid, bet);
  const trigger = findTrigger(grid);
  const feature = trigger && playFeature(trigger.types[Math.floor(secureRandom() * trigger.types.length)], bet, secureRandom);
  return { grid, wins, lineWin, trigger: trigger?.cells ?? null, feature, total: toCents(lineWin + (feature?.win ?? 0)) };
}

function boughtOutcome(feature: FeatureRound): Hot7Outcome {
  return { grid: null, wins: [], lineWin: 0, trigger: null, feature, total: feature.win };
}

export const hot7Engine: PlayEngine<Hot7PlayConfig, Hot7Outcome, Options> = {
  gameId: hot7Meta.id,
  betLevels: BET_LEVELS,
  config: playConfig,
  stake(_config, body) {
    const bet = betLevelOf(BET_LEVELS, body.betAmount);
    if (body.buy === undefined || body.buy === null) return { bet, cost: bet, options: { buy: null } };
    const buy = FEATURE_TYPES.find((t) => t === body.buy);
    if (!buy) throw new StakeError(`buy must be one of: ${FEATURE_TYPES.join(", ")}`);
    return { bet, cost: toCents(bet * BUY_PRICE_X[buy]), sure: toCents(bet * featureMinX(buy)), options: { buy } };
  },
  draw(config, bet, { buy }) {
    if (buy) return boughtOutcome(playFeature(buy, bet, secureRandom));
    return reelsOutcome(secureRandom() < config.playShare ? spinGrid(config.strips, secureRandom) : losingGrid(config.strips, secureRandom), bet);
  },
  maxWin: (o) => o.total,
  loss(config, bet, { buy }) {
    // a bought feature never pays less than its minimum (`sure`)
    if (buy) return boughtOutcome(featureRound(buy, bet, featureMinX(buy), secureRandom));
    return reelsOutcome(losingGrid(config.strips, secureRandom), bet);
  },
  isBonus: (o) => o.grid !== null && o.feature !== null,
  build(o) {
    const rows: SpinRow[] = [];
    if (o.grid) rows.push({ win: o.lineWin, reelSymbols: o.grid });
    for (const spin of o.feature?.spins ?? []) rows.push({ win: spin.win, reelSymbols: spin.window });
    return {
      view: { grid: o.grid, wins: o.wins, lineWin: o.lineWin, trigger: o.trigger, feature: o.feature },
      reelSymbols: rows[0].reelSymbols,
      win: o.total,
      rows: o.feature ? rows : undefined,
    };
  },
};
