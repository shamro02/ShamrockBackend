/** Withdrawal (redeem) rules — the player's popup reads them from GET /api/users/withdrawals. */
export const WITHDRAWAL_MIN_AMOUNT = 50;
export const WITHDRAWAL_FEE_PERCENT = 5;

const roundCents = (n: number) => Math.round(n * 100) / 100;

/** The fee and what the player receives for a withdrawal of `amount`. */
export function withdrawalQuote(amount: number): { fee: number; payout: number } {
  const fee = roundCents((amount * WITHDRAWAL_FEE_PERCENT) / 100);
  return { fee, payout: roundCents(amount - fee) };
}
