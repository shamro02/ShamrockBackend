import { Request, Response } from "express";
import { User } from "../models/User";
import { WithdrawalRequest, IWithdrawalRequest } from "../models/WithdrawalRequest";
import { WITHDRAWAL_FEE_PERCENT, WITHDRAWAL_MIN_AMOUNT, withdrawalQuote } from "../config/withdrawals";

/**
 * The player's side of withdrawals (home page → REDEEM). Asking moves no money: the full amount
 * leaves the balance only when the Super Admin approves (controllers/admin/withdrawalsController.ts).
 */

const roundCents = (n: number) => Math.round(n * 100) / 100;

/** What a player sees of a request (the admin's name and balances stay internal). */
export function playerView(r: IWithdrawalRequest | (Record<string, any> & { _id: unknown })) {
  return {
    id: String(r._id),
    amount: r.amount,
    feePercent: r.feePercent,
    fee: r.fee,
    payout: r.payout,
    status: r.status,
    note: r.note ?? null,
    createdAt: r.createdAt,
    reviewedAt: r.reviewedAt ?? null,
  };
}

/** GET /api/users/withdrawals — the rules, the player's balance and their latest requests. */
export async function getMyWithdrawals(req: Request, res: Response): Promise<void> {
  const [user, requests] = await Promise.all([
    User.findById(req.userId).select("balance").lean(),
    WithdrawalRequest.find({ userId: req.userId }).sort({ createdAt: -1 }).limit(10).lean(),
  ]);
  if (!user) return void res.status(404).json({ error: "User not found" });
  res.json({
    minAmount: WITHDRAWAL_MIN_AMOUNT,
    feePercent: WITHDRAWAL_FEE_PERCENT,
    balance: user.balance,
    requests: requests.map(playerView),
  });
}

/** POST /api/users/withdrawals { amount } — asks the admin for a withdrawal. */
export async function createWithdrawal(req: Request, res: Response): Promise<void> {
  const amount = Number(req.body?.amount);
  if (!Number.isFinite(amount) || Math.abs(roundCents(amount) - amount) > 1e-9) {
    return void res.status(400).json({ error: "Enter an amount with at most 2 decimal places" });
  }
  if (amount < WITHDRAWAL_MIN_AMOUNT) {
    return void res.status(400).json({ error: `The minimum withdrawal is $${WITHDRAWAL_MIN_AMOUNT.toFixed(2)}` });
  }

  const user = await User.findById(req.userId).select("username balance role vendorId").lean();
  if (!user) return void res.status(404).json({ error: "User not found" });
  if (user.role !== "user") return void res.status(403).json({ error: "Only players can withdraw" });
  if (amount > user.balance) {
    return void res.status(400).json({ error: `You can't withdraw more than your balance ($${user.balance.toFixed(2)})` });
  }
  if (await WithdrawalRequest.exists({ userId: user._id, status: "pending" })) {
    return void res.status(409).json({ error: "You already have a withdrawal waiting for approval" });
  }

  const { fee, payout } = withdrawalQuote(amount);
  try {
    const request = await WithdrawalRequest.create({
      userId: user._id,
      username: user.username,
      vendorId: user.vendorId ?? null,
      amount,
      feePercent: WITHDRAWAL_FEE_PERCENT,
      fee,
      payout,
      balanceAtRequest: user.balance,
    });
    res.status(201).json({ request: playerView(request) });
  } catch (err: any) {
    // two taps at once: the unique "one pending per player" index caught the second
    if (err?.code === 11000) {
      return void res.status(409).json({ error: "You already have a withdrawal waiting for approval" });
    }
    throw err;
  }
}

/** POST /api/users/withdrawals/:id/cancel — the player withdraws a pending request. */
export async function cancelWithdrawal(req: Request, res: Response): Promise<void> {
  const request = await WithdrawalRequest.findOneAndUpdate(
    { _id: req.params.id, userId: req.userId, status: "pending" },
    { $set: { status: "cancelled", reviewedAt: new Date() } },
    { new: true }
  ).lean();
  if (!request) return void res.status(404).json({ error: "No pending withdrawal to cancel" });
  res.json({ request: playerView(request) });
}
