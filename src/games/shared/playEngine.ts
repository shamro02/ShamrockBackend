import type { RoundOffer } from "../../models/GameRound";
import type { MoreBonus, ReleaseBonus } from "./holdDraw";

/** One spin of a round, for the spin history. */
export interface SpinRow {
  win: number;
  reelSymbols: string[][];
}

/** One of the features the player picks between: what it pays and what the browser then plays. */
export interface RoundChoice extends RoundOffer {
  view: Record<string, unknown>;
}

/** What a drawn outcome becomes: what the browser shows and what it pays. */
export interface BuiltSpin {
  /** Sent to the browser as is (reels, …). Never what's still secret: offers, the choices' results. */
  view: Record<string, unknown>;
  /** For the spin history. */
  reelSymbols: string[][];
  /** Paid with the spin itself — a free-spins round included, whole. */
  win: number;
  /** A round with free spins: the paid spin and each free spin, as the history lists them (their wins
   * add up to `win`). */
  rows?: SpinRow[];
  /** A bonus round: its offers in order. */
  offers?: RoundOffer[];
  /** A bonus round where the player picks one of these features instead (the first if they never do). */
  choices?: RoundChoice[];
}

/** What the player asked to play. */
export interface Stake<P = unknown> {
  /** The bet the pays are multiples of. */
  bet: number;
  /** What the spin costs (a bought feature costs more than its bet). */
  cost: number;
  /** The least it always pays (a bought bonus with a guaranteed minimum; less than its cost): paid even
   * when the hold has nothing left. `loss` pays exactly this. */
  sure?: number;
  /** The game's own options (Keno numbers, the god picked, …). */
  options?: P;
  /** Something only ONE round may win with (a jackpot hit that forces the bonus): asked for again, the
   * round plays `loss`. */
  once?: string;
}

/** The player asked for something the game doesn't offer. `stale`: their page is out of date. */
export class StakeError extends Error {
  constructor(
    message: string,
    public stale = false
  ) {
    super(message);
    this.name = "StakeError";
  }
}

/** A game whose results the server decides. Pure maths: no database, no balance. */
export interface PlayEngine<C = any, O = any, P = any> {
  gameId: string;
  betLevels: readonly number[];
  /** The admin-saved odds (null: none saved) → what the game plays, house rules applied. */
  config(saved: unknown): C;
  /** Games with more than a bet to choose: reads the request. Throws StakeError. `carried`: what the
   * player's last round left (`carry`). */
  stake?(config: C, body: Record<string, unknown>, userId: string, carried?: unknown): Stake<P>;
  draw(config: C, bet: number, options: P): O;
  /** The most the outcome can pay (a bonus: its biggest offer). */
  maxWin(outcome: O): number;
  loss(config: C, bet: number, options: P): O;
  /** The outcome starts the game's free-spins round (a Player Reward boost gives some of those). */
  isBonus?(outcome: O): boolean;
  releaseBonus?(config: C, bet: number): ReleaseBonus<O>;
  /** Bonus rounds more often (games/shared/holdDraw.ts MoreBonus); null for this stake (e.g. a buy). */
  moreBonus?(options: P): MoreBonus | null;
  /** An outcome that always starts the free-spins round, for moreBonus: needed when the game's own
   * draws start one too rarely to find. It should pay at most `cap` (one that pays more is drawn again). */
  drawBonus?(config: C, bet: number, options: P, cap: number): O;
  build(outcome: O, bet: number, config: C, options: P): BuiltSpin;
  /** A game whose rounds leave something for the player's next one (a Keno card's bonus): what this round
   * leaves, null for nothing. Kept by the server (models/PlayerCarry.ts) and given to `stake`. */
  carry?(outcome: O): unknown;
}

/** The bet asked for, if the game has it. */
export function betLevelOf(betLevels: readonly number[], asked: unknown): number {
  const bet = typeof asked === "number" ? betLevels.find((b) => Math.abs(b - asked) < 1e-9) : undefined;
  if (bet === undefined) throw new StakeError(`betAmount must be one of: ${betLevels.join(", ")}`);
  return bet;
}
