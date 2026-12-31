import { randomInt } from "crypto";
import type { DailyBonusBox } from "../models/User";

/** The daily bonus: 8 mystery boxes — 4 hold a prize, 3 are empty, 1 says "try again" (pick another
 * box). The board is dealt on the server when the round's first box is picked and kept hidden there;
 * the player only ever learns what's in the boxes they open (and the whole board once the round ends).
 * What the opened box holds is decided by the odds below at each pick (see rollPickOutcome /
 * placePickOutcome), not by where the boxes happen to lie. */
export const DAILY_BONUS_BOX_COUNT = 8;

/** TESTING SWITCH — true: the daily bonus never locks (every player can play it again and again,
 * no 24h wait). Set back to false before going live. */
export const DAILY_BONUS_TEST_MODE = false;


export const DAILY_BONUS_COOLDOWN_MS = 24 * 60 * 60 * 1000;

const PRIZE_BOXES = 4;
const EMPTY_BOXES = 3;
const RETRY_BOXES = 1;


/** What an opened box holds, out of 100 picks:
 *  - 75: a prize of $0.20 – $0.30
 *  - 15: a prize of $0.40 – $0.50
 *  -  8: no prize — an empty box, or now and then "try again" (see RETRY_SHARE)
 *  -  2: a prize of $0.80 – $0.90
 * ($2 and up is never paid.) The amount inside a range is random to the cent. The last range is the
 * "rare" one the revealed board always shows (RARE_RANGE). */
const PRIZE_RANGES: { min: number; max: number; weight: number }[] = [
  { min: 0.2, max: 0.3, weight: 75 },
  { min: 0.4, max: 0.5, weight: 15 },
  { min: 0.8, max: 0.9, weight: 2 },
];
const NO_PRIZE_WEIGHT = 8;
/** Of the no-prize picks, 1 in 4 is "try again" and the rest are empty — the same 3 : 1 mix as the
 * board's empty and "try again" boxes. */
const RETRY_SHARE = { outOf: 4, retry: 1 };

/** The top range — the "rare" prize ($0.80 – $0.90). Every finished board shows one of these. */
const RARE_RANGE = PRIZE_RANGES[PRIZE_RANGES.length - 1];

function rollInRange(range: { min: number; max: number }): number {
  return randomInt(Math.round(range.min * 100), Math.round(range.max * 100) + 1) / 100;
}

/** A prize from the table (range by weight, amount random to the cent inside it) — used for the
 * amounts shown in the boxes the player didn't pick. */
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

export type PickOutcome = { kind: "prize"; amount: number } | { kind: "empty" } | { kind: "retry" };

/** What the box being opened holds, by the odds above (75 / 15 / 8 / 2 out of 100). */
export function rollPickOutcome(): PickOutcome {
  const total = PRIZE_RANGES.reduce((sum, p) => sum + p.weight, 0) + NO_PRIZE_WEIGHT;
  let roll = randomInt(total);
  for (const p of PRIZE_RANGES) {
    if (roll < p.weight) return { kind: "prize", amount: rollInRange(p) };
    roll -= p.weight;
  }
  return randomInt(RETRY_SHARE.outOf) < RETRY_SHARE.retry ? { kind: "retry" } : { kind: "empty" };
}

/**
 * Makes the opened box hold `kind`: if it doesn't already, it swaps places with an unopened box that
 * does, so the board still has its 4 prize / 3 empty / 1 "try again" boxes. Only "try again" boxes are
 * ever opened before the round ends, so a prize and an empty box are always left to swap with; if the
 * one "try again" box was already opened this round, a second "try again" becomes an empty box.
 * Returns the board and what the box now holds.
 */
export function placePickOutcome(
  board: DailyBonusBox[],
  index: number,
  kind: PickOutcome["kind"],
  opened: number[]
): { board: DailyBonusBox[]; kind: PickOutcome["kind"] } {
  const next = board.map((b) => ({ ...b }));
  const find = (k: PickOutcome["kind"]) => next.findIndex((b, i) => i !== index && !opened.includes(i) && b.kind === k);
  let want = kind;
  if (next[index].kind !== want) {
    let other = find(want);
    if (other < 0 && want === "retry") {
      want = "empty";
      other = next[index].kind === "empty" ? index : find("empty");
    }
    if (other >= 0 && other !== index) [next[index], next[other]] = [next[other], next[index]];
  }
  return { board: next, kind: next[index].kind };
}

/**
 * Fills in the prize amounts when the round ends on `pickedIndex`:
 *  - the picked prize box pays the amount rolled when it was opened (rollPickOutcome: $0.20 – $0.30
 *    75 times in 100, $0.40 – $0.50 15 times, $0.80 – $0.90 2 times);
 *  - the revealed board always shows one rare prize: if the player didn't get it, one of the other
 *    prize boxes holds it — "the big one was right there, try tomorrow";
 *  - the other prize boxes hold smaller amounts, all three amounts different.
 */
export function settleDailyBonusBoard(board: DailyBonusBox[], pickedIndex: number, pickedAmount?: number): DailyBonusBox[] {
  const settled = board.map((b) => ({ kind: b.kind, amount: 0 }));
  const prizeIndexes = settled.flatMap((b, i) => (b.kind === "prize" ? [i] : []));
  const others = prizeIndexes.filter((i) => i !== pickedIndex);
  const amounts: number[] = [];

  let rareShown = false;
  if (settled[pickedIndex]?.kind === "prize") {
    const picked = pickedAmount ?? rollPrize();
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
