import { createRoundEngine } from "../shared/roundEngine";
import { StakeError } from "../shared/playEngine";
import { ultimateKenoMeta } from "./meta";
import { cardsProblem, drawBalls, playConfig, scoreRound, type Bonuses, type CardInput, type PlayConfig, type RoundResult } from "./math";

interface Options {
  cards: CardInput[];
  /** The NEXT GAME bonuses the player's last round left (kept by the server, never sent by the browser). */
  previous: Bonuses | null;
}

/** Rounds are decided here on the server. The bet is per card; a round costs it for every card in play. */
export const ultimateKenoEngine = createRoundEngine<PlayConfig, RoundResult, Options>({
  gameId: ultimateKenoMeta.id,
  betLevels: [], // the admin sets them: checked in `stake`
  config: playConfig,
  stake(config, body, _userId, carried) {
    const perCard = typeof body.betAmount === "number" ? Math.round(body.betAmount * 100) : 0;
    if (!config.bets.includes(perCard)) throw new StakeError(`Bet per card must be one of: ${config.bets.map((b) => b / 100).join(", ")}`);
    const wrong = cardsProblem(body.cards);
    if (wrong) throw new StakeError(wrong);
    const cards = (body.cards as CardInput[]).map((c) => (c ? { numbers: [...c.numbers] } : null));
    const playing = cards.filter(Boolean).length;
    return { bet: perCard / 100, cost: (perCard * playing) / 100, options: { cards, previous: (carried as Bonuses | null) ?? null } };
  },
  draw: (config, bet, { cards, previous }) => scoreRound(cards, drawBalls(), Math.round(bet * 100), previous, config.tables),
  winOf: (round) => round.totalWin / 100,
  play: (_config, _bet, round) => [
    {
      view: { ...round },
      win: round.totalWin / 100,
      reelSymbols: [round.drawnBalls.map(String), ...round.cards.filter((c) => c.playing).map((c) => c.numbers.map(String))],
    },
  ],
  carry: (round) => (round.nextMultipliers.some(Boolean) ? round.nextMultipliers : null),
});
