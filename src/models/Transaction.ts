import { Schema, model, Document, Types } from "mongoose";

/**
 * One Add balance / Redeem a Vendor made for one of its players (dashboard → Transactions Report):
 * both sides in one row — the player's balance before / after and the Vendor's shareable balance
 * before / after — with the date and time. Written by usersController.adjustUserBalance; rows from
 * before this existed were rebuilt once from BalanceAdjustment + VendorBalanceEntry
 * (services/transactions.ts).
 */
/** "starting" = the starting balance a new player was created with: money the vendor paid out, so it
 * counts as added (Total added) — shown as "Starting balance". */
export type TransactionType = "add" | "redeem" | "starting";

export interface ITransaction extends Document {
  type: TransactionType;
  /** Always positive. */
  amount: number;
  playerId: Types.ObjectId;
  /** The player's Vendor (null: a player without one). */
  vendorId: Types.ObjectId | null;
  playerBalanceBefore: number;
  playerBalanceAfter: number;
  /** null when not known (no Vendor, or an old row without its Vendor record). */
  vendorBalanceBefore: number | null;
  vendorBalanceAfter: number | null;
  /** Who did it. */
  createdBy: Types.ObjectId;
  /** Names as they were at the time, so the record still reads correctly after an account is purged. */
  playerUsername: string | null;
  vendorUsername: string | null;
  createdByUsername: string | null;
  /** The BalanceAdjustment row it belongs to (one transaction each). */
  adjustmentId: Types.ObjectId | null;
  createdAt: Date;
}

const transactionSchema = new Schema<ITransaction>({
  type: { type: String, enum: ["add", "redeem", "starting"], required: true },
  amount: { type: Number, required: true },
  playerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  vendorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  playerBalanceBefore: { type: Number, required: true },
  playerBalanceAfter: { type: Number, required: true },
  vendorBalanceBefore: { type: Number, default: null },
  vendorBalanceAfter: { type: Number, default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  playerUsername: { type: String, default: null },
  vendorUsername: { type: String, default: null },
  createdByUsername: { type: String, default: null },
  adjustmentId: { type: Schema.Types.ObjectId, ref: "BalanceAdjustment", default: null },
  createdAt: { type: Date, default: () => new Date() },
});

transactionSchema.index({ createdAt: -1 });
transactionSchema.index({ vendorId: 1, createdAt: -1 });
transactionSchema.index({ playerId: 1, createdAt: -1 });
transactionSchema.index({ adjustmentId: 1 }, { unique: true, partialFilterExpression: { adjustmentId: { $type: "objectId" } } });

export const Transaction = model<ITransaction>("Transaction", transactionSchema);
