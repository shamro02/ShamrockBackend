import { Schema, model, Document, Types } from "mongoose";

/**
 * One move of a Vendor's balance (the money the admin assigns a Vendor to hand out to its players):
 *  - admin_add / admin_remove — the admin gave the Vendor balance / took unused balance back,
 *  - to_player — the Vendor gave a player money (add money, or a new player's starting balance),
 *  - from_player — the Vendor took money back from a player; it returns to the Vendor.
 *  - player_withdrawal — the Vendor approved a player's withdrawal; the amount comes to the Vendor.
 */
export type VendorBalanceEntryType = "admin_add" | "admin_remove" | "to_player" | "from_player" | "player_withdrawal";

export interface IVendorBalanceEntry extends Document {
  vendorId: Types.ObjectId;
  type: VendorBalanceEntryType;
  /** + into the Vendor's balance, - out of it. */
  delta: number;
  previousBalance: number;
  newBalance: number;
  /** to_player / from_player: the player. */
  playerId: Types.ObjectId | null;
  /** Who made the change (the admin, or the Vendor itself). */
  createdBy: Types.ObjectId;
  /** Names as they were at the time, so the record still reads correctly after an account is purged. */
  vendorUsername: string | null;
  playerUsername: string | null;
  createdByUsername: string | null;
  createdAt: Date;
}

const vendorBalanceEntrySchema = new Schema<IVendorBalanceEntry>({
  vendorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  type: { type: String, enum: ["admin_add", "admin_remove", "to_player", "from_player", "player_withdrawal"], required: true },
  delta: { type: Number, required: true },
  previousBalance: { type: Number, required: true },
  newBalance: { type: Number, required: true },
  playerId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  vendorUsername: { type: String, default: null },
  playerUsername: { type: String, default: null },
  createdByUsername: { type: String, default: null },
  createdAt: { type: Date, default: () => new Date() },
});

vendorBalanceEntrySchema.index({ vendorId: 1, createdAt: -1 });

export const VendorBalanceEntry = model<IVendorBalanceEntry>("VendorBalanceEntry", vendorBalanceEntrySchema);
