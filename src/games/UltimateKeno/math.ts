import { secureRandomInt } from "../../utils/rng";
import { PAY_TABLES, type PayTables } from "./payTables";

/**
 * Ultimate Keno's rules, ported from the delivered engine (frontEnd
 * src/games/UltimateKeno/client/engine — the browser checks every answer with it, so change both
 * together). Four cards A-D, each with 3-10 numbers of 1-80; 20 balls; the bet is per card.
 *
 * NEXT GAME bonus: when all four cards play, a card that wins earns x2 / x3 / x4 / x5 (A-D) for its next
 * round, if that round again has all four cards, the same bet per card and as many numbers on that card.
 * A bonus round, won or lost, ends the bonus. Those conditions are part of the maths: without them a
 * bonus earned at a small bet could be used at a big one.
 *
 * Money here is in whole cents.
 */

export const POOL_SIZE = 80;
export const DRAW_COUNT = 20;
export const MIN_PICKS = 3;
export const MAX_PICKS = 10;
export const MAX_CARDS = 4;
/** With all four cards in play they hold at most this many numbers together. */
export const MAX_TOTAL_PICKS = 30;
/** What cards A-D earn when all four play. */
export const ALL_CARDS_BONUS = [2, 3, 4, 5] as const;

export type CardInput = { numbers: number[] } | null;

/** A bonus a card carries into its next round. */
export interface CardBonus {
  multiplier: number;
  betPerCard: number;
  pickCount: number;
}
export type Bonuses = (CardBonus | null)[];

export interface CardResult {
  index: number;
  playing: boolean;
  numbers: number[];
  hits: number[];
  hitCount: number;
  /** x the bet, before the multiplier. */
  pay: number;
  bonusLevel: number;
  multiplier: number;
  baseWin: number;
  bonusWin: number;
  win: number;
}

export interface RoundResult {
  drawnBalls: number[];
  betPerCard: number;
  totalBet: number;
  totalWin: number;
  cards: CardResult[];
  nextMultipliers: Bonuses;
}

/** What's wrong with the cards asked for, or null. */
export function cardsProblem(cards: unknown): string | null {
  if (!Array.isArray(cards) || cards.length !== MAX_CARDS) return "Pick your numbers first";
  let playing = 0;
  let total = 0;
  for (const card of cards) {
    if (card === null) continue;
    const numbers = (card as { numbers?: unknown } | undefined)?.numbers;
    if (!Array.isArray(numbers) || numbers.length < MIN_PICKS || numbers.length > MAX_PICKS) {
      return `Pick between ${MIN_PICKS} and ${MAX_PICKS} numbers on each card`;
    }
    if (!numbers.every((n) => Number.isInteger(n) && n >= 1 && n <= POOL_SIZE)) return `Numbers must be between 1 and ${POOL_SIZE}`;
    if (new Set(numbers).size !== numbers.length) return "A card can't have the same number twice";
    playing += 1;
    total += numbers.length;
  }
  if (playing === 0) return "Pick your numbers first";
  if (playing === MAX_CARDS && total > MAX_TOTAL_PICKS) return `With all ${MAX_CARDS} cards, pick at most ${MAX_TOTAL_PICKS} numbers in total`;
  return null;
}

/** DRAW_COUNT different numbers of 1-POOL_SIZE, in draw order. */
export function drawBalls(): number[] {
  const pool = Array.from({ length: POOL_SIZE }, (_, i) => i + 1);
  for (let i = 0; i < DRAW_COUNT; i++) {
    const j = i + secureRandomInt(POOL_SIZE - i);
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, DRAW_COUNT);
}

/** Scores one round. `previous`: the bonuses the player's last round left. */
export function scoreRound(cards: CardInput[], drawnBalls: number[], betPerCard: number, previous: Bonuses | null, tables: PayTables): RoundResult {
  const drawn = new Set(drawnBalls);
  const allPlaying = cards.every(Boolean);
  const results: CardResult[] = [];
  const nextMultipliers: Bonuses = [];
  let totalWin = 0;
  let playing = 0;
  cards.forEach((card, index) => {
    if (!card) {
      results.push({ index, playing: false, numbers: [], hits: [], hitCount: 0, pay: 0, bonusLevel: 0, multiplier: 1, baseWin: 0, bonusWin: 0, win: 0 });
      nextMultipliers.push(null); // a card that sits out loses its bonus
      return;
    }
    playing += 1;
    const { numbers } = card;
    const pickCount = numbers.length;
    const level = allPlaying ? ALL_CARDS_BONUS[index] : 1;
    const b = previous?.[index];
    const multiplier = b && b.multiplier === level && b.betPerCard === betPerCard && b.pickCount === pickCount ? level : 1;
    const hits = numbers.filter((n) => drawn.has(n));
    const pay = tables[level][pickCount][hits.length] ?? 0;
    const hundredths = Math.round(pay * 100);
    const baseWin = Math.floor((betPerCard * hundredths) / 100);
    const win = Math.floor((betPerCard * hundredths * multiplier) / 100);
    totalWin += win;
    nextMultipliers.push(win > 0 && multiplier === 1 && level > 1 ? { multiplier: level, betPerCard, pickCount } : null);
    results.push({ index, playing: true, numbers: [...numbers], hits, hitCount: hits.length, pay, bonusLevel: level, multiplier, baseWin, bonusWin: win - baseWin, win });
  });
  return { drawnBalls: [...drawnBalls], betPerCard, totalBet: betPerCard * playing, totalWin, cards: results, nextMultipliers };
}

// --- The admin's settings --------------------------------------------------------------------------

/** The same default as the other Keno games (services/kenoRtp.ts). */
export const DEFAULT_TARGET_RTP_PERCENT = 85;
/** Bet per card, in dollars. */
export const DEFAULT_BET_LEVELS = [0.1, 0.2, 0.5, 1, 2, 5];

export interface PlayConfig {
  tables: PayTables;
  /** Bet per card, in cents. */
  bets: number[];
}

/** Pays go in tenths of the bet, so a bet in steps of 10 cents is always paid exactly. */
const isBetLevel = (b: unknown): b is number => typeof b === "number" && b > 0 && Math.abs(b * 10 - Math.round(b * 10)) < 1e-6;

/** What the game plays with the saved settings { targetRtpPercent, betLevels }: the delivered pay table of
 * that RTP. Anything missing or not valid: the default. */
export function playConfig(saved: unknown): PlayConfig {
  const s = (saved && typeof saved === "object" ? saved : {}) as { targetRtpPercent?: unknown; betLevels?: unknown };
  const tables = PAY_TABLES[s.targetRtpPercent as number] ?? PAY_TABLES[DEFAULT_TARGET_RTP_PERCENT];
  const levels = Array.isArray(s.betLevels) && s.betLevels.length > 0 && s.betLevels.every(isBetLevel) ? (s.betLevels as number[]) : DEFAULT_BET_LEVELS;
  return { tables, bets: levels.map((b) => Math.round(b * 100)) };
}
