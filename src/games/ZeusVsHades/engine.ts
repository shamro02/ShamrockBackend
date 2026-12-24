import { betLevelOf, StakeError } from "../shared/playEngine";
import { createRoundEngine, type PlayedSpin } from "../shared/roundEngine";
import { secureRandom } from "../../utils/rng";
import { MORE_BONUS } from "../shared/holdDraw";
import {
  BET_LEVELS,
  BUY_COST_X,
  SPECIAL_BET_COINS,
  applyConfig,
  coinValueFor,
  getZeusRtpConfig,
  playBuyRound,
  playFreeSpins,
  playRound,
  triggerSpin,
  type BuyOption,
  type Profile,
  type RoundResult,
  type SpecialBet,
  type ZeusRtpConfig,
} from "./math";
import { zeusVsHadesMeta } from "./meta";

const cents = (n: number) => Math.round(n * 100) / 100;
const LOSS_DRAWS = 2000;

interface Options {
  profile: Profile;
  special: SpecialBet;
  /** Bought free spins. */
  buy: BuyOption | null;
}

/** The maths reads its odds from module-wide tables: put this Vendor's in before every use (the
 * maths never waits on anything, so two Vendors' rounds can't mix). */
let applied: ZeusRtpConfig | null = null;
function use(config: ZeusRtpConfig): void {
  if (applied === config) return;
  applyConfig(config);
  applied = config;
}

const winOf = (result: RoundResult, bet: number) => cents(result.coins * coinValueFor(bet));

function costOf(bet: number, { profile, special, buy }: Options): number {
  return buy ? cents(bet * BUY_COST_X[profile][buy]) : cents(coinValueFor(bet) * SPECIAL_BET_COINS[special]);
}

function play(bet: number, { profile, special, buy }: Options) {
  const result = buy ? playBuyRound(profile, buy, secureRandom) : playRound(profile, special, secureRandom);
  return { result, win: winOf(result, bet) };
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (!allowed.includes(value as T)) throw new StakeError(`${what} must be one of: ${allowed.join(", ")}`);
  return value as T;
}

export const zeusVsHadesEngine = createRoundEngine({
  gameId: zeusVsHadesMeta.id,
  betLevels: BET_LEVELS,
  config: getZeusRtpConfig,
  stake(config, body) {
    const bet = betLevelOf(BET_LEVELS, body.betAmount);
    const options: Options = {
      profile: oneOf(body.profile, ["olympus", "hades"], "profile"),
      special: oneOf(body.special ?? "none", ["none", "super1", "super2"], "special"),
      buy: body.buy === undefined || body.buy === null ? null : oneOf<BuyOption>(body.buy, ["standard", "super"], "buy"),
    };
    use(config);
    return { bet, cost: costOf(bet, options), options };
  },
  draw(config, bet: number, options: Options) {
    use(config);
    return { ...play(bet, options), cost: costOf(bet, options), bought: options.buy !== null };
  },
  winOf: (o) => o.win,
  // free spins won in normal play (not bought ones): a Player Reward's free spins share, and more of
  // them (holdDraw.ts MoreBonus)
  startsRound: (o) => !o.bought && !!o.result.freeSpins,
  moreBonus: (options) => (options.buy ? null : MORE_BONUS),
  loss(config, bet, options) {
    use(config);
    const { profile, buy } = options;
    const cost = costOf(bet, options);
    let least: { result: RoundResult; win: number } | null = null;
    for (let i = 0; i < LOSS_DRAWS && !(least && least.win <= 0); i++) {
      let next: { result: RoundResult; win: number };
      if (buy) {
        // bought free spins always play: the least of many, on the cold reels
        const freeSpins = playFreeSpins(profile, buy, 0, secureRandom, 0);
        const result: RoundResult = { profile, costCoins: 0, base: undefined, freeSpins, coins: freeSpins.coins, capped: freeSpins.capped };
        next = { result, win: winOf(result, bet) };
      } else {
        next = play(bet, options);
        if (next.result.freeSpins) continue;
      }
      if (!least || next.win < least.win) least = next;
    }
    if (!least) throw new Error("zeus-vs-hades: no losing round found");
    if (buy) least.result = { ...least.result, costCoins: BUY_COST_X[profile][buy] * 10, base: triggerSpin(profile, secureRandom) };
    return { ...least, cost, bought: buy !== null };
  },
  play: (_config, bet, { result, win, cost, bought }): PlayedSpin[] => [
    {
      win,
      reelSymbols: [
        [result.profile, bought ? "buy" : "spin", `${result.costCoins} coins`, result.freeSpins ? "free spins" : "no free spins"],
      ],
      view: { result, bet, coinValue: coinValueFor(bet), cost, win },
    },
  ],
});
