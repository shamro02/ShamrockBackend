import { secureRandom } from "../../utils/rng";
import { MORE_BONUS } from "../shared/holdDraw";
import { createRoundEngine, type PlayedSpin } from "../shared/roundEngine";
import {
  BET_LEVELS,
  LINE_COST,
  avoidStreak,
  calculateSpinWin,
  drawFreeGamesFloor,
  drawGrid,
  drawTriggerGrid,
  getForcedLossChance,
  getSizzlingRtpConfig,
  makeFreeSpinKeyOf,
  paytableFrom,
  pickCoveringGrid,
  pickFreeSpinMultiplier,
  pureWildPayoutFrom,
  shouldForceCoverNow,
  triggerFreeGames,
  type Grid,
  type SizzlingRtpConfig,
} from "./math";
import { sizzlingSevensMeta } from "./meta";

const cents = (n: number) => Math.round(n * 100) / 100;
/** Retriggers can chain: a round never gets longer than this. */
const MAX_FREE_SPINS = 500;
const LOSS_DRAWS = 500;
/** Draws tried for a free spin that fits what an extra bonus round may still pay. */
const FIT_DRAWS = 100;

type Award = ReturnType<typeof triggerFreeGames>;

interface Spin {
  grid: Grid;
  evaluation: ReturnType<typeof calculateSpinWin>;
  winAmount: number;
  freeGamesAward: Award | null;
}

/** Plays a whole Free Games round, as the admin page's simulation measures it. `room` (an extra bonus
 * round only): its spins are drawn to win at most this in all, without retriggers. */
function playFreeGames(
  config: SizzlingRtpConfig,
  bet: number,
  first: Award,
  draw: () => Grid,
  score: (g: Grid, x: number) => Spin["evaluation"],
  room = Infinity
): Spin[] {
  const keyOf = makeFreeSpinKeyOf(config);
  // the round pays at least a random minimum: one of its starting spins covers what's missing
  const floor = drawFreeGamesFloor(bet, secureRandom, config.freeSpinMinRange);
  // a different limit each time, so these rounds don't all end at the most they can pay
  const most = room === Infinity ? room : floor + secureRandom() * Math.max(room - floor, 0);
  let award = first;
  let total = award.freeSpins;
  let startingLeft = award.freeSpins;
  let roundWin = 0;
  const keys: (string | null)[] = [];
  const spins: Spin[] = [];
  while (spins.length < total) {
    const multiplier = pickFreeSpinMultiplier(award.multiplierPool, secureRandom);
    const winOf = (g: Grid) => {
      const e = score(g, multiplier);
      return { win: e.finalWin, triggers: e.triggeredFreeGames };
    };
    const starting = startingLeft > 0;
    const lastStarting = startingLeft === 1;
    const left = most - roundWin;
    const drawFitting = () => {
      let g = draw();
      for (let i = 0; most !== Infinity && i < FIT_DRAWS; i++) {
        const r = winOf(g);
        if (r.win <= left + 1e-9 && !r.triggers) break;
        g = draw();
      }
      return g;
    };
    let grid = drawFitting();
    if (starting && roundWin < floor - 1e-9 && shouldForceCoverNow(startingLeft, secureRandom)) {
      grid = pickCoveringGrid(grid, draw, winOf, floor - roundWin, keyOf, keys[keys.length - 1] ?? null);
    } else {
      grid = avoidStreak(grid, drawFitting, keyOf, keys);
    }
    keys.push(keyOf(grid));
    if (starting) startingLeft--;
    const evaluation = score(grid, multiplier);
    let winAmount = cents(evaluation.finalWin);
    let next: Award | null = null;
    if (evaluation.triggeredFreeGames && total < MAX_FREE_SPINS) {
      next = award = triggerFreeGames(secureRandom);
      total += award.freeSpins;
    } else if (lastStarting && roundWin + winAmount < floor) {
      winAmount = cents(floor - roundWin); // last resort: no board covered it
    }
    roundWin = cents(roundWin + winAmount);
    spins.push({ grid, evaluation, winAmount, freeGamesAward: next });
  }
  return spins;
}

/** Draws and scores boards at one bet. */
function boards(config: SizzlingRtpConfig, bet: number) {
  const paytable = paytableFrom(config);
  const pureWild = pureWildPayoutFrom(config.tiers);
  const totalWeight = config.tiers.reduce((sum, t) => sum + t.frequencyPercent, 0);
  return {
    draw: () => drawGrid(config.tiers, totalWeight, secureRandom),
    score: (g: Grid, multiplier: number) => calculateSpinWin(g, paytable, bet / LINE_COST, multiplier, pureWild),
  };
}

/** The paid spin on `grid`, with its whole round if it starts one. */
function outcomeOf(config: SizzlingRtpConfig, bet: number, { draw, score }: ReturnType<typeof boards>, grid: Grid, cap = Infinity) {
  const evaluation = score(grid, 1);
  const award = evaluation.triggeredFreeGames ? triggerFreeGames(secureRandom) : null;
  const base: Spin = { grid, evaluation, winAmount: cents(evaluation.finalWin), freeGamesAward: award };
  const free = award ? playFreeGames(config, bet, award, draw, score, cap - base.winAmount) : null;
  return { base, free, win: cents(base.winAmount + (free ?? []).reduce((sum, s) => sum + s.winAmount, 0)) };
}

export const sizzlingSevensEngine = createRoundEngine({
  gameId: sizzlingSevensMeta.id,
  betLevels: BET_LEVELS,
  config: getSizzlingRtpConfig,
  draw(config, bet: number) {
    const board = boards(config, bet);
    const { draw, score } = board;
    let grid = draw();
    let evaluation = score(grid, 1);
    // the admin's Loss %: on this share of spins a would-be win lands as a loss instead
    if (secureRandom() < getForcedLossChance(config)) {
      for (let i = 0; i < LOSS_DRAWS && (evaluation.finalWin > 0 || evaluation.triggeredFreeGames); i++) {
        grid = draw();
        evaluation = score(grid, 1);
      }
    }
    return outcomeOf(config, bet, board, grid);
  },
  winOf: (o) => o.win,
  startsRound: (o) => o.free !== null,
  moreBonus: () => MORE_BONUS,
  drawBonus: (config, bet, _options, cap) => outcomeOf(config, bet, boards(config, bet), drawTriggerGrid(config.tiers, secureRandom), cap),
  play: (_config, _bet, { base, free }): PlayedSpin[] =>
    [base, ...(free ?? [])].map((spin) => ({
      win: spin.winAmount,
      reelSymbols: spin.grid.map((reel) => reel.map((s) => s ?? "EMPTY")),
      view: { ...spin },
    })),
});
