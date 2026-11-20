import { randomInt } from "crypto";
import type { DailyBonusBox } from "../models/User";

/** The daily bonus: 8 mystery boxes — 3 hold a prize, 3 are empty, 2 say "try again" (pick another
 * box). The board is dealt on the server when the round's first box is picked and kept hidden there;
 * the player only ever learns what's in the boxes they open (and the whole board once the round ends). */
export const DAILY_BONUS_BOX_COUNT = 8;

/** TESTING SWITCH — true: the daily bonus never locks (every player can play it again and again,
 * no 24h wait). Set back to false before going live. */
export const DAILY_BONUS_TEST_MODE = false;


export const DAILY_BONUS_COOLDOWN_MS = 24 * 60 * 60 * 1000;

const PRIZE_BOXES = 4;
const EMPTY_BOXES = 3;
const RETRY_BOXES = 1;


/** Prize ranges (balance units) and how often each range is picked — small prizes most of the time,
 * a big one now and then. The amount inside the range is random to the cent, so the prize is
 * different almost every time (e.g. $0.73, $1.48, $6.12). $0.50 min, $10 max, ~$1.95 average prize
 * (~$1 per player per day, since about half of rounds end on an empty box). */
const PRIZE_RANGES: { min: number; max: number; weight: number }[] = [
  { min: 0.5, max: 1, weight: 45 },
  { min: 1, max: 2, weight: 30 },
  { min: 2, max: 5, weight: 18 },
  { min: 5, max: 10, weight: 7 },
];

/** The top range — the "rare" prize. Every finished board shows one of these. */
const RARE_RANGE = PRIZE_RANGES[PRIZE_RANGES.length - 1];

function rollInRange(range: { min: number; max: number }): number {
  return randomInt(Math.round(range.min * 100), Math.round(range.max * 100) + 1) / 100;
}

/** A prize from the table (range by weight, amount random to the cent inside it). */
function rollPrize(): number {
  const total = PRIZE_RANGES.reduce((sum, p) => sum + p.weight, 0);
  let roll = randomInt(total);
  for (const p of PRIZE_RANGES) {
    if (roll < p.weight) return rollInRange(p);
    roll -= p.weight;
  }
  return rollInRange(PRIZE_RANGES[0]);
}

/** A prize below the rare range, not equal to any of `taken`. */
function rollCommonPrize(taken: number[]): number {
  for (;;) {
    const prize = rollPrize();
    if (prize < RARE_RANGE.min && !taken.includes(prize)) return prize;
  }
}

/** A freshly shuffled board: where the prizes, empties and "try again" boxes are. Prize amounts
 * are settled when the round ends (see settleDailyBonusBoard). */
export function dealDailyBonusBoard(): DailyBonusBox[] {
  const board: DailyBonusBox[] = [
    ...Array.from({ length: PRIZE_BOXES }, () => ({ kind: "prize" as const, amount: 0 })),
    ...Array.from({ length: EMPTY_BOXES }, () => ({ kind: "empty" as const, amount: 0 })),
    ...Array.from({ length: RETRY_BOXES }, () => ({ kind: "retry" as const, amount: 0 })),
  ];
  for (let i = board.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [board[i], board[j]] = [board[j], board[i]];
  }
  return board;
}

/**
 * Fills in the prize amounts when the round ends on `pickedIndex`:
 *  - the picked prize box pays a normal roll of the prize table (so the rare $5-10 still comes up
 *    at its 7%, and the average cost stays ~$1/player/day);
 *  - the revealed board always shows one rare prize: if the player didn't get it, one of the other
 *    prize boxes holds it — "the big one was right there, try tomorrow";
 *  - the other prize boxes hold smaller amounts, all three amounts different.
 */
export function settleDailyBonusBoard(board: DailyBonusBox[], pickedIndex: number): DailyBonusBox[] {
  const settled = board.map((b) => ({ kind: b.kind, amount: 0 }));
  const prizeIndexes = settled.flatMap((b, i) => (b.kind === "prize" ? [i] : []));
  const others = prizeIndexes.filter((i) => i !== pickedIndex);
  const amounts: number[] = [];

  let rareShown = false;
  if (settled[pickedIndex]?.kind === "prize") {
    const picked = rollPrize();
    settled[pickedIndex].amount = picked;
    amounts.push(picked);
    rareShown = picked >= RARE_RANGE.min;
  }
  // Shuffle which of the other prize boxes gets the rare amount.
  for (let i = others.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [others[i], others[j]] = [others[j], others[i]];
  }
  for (const i of others) {
    let amount: number;
    if (!rareShown) {
      do amount = rollInRange(RARE_RANGE);
      while (amounts.includes(amount));
      rareShown = true;
    } else {
      amount = rollCommonPrize(amounts);
    }
    settled[i].amount = amount;
    amounts.push(amount);
  }
  return settled;
}

/** When the next round opens, or null if one is open now. */
export function nextDailyBonusAt(lastClaimAt: Date | null, now = Date.now()): Date | null {
  if (DAILY_BONUS_TEST_MODE || !lastClaimAt) return null;
  const next = lastClaimAt.getTime() + DAILY_BONUS_COOLDOWN_MS;
  return next > now ? new Date(next) : null;
}
