import { Types } from "mongoose";
import { User } from "../models/User";

/** The balance doesn't cover the bet: answered 400 { error: "Insufficient balance", balance } (app.ts). */
export class InsufficientBalanceError extends Error {
  constructor(public balance: number) {
    super("Insufficient balance");
    this.name = "InsufficientBalanceError";
  }
}

/** A cent's rounding never refuses a bet the balance covers. */
const EPS = 1e-6;

/**
 * Applies one already-played spin to the player's stored balance: -bet +win, as a single atomic
 * update (rounded to cents) so concurrent spin logs can never overwrite each other. The games
 * resolve spins in the browser and only report them through their /spin-log endpoint, so this is
 * what keeps the server balance — the one read on page load / refresh / account page — in step
 * with what the player saw. Returns the new balance, or null if the user no longer exists.
 *
 * A bet is only taken if the balance covers it, in the same atomic step — so two spins reported at
 * once (or a late re-sent report) can never take the balance below 0. Otherwise it throws
 * InsufficientBalanceError and changes nothing.
 */
export async function applySpinToBalance(userId: string | Types.ObjectId, betAmount: number, winAmount: number): Promise<number | null> {
  const delta = Math.round((winAmount - betAmount) * 100) / 100;
  const filter = betAmount > 0 ? { _id: userId, balance: { $gte: betAmount - EPS } } : { _id: userId };
  const updated = await User.findOneAndUpdate(
    filter,
    [{ $set: { balance: { $round: [{ $add: ["$balance", delta] }, 2] } } }],
    { new: true, projection: { balance: 1 } }
  ).lean();
  if (updated) return updated.balance;
  if (betAmount <= 0) return null;
  const user = await User.findById(userId).select("balance").lean();
  if (!user) return null;
  throw new InsufficientBalanceError(user.balance);
}

/** Before a spin report is recorded: the player's balance when it doesn't cover `betAmount`, else
 * null (also null for no bet, or an unknown player — the route answers those itself). */
export async function balanceShortFor(userId: string | Types.ObjectId, betAmount: number): Promise<number | null> {
  if (!(betAmount > 0)) return null;
  const user = await User.findById(userId).select("balance").lean();
  return user && user.balance < betAmount - EPS ? user.balance : null;
}

/** Credits a payout that isn't a spin (e.g. a jackpot) the same atomic way. */
export async function creditBalance(userId: string | Types.ObjectId, amount: number): Promise<number | null> {
  return applySpinToBalance(userId, 0, amount);
}
