import { Schema, model, Document, Types } from "mongoose";

/**
 * A player's request to withdraw (redeem) part of their balance (home page → REDEEM).
 *
 *  - pending   — waiting for the Super Admin (dashboard → Withdrawals). Nothing has moved yet.
 *  - approved  — the full `amount` was taken from the player's balance and added to the approving
 *                admin's balance; the player is paid `payout` (amount minus the fee) outside the site.
 *  - rejected  — the admin turned it down; nothing moved.
 *  - cancelled — the player withdrew the request while it was pending; nothing moved.
 *
 * A player can have only one pending request at a time (see controllers/withdrawalController.ts).
 */
export type WithdrawalStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface IWithdrawalRequest extends Document {
  userId: Types.ObjectId;
  /** Names as they were at the time, so the record still reads correctly after an account is purged. */
  username: string;
  /** The player's Vendor when the request was made (null = none). */
  vendorId: Types.ObjectId | null;
  /** What leaves the player's balance on approval. */
  amount: number;
  feePercent: number;
  fee: number;
  /** What the player receives: amount - fee. */
  payout: number;
  status: WithdrawalStatus;
  /** The player's balance when they asked. */
  balanceAtRequest: number;
  /** Approved: the player's balance before / after the amount was taken. */
  playerBalanceBefore: number | null;
  playerBalanceAfter: number | null;
  /** Approved: the admin's balance before / after the amount was added. */
  adminBalanceBefore: number | null;
  adminBalanceAfter: number | null;
  reviewedBy: Types.ObjectId | null;
  reviewedByUsername: string | null;
  reviewedAt: Date | null;
  /** Rejected: the admin's reason, shown to the player. */
  note: string | null;
  createdAt: Date;
}

const withdrawalRequestSchema = new Schema<IWithdrawalRequest>({
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  username: { type: String, required: true },
  vendorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  amount: { type: Number, required: true },
  feePercent: { type: Number, required: true },
  fee: { type: Number, required: true },
  payout: { type: Number, required: true },
  status: { type: String, enum: ["pending", "approved", "rejected", "cancelled"], required: true, default: "pending" },
  balanceAtRequest: { type: Number, required: true },
  playerBalanceBefore: { type: Number, default: null },
  playerBalanceAfter: { type: Number, default: null },
  adminBalanceBefore: { type: Number, default: null },
  adminBalanceAfter: { type: Number, default: null },
  reviewedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  reviewedByUsername: { type: String, default: null },
  reviewedAt: { type: Date, default: null },
  note: { type: String, default: null },
  createdAt: { type: Date, default: () => new Date() },
});

withdrawalRequestSchema.index({ userId: 1, createdAt: -1 });
withdrawalRequestSchema.index({ status: 1, createdAt: -1 });
// at most one pending request per player, enforced by the database too (two taps at once)
withdrawalRequestSchema.index({ userId: 1 }, { unique: true, partialFilterExpression: { status: "pending" }, name: "one_pending_per_player" });

export const WithdrawalRequest = model<IWithdrawalRequest>("WithdrawalRequest", withdrawalRequestSchema);
