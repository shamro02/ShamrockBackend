import type { MoreBonus } from "./holdDraw";
import type { BuiltSpin, PlayEngine, SpinRow, Stake } from "./playEngine";

/**
 * The slots and Kenos, with or without a free-spins round. The whole round is decided with the spin that starts it and paid at
 * once; the browser gets every spin of it and only plays them back. So the round can't change half-way,
 * a closed page loses nothing, and a round of 10 free spins is one request instead of eleven.
 */

/** One spin as the browser shows it. */
export interface PlayedSpin extends SpinRow {
  view: Record<string, unknown>;
}

export interface RoundEngineSpec<C, O, P> {
  gameId: string;
  betLevels: readonly number[];
  config(saved: unknown): C;
  stake?(config: C, body: Record<string, unknown>, userId: string, carried?: unknown): Stake<P>;
  /** Draws the spin and, if it starts one, its whole round. */
  draw(config: C, bet: number, options: P): O;
  /** Everything the outcome pays, the round included. */
  winOf(outcome: O): number;
  /** The outcome starts the free-spins round (left out: the game has none). */
  startsRound?(outcome: O): boolean;
  /** Bonus rounds more often (holdDraw.ts MoreBonus); null for this stake. */
  moreBonus?(options: P): MoreBonus | null;
  /** An outcome that always starts the round, for moreBonus (playEngine.ts). */
  drawBonus?(config: C, bet: number, options: P, cap: number): O;
  /** A sure loss; without it one is found by drawing. */
  loss?(config: C, bet: number, options: P): O;
  /** The spins one after the other: the paid one, then the round's. */
  play(config: C, bet: number, outcome: O): PlayedSpin[];
  /** What the round leaves for the player's next one (playEngine.ts). */
  carry?(outcome: O): unknown;
}

const LOSS_DRAWS = 5000;
const cents = (n: number) => Math.round(n * 100) / 100;

export function createRoundEngine<C, O, P = unknown>(spec: RoundEngineSpec<C, O, P>): PlayEngine<C, O, P> {
  return {
    gameId: spec.gameId,
    betLevels: spec.betLevels,
    config: spec.config,
    stake: spec.stake,
    draw: spec.draw,
    maxWin: spec.winOf,
    isBonus: spec.startsRound,
    moreBonus: spec.moreBonus,
    drawBonus: spec.drawBonus,
    carry: spec.carry,
    loss(config, bet, options) {
      if (spec.loss) return spec.loss(config, bet, options);
      for (let i = 0; i < LOSS_DRAWS; i++) {
        const outcome = spec.draw(config, bet, options);
        if (spec.winOf(outcome) <= 0 && !spec.startsRound?.(outcome)) return outcome;
      }
      throw new Error(`${spec.gameId}: no losing spin found`);
    },
    build(outcome, bet, config): BuiltSpin {
      const spins = spec.play(config, bet, outcome);
      const rows = spins.map(({ win, reelSymbols }) => ({ win: cents(win), reelSymbols }));
      return {
        // `paid`: what the spin adds to the balance (the browser adds it as it shows the spin)
        view: { spins: spins.map((s) => ({ ...s.view, paid: cents(s.win) })) },
        reelSymbols: rows[0].reelSymbols,
        win: cents(rows.reduce((sum, r) => sum + r.win, 0)),
        rows: rows.length > 1 ? rows : undefined,
      };
    },
  };
}
