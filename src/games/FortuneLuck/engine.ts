import { secureRandom } from "../../utils/rng";
import { MORE_BONUS } from "../shared/holdDraw";
import { betLevelOf, StakeError, type PlayEngine, type RoundChoice } from "../shared/playEngine";
import {
  BET_LEVELS,
  baseSpin,
  getFortuneLuckRtpConfig,
  gridForLog,
  planFreeGame,
  planVaultLock,
  triggerBoard,
  type BaseSpin,
  type FortuneLuckRtpConfig,
  type FreeGamePlan,
  type VaultLockPlan,
} from "./math";
import { fortuneLuckMeta } from "./meta";

/**
 * Fortune Luck: six red coins start the Bonus Choice. Both features are planned with that spin, so the
 * player's pick decides which one is paid, never what it pays. The browser is told a feature's spins
 * only once it's picked.
 */

const cents = (n: number) => Math.round(n * 100) / 100;
const LOSS_DRAWS = 5000;
const CHEAP_PLANS = 200;

interface Options {
  /** The Special Feature, bought: the spin lands the red coins. */
  buy: boolean;
}

interface Plans {
  free: FreeGamePlan;
  vault: VaultLockPlan;
}

interface Outcome {
  spin: BaseSpin;
  plans: Plans | null;
  /** Dollars, each part rounded as the screen shows it. */
  win: number;
  free: number;
  vault: number;
}

/** What each feature pays: every spin rounded as shown, the pot / sticky coins with the last one. */
function freePay({ spins }: FreeGamePlan, bet: number): number {
  return cents(spins.reduce((sum, s) => sum + cents(s.winX * bet), 0) + cents((spins[spins.length - 1]?.potAfterX ?? 0) * bet));
}
function vaultPay({ spins }: VaultLockPlan, bet: number): number {
  return cents(spins.reduce((sum, s) => sum + cents(s.fullReelX * bet), 0) + cents((spins[spins.length - 1]?.stickyX ?? 0) * bet));
}

function outcomeOf(spin: BaseSpin, plans: Plans | null, bet: number): Outcome {
  return {
    spin,
    plans,
    win: cents(cents(spin.waysX * bet) + cents((spin.bonusGame?.winX ?? 0) * bet) + cents(spin.triggerX * bet)),
    free: plans ? freePay(plans.free, bet) : 0,
    vault: plans ? vaultPay(plans.vault, bet) : 0,
  };
}

/** A bonus won in normal play: each feature pays at least this × the bet (agreed 2026-12-24) — a
 * feature planned below it is planned again (the best of PLAN_TRIES if none reaches it). */
const NATURAL_MIN_X = MORE_BONUS.minX;
const FORTUNE_MORE_BONUS = { ...MORE_BONUS, maxX: 40 };
const PLAN_TRIES = 40;

function atLeast<T extends { totalX: number }>(plan: () => T): T {
  let best = plan();
  for (let i = 0; i < PLAN_TRIES && best.totalX < NATURAL_MIN_X; i++) {
    const next = plan();
    if (next.totalX > best.totalX) best = next;
  }
  return best;
}

const planBoth = (config: FortuneLuckRtpConfig, withMinimum = false): Plans =>
  withMinimum
    ? { free: atLeast(() => planFreeGame(config, secureRandom)), vault: atLeast(() => planVaultLock(config, secureRandom)) }
    : { free: planFreeGame(config, secureRandom), vault: planVaultLock(config, secureRandom) };
const maxWin = (o: Outcome) => cents(o.win + Math.max(o.free, o.vault));

function draw(config: FortuneLuckRtpConfig, bet: number, { buy }: Options): Outcome {
  if (!buy) {
    const spin = baseSpin(config, bet, secureRandom);
    return outcomeOf(spin, spin.triggers ? planBoth(config, true) : null, bet);
  }
  const spin = { ...baseSpin(config, bet, secureRandom, triggerBoard(config, secureRandom)), bonusGame: null };
  return outcomeOf(spin, planBoth(config), bet);
}

export const fortuneLuckEngine: PlayEngine<FortuneLuckRtpConfig, Outcome, Options> = {
  gameId: fortuneLuckMeta.id,
  betLevels: BET_LEVELS,
  config: getFortuneLuckRtpConfig,
  stake(config, body) {
    const bet = betLevelOf(BET_LEVELS, body.betAmount);
    if (body.buy !== true) return { bet, cost: bet, options: { buy: false } };
    if (!(config.buyFeatureX > 0)) throw new StakeError("The Special Feature is off. Please reload the game.", true);
    return { bet, cost: cents(bet * config.buyFeatureX), options: { buy: true } };
  },
  draw,
  maxWin,
  isBonus: (o) => o.plans !== null,
  // the Bonus Choice more often (holdDraw.ts MoreBonus) — not for a bought feature; up to 40x, as its
  // bonus seldom pays under ~15x (the red coins that start it already pay)
  moreBonus: (options) => (options.buy ? null : FORTUNE_MORE_BONUS),
  loss(config, bet, options) {
    if (options.buy) {
      // a bought feature always plays: the least one of many
      let least = draw(config, bet, options);
      for (let i = 0; i < CHEAP_PLANS; i++) {
        const next = draw(config, bet, options);
        if (maxWin(next) < maxWin(least)) least = next;
      }
      return least;
    }
    for (let i = 0; i < LOSS_DRAWS; i++) {
      const outcome = draw(config, bet, options);
      if (outcome.win <= 0 && !outcome.plans) return outcome;
    }
    throw new Error("fortune-luck: no losing spin found");
  },
  build({ spin, plans, win, free, vault }, bet, config, { buy }) {
    const cost = buy ? cents(bet * config.buyFeatureX) : bet;
    const choices: RoundChoice[] | undefined = plans
      ? [
          { amount: free, x: plans.free.totalX, view: { kind: "free", plan: plans.free, spins: config.freeGame.spins } },
          { amount: vault, x: plans.vault.totalX, view: { kind: "vault", plan: plans.vault, spins: config.vaultLock.spins } },
        ]
      : undefined;
    return {
      view: {
        grid: spin.grid,
        wayWins: spin.ev.wayWins,
        waysWin: cents(spin.waysX * bet),
        bonusGame: spin.bonusGame && { ...spin.bonusGame, amount: cents(spin.bonusGame.winX * bet) },
        trigger: plans ? { redTotal: cents(spin.triggerX * bet) } : null,
        cost,
      },
      reelSymbols: gridForLog(spin.grid),
      win,
      choices,
    };
  },
};
