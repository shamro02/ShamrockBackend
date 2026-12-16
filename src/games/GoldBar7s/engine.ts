import { secureRandom } from "../../utils/rng";
import { createRoundEngine, type PlayedSpin } from "../shared/roundEngine";
import {
  BET_LEVELS,
  BRICK_TRIGGER_COUNT,
  baseSpin,
  evaluate,
  getGoldBar7sRtpConfig,
  gridForLog,
  planBonus,
  type BonusPlan,
  type GoldBar7sRtpConfig,
} from "./math";
import { goldBar7sMeta } from "./meta";

const cents = (n: number) => Math.round(n * 100) / 100;

/** A free spin's money: its lines and its bricks, each rounded as shown. */
function freeSpinWin(spin: BonusPlan["spins"][number], bet: number) {
  const lineWin = cents(spin.lineWinX * bet);
  const brickWin = cents(spin.brickWinX * bet);
  return { lineWin, brickWin, win: cents(lineWin + brickWin) };
}

export const goldBar7sEngine = createRoundEngine({
  gameId: goldBar7sMeta.id,
  betLevels: BET_LEVELS,
  config: getGoldBar7sRtpConfig,
  draw(config: GoldBar7sRtpConfig, bet: number) {
    const { grid, winX, triggers } = baseSpin(config, secureRandom);
    const plan = triggers ? planBonus(config, grid, secureRandom) : null;
    const round = plan ? plan.spins.reduce((sum, s) => sum + freeSpinWin(s, bet).win, 0) + plan.consolationX * bet : 0;
    return { grid, plan, win: cents(winX * bet + round) };
  },
  winOf: (o) => o.win,
  startsRound: (o) => o.plan !== null,
  play(config, bet, { grid, plan }): PlayedSpin[] {
    const ev = evaluate(grid, config);
    const baseWin = cents(ev.lineWinX * bet);
    let shownSpins = plan ? config.brick.freeSpins : 0;
    const spins: PlayedSpin[] = [
      {
        win: baseWin,
        reelSymbols: gridForLog(grid),
        view: {
          grid,
          lineWins: ev.lineWins,
          brickPositions: ev.brickPositions,
          winAmount: baseWin,
          bonusStart: plan && {
            triggerValues: plan.triggerValues,
            collectDraws: plan.collectDraws,
            startValue: plan.startValue,
            freeSpins: shownSpins,
          },
          freeSpin: null,
          roundResult: null,
          freeSpinsRemaining: shownSpins,
        },
      },
    ];
    let totalWin = 0;
    plan?.spins.forEach((spin, i, all) => {
      const e = evaluate(spin.grid, config);
      const { lineWin, brickWin, win } = freeSpinWin(spin, bet);
      const last = i === all.length - 1;
      // no brick in the whole round: its value is paid once, with the last spin
      const consolation = last ? cents(plan.consolationX * bet) : 0;
      const winAmount = cents(win + consolation);
      totalWin = cents(totalWin + winAmount);
      shownSpins += spin.addedSpins;
      spins.push({
        win: winAmount,
        reelSymbols: gridForLog(spin.grid),
        view: {
          grid: spin.grid,
          lineWins: e.lineWins,
          brickPositions: e.brickPositions,
          winAmount,
          bonusStart: null,
          freeSpin: { brickValue: spin.brickValue, brickWin, lineWin, addedSpins: spin.addedSpins, brickValueAfter: spin.brickValueAfter },
          roundResult: last ? { totalWin, spinsPlayed: all.length, consolation } : null,
          freeSpinsRemaining: last ? 0 : shownSpins - (i + 1),
        },
      });
    });
    return spins;
  },
});
