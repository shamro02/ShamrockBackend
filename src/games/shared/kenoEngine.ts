import { createRoundEngine } from "./roundEngine";
import { StakeError } from "./playEngine";
import { drawNumbers, parseKenoRtpConfig, round2, validatePicks, type KenoGameId, type KenoGameSettings } from "./kenoMath";

interface Picks {
  picks: number[];
}

/** One of the three Kenos. */
export function makeKenoEngine(gameId: KenoGameId) {
  return createRoundEngine({
    gameId,
    betLevels: [], // the admin sets them: checked in `stake`
    config: (saved) => parseKenoRtpConfig(saved)[gameId],
    stake(config: KenoGameSettings, body) {
      const bet = body.betAmount;
      const min = Math.min(...config.betLevels);
      const max = Math.max(...config.betLevels);
      if (typeof bet !== "number" || !(bet >= min - 1e-9 && bet <= max + 1e-9) || Math.abs(bet - round2(bet)) > 1e-9) {
        throw new StakeError(`Bet must be between ${min} and ${max}`);
      }
      const picks = body.picks;
      const wrong = Array.isArray(picks) ? validatePicks(picks) : "Pick your numbers first";
      if (wrong) throw new StakeError(wrong);
      return { bet: round2(bet), cost: round2(bet), options: { picks: picks as number[] } };
    },
    draw(config: KenoGameSettings, bet: number, { picks }: Picks) {
      const drawn = drawNumbers();
      const hits = new Set(drawn);
      const matched = picks.filter((p) => hits.has(p));
      // the last number drawn is the bonus ball
      const bonusBall = config.bonusMultiplier ? drawn[drawn.length - 1] : null;
      const bonusHit = bonusBall !== null && matched.includes(bonusBall);
      const base = config.paytable[picks.length]?.[matched.length] ?? 0;
      const multiplier = bonusHit ? base * config.bonusMultiplier! : base;
      return { picks, drawn, matched, bonusBall, bonusHit, multiplier, winAmount: round2(multiplier * bet) };
    },
    winOf: (draw) => draw.winAmount,
    play: (_config, _bet, draw) => [
      { view: { ...draw }, win: draw.winAmount, reelSymbols: [draw.picks, draw.drawn, draw.matched].map((list) => list.map(String)) },
    ],
  });
}
