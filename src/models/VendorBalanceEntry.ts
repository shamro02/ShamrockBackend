import { Schema, model, Document, Types } from "mongoose";

/**
 * One move of a Vendor's balance (the money the admin assigns a Vendor to hand out to its players):
 *  - admin_add / admin_remove — the admin gave the Vendor balance / took unused balance back,
 *  - to_player — the Vendor gave a player money (add money, or a new player's starting balance),
 *  - from_player — the Vendor took money back from a player; it returns to the Vendor.
 *  - player_withdrawal — the Vendor approved a player's withdrawal; the amount comes to the Vendor.
 * The chain (admin → distributor → sub-distributor → vendor) — `vendorId` is then whose balance it is
 * (a distributor / sub-distributor too), `childId` the account directly under it:
 *  - from_parent — the account above gave this account balance,
 *  - parent_takeback — the account above took unused balance back,
 *  - to_child — this account gave balance to one directly under it (out of its own),
 *  - from_child — this account took balance back from one directly under it (back into its own).
 */
export type VendorBalanceEntryType =
  | "admin_add"
  | "admin_remove"
  | "to_player"
  | "from_player"
  | "player_withdrawal"
  | "from_parent"
  | "parent_takeback"
  | "to_child"
  | "from_child";

export const VENDOR_BALANCE_ENTRY_TYPES: VendorBalanceEntryType[] = [
  "admin_add",
  "admin_remove",
  "to_player",
  "from_player",
  "player_withdrawal",
  "from_parent",
  "parent_takeback",
  "to_child",
  "from_child",
];

export interface IVendorBalanceEntry extends Document {
  /** Whose balance moved (a vendor, distributor or sub-distributor). */
  vendorId: Types.ObjectId;
  type: VendorBalanceEntryType;
  /** + into the Vendor's balance, - out of it. */
  delta: number;
  previousBalance: number;
  newBalance: number;
  /** to_player / from_player: the player. */
  playerId: Types.ObjectId | null;
  /** to_child / from_child: the account directly under it; from_parent / parent_takeback: the
   * account above (null when that's the admin). */
  childId: Types.ObjectId | null;
  childUsername: string | null;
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
  type: { type: String, enum: VENDOR_BALANCE_ENTRY_TYPES, required: true },
  delta: { type: Number, required: true },
  previousBalance: { type: Number, required: true },
  newBalance: { type: Number, required: true },
  playerId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  childId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  childUsername: { type: String, default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  vendorUsername: { type: String, default: null },
  playerUsername: { type: String, default: null },
  createdByUsername: { type: String, default: null },
  createdAt: { type: Date, default: () => new Date() },
});

vendorBalanceEntrySchema.index({ vendorId: 1, createdAt: -1 });
// the admin's own moves (it has no balance of its own): what it gave / took back
vendorBalanceEntrySchema.index({ createdBy: 1, type: 1, createdAt: -1 });

export const VendorBalanceEntry = model<IVendorBalanceEntry>("VendorBalanceEntry", vendorBalanceEntrySchema);
