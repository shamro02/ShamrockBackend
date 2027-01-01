import { secureRandom } from "../../utils/rng";
import { MORE_BONUS } from "../shared/holdDraw";
import { createRoundEngine, type PlayedSpin } from "../shared/roundEngine";
import {
  BET_LEVELS,
  FREE_SPINS_PER_TRIGGER,
  LINE_COST,
  MAX_TOTAL_FREE_SPINS,
  calculateSpinWin,
  celebrationTier,
  drawGrid,
  drawTriggerGrid,
  forceLosingGrid,
  forcedLossChance,
  getVegasHitsRtpConfig,
  paytableFrom,
  pickChiliMultiplier,
  planFreeGames,
  triggerFreeGames,
  type Grid,
  type VegasHitsRtpConfig,
} from "./math";
import { vegasHitsMeta } from "./meta";

const cents = (n: number) => Math.round(n * 100) / 100;

interface Landed {
  grid: Grid;
  /** The free spin's Chili multiplier (a paid spin: 1). */
  chili: number;
}

const freshGrid = (config: VegasHitsRtpConfig) => drawGrid(config.tiers, config.reelStateConfig.centerRowChancePercent);

/** Scores spins at one bet. */
function scorer(config: VegasHitsRtpConfig, bet: number) {
  const paytable = paytableFrom(config.tiers);
  return ({ grid, chili }: Landed) => calculateSpinWin(grid, paytable, config.wildRules, bet / LINE_COST, bet, chili);
}

/** The paid spin on `grid`, with its whole round if it starts one. */
function outcomeOf(config: VegasHitsRtpConfig, score: ReturnType<typeof scorer>, grid: Grid) {
  const base: Landed = { grid, chili: 1 };
  const evaluation = score(base);
  let plan: Landed[] | null = null;
  let round = 0;
  if (evaluation.triggeredFreeGames) {
    // the first free spins carry the round's minimum; the ones a retrigger adds roll fresh
    plan = planFreeGames(config, secureRandom).map(({ grid: g, chili }) => ({ grid: g, chili }));
    let awarded = FREE_SPINS_PER_TRIGGER;
    for (let i = 0; i < plan.length; i++) {
      const e = score(plan[i]);
      round += cents(e.finalWin);
      const added = e.triggeredFreeGames ? Math.min(FREE_SPINS_PER_TRIGGER, MAX_TOTAL_FREE_SPINS - awarded) : 0;
      awarded += added;
      for (let k = 0; k < added; k++) plan.push({ grid: freshGrid(config), chili: pickChiliMultiplier() });
    }
  }
  return { base, plan, win: cents(evaluation.finalWin + round) };
}

export const vegasHitsEngine = createRoundEngine({
  gameId: vegasHitsMeta.id,
  betLevels: BET_LEVELS,
  config: getVegasHitsRtpConfig,
  draw(config, bet: number) {
    const score = scorer(config, bet);
    let grid = freshGrid(config);
    // some paid spins are made to lose (forcedLossPercent): they land on an ordinary losing board
    if (secureRandom() < forcedLossChance(config)) {
      const loses = (g: Grid) => {
        const e = score({ grid: g, chili: 1 });
        return e.finalWin === 0 && !e.triggeredFreeGames;
      };
      grid = forceLosingGrid(() => freshGrid(config), loses, grid);
    }
    return outcomeOf(config, score, grid);
  },
  winOf: (o) => o.win,
  startsRound: (o) => o.plan !== null,
  moreBonus: () => MORE_BONUS,
  drawBonus: (config, bet) => outcomeOf(config, scorer(config, bet), drawTriggerGrid(config.tiers, config.reelStateConfig.centerRowChancePercent)),
  play(config, bet, { base, plan }): PlayedSpin[] {
    const score = scorer(config, bet);
    return [base, ...(plan ?? [])].map((landed) => {
      const evaluation = score(landed);
      const win = cents(evaluation.finalWin);
      return {
        win,
        reelSymbols: landed.grid as string[][],
        view: {
          grid: landed.grid,
          evaluation,
          winAmount: win,
          tier: celebrationTier(evaluation.finalWin, bet, config.amountThresholds),
          freeGamesAward: evaluation.triggeredFreeGames ? triggerFreeGames() : null,
        },
      };
    });
  },
});
